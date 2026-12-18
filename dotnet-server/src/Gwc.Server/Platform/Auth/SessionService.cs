using System.Security.Cryptography;
using System.Text;
using Gwc.Server.Generated;
using Gwc.Server.Generated.Model;
using Gwc.Server.Platform.Persistence;
using Gwc.Server.Platform.Persistence.Sql;
using Microsoft.EntityFrameworkCore;

namespace Gwc.Server.Platform.Auth;

public enum RefreshOutcome { Rotated, Unknown, Replayed, SessionRevoked, Expired }

public sealed record StartedSession(Guid SessionId, Guid? MemberDeviceId, string RefreshToken, IReadOnlyList<Guid> SupersededSessionIds);
public sealed record RefreshResult(RefreshOutcome Outcome, Guid? SessionId = null, Guid? AccountId = null, string? AccountKind = null, string? DeviceId = null, string? RefreshToken = null);
public sealed record LiveSession(Guid Id, Guid AccountId, string AccountKind, string? DeviceId, DateTime? RevokedAt);

/// <summary>
/// Sessions, rotation and revocation (<c>server/src/modules/auth/sessions.ts</c>). Three rules, each enforced where it cannot be forgotten: one active session per DEVICE for a
/// member and per account for staff and organisations (partial unique indexes, so two concurrent sign-ins are a constraint violation handled deterministically); a refresh token is
/// single-use; and a replay is compromise, not a retry, so it ends the lineage. Every method runs in the caller's transaction.
/// </summary>
public sealed class SessionService(TimeProvider time)
{
    private sealed record IdRow(Guid Id);
    private sealed record SessionRow(Guid Id, DateTime CreatedAt);
    private sealed record TokenRow(Guid Id, Guid SessionId, DateTime? ConsumedAt, DateTime ExpiresAt, Guid AccountId, string AccountKind, DateTime? RevokedAt, string? DeviceId);

    public static byte[] HashRefresh(string plaintext) => SHA256.HashData(Encoding.UTF8.GetBytes(plaintext));
    public static string NewOpaqueToken() => Base64Url(RandomNumberGenerator.GetBytes(32));
    private static string Base64Url(byte[] b) => Convert.ToBase64String(b).TrimEnd('=').Replace('+', '-').Replace('/', '_');

    public DateTime RefreshExpiry(string face) =>
        time.GetUtcNow().UtcDateTime.AddDays(face == "mobile" ? AuthConstants.RefreshTtlDaysMobile : AuthConstants.RefreshTtlDaysWeb);

    /// <summary>The device a member's session belongs to: a phone by its id, else a browser.</summary>
    public static (string Kind, string Key, string Label) DeviceFor(string? deviceId, string? browserKey, string? label) =>
        !string.IsNullOrEmpty(deviceId) ? ("mobile", deviceId, string.IsNullOrEmpty(label) ? "Phone" : label)
                                         : ("web", string.IsNullOrEmpty(browserKey) ? "unspecified" : browserKey, string.IsNullOrEmpty(label) ? "Web browser" : label);

    /// <summary>
    /// Find or create the member's device (its row lock queues two sign-ins on one device), revoke that device's active session (the unique index would otherwise refuse the
    /// insert), insert the new one, issue the refresh token, update <c>last_login_at</c>. Staff and organisation accounts never get a device row.
    /// </summary>
    public async Task<StartedSession> StartAsync(GwcDbContext db, Guid accountId, string accountKind, string? deviceId, string? userAgent, string? ip, string face, string? browserKey, string? deviceLabel, CancellationToken cancellationToken)
    {
        InTransaction.Require(db.Database, "Starting a session");
        Guid? memberDeviceId = null;
        if (accountKind == "member")
        {
            var (kind, key, label) = DeviceFor(deviceId, browserKey, deviceLabel);
            memberDeviceId = (await db.Database.SqlQuery<IdRow>($"""
                INSERT INTO member_devices (member_id, kind, device_key, label) VALUES ({accountId}, {kind}, {key}, {label})
                ON CONFLICT (member_id, kind, device_key) DO UPDATE SET last_seen_at = now(), label = EXCLUDED.label
                RETURNING id AS "Id"
                """).ToListAsync(cancellationToken))[0].Id;
        }

        var superseded = memberDeviceId is { } md
            ? await db.Database.SqlQuery<IdRow>($"""UPDATE sessions SET revoked_at = now(), revoked_reason = 'superseded' WHERE member_device_id = {md} AND revoked_at IS NULL RETURNING id AS "Id" """).ToListAsync(cancellationToken)
            : await db.Database.SqlQuery<IdRow>($"""UPDATE sessions SET revoked_at = now(), revoked_reason = 'superseded' WHERE account_id = {accountId} AND account_kind = {accountKind}::account_kind AND revoked_at IS NULL RETURNING id AS "Id" """).ToListAsync(cancellationToken);

        var session = (await db.Database.SqlQuery<SessionRow>($"""
            INSERT INTO sessions (account_id, account_kind, device_id, user_agent, ip_created, member_device_id)
            VALUES ({accountId}, {accountKind}::account_kind, {deviceId}, {userAgent}, {ip}::inet, {memberDeviceId})
            RETURNING id AS "Id", created_at AS "CreatedAt"
            """).ToListAsync(cancellationToken))[0];

        var token = NewOpaqueToken();
        await db.Database.ExecuteSqlAsync($"INSERT INTO refresh_tokens (session_id, token_hash, expires_at) VALUES ({session.Id}, {HashRefresh(token)}, {RefreshExpiry(face)})", cancellationToken);
        if (accountKind == "member") await db.Database.ExecuteSqlAsync($"UPDATE members SET last_login_at = now() WHERE id = {accountId}", cancellationToken);
        return new StartedSession(session.Id, memberDeviceId, token, superseded.Select(r => r.Id).ToList());
    }

