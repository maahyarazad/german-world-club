using System.Text.Json;
using GermanWorldClub.Api.Http;
using Gwc.Server.Generated;
using Gwc.Server.Generated.Model;
using Gwc.Server.Platform.Audit;
using Gwc.Server.Platform.Auth;
using Gwc.Server.Platform.Errors;
using Gwc.Server.Platform.Http;
using Gwc.Server.Platform.Persistence;
using Gwc.Server.Platform.Resilience;
using GermanWorldClub.Shared.Contracts;
using Microsoft.EntityFrameworkCore;

namespace Gwc.Server.Platform.Authz;

/// <summary>A refusal the gates decided, with the English <c>detail</c> clients have always seen (they branch on the type, never on the words).</summary>
public sealed record AuthRefusal(Problem Problem, string Detail);

/// <summary>
/// Authentication and the account-state gates (<c>plugins/10-auth.ts</c>, FR-003, FR-010 to FR-012). It turns a verified token into a <see cref="Principal"/> and then decides whether that
/// principal may proceed AT ALL: status, email confirmation, approval, profiling, city, session revocation. Every one reads live state and none is a token claim, because a member can be
/// locked between sign-in and the next request, and the next request is when it must take effect. It runs before the module check: a locked account never reaches a permission.
/// </summary>
public sealed class AuthenticationMiddleware(RequestDelegate next)
{
    public async Task InvokeAsync(HttpContext http, AuthenticationService auth)
    {
        var posture = http.GetEndpoint()?.Metadata.GetMetadata<PostureMetadata>();
        if (posture is null || posture.Audience == Audience.Public) { await next(http); return; }

        var refusal = await auth.AuthenticateAsync(http, posture, audit: true, http.RequestAborted);
        if (refusal is not null) { await refusal.Problem.ToResult(refusal.Detail).ExecuteAsync(http); return; }
        await next(http);
    }
}

public class AuthenticationService(AccessTokenVerifier verifier, SessionService sessions, RedisStore redis, IDbContextFactory<GwcDbContext> contexts, AuditWriter audit, ILogger<AuthenticationService> logger)
{
    private static string TokenAudience(Audience a) => a switch { Audience.Member => "member", Audience.Staff => "admin", Audience.Merchant => "merchant", Audience.Partner => "partner", _ => throw new InvalidOperationException() };

    private static readonly Dictionary<string, AuthRefusal> StatusRefusals = new()
    {
        ["locked"] = new(Problems.AccountLocked, "This account is locked. Please contact support."),
        ["inactive"] = new(Problems.AccountInactive, "This account is inactive. Reset your password to reactivate it."),
        ["ended"] = new(Problems.MembershipEnded, "This membership has ended."),
    };

    private sealed record MemberRow(Guid Id, DateTime? EmailConfirmedAt, string Status, string? DisplayName, string? Permissions, string? ApplicationState, DateTime? ProfilingCompletedAt, string? CityId);
    private sealed record OrgRow(Guid Id, string Status, string Role, string? DisplayName, Guid OrganisationId, string Kind, string OrganisationStatus);

    /// <summary>The token: <c>Authorization: Bearer</c> when the header is present (the app), otherwise the <c>gwc_at</c> cookie, the same precedence as <c>@fastify/jwt</c>. A header that is not a Bearer is a failure, never a fallback to the cookie.</summary>
    internal static string? TokenOf(HttpRequest request, out bool malformed)
    {
        malformed = false;
        if (request.Headers.TryGetValue("Authorization", out var header) && header.Count > 0)
        {
            var value = header.ToString();
            if (!value.StartsWith("Bearer ", StringComparison.OrdinalIgnoreCase) || value.Length <= 7) { malformed = true; return null; }
            return value[7..].Trim();
        }
        return request.Cookies.TryGetValue(Cookies.Access, out var cookie) ? cookie : null;
    }

