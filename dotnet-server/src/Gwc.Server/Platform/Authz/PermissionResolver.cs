using System.Collections.Concurrent;
using Gwc.Server.Generated;
using Gwc.Server.Platform.Persistence;
using Microsoft.EntityFrameworkCore;

namespace Gwc.Server.Platform.Authz;

/// <summary>A staff account's grants as the database held them a moment ago. An absent row is denial, never inheritance and never a default.</summary>
public sealed record PermissionSnapshot(Guid AdminId, bool Exists, bool IsAdmin, bool IsSuperadmin, bool IsActive, string? DisplayName, IReadOnlyDictionary<string, IReadOnlySet<string>> Grants)
{
    /// <summary>A superadmin bypasses the matrix (FR-008): not a wildcard grant, the absence of the check.</summary>
    public bool Permits(PermissionModule module, PermissionFlag flag)
    {
        if (!IsActive) return false;
        if (IsSuperadmin) return true;
        return Grants.TryGetValue(module.ToWire(), out var flags) && flags.Contains(flag.ToWire());
    }
}

/// <summary>
/// Permissions resolved per request from server-held state, never from token claims (<c>authz/permissions.ts</c>, FR-006, SC-003). The cache exists so that does not mean a
/// query per request; its explicit <see cref="Invalidate"/> is the mechanism and the 30 s TTL only a backstop for a write this process did not see (another instance,
/// a hand edit). Relying on the TTL alone would make SC-003 a 30-second promise instead of a next-request one.
/// </summary>
public class PermissionResolver(IDbContextFactory<GwcDbContext> contexts, TimeProvider time)
{
    public static readonly TimeSpan Ttl = TimeSpan.FromSeconds(30);
    private readonly ConcurrentDictionary<Guid, (PermissionSnapshot Snapshot, DateTimeOffset At)> _cache = new();

    private sealed record AccountRow(bool IsAdmin, bool IsSuperadmin, bool IsActive, string? DisplayName);
    private sealed record GrantRow(string Module, bool CanRead, bool CanWrite, bool CanEdit, bool CanDelete, bool CanStatus);

    public int Size => _cache.Count;

    public virtual async Task<PermissionSnapshot> ResolveAsync(Guid adminId, CancellationToken cancellationToken)
    {
        if (_cache.TryGetValue(adminId, out var hit) && time.GetUtcNow() - hit.At < Ttl) return hit.Snapshot;
        var snapshot = await LoadAsync(adminId, cancellationToken);
        _cache[adminId] = (snapshot, time.GetUtcNow());
        return snapshot;
    }

    /// <summary>Called on any write to <c>admin_permissions</c> or to an account's active/admin/superadmin flags, AFTER commit. This, not the TTL, is what makes SC-003 hold.</summary>
    public void Invalidate(Guid adminId) => _cache.TryRemove(adminId, out _);

    public void InvalidateAll() => _cache.Clear();

    private async Task<PermissionSnapshot> LoadAsync(Guid adminId, CancellationToken cancellationToken)
    {
        await using var db = contexts.CreateDbContext();
        var accounts = await db.Database.SqlQuery<AccountRow>($"""SELECT is_admin AS "IsAdmin", is_superadmin AS "IsSuperadmin", is_active AS "IsActive", display_name AS "DisplayName" FROM admin_users WHERE id = {adminId}""").ToListAsync(cancellationToken);
        if (accounts.Count == 0) return new(adminId, false, false, false, false, null, new Dictionary<string, IReadOnlySet<string>>());
        var grants = await db.Database.SqlQuery<GrantRow>($"""SELECT module::text AS "Module", can_read AS "CanRead", can_write AS "CanWrite", can_edit AS "CanEdit", can_delete AS "CanDelete", can_status AS "CanStatus" FROM admin_permissions WHERE admin_user_id = {adminId}""").ToListAsync(cancellationToken);

        var map = new Dictionary<string, IReadOnlySet<string>>();
        foreach (var g in grants)
        {
            var flags = new HashSet<string>();
            if (g.CanRead) flags.Add("read");
            if (g.CanWrite) flags.Add("write");
            if (g.CanEdit) flags.Add("edit");
            if (g.CanDelete) flags.Add("delete");
            if (g.CanStatus) flags.Add("status");
            map[g.Module] = flags;
        }
        var a = accounts[0];
        return new(adminId, true, a.IsAdmin, a.IsSuperadmin, a.IsActive, a.DisplayName, map);
    }
}

/// <summary>What authentication and authorization decided about the caller, besides identity: a staff snapshot, or a member's flags, or an organisation's role.</summary>
public interface IRequestPermissionsFeature
{
    PermissionSnapshot? Staff { get; }
    IReadOnlySet<string>? MemberFlags { get; }
    string? DisplayName { get; }
}

public sealed record RequestPermissions(PermissionSnapshot? Staff, IReadOnlySet<string>? MemberFlags, string? DisplayName) : IRequestPermissionsFeature;
