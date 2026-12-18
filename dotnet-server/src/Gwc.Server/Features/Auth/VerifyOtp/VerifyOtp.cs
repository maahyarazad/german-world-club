using System.Text.Json.Nodes;
using DispatchR;
using DispatchR.Abstractions.Send;
using FluentValidation;
using GermanWorldClub.Shared.Contracts;
using Gwc.Server.Generated;
using Gwc.Server.Generated.Model;
using Gwc.Server.Platform.Audit;
using Gwc.Server.Platform.Auth;
using Gwc.Server.Platform.Budgets;
using Gwc.Server.Platform.Cqrs;
using Gwc.Server.Platform.Errors;
using Gwc.Server.Platform.Http;
using Gwc.Server.Platform.Persistence;
using Gwc.Server.Platform.RateLimiting;
using Microsoft.EntityFrameworkCore;

namespace Gwc.Server.Features.Auth.VerifyOtp;

/// <summary>The body of <c>POST /auth/verify-otp</c>. The challenge id is the limiter's key: a guess budget belongs to one challenge, not to an address that can rotate.</summary>
public sealed record VerifyOtpBody(Guid ChallengeId, string Code, string DeviceId, string? DeviceLabel = null) : IRateLimitSubject
{
    string? IRateLimitSubject.ChallengeId => ChallengeId.ToString();
}

public sealed class VerifyOtpCommandValidator : AbstractValidator<VerifyOtpCommand>
{
    public VerifyOtpCommandValidator()
    {
        RuleFor(x => x.Code).NotNull().Matches(@"^\d{4}\z").WithMessage("must be four digits");
        RuleFor(x => x.DeviceId).NotNull().MinimumLength(1).MaximumLength(128);
        RuleFor(x => x.DeviceLabel).MinimumLength(1).MaximumLength(64).When(x => x.DeviceLabel is not null);
    }
}

public sealed record VerifyOtpCommand(Guid ChallengeId, string Code, string DeviceId, string? DeviceLabel, string? Ip, string? UserAgent, string? RequestId)
    : ICommand<VerifyOtpCommand, TokenPairResponse>;

/// <summary>
/// Redeem a texted code (<c>application/verify-otp.ts</c>). Accepts <c>login</c> and <c>device_approval</c> only: a reset or onboarding code is answered exactly like a wrong one. A wrong code COUNTS, so the refusal
/// keeps its changes (the attempt counter must survive the 401).
/// </summary>
public sealed class VerifyOtpHandler(GwcDbContext db, SessionService sessions, AccessTokenMinter minter, AuditWriter audit, RedisStore redis, TimeProvider time)
    : IRequestHandler<VerifyOtpCommand, ValueTask<Result<TokenPairResponse>>>
{
    private static readonly string[] Purposes = ["login", "device_approval"];

    public async ValueTask<Result<TokenPairResponse>> Handle(VerifyOtpCommand request, CancellationToken cancellationToken)
    {
        var result = await Otp.VerifyAsync(db, request.ChallengeId, request.Code, request.DeviceId, Purposes, time, cancellationToken);

        if (result.Outcome == OtpOutcome.Expired) return Result<TokenPairResponse>.Fail(Problems.OtpExpired, "This code has expired. Request a new one.").KeepingChanges();
        if (result.Outcome == OtpOutcome.AttemptsExceeded)
        {
            await audit.AuditAsync(new AuditEvent { Action = "sign_in_refused", Outcome = AuditOutcome.Denied, RequestId = request.RequestId, Detail = new Dictionary<string, JsonNode?> { ["reason"] = "otp-attempts" } }, cancellationToken);
            return Result<TokenPairResponse>.Fail(Problems.OtpAttemptsExceeded, "Too many attempts. Request a new code.").KeepingChanges();
        }
        if (result.Outcome != OtpOutcome.Verified) return Result<TokenPairResponse>.Fail(Problems.InvalidOtp, "That code is not valid.").KeepingChanges();

        var accountId = result.AccountId!.Value;
        var kind = result.AccountKind!;
        var session = await sessions.StartAsync(db, accountId, kind, result.DeviceId, request.UserAgent, request.Ip, "mobile", null, DeviceLabel.ForPhone(request.DeviceLabel), cancellationToken);
        foreach (var sid in session.SupersededSessionIds) await redis.DenyAsync(sid.ToString(), cancellationToken);

        // The code proved this phone holds the member's number, so it is known from now on (unless an application is still open: those phones are approved by staff).
        if (kind == "member" && session.MemberDeviceId is { } deviceRow)
            await db.Database.ExecuteSqlAsync($"""
                UPDATE member_devices SET known_at = coalesce(known_at, now())
                 WHERE id = {deviceRow}
                   AND NOT EXISTS (SELECT 1 FROM membership_applications a WHERE a.member_id = member_devices.member_id AND a.state <> 'approved')
                """, cancellationToken);

        var (token, _, expiresIn) = minter.Mint(accountId, session.SessionId, kind);
        // Node reads display_name from members whatever the kind; a non-member id finds no row and the name is null.
        var displayName = await db.Database.SqlQuery<string?>($"SELECT display_name AS \"Value\" FROM members WHERE id = {accountId}").FirstOrDefaultAsync(cancellationToken);
        await audit.AuditAsync(new AuditEvent
        {
            Action = "sign_in", RequestId = request.RequestId, ActorId = accountId, ActorKind = Enum.Parse<AccountKind>(kind, ignoreCase: true),
            Detail = new Dictionary<string, JsonNode?> { ["sessionId"] = session.SessionId.ToString() },
        }, cancellationToken);
        return new TokenPairResponse(token, session.RefreshToken, expiresIn, new PrincipalResponse(accountId, kind, displayName));
    }
}

public static class VerifyOtpEndpoint
{
    public static RouteHandlerBuilder MapVerifyOtp(this RouteGroupBuilder group) =>
        group.MapPost("/verify-otp", Handle)
            .Declare(Posture.Public(), RouteClasses.Auth, Buckets.OtpVerify)
            .Produces<TokenPairResponse>(StatusCodes.Status200OK);

    private static async ValueTask<IResult> Handle(VerifyOtpBody body, HttpContext http, IMediator mediator, CancellationToken cancellationToken)
    {
        var outcome = await mediator.Send(new VerifyOtpCommand(body.ChallengeId, body.Code, body.DeviceId, body.DeviceLabel, http.Connection.RemoteIpAddress?.ToString(),
            http.Request.Headers.UserAgent.ToString() is { Length: > 0 } ua ? ua : null, http.TraceIdentifier), cancellationToken);
        return outcome.IsFailure ? outcome.ToResult() : Results.Ok(outcome.Value);
    }
}