    /// <summary>The session behind a token, or null when it has ended. The denylist closes the window between a revocation and the token's own expiry; the row is the record. Shared with the viewer peek so "signed in" means one thing.</summary>
    public async Task<LiveSession?> LiveSessionAsync(Guid sid, CancellationToken cancellationToken)
    {
        if (await redis.IsDeniedAsync(sid.ToString(), cancellationToken)) return null;
        await using var db = contexts.CreateDbContext();
        var s = await sessions.LoadAsync(db, sid, cancellationToken);
        return s is { RevokedAt: null } ? s : null;
    }

    /// <summary>Returns the refusal, or null with <see cref="IPrincipalFeature"/> and <see cref="IRequestPermissionsFeature"/> set on the request.</summary>
    public virtual async Task<AuthRefusal?> AuthenticateAsync(HttpContext http, PostureMetadata posture, bool audit, CancellationToken cancellationToken)
    {
        var expected = TokenAudience(posture.Audience);
        var token = TokenOf(http.Request, out var malformed);
        var (verdict, claims) = malformed ? (TokenVerdict.Unauthenticated, null) : verifier.Verify(token, expected);

        // A member token on a staff route fails HERE, before any handler. A 403 and not a 401: the credential is valid, it is just not for this interface, and a 401 would invite a re-authentication that cannot help.
        if (verdict == TokenVerdict.WrongAudience)
        {
            if (audit) await DenyAsync(http, null, $"audience:{expected}", "audience-mismatch");
            return new(Problems.InsufficientPermission, "This credential is not valid for this interface.");
        }
        if (verdict != TokenVerdict.Ok || claims is null || !Guid.TryParse(claims.SessionId, out var sid) || !Guid.TryParse(claims.Subject, out var accountId))
            return new(Problems.Unauthenticated, "A valid access token is required.");

        var session = await LiveSessionAsync(sid, cancellationToken);
        if (session is null) return new(Problems.SessionRevoked, "This session has been ended.");

        var kind = claims.Audience switch { "member" => PrincipalKind.Member, "admin" => PrincipalKind.Admin, "merchant" => PrincipalKind.Merchant, _ => PrincipalKind.Partner };
        var principal = new Principal(accountId, kind, sid);
        AuthRefusal? refusal = null;
        RequestPermissions? permissions = null;

        if (kind == PrincipalKind.Member) (refusal, principal, permissions) = await MemberGatesAsync(http, posture, principal, audit, cancellationToken);
        else if (kind is PrincipalKind.Merchant or PrincipalKind.Partner) (refusal, principal, permissions) = await OrganisationGatesAsync(principal, cancellationToken);

        // The principal is on the request even for a refusal after authentication, because the error handler and the audit log name who was refused.
        http.Features.Set<IPrincipalFeature>(new PrincipalFeature(principal));
        if (permissions is not null) http.Features.Set<IRequestPermissionsFeature>(permissions);
        return refusal;
    }

    private async Task<(AuthRefusal?, Principal, RequestPermissions?)> OrganisationGatesAsync(Principal principal, CancellationToken cancellationToken)
    {
        await using var db = contexts.CreateDbContext();
        var rows = await db.Database.SqlQuery<OrgRow>($"""
            SELECT ou.id AS "Id", ou.status::text AS "Status", ou.role::text AS "Role", ou.display_name AS "DisplayName",
                   o.id AS "OrganisationId", o.kind::text AS "Kind", o.status::text AS "OrganisationStatus"
              FROM organisation_users ou JOIN organisations o ON o.id = ou.organisation_id WHERE ou.id = {principal.Id}
            """).ToListAsync(cancellationToken);
        if (rows.Count == 0) return (new(Problems.SessionRevoked, "This account no longer exists."), principal, null);
        var row = rows[0];

        if (StatusRefusals.TryGetValue(row.Status, out var status)) return (status, principal, null);
        // A suspended or ended organisation takes its people with it; `pending` is let through, matching sign-in, because an organisation being onboarded has people who must reach their portal (what pending may NOT do is publish).
        if (row.OrganisationStatus is not ("active" or "pending")) return (new(Problems.AccountInactive, "This organisation is not active. Please contact your GWC contact."), principal, null);
        // The token's audience and the organisation's kind are two independent facts, and a mismatch means one of them is wrong. Refusing beats guessing which.
        if (row.Kind != principal.KindName) return (new(Problems.InsufficientPermission, "This credential is not valid for this interface."), principal, null);

        return (null, principal with { OrganisationId = row.OrganisationId, Role = row.Role }, new RequestPermissions(null, null, row.DisplayName));
    }

