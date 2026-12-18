using DispatchR;
using DispatchR.Abstractions.Send;
using FluentValidation;
using GermanWorldClub.Shared.Contracts;
using Gwc.Server.Features.Auth._Shared;
using Gwc.Server.Generated;
using Gwc.Server.Platform.Audit;
using Gwc.Server.Platform.Auth;
using Gwc.Server.Platform.Budgets;
using Gwc.Server.Platform.Cqrs;
using Gwc.Server.Platform.Errors;
using Gwc.Server.Platform.Http;
using Gwc.Server.Platform.Persistence;
using Gwc.Server.Platform.RateLimiting;
using Microsoft.EntityFrameworkCore;

namespace Gwc.Server.Features.Auth.PasswordReset.ConfirmLink;

public sealed record ConfirmLinkBody(string Token, string Password);

public sealed record ConfirmLinkCommand(string Token, string Password, string? RequestId) : ICommand<ConfirmLinkCommand, ResetDone>;

public sealed record ResetDone;

/// <summary><c>{ reset: true }</c>, the answer to both confirm routes.</summary>
public sealed record ResetResponse(bool Reset);

public sealed class ConfirmLinkValidator : AbstractValidator<ConfirmLinkCommand>
{
    public ConfirmLinkValidator()
    {
        RuleFor(x => x.Token).NotNull().MinimumLength(16).MaximumLength(512);
        RuleFor(x => x.Password).NotNull().MinimumLength(8).MaximumLength(256);
    }
}

/// <summary>
/// Spend a reset link (<c>confirm-password-reset.ts</c>). The token row is locked, so two presentations of one link cannot both win, and it is consumed in the same transaction that changes the password. The password is hashed BEFORE any
/// of that: an Argon2 hash held open inside a row lock would serialise every reset behind it.
/// </summary>
public sealed class ConfirmLinkHandler(GwcDbContext db, IPasswordHasher hasher, SessionService sessions, RedisStore redis, AuditWriter audit)
    : IRequestHandler<ConfirmLinkCommand, ValueTask<Result<ResetDone>>>
{
    private sealed record TokenRow(Guid Id, Guid AccountId, string AccountKind, bool Spent);

    public async ValueTask<Result<ResetDone>> Handle(ConfirmLinkCommand request, CancellationToken cancellationToken)
    {
        var presented = SessionService.HashRefresh(request.Token);
        var newHash = await hasher.HashAsync(request.Password, cancellationToken);

        var record = await db.Database.SqlQuery<TokenRow>($"""
            SELECT id AS "Id", account_id AS "AccountId", account_kind::text AS "AccountKind", (consumed_at IS NOT NULL OR expires_at <= now()) AS "Spent"
              FROM password_reset_tokens WHERE token_hash = {presented} FOR UPDATE
            """).FirstOrDefaultAsync(cancellationToken);
        if (record is null || record.Spent) return Result<ResetDone>.Fail(Problems.InvalidResetToken, "That reset link is not valid or has expired.");

        await db.Database.ExecuteSqlAsync($"UPDATE password_reset_tokens SET consumed_at = now() WHERE id = {record.Id}", cancellationToken);
        await FinishPasswordReset.ApplyNewPasswordAsync(db, record.AccountId, record.AccountKind, newHash, null, cancellationToken);
        await FinishPasswordReset.EndAllSessionsAsync(db, sessions, redis, audit, record.AccountId, record.AccountKind, request.RequestId, viaSms: false, cancellationToken);
        return new ResetDone();
    }
}

public static class ConfirmLinkEndpoint
{
    public static RouteHandlerBuilder MapConfirmLink(this RouteGroupBuilder group) =>
        group.MapPost("/password-reset/confirm", Handle)
            .Declare(Posture.Public(), RouteClasses.Auth, Buckets.PasswordReset)
            .Produces<ResetResponse>(StatusCodes.Status200OK);

    private static async ValueTask<IResult> Handle(ConfirmLinkBody body, HttpContext http, IMediator mediator, CancellationToken cancellationToken)
    {
        var outcome = await mediator.Send(new ConfirmLinkCommand(body.Token, body.Password, http.TraceIdentifier), cancellationToken);
        return outcome.IsFailure ? outcome.ToResult() : Results.Ok(new ResetResponse(true));
    }
}
