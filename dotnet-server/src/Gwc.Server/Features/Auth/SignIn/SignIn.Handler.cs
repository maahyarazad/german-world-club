using System.Text.Json.Nodes;
using DispatchR.Abstractions.Send;
using Gwc.Server.Generated;
using Gwc.Server.Generated.Model;
using Gwc.Server.Platform.Audit;
using Gwc.Server.Platform.Auth;
using Gwc.Server.Platform.Cqrs;
using Gwc.Server.Platform.Errors;
using GermanWorldClub.Shared.Contracts;
using Gwc.Server.Platform.Integrations;
using Gwc.Server.Platform.Persistence;
using Microsoft.EntityFrameworkCore;

namespace Gwc.Server.Features.Auth.SignIn;

/// <summary>
/// The sign-in rule (<c>application/sign-in.ts</c>). Two rules run through it. <b>Non-enumeration</b>: an unknown address and a wrong password are indistinguishable in body, status and timing (the dummy
/// verification runs for a missing account). <b>A status gate issues no token</b>: locked, inactive and ended each answer their own remedy.
/// </summary>
public sealed class SignInHandler(
    GwcDbContext db, IPasswordHasher hasher, SessionService sessions, AccessTokenMinter minter, SmsGateway sms, AuditWriter audit, RedisStore redis, TimeProvider time)
    : IRequestHandler<SignInCommand, ValueTask<Result<SignInOutcome>>>
{
    private static Result<SignInOutcome> Invalid() => Result<SignInOutcome>.Fail(Problems.InvalidCredentials, "Those credentials are not valid.");
    private static AccountKind KindOf(string kind) => kind switch { "member" => AccountKind.Member, "admin" => AccountKind.Admin, "merchant" => AccountKind.Merchant, _ => AccountKind.Partner };

    private Task Refused(string? requestId, FoundAccount? account, string reason, CancellationToken ct) => audit.AuditAsync(new AuditEvent
    {
        Action = "sign_in_refused", Outcome = AuditOutcome.Denied, RequestId = requestId,
        ActorId = account?.Id, ActorKind = account is null ? null : KindOf(account.Kind),
        Detail = new Dictionary<string, JsonNode?> { ["reason"] = reason },
    }, ct);

    private sealed record ApplicationRow(string State, string? DeviceId);

    public async ValueTask<Result<SignInOutcome>> Handle(SignInCommand request, CancellationToken cancellationToken)
    {
        var account = await AccountLookup.FindAsync(db, request.Email, cancellationToken);

        // The dummy verification runs for a missing account, so an unknown address costs the same time as a wrong password.
        if (account is null)
        {
            await hasher.VerifyAgainstDummyAsync(request.Password, cancellationToken);
            await Refused(request.RequestId, null, "no-account", cancellationToken);
            return Invalid();
        }

        // A legacy MD5 value is treated as already public and is never verified; the account resets instead.
        if (Credentials.StateOf(account.PasswordHash, account.ResetRequired) == CredentialState.ResetRequired)
        {
            await hasher.VerifyAgainstDummyAsync(request.Password, cancellationToken);
            await Refused(request.RequestId, account, "password_reset_required", cancellationToken);
            return new SignInOutcome("password_reset_required");
        }

        if (!await hasher.VerifyAsync(account.PasswordHash!, request.Password, cancellationToken))
        {
            await Refused(request.RequestId, account, "bad-password", cancellationToken);
            return Invalid();
        }

        // ---- Status gates. None of these issues a token. ----
        if (account.Kind == "member")
        {
            if (account.Status == "locked") return Result<SignInOutcome>.Fail(Problems.AccountLocked, "This account is locked. Please contact support.");
            if (account.Status == "inactive") return Result<SignInOutcome>.Fail(Problems.AccountInactive, "This account is inactive. Reset your password to reactivate it.");
            if (account.Status == "ended") return Result<SignInOutcome>.Fail(Problems.MembershipEnded, "This membership has ended.");

            // Applicants (feature 009): a session on exactly one condition, the face they applied from with the mobile number already proven, so they can resume after losing a session.
            var application = await db.Database.SqlQuery<ApplicationRow>($"""SELECT state::text AS "State", device_id AS "DeviceId" FROM membership_applications WHERE member_id = {account.Id}""").FirstOrDefaultAsync(cancellationToken);
            var resumingOnWeb = false;
            var deviceId = request.DeviceId;
            if (application is not null && application.State != "approved")
            {
                var proven = account.MobileVerifiedAt is not null;
                var onItsDevice = proven && !string.IsNullOrEmpty(deviceId) && deviceId == application.DeviceId;
                resumingOnWeb = proven && string.IsNullOrEmpty(deviceId) && application.DeviceId is null;
                if (onItsDevice) return await IssueCodeAsync(account, deviceId!, "auth.sign-in.resume-application", cancellationToken);
                if (!resumingOnWeb)
                {
                    if (application.State == "denied") return Result<SignInOutcome>.Fail(Problems.ApplicationDenied, "This membership application was not approved.");
                    return new SignInOutcome(account.EmailConfirmedAt is null ? "profile_incomplete" : "approval_pending");
                }
            }

            if (!resumingOnWeb && account.EmailConfirmedAt is null) return new SignInOutcome("profile_incomplete");

            if (!string.IsNullOrEmpty(deviceId))
            {
                // Feature 026: a phone is KNOWN (it passed an SMS code before, or its application was approved) and signs in with the password alone, or it is new and proves the number first.
                var known = await db.Database.SqlQuery<int>($"""
                    SELECT 1 AS "Value" FROM member_devices WHERE member_id = {account.Id} AND kind = 'mobile' AND device_key = {deviceId} AND known_at IS NOT NULL
                    """).AnyAsync(cancellationToken);
                if (!known && account.MobileVerifiedAt is not null) return await IssueCodeAsync(account, deviceId, "auth.sign-in", cancellationToken);
            }
        }
        else if (account.Kind is "merchant" or "partner")
        {
            if (account.Status == "locked") return Result<SignInOutcome>.Fail(Problems.AccountLocked, "This account is locked. Please contact support.");
            if (account.Status != "active") return Result<SignInOutcome>.Fail(Problems.AccountInactive, "This account is not active.");
            // An organisation that is suspended or ended cannot be worked on, whatever the state of the person's own account.
            if (account.OrganisationStatus is not ("active" or "pending")) return Result<SignInOutcome>.Fail(Problems.AccountInactive, "This organisation is not active.");
        }
        else if (account.IsActive != true)
        {
            return Result<SignInOutcome>.Fail(Problems.AccountInactive, "This staff account is not active.");
        }

        var session = await sessions.StartAsync(db, account.Id, account.Kind, request.DeviceId, request.UserAgent, request.Ip, request.Face, request.BrowserKey,
            string.IsNullOrEmpty(request.DeviceId) ? DeviceLabel.ForWeb(request.UserAgent) : DeviceLabel.ForPhone(request.DeviceLabel), cancellationToken);
        foreach (var sid in session.SupersededSessionIds) await redis.DenyAsync(sid.ToString(), cancellationToken);

        var (token, _, expiresIn) = minter.Mint(account.Id, session.SessionId, account.Kind);
        await audit.AuditAsync(new AuditEvent
        {
            Action = "sign_in", RequestId = request.RequestId, ActorId = account.Id, ActorKind = KindOf(account.Kind),
            Detail = new Dictionary<string, JsonNode?> { ["sessionId"] = session.SessionId.ToString() },
        }, cancellationToken);

        return new SignInOutcome("authenticated", token, expiresIn, session.RefreshToken, new SignedInPrincipal(account.Id, account.Kind, account.DisplayName));
    }

    /// <summary>A new phone takes a second factor: no token yet, the challenge is issued. A refused destination keeps the challenge, as Node's (it committed before the send).</summary>
    private async ValueTask<Result<SignInOutcome>> IssueCodeAsync(FoundAccount account, string deviceId, string route, CancellationToken cancellationToken)
    {
        var challenge = await Otp.IssueAsync(db, account.Id, "member", deviceId, "login", 4, time, cancellationToken);
        var sent = await sms.SendOtpAsync(account.Mobile ?? "", challenge.Code, route, account.Id, cancellationToken);
        if (SmsRefusals.For(sent) is { } refusal) return Result<SignInOutcome>.Fail(refusal.Problem, refusal.Detail).KeepingChanges();
        return new SignInOutcome("otp_required", ExpiresIn: AuthConstants.OtpTtlSeconds, ChallengeId: challenge.ChallengeId, SentTo: Otp.MaskPhone(account.Mobile));
    }
}