    private async Task<(AuthRefusal?, Principal, RequestPermissions?)> MemberGatesAsync(HttpContext http, PostureMetadata posture, Principal principal, bool audit, CancellationToken cancellationToken)
    {
        await using var db = contexts.CreateDbContext();
        // LEFT JOIN: most members never applied (invited, legacy), and for them application_state is NULL, which gates nothing. city_id is read here, per request, and never from the token.
        var rows = await db.Database.SqlQuery<MemberRow>($"""
            SELECT m.id AS "Id", m.email_confirmed_at AS "EmailConfirmedAt", m.status::text AS "Status", m.display_name AS "DisplayName", m.permissions::text AS "Permissions",
                   a.state::text AS "ApplicationState", p.completed_at AS "ProfilingCompletedAt", c.city_id AS "CityId"
              FROM members m
              LEFT JOIN membership_applications a ON a.member_id = m.id
              LEFT JOIN member_profiling p ON p.member_id = m.id
              LEFT JOIN member_cities c ON c.member_id = m.id
             WHERE m.id = {principal.Id}
            """).ToListAsync(cancellationToken);
        if (rows.Count == 0) return (new(Problems.SessionRevoked, "This account no longer exists."), principal, null);
        var m = rows[0];

        if (StatusRefusals.TryGetValue(m.Status, out var status)) return (status, principal, null);
        var open = new RequestPermissions(null, new HashSet<string>(), m.DisplayName);

        // The onboarding routes are the one place an applicant who is not yet approved may be: they exist to FINISH the steps the gates below check. Status still applies above.
        if (posture.Onboarding) return (null, principal, open);
        // Before the email check, so a denied applicant is told they were denied rather than asked to confirm an address that no longer matters.
        if (m.ApplicationState == "denied") return (new(Problems.ApplicationDenied, "This membership application was not approved."), principal, null);
        if (m.EmailConfirmedAt is null) return (new(Problems.ProfileIncomplete, "Confirm your email address to continue."), principal, null);
        // Every face, not only mobile: web has no device, and without this an applicant whose email is confirmed would reach the portal unreviewed.
        if (m.ApplicationState == "pending") return (new(Problems.ApprovalPending, "This membership application is waiting for approval."), principal, null);
        if (posture.Profiling) return (null, principal, open);
        if (m.ApplicationState == "approved" && m.ProfilingCompletedAt is null) return (new(Problems.ProfilingIncomplete, "Complete your profile to continue."), principal, null);

        // The city step is third, after approval and profiling. Routes that lift it are the ones a member with no city must use to choose one.
        principal = principal with { CityId = m.CityId };
        if (!posture.City && m.CityId is null) return (new(Problems.CityRequired, "Choose your city to continue."), principal, null);

        var granted = GrantedFlags(m.Permissions);
        var permissions = new RequestPermissions(null, granted, m.DisplayName);
        if (posture.Requires is { } requires && !granted.Contains(requires.ToWire()))
        {
            if (audit) await DenyAsync(http, principal, requires.ToWire(), null);
            return (new(Problems.PermissionRequired, $"This action requires the '{requires.ToWire()}' permission."), principal, permissions);
        }
        return (null, principal, permissions);
    }

