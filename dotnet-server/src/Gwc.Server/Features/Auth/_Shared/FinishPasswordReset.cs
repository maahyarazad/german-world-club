using System.Text.Json.Nodes;
using Gwc.Server.Generated.Model;
using Gwc.Server.Platform.Audit;
using Gwc.Server.Platform.Auth;
using Gwc.Server.Platform.Persistence;
using Microsoft.EntityFrameworkCore;

namespace Gwc.Server.Features.Auth._Shared;

/// <summary>
/// The ONE place a reset sets the password, reactivates an inactive member and ends every session (<c>finish-password-reset.ts</c>), shared by the emailed link and the texted code so the two cannot drift.
/// </summary>
public static class FinishPasswordReset
{
    /// <summary>
    /// Sets the new hash, clears <c>password_reset_required</c> and reactivates an <c>inactive</c> member, in the caller's transaction. <paramref name="onlyStatuses"/> narrows which members may change (the code path refuses a locked or ended one).
    /// Returns the rows changed. For a kind that is not a member the update is on <c>admin_users</c> whatever the kind, as Node does: an organisation user's reset link therefore consumes its token, ends its sessions and changes no password
    /// (recorded in node-drift-notes.md, not fixed here).
    /// </summary>
    public static async Task<int> ApplyNewPasswordAsync(GwcDbContext db, Guid accountId, string accountKind, string passwordHash, IReadOnlyCollection<string>? onlyStatuses, CancellationToken cancellationToken)
    {
        if (accountKind == "member")
        {
            if (onlyStatuses is null)
                return await db.Database.ExecuteSqlAsync($"""
                    UPDATE members SET password_hash = {passwordHash}, password_reset_required = false,
                           status = CASE WHEN status = 'inactive' THEN 'active'::member_status ELSE status END
                     WHERE id = {accountId}
                    """, cancellationToken);
            var allowed = onlyStatuses.ToArray();
            return await db.Database.ExecuteSqlAsync($"""
                UPDATE members SET password_hash = {passwordHash}, password_reset_required = false,
                       status = CASE WHEN status = 'inactive' THEN 'active'::member_status ELSE status END
                 WHERE id = {accountId} AND status::text = ANY({allowed})
                """, cancellationToken);
        }
        return await db.Database.ExecuteSqlAsync($"UPDATE admin_users SET password_hash = {passwordHash} WHERE id = {accountId}", cancellationToken);
    }

    /// <summary>Ends every session of the account, denies each at the edge, and audits it (twice for a texted code: the sessions, then the reset itself).</summary>
    public static async Task EndAllSessionsAsync(
        GwcDbContext db, SessionService sessions, RedisStore redis, AuditWriter audit, Guid accountId, string accountKind, string? requestId, bool viaSms, CancellationToken cancellationToken)
    {
        var revoked = await sessions.RevokeAllAsync(db, accountId, accountKind, "password_reset", cancellationToken);
        foreach (var sid in revoked) await redis.DenyAsync(sid.ToString(), cancellationToken);

        var actor = Enum.Parse<AccountKind>(accountKind, ignoreCase: true);
        await audit.AuditAsync(new AuditEvent
        {
            Action = "session_revoked", RequestId = requestId, ActorId = accountId, ActorKind = actor,
            Detail = new Dictionary<string, JsonNode?> { ["reason"] = "password_reset", ["count"] = revoked.Count },
        }, cancellationToken);
        if (viaSms)
            await audit.AuditAsync(new AuditEvent
            {
                Action = "password_reset", RequestId = requestId, ActorId = accountId, ActorKind = actor,
                Detail = new Dictionary<string, JsonNode?> { ["reason"] = "sms" },
            }, cancellationToken);
    }
}