    /// <summary>
    /// The decision table of data-model.md §3 in one transaction, so a concurrent second presentation cannot slip between read and write. A consumed token presented again revokes the
    /// session and deletes the whole lineage: the legitimate holder and an attacker are indistinguishable by then.
    /// </summary>
    public async Task<RefreshResult> RotateAsync(GwcDbContext db, string presentedPlaintext, string face, CancellationToken cancellationToken)
    {
        InTransaction.Require(db.Database, "Rotating a refresh token");
        var presentedHash = HashRefresh(presentedPlaintext);
        var rows = await db.Database.SqlQuery<TokenRow>($"""
            SELECT rt.id AS "Id", rt.session_id AS "SessionId", rt.consumed_at AS "ConsumedAt", rt.expires_at AS "ExpiresAt",
                   s.account_id AS "AccountId", s.account_kind::text AS "AccountKind", s.revoked_at AS "RevokedAt", s.device_id AS "DeviceId"
              FROM refresh_tokens rt JOIN sessions s ON s.id = rt.session_id
             WHERE rt.token_hash = {presentedHash} FOR UPDATE OF rt
            """).ToListAsync(cancellationToken);
        if (rows.Count == 0) return new(RefreshOutcome.Unknown);
        var t = rows[0];

        if (t.ConsumedAt is not null)
        {
            await db.Database.ExecuteSqlAsync($"UPDATE sessions SET revoked_at = now(), revoked_reason = 'token_reuse' WHERE id = {t.SessionId} AND revoked_at IS NULL", cancellationToken);
            await db.Database.ExecuteSqlAsync($"DELETE FROM refresh_tokens WHERE session_id = {t.SessionId}", cancellationToken);
            return new(RefreshOutcome.Replayed, t.SessionId, t.AccountId, t.AccountKind);
        }
        if (t.RevokedAt is not null) return new(RefreshOutcome.SessionRevoked, t.SessionId);
        if (new DateTimeOffset(DateTime.SpecifyKind(t.ExpiresAt, DateTimeKind.Utc)) <= time.GetUtcNow()) return new(RefreshOutcome.Expired, t.SessionId);

        await db.Database.ExecuteSqlAsync($"UPDATE refresh_tokens SET consumed_at = now() WHERE id = {t.Id}", cancellationToken);
        var successor = NewOpaqueToken();
        await db.Database.ExecuteSqlAsync($"INSERT INTO refresh_tokens (session_id, token_hash, parent_id, expires_at) VALUES ({t.SessionId}, {HashRefresh(successor)}, {t.Id}, {RefreshExpiry(face)})", cancellationToken);
        await db.Database.ExecuteSqlAsync($"UPDATE sessions SET last_seen_at = now() WHERE id = {t.SessionId}", cancellationToken);
        return new(RefreshOutcome.Rotated, t.SessionId, t.AccountId, t.AccountKind, t.DeviceId, successor);
    }

    /// <summary>Idempotent: revoking a revoked session is a success, because a client retrying after a network failure must not see an error. <paramref name="forgetPushDevices"/> only on sign-out or ending a device, never on supersede or expiry.</summary>
    public async Task RevokeAsync(GwcDbContext db, Guid sessionId, string reason, bool forgetPushDevices, CancellationToken cancellationToken)
    {
        InTransaction.Require(db.Database, "Revoking a session");
        await db.Database.ExecuteSqlAsync($"UPDATE sessions SET revoked_at = now(), revoked_reason = {reason} WHERE id = {sessionId} AND revoked_at IS NULL", cancellationToken);
        await db.Database.ExecuteSqlAsync($"DELETE FROM refresh_tokens WHERE session_id = {sessionId}", cancellationToken);
        if (forgetPushDevices) await db.Database.ExecuteSqlAsync($"DELETE FROM push_devices WHERE session_id = {sessionId}", cancellationToken);
    }

    /// <summary>What a password reset does: every live session of the account, and their refresh tokens. Returns the ids so the caller can denylist them.</summary>
    public async Task<IReadOnlyList<Guid>> RevokeAllAsync(GwcDbContext db, Guid accountId, string accountKind, string reason, CancellationToken cancellationToken)
    {
        var ids = (await db.Database.SqlQuery<IdRow>($"""UPDATE sessions SET revoked_at = now(), revoked_reason = {reason} WHERE account_id = {accountId} AND account_kind = {accountKind}::account_kind AND revoked_at IS NULL RETURNING id AS "Id" """).ToListAsync(cancellationToken)).Select(r => r.Id).ToList();
        if (ids.Count > 0) await db.Database.ExecuteSqlAsync($"DELETE FROM refresh_tokens WHERE session_id = ANY({ids.ToArray()})", cancellationToken);
        return ids;
    }

    /// <summary>Is this session still usable? Read per request, alongside the denylist.</summary>
    public async Task<LiveSession?> LoadAsync(GwcDbContext db, Guid sessionId, CancellationToken cancellationToken) =>
        (await db.Database.SqlQuery<LiveSession>($"""SELECT id AS "Id", account_id AS "AccountId", account_kind::text AS "AccountKind", device_id AS "DeviceId", revoked_at AS "RevokedAt" FROM sessions WHERE id = {sessionId}""").ToListAsync(cancellationToken)).FirstOrDefault();
}