    /// <summary>The flags whose value is exactly <c>true</c> (Node's <c>granted[requires] === true</c>).</summary>
    private static HashSet<string> GrantedFlags(string? json)
    {
        var set = new HashSet<string>();
        if (string.IsNullOrEmpty(json)) return set;
        try
        {
            using var doc = JsonDocument.Parse(json);
            if (doc.RootElement.ValueKind == JsonValueKind.Object)
                foreach (var p in doc.RootElement.EnumerateObject()) if (p.Value.ValueKind == JsonValueKind.True) set.Add(p.Name);
        }
        catch (JsonException) { /* an unreadable column grants nothing */ }
        return set;
    }

    /// <summary>One place every denial is recorded from, so FR-015 cannot be half-applied. A failing audit write must not turn a clean 403 into a 500: the denial stands and the failure is logged.</summary>
    public async Task DenyAsync(HttpContext http, Principal? principal, string? requiredPermission, string? reason)
    {
        try
        {
            principal ??= http.Features.Get<IPrincipalFeature>()?.Principal;
            await audit.AuditAsync(new AuditEvent
            {
                Action = "permission_denied",
                Outcome = AuditOutcome.Denied,
                RequestId = http.TraceIdentifier,
                ActorId = principal?.Id,
                ActorKind = principal?.Kind switch { PrincipalKind.Member => AccountKind.Member, PrincipalKind.Admin => AccountKind.Admin, PrincipalKind.Merchant => AccountKind.Merchant, PrincipalKind.Partner => AccountKind.Partner, _ => null },
                RequiredPermission = requiredPermission,
                Detail = reason is null ? null : new Dictionary<string, System.Text.Json.Nodes.JsonNode?> { ["reason"] = reason },
            }, CancellationToken.None);
        }
        catch (Exception ex) when (ex is not OperationCanceledException)
        {
            logger.LogError(ex, "audit write failed");
        }
    }
}

/// <summary>Layer 1, module capability (<c>authz/require-permission.ts</c>): may this principal use this flag on this module at all? Not whether they may on THIS row, which is <c>ObjectGuards</c>.</summary>
public sealed class AuthorizationMiddleware(RequestDelegate next)
{
    public async Task InvokeAsync(HttpContext http, PermissionResolver resolver, AuthenticationService auth)
    {
        var posture = http.GetEndpoint()?.Metadata.GetMetadata<PostureMetadata>();
        if (posture is not { Audience: Audience.Staff }) { await next(http); return; }

        var principal = http.Features.Get<IPrincipalFeature>()?.Principal;
        if (principal is null) { await Problems.Unauthenticated.ToResult("Authentication required.").ExecuteAsync(http); return; }

        var snapshot = await resolver.ResolveAsync(principal.Id, http.RequestAborted);
        var required = posture.AnyStaff ? null : $"{posture.Module!.Value.ToWire()}.{posture.Flag!.Value.ToWire()}";

        if (!snapshot.IsActive)
        {
            await auth.DenyAsync(http, principal, required, "account-inactive");
            await Problems.AccountInactive.ToResult("This staff account is not active.").ExecuteAsync(http);
            return;
        }
        // An anyStaff route has no module to check; it is not unguarded, its posture is "any authenticated staff principal". After the active check and before the superadmin bypass, so the order reads the same on every staff route.
        if (!posture.AnyStaff && !snapshot.IsSuperadmin && !snapshot.Permits(posture.Module!.Value, posture.Flag!.Value))
        {
            await auth.DenyAsync(http, principal, required, null);
            await Problems.InsufficientPermission.ToResult($"Requires '{posture.Flag!.Value.ToWire()}' on module '{posture.Module!.Value.ToWire()}'.").ExecuteAsync(http);
            return;
        }
        http.Features.Set<IRequestPermissionsFeature>(new RequestPermissions(snapshot, null, snapshot.DisplayName));
        await next(http);
    }
}
