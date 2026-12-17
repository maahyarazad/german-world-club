using Gwc.Server.Platform.Caching;
using Gwc.Server.Platform.Persistence;
using Microsoft.EntityFrameworkCore;

namespace Gwc.Server.Platform.Http;

/// <summary>A row of <c>legacy_redirects</c>: where a retired URL goes, or that it is gone (410).</summary>
public sealed record LegacyTarget(string Target, int Status);

/// <summary>
/// The table of retired URLs, read once and kept (FR-029, §12.12): "URL stability is an asset", because an indexed URL from the previous system carries
/// search equity that a rebuild would throw away silently. Cached because it is consulted by every request and changes only when staff edit a slug, which
/// calls <see cref="Invalidate"/>.
/// <para>
/// Two differences from Node, both invisible to a client: the entry also EXPIRES (five minutes), because another instance's slug change would otherwise
/// never be seen until a restart; and a failed read is remembered for five seconds, so a database outage costs one attempt, not one per request.
/// A lookup never turns a 404 into a 500: any failure is a miss.
/// </para>
/// </summary>
public sealed class LegacyRedirectTable(GwcCache cache, IDbContextFactory<GwcDbContext> contexts, TimeProvider time, ILogger<LegacyRedirectTable> logger)
{
    private static readonly CacheEntryOptions Entry = new() { AbsoluteExpirationRelativeToNow = TimeSpan.FromMinutes(5), FactoryTimeout = TimeSpan.FromSeconds(1) };
    private static readonly TimeSpan FailureMemory = TimeSpan.FromSeconds(5);
    private long _failedUntil;

    public async ValueTask<LegacyTarget?> ResolveAsync(string url, CancellationToken cancellationToken)
    {
        if (time.GetTimestamp() < Interlocked.Read(ref _failedUntil)) return null;
        try
        {
            var table = await cache.GetOrCreateAsync(CacheKeys.LegacyRedirects, LoadAsync, Entry, cancellationToken).ConfigureAwait(false);
            return table.GetValueOrDefault(LegacyPaths.Normalise(url));
        }
        catch (OperationCanceledException) when (cancellationToken.IsCancellationRequested)
        {
            throw;
        }
        catch (Exception exception)
        {
            Interlocked.Exchange(ref _failedUntil, time.GetTimestamp() + (long)(FailureMemory.TotalSeconds * time.TimestampFrequency));
            logger.LogWarning(exception, "LEGACY_REDIRECT_TABLE_UNAVAILABLE a lookup is a miss for {Seconds} s", FailureMemory.TotalSeconds);
            return null;
        }
    }

    /// <summary>A slug changed: the next request reads the table again.</summary>
    public void Invalidate()
    {
        cache.Remove(CacheKeys.LegacyRedirects);
        Interlocked.Exchange(ref _failedUntil, 0);
    }

    private async Task<IReadOnlyDictionary<string, LegacyTarget>> LoadAsync(CancellationToken cancellationToken)
    {
        await using var db = await contexts.CreateDbContextAsync(cancellationToken).ConfigureAwait(false);
        // Named columns, never the whole row: a column added later must not reach a lookup by accident.
        var rows = await db.LegacyRedirects.AsNoTracking().Select(static r => new { r.LegacyPath, r.TargetPath, r.Status }).ToListAsync(cancellationToken).ConfigureAwait(false);
        return rows.ToDictionary(static r => r.LegacyPath, static r => new LegacyTarget(r.TargetPath, r.Status ?? 301), StringComparer.Ordinal);
    }
}
