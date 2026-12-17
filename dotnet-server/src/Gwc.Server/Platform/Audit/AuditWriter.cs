using System.Collections.Frozen;
using System.Text.Json.Nodes;
using Gwc.Server.Generated.Model;
using Gwc.Server.Platform.Persistence;
using Gwc.Server.Platform.Persistence.Sql;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;

namespace Gwc.Server.Platform.Audit;

public enum AuditOutcome { Allowed, Denied, Error }

/// <summary>
/// One entry for the append-only <c>audit_log</c> (FR-015). Port of <c>server/src/ops/audit.ts</c>. <c>Detail</c> is filtered through
/// <see cref="AuditDetail.SafeKeys"/>: a caller passes only what it believes is safe, and the allow-list is what enforces it (FR-048: no
/// credentials, tokens, one-time codes or contact details), rather than trusting every future call site.
/// </summary>
public sealed record AuditEvent
{
    public required string Action { get; init; }
    public AuditOutcome Outcome { get; init; } = AuditOutcome.Allowed;
    public string? RequestId { get; init; }
    public Guid? ActorId { get; init; }
    /// <summary>The <c>account_kind</c> enum: a staff account is <c>Admin</c>, never "staff".</summary>
    public AccountKind? ActorKind { get; init; }
    public string? TargetType { get; init; }
    public Guid? TargetId { get; init; }
    public string? RequiredPermission { get; init; }
    public IReadOnlyDictionary<string, JsonNode?>? Detail { get; init; }
}

public static class AuditDetail
{
    /// <summary>
    /// The keys an audit entry may carry. Equal to <c>SAFE_DETAIL_KEYS</c> in Node, compared by a test against the recorded
    /// <c>contracts-generated/vectors/audit-detail.json</c>. Referral CODES are deliberately absent (a code opens someone's landing page, so
    /// the log records link ids); the named <c>*Change</c> keys exist so no other call site starts logging arbitrary before/after objects.
    /// </summary>
    public static readonly FrozenSet<string> SafeKeys = new[]
    {
        "reason", "module", "flag", "audience", "routeClass", "bucket", "deviceIdHash",
        "statusFrom", "statusTo", "variant", "format", "count", "sessionId",
        "xp", "linkId", "previousLinkId", "referralId", "entryId",
        "adminChange",
        "storeChange", "categoryChange", "offerChange",
        "cityFrom", "cityTo", "cityId", "cityIds", "organisationId", "assignmentsEnded",
    }.ToFrozenSet(StringComparer.Ordinal);

    /// <summary>
    /// The allowed keys of <paramref name="detail"/> as JSON text, or <c>null</c> when none remain (Node's <c>sanitizeDetail</c>). Values are
    /// cloned: a <see cref="JsonNode"/> can have only one parent, and the caller's object is not ours to re-parent.
    /// </summary>
    public static string? Sanitize(IReadOnlyDictionary<string, JsonNode?>? detail)
    {
        if (detail is null) return null;
        var kept = new JsonObject();
        foreach (var (key, value) in detail)
            if (SafeKeys.Contains(key)) kept[key] = value?.DeepClone();
        return kept.Count > 0 ? kept.ToJsonString() : null;
    }
}

/// <summary>
/// The audit writer (not the <c>AuditLog</c> entity, which is the generated row type of the table). Two entry points, and the difference is the point:
/// <list type="bullet">
/// <item><see cref="AuditAsync"/> (Node's <c>app.audit</c>) writes on its OWN connection, so it persists even when the request's
/// transaction rolls back: a denial is recorded although the command it refused rolled back.</item>
/// <item><see cref="AuditInTransaction"/> writes through the caller's context, INSIDE its transaction: the entry exists exactly when the change
/// it records does (feature 028). An entry written after the commit could be lost to a crash between the two, and one written before could
/// describe a change that rolled back.</item>
/// </list>
/// </summary>
public sealed class AuditWriter(IDbContextFactory<GwcDbContext> contexts)
{
    public async Task AuditAsync(AuditEvent entry, CancellationToken cancellationToken = default)
    {
        await using var db = contexts.CreateDbContext();
        await InsertAsync(db, entry, cancellationToken);
    }

    /// <summary>Throws when <paramref name="db"/> has no transaction open: an entry that is not tied to one is the other method.</summary>
    public static Task AuditInTransaction(GwcDbContext db, AuditEvent entry, CancellationToken cancellationToken = default)
    {
        ArgumentNullException.ThrowIfNull(db);
        InTransaction.Require(db.Database, "AuditInTransaction");
        return InsertAsync(db, entry, cancellationToken);
    }

    private static async Task InsertAsync(GwcDbContext db, AuditEvent entry, CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(entry);
        var outcome = entry.Outcome switch
        {
            AuditOutcome.Allowed => "allowed",
            AuditOutcome.Denied => "denied",
            AuditOutcome.Error => "error",
            _ => throw new ArgumentOutOfRangeException(nameof(entry), entry.Outcome, "unknown audit outcome"),
        };
        var detail = AuditDetail.Sanitize(entry.Detail);

        // One INSERT, nothing else: a SaveChanges here would flush whatever else the caller's tracking context has pending. The ::jsonb cast is
        // because the parameter is text, which the column does not accept.
        await db.Database.ExecuteSqlAsync(
            $"""
            INSERT INTO audit_log
              (request_id, actor_id, actor_kind, action, target_type, target_id, required_permission, outcome, detail)
            VALUES
              ({entry.RequestId}, {entry.ActorId}, {entry.ActorKind}, {entry.Action}, {entry.TargetType}, {entry.TargetId},
               {entry.RequiredPermission}, {outcome}, {detail}::jsonb)
            """,
            cancellationToken);
    }
}

public static class AuditModule
{
    public static IServiceCollection AddAudit(this IServiceCollection services) => services.AddSingleton<AuditWriter>();
}
