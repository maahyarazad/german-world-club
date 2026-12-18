using System.Text.Json.Serialization;
using DispatchR;
using DispatchR.Abstractions.Send;
using FluentValidation;
using Gwc.Server.Generated;
using Gwc.Server.Platform.Auth;
using Gwc.Server.Platform.Budgets;
using Gwc.Server.Platform.Cqrs;
using Gwc.Server.Platform.Errors;
using Gwc.Server.Platform.Http;
using Gwc.Server.Platform.Integrations;
using Gwc.Server.Platform.Persistence;
using Gwc.Server.Platform.RateLimiting;
using Gwc.Server.Platform.Validation;
using Microsoft.EntityFrameworkCore;

namespace Gwc.Server.Features.Auth.PasswordReset.RequestCode;

/// <summary>
/// One identifier, an email OR a mobile number, never both and never neither, and no other key: a body with both, or a stray key, is refused rather than quietly preferring one (Zod's union of two STRICT objects).
/// </summary>
[JsonUnmappedMemberHandling(JsonUnmappedMemberHandling.Disallow)]
public sealed record RequestCodeBody(string DeviceId, string? Email = null, string? Mobile = null) : IRateLimitSubject
{
    /// <summary>The number the per-number limit counts against: the member's own when the identifier finds one, else the identifier itself, so the limit is the same for a real account and a made-up one.</summary>
    async ValueTask<string?> IRateLimitSubject.ResolvePhoneKeyAsync(IServiceProvider services, CancellationToken cancellationToken) =>
        (await ResetContexts.ResolveAsync(services.GetRequiredService<GwcDbContext>(), Email, Mobile, cancellationToken)).PhoneKey;
}

public sealed record RequestCodeCommand(string? Email, string? Mobile, string DeviceId) : ICommand<RequestCodeCommand, ResetCodeAnswer>;

/// <summary>The challenge to hand back, and the text to send AFTER the reply (null when no code was issued).</summary>
public sealed record ResetCodeAnswer(Guid ChallengeId, ResetSms? Sms);

public sealed record ResetSms(string Mobile, string Code, Guid AccountId);

/// <summary><c>passwordResetCodeAcceptedSchema</c>: the SAME shape for every identifier, including one that matches nobody, so it cannot say who has an account.</summary>
public sealed record RequestCodeResponse(bool Requested, Guid ChallengeId, int CooldownSeconds);

public sealed class RequestCodeValidator : AbstractValidator<RequestCodeCommand>
{
    public RequestCodeValidator()
    {
        RuleFor(x => x.DeviceId).NotNull().MinimumLength(1).MaximumLength(128);
        // The body as a whole, so the failure has no field path: neither of Zod's two branches matched.
        RuleFor(x => x).Custom(static (x, context) => { if ((x.Email is null) == (x.Mobile is null)) context.AddFailure("", "exactly one of email or mobile"); });
        RuleFor(x => x.Email!).MaximumLength(320).Must(Emails.IsValid).WithMessage("Invalid email").When(static x => x.Email is not null);
        // The number is checked the way registration checks it (feature 031): the shape first, then that it exists. Failing it is 422 invalid-mobile.
        RuleFor(x => x.Mobile!).Must(MobileNumber.IsValidMobileE164).WithMessage("must be a valid mobile number in international format").When(static x => x.Mobile is not null);
    }
}

public sealed record ResetContext(Guid? MemberId, bool Eligible, string PhoneKey);

public static class ResetContexts
{
    private sealed record Row(Guid Id, string? Mobile, DateTime? MobileVerifiedAt, string Status);

    internal static bool IsEligible(string? mobile, DateTime? mobileVerifiedAt, string status) => mobile is not null && mobileVerifiedAt is not null && status is "active" or "inactive";

    /// <summary><c>resolveResetContext</c>: who the identifier is, whether they can be texted, and the key a limit counts against.</summary>
    public static async Task<ResetContext> ResolveAsync(GwcDbContext db, string? email, string? mobile, CancellationToken cancellationToken)
    {
        var byEmail = email is not null;
        var value = byEmail ? email!.Trim().ToLowerInvariant() : mobile ?? "";
        var member = byEmail
            ? await db.Database.SqlQuery<Row>($"""SELECT id AS "Id", mobile AS "Mobile", mobile_verified_at AS "MobileVerifiedAt", status::text AS "Status" FROM members WHERE email = {value}::citext""").FirstOrDefaultAsync(cancellationToken)
            : await db.Database.SqlQuery<Row>($"""SELECT id AS "Id", mobile AS "Mobile", mobile_verified_at AS "MobileVerifiedAt", status::text AS "Status" FROM members WHERE mobile = {value}""").FirstOrDefaultAsync(cancellationToken);
        return new(member?.Id, member is not null && IsEligible(member.Mobile, member.MobileVerifiedAt, member.Status), member?.Mobile ?? value);
    }
}

