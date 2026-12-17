using DispatchR;
using DispatchR.Abstractions.Send;
using Gwc.Server.Platform.Persistence;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Logging;

namespace Gwc.Server.Platform.Cqrs.Behaviors;

/// <summary>
/// Gives every COMMAND one transaction, and publishes what it queued only after the commit (<c>contracts/slice-conventions.md</c> §4,
/// spike S2). A query passes straight through: the check is at run time because a behaviour constrained to commands cannot be registered.
/// <list type="bullet">
/// <item><b>Tracking on.</b> The context is no-tracking for reads; a command that saves needs to track what it loads.</item>
/// <item><b>Savepoints off.</b> EF otherwise wraps every <c>SaveChanges</c> in a SAVEPOINT, and <c>thread_post_media_guard</c> refuses media inserted
/// inside one (<c>data-access.md</c> §6).</item>
/// <item><b>A refusal rolls back</b> (Node's <c>throw problem</c>) unless the handler said <c>KeepingChanges()</c>; a fault rolls back by disposal.</item>
/// <item><b>Already in a transaction</b> (a handler sending another command): join it, do not nest.</item>
/// <item><b>A failing notification</b> is logged and changes nothing: the command has committed, and a message the sender was told was accepted
/// must not be rolled back by a push that failed.</item>
/// </list>
/// </summary>
public sealed class TransactionBehavior<TRequest, TResponse>(
    GwcDbContext db, PendingNotifications pending, IMediator mediator, ILogger<TransactionBehavior<TRequest, TResponse>> logger)
    : IPipelineBehavior<TRequest, ValueTask<TResponse>>
    where TRequest : class, IRequest<TRequest, ValueTask<TResponse>>
{
    public required IRequestHandler<TRequest, ValueTask<TResponse>> NextPipeline { get; set; }

    public async ValueTask<TResponse> Handle(TRequest request, CancellationToken cancellationToken)
    {
        if (request is not ICommandMarker || db.Database.CurrentTransaction is not null)
            return await NextPipeline.Handle(request, cancellationToken);

        db.ChangeTracker.QueryTrackingBehavior = QueryTrackingBehavior.TrackAll;
        db.Database.AutoSavepointsEnabled = false;

        TResponse response;
        await using (var transaction = await db.Database.BeginTransactionAsync(cancellationToken))
        {
            response = await NextPipeline.Handle(request, cancellationToken);

            var commit = response is not IResultOutcome { IsFailure: true } outcome || outcome.KeepsChanges;
            if (!commit)
            {
                await transaction.RollbackAsync(cancellationToken);
                pending.Discard();
                return response;
            }
            await transaction.CommitAsync(cancellationToken);
        }

        foreach (var queued in pending.Drain())
        {
            try { await queued.Publish(mediator, cancellationToken); }
            // CancellationToken is not swallowed: a caller that went away stops the loop. Any other failure is the notification's own.
            catch (Exception e) when (e is not OperationCanceledException)
            {
                CqrsLog.NotificationFailed(logger, queued.Name, e);
            }
        }
        return response;
    }
}
