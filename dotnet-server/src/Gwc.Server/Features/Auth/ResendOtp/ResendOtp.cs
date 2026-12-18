using DispatchR;
using DispatchR.Abstractions.Send;
using GermanWorldClub.Api.Http;
using GermanWorldClub.Shared.Contracts;
using Gwc.Server.Generated;
using Gwc.Server.Platform.Auth;
using Gwc.Server.Platform.Budgets;
using Gwc.Server.Platform.Cqrs;
using Gwc.Server.Platform.Errors;
using Gwc.Server.Platform.Http;
using Gwc.Server.Platform.Integrations;
using Gwc.Server.Platform.Persistence;
using Gwc.Server.Platform.RateLimiting;
using Microsoft.EntityFrameworkCore;

namespace Gwc.Server.Features.Auth.ResendOtp;

public sealed record ResendOtpBody(Guid ChallengeId) : IRateLimitSubject
{
    string? IRateLimitSubject.ChallengeId => ChallengeId.ToString();

    /// <summary>
    /// <c>loadOtpResendContext</c>, run before the limiter (the key is the member's number, which is not in the body): the number the code goes to, or, for a member with none, the account id.
    /// An unknown challenge and a password-reset one (research R17) both give <c>null</c>, which the limiter reads as "the address" and the handler as "nothing to send".
    /// </summary>
    async ValueTask<string?> IRateLimitSubject.ResolvePhoneKeyAsync(IServiceProvider services, CancellationToken cancellationToken) =>
        (await ResendLookup.PhoneKeyAsync(services.GetRequiredService<GwcDbContext>(), ChallengeId, cancellationToken))?.PhoneKey;
}

public static class ResendLookup
{
    /// <summary>The challenge and the number its code would go to; null for an unknown challenge or one this route must not touch.</summary>
    public static async Task<(Otp.ChallengeInfo Challenge, string PhoneKey)?> PhoneKeyAsync(GwcDbContext db, Guid challengeId, CancellationToken cancellationToken)
    {
        var challenge = await Otp.LoadAsync(db, challengeId, cancellationToken);
        if (challenge is null || challenge.Purpose == "password_reset") return null;
        var mobile = await db.Database.SqlQuery<string?>($"SELECT mobile AS \"Value\" FROM members WHERE id = {challenge.AccountId}").FirstOrDefaultAsync(cancellationToken);
        return (challenge, mobile ?? challenge.AccountId.ToString());
    }
}

public sealed record ResendOtpResponse(bool Resent, int CooldownSeconds, Guid ChallengeId);

public sealed record ResendOtpCommand(Guid ChallengeId) : ICommand<ResendOtpCommand, ResendOtpResponse>;

public sealed class ResendOtpHandler(GwcDbContext db, SmsGateway sms, TimeProvider time) : IRequestHandler<ResendOtpCommand, ValueTask<Result<ResendOtpResponse>>>
{
    public async ValueTask<Result<ResendOtpResponse>> Handle(ResendOtpCommand request, CancellationToken cancellationToken)
    {
        var found = await ResendLookup.PhoneKeyAsync(db, request.ChallengeId, cancellationToken);
        var (challenge, phoneKey) = found is { } f ? (f.Challenge, f.PhoneKey) : (null, null);
        // Unknown, reset and already-spent all answer as a success with a made-up id of the same shape, so the answer never says whether the challenge existed.
        if (challenge is null || challenge.ConsumedAt is not null)
            return new ResendOtpResponse(true, AuthConstants.OtpResendCooldownSeconds, Guid.NewGuid());

        var sinceIssueMs = (time.GetUtcNow() - new DateTimeOffset(DateTime.SpecifyKind(challenge.CreatedAt, DateTimeKind.Utc))).TotalMilliseconds;
        if (sinceIssueMs < AuthConstants.OtpResendCooldownSeconds * 1000)
        {
            var retryAfter = (int)Math.Ceiling((AuthConstants.OtpResendCooldownSeconds * 1000 - sinceIssueMs) / 1000);
            return Result<ResendOtpResponse>.Fail(Problems.RateLimited, $"Wait {retryAfter}s before requesting another code.", new ProblemOptions(RetryAfterSeconds: retryAfter));
        }

        var fresh = await Otp.IssueAsync(db, challenge.AccountId, challenge.AccountKind, challenge.DeviceId, challenge.Purpose, Otp.DigitsForPurpose(challenge.Purpose), time, cancellationToken);
        var sent = await sms.SendOtpAsync(phoneKey!, fresh.Code, "auth.otp.resend", challenge.AccountId, cancellationToken);
        if (SmsRefusals.For(sent) is { } refusal) return Result<ResendOtpResponse>.Fail(refusal.Problem, refusal.Detail).KeepingChanges();
        return new ResendOtpResponse(true, AuthConstants.OtpResendCooldownSeconds, fresh.ChallengeId);
    }
}

public static class ResendOtpEndpoint
{
    /// <summary>Texts a code, so the SMS route class. The per-number limit is what stops it being a money tap: an address-keyed one is trivially bypassed.</summary>
    public static RouteHandlerBuilder MapResendOtp(this RouteGroupBuilder group) =>
        group.MapPost("/otp/resend", Handle)
            .Declare(Posture.Public(), RouteClasses.OtpSend, Buckets.OtpVerify, Buckets.OtpSend)
            .Produces<ResendOtpResponse>(StatusCodes.Status202Accepted);

    private static async ValueTask<IResult> Handle(ResendOtpBody body, HttpContext http, IMediator mediator, CancellationToken cancellationToken)
    {
        var outcome = await mediator.Send(new ResendOtpCommand(body.ChallengeId), cancellationToken);
        return outcome.IsFailure ? outcome.ToResult() : Results.Json(outcome.Value, statusCode: StatusCodes.Status202Accepted);
    }
}