/// <summary>
/// Ask for a reset code (<c>request-password-reset-code.ts</c>). One live code per member, serialised by a row lock: the member is locked, any unspent reset challenge retired, then a new one issued, so two simultaneous asks leave one.
/// The member is re-read under the lock because they may have been locked since the context was resolved.
/// </summary>
public sealed class RequestCodeHandler(GwcDbContext db, TimeProvider time) : IRequestHandler<RequestCodeCommand, ValueTask<Result<ResetCodeAnswer>>>
{
    private sealed record Locked(string? Mobile, DateTime? MobileVerifiedAt, string Status);

    public async ValueTask<Result<ResetCodeAnswer>> Handle(RequestCodeCommand request, CancellationToken cancellationToken)
    {
        var context = await ResetContexts.ResolveAsync(db, request.Email, request.Mobile, cancellationToken);
        if (!context.Eligible || context.MemberId is not { } memberId) return new ResetCodeAnswer(Guid.NewGuid(), null);

        var member = await db.Database.SqlQuery<Locked>($"""SELECT mobile AS "Mobile", mobile_verified_at AS "MobileVerifiedAt", status::text AS "Status" FROM members WHERE id = {memberId} FOR UPDATE""").FirstOrDefaultAsync(cancellationToken);
        if (member is null || !ResetContexts.IsEligible(member.Mobile, member.MobileVerifiedAt, member.Status)) return new ResetCodeAnswer(Guid.NewGuid(), null);

        await db.Database.ExecuteSqlAsync($"""
            UPDATE otp_challenges SET consumed_at = now()
             WHERE account_id = {memberId} AND account_kind = 'member'::account_kind AND purpose = 'password_reset' AND consumed_at IS NULL
            """, cancellationToken);
        var challenge = await Otp.IssueAsync(db, memberId, "member", request.DeviceId, "password_reset", AuthConstants.PasswordResetCodeLength, time, cancellationToken);
        return new ResetCodeAnswer(challenge.ChallengeId, new ResetSms(member.Mobile!, challenge.Code, memberId));
    }
}

public static class RequestCodeEndpoint
{
    /// <summary>
    /// Texts a code, so the SMS route class. The per-address bucket guards the edge; the per-number one (3 an hour) is spent once the number is resolved, whether or not anybody has it. The text goes out AFTER the reply and is
    /// never awaited: a send takes hundreds of milliseconds and only happens for a real member, so awaiting it would make the response time the oracle the body avoided.
    /// </summary>
    public static RouteHandlerBuilder MapRequestCode(this RouteGroupBuilder group) =>
        group.MapPost("/password-reset/code", Handle)
            .Declare(Posture.Public(), RouteClasses.OtpSend, Buckets.PasswordResetIp, Buckets.PasswordResetSms)
            .Produces<RequestCodeResponse>(StatusCodes.Status202Accepted);

    private static async ValueTask<IResult> Handle(RequestCodeBody body, IMediator mediator, SmsGateway sms, ILogger<SmsGateway> logger, CancellationToken cancellationToken)
    {
        var outcome = await mediator.Send(new RequestCodeCommand(body.Email, body.Mobile, body.DeviceId), cancellationToken);
        if (outcome.IsFailure) return outcome.ToResult();

        if (outcome.Value!.Sms is { } job) SendInBackground(sms, logger, job);
        return Results.Json(new RequestCodeResponse(true, outcome.Value.ChallengeId, AuthConstants.OtpResendCooldownSeconds), statusCode: StatusCodes.Status202Accepted);
    }

    /// <summary>
    /// Not awaited, and not tied to the request: the reply has been decided, so a client that disconnects must not cancel the text. A refusal or a provider failure is logged without the number, the code or the error text, and shown to
    /// nobody. Only <see cref="SmsGateway"/> and the logger are captured: both are singletons, which outlive the request.
    /// </summary>
    private static void SendInBackground(SmsGateway sms, ILogger<SmsGateway> logger, ResetSms job) =>
        _ = Task.Run(async () =>
        {
            try
            {
                var outcome = await sms.SendOtpAsync(job.Mobile, job.Code, "auth.password-reset", job.AccountId, CancellationToken.None);
                if (outcome != SmsOutcome.Sent) logger.LogWarning("PASSWORD_RESET_SMS_NOT_SENT {Route} {AccountId} {ErrorName}", "auth.password-reset", job.AccountId, outcome);
            }
            catch (Exception ex)
            {
                logger.LogWarning("PASSWORD_RESET_SMS_NOT_SENT {Route} {AccountId} {ErrorName}", "auth.password-reset", job.AccountId, ex.GetType().Name);
            }
        }, CancellationToken.None);
}
