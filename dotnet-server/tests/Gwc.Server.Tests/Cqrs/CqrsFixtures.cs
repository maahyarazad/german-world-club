using DispatchR;
using DispatchR.Abstractions.Notification;
using DispatchR.Abstractions.Send;
using FluentValidation;
using GermanWorldClub.Shared.Contracts;
using Gwc.Server.Generated.Model;
using Gwc.Server.Platform.Cqrs;
using Gwc.Server.Platform.Persistence;
using Gwc.Server.Tests.Fixtures;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Logging;

namespace Gwc.Server.Tests.Cqrs;

// Test requests for the CQRS pipeline. One table, `legacy_redirects`: no trigger, nothing else references it, and a row can be deleted.

public enum How { Ok, Refuse, RefuseKeeping, Fault }

public sealed record RecordRow(string Path, How How = How.Ok, bool Notify = false, string? Secret = null) : ICommand<RecordRow, string>;
public sealed record ReadRow(string Path) : IQuery<ReadRow, string?>;
public sealed record NestRow(string Outer, string Inner, How OuterHow = How.Ok) : ICommand<NestRow, string>;
public sealed record Inner(string? FromCityId);
public sealed record ValidatedCommand(string? Name, Inner Confirm) : ICommand<ValidatedCommand, Unit>;
public sealed record RowRecorded(string Path) : INotification;

/// <summary>What the handlers saw, in order. Scoped, so a test reads exactly its own request.</summary>
public sealed class Probe
{
    public List<string> Events { get; } = [];
    public bool? InTransaction;
    public QueryTrackingBehavior? Tracking;
    public bool? Savepoints;
    public object? HandlerContext;
    public int ValidatedRuns;
}

public sealed class RecordRowHandler(GwcDbContext db, Probe probe, PendingNotifications pending) : IRequestHandler<RecordRow, ValueTask<Result<string>>>
{
    public async ValueTask<Result<string>> Handle(RecordRow request, CancellationToken ct)
    {
        probe.InTransaction = db.Database.CurrentTransaction is not null;
        probe.Tracking = db.ChangeTracker.QueryTrackingBehavior;
        probe.Savepoints = db.Database.AutoSavepointsEnabled;
        probe.HandlerContext = db;
        probe.Events.Add("handler");

        db.LegacyRedirects.Add(new LegacyRedirect { LegacyPath = request.Path, TargetPath = "/target" });
        await db.SaveChangesAsync(ct);
        if (request.Notify) pending.Add(new RowRecorded(request.Path));

        return request.How switch
        {
            How.Ok => request.Path,
            How.Refuse => Result<string>.Fail(Problems.Conflict, "refused after saving"),
            How.RefuseKeeping => Result<string>.Fail(Problems.Conflict, "refused, but written down").KeepingChanges(),
            _ => throw new InvalidOperationException("a fault after saving"),
        };
    }
}

public sealed class ReadRowHandler(GwcDbContext db, Probe probe) : IRequestHandler<ReadRow, ValueTask<Result<string?>>>
{
    public async ValueTask<Result<string?>> Handle(ReadRow request, CancellationToken ct)
    {
        probe.InTransaction = db.Database.CurrentTransaction is not null;
        probe.Tracking = db.ChangeTracker.QueryTrackingBehavior;
        probe.Events.Add("handler");
        return Result<string?>.Ok(await db.LegacyRedirects.Where(r => r.LegacyPath == request.Path).Select(r => r.TargetPath).SingleOrDefaultAsync(ct));
    }
}

/// <summary>A command that sends another command: the inner one must join the outer transaction, not open a second.</summary>
public sealed class NestRowHandler(IMediator mediator, Probe probe) : IRequestHandler<NestRow, ValueTask<Result<string>>>
{
    public async ValueTask<Result<string>> Handle(NestRow request, CancellationToken ct)
    {
        var inner = await mediator.Send(new RecordRow(request.Inner), ct);
        probe.Events.Add($"inner:{(inner.IsSuccess ? "ok" : "refused")}");
        return request.OuterHow == How.Ok ? request.Outer : Result<string>.Fail(Problems.Conflict, "the outer command refused");
    }
}

public sealed class ValidatedCommandHandler(Probe probe) : IRequestHandler<ValidatedCommand, ValueTask<Result<Unit>>>
{
    public ValueTask<Result<Unit>> Handle(ValidatedCommand request, CancellationToken ct)
    {
        probe.ValidatedRuns++;
        return ValueTask.FromResult(Result<Unit>.Ok(default));
    }
}

public sealed class ValidatedCommandValidator : AbstractValidator<ValidatedCommand>
{
    public ValidatedCommandValidator()
    {
        RuleFor(x => x.Name).NotEmpty().WithMessage("Required");
        RuleFor(x => x.Confirm.FromCityId).NotEmpty().WithMessage("Required");
    }
}

/// <summary>Sees the committed row through ANOTHER connection: it could not if the notification ran before the commit.</summary>
public sealed class RowRecordedObserver(DbFixture fixture, Probe probe) : INotificationHandler<RowRecorded>
{
    public async ValueTask Handle(RowRecorded notification, CancellationToken ct)
    {
        await using var other = fixture.NewContext();
        var visible = await other.LegacyRedirects.AnyAsync(r => r.LegacyPath == notification.Path, ct);
        probe.Events.Add($"notified(visible={visible})");
    }
}

public sealed class RowRecordedFailing : INotificationHandler<RowRecorded>
{
    public ValueTask Handle(RowRecorded notification, CancellationToken ct) =>
        notification.Path.StartsWith("/boom", StringComparison.Ordinal) ? throw new InvalidOperationException("the push failed") : ValueTask.CompletedTask;
}

public sealed class CapturedLogs : ILoggerProvider
{
    public List<(LogLevel Level, string Message)> Lines { get; } = [];
    public ILogger CreateLogger(string categoryName) => new Capture(this);
    public void Dispose() { }

    private sealed class Capture(CapturedLogs owner) : ILogger
    {
        public IDisposable? BeginScope<TState>(TState state) where TState : notnull => null;
        public bool IsEnabled(LogLevel logLevel) => true;
        public void Log<TState>(LogLevel logLevel, EventId eventId, TState state, Exception? exception, Func<TState, Exception?, string> formatter) =>
            owner.Lines.Add((logLevel, formatter(state, exception)));
    }
}
