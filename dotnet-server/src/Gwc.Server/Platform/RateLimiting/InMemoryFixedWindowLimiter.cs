using System.Collections.Concurrent;

namespace Gwc.Server.Platform.RateLimiting;

/// <summary>
/// The same window held in this process. Used only when <c>REDIS_ENABLED</c> is false, which <c>ConfigValidator</c> refuses in production: in-memory
/// limits grant N times every limit across N instances. Expired windows are swept lazily on each hit, so memory follows the live keys.
/// </summary>
public sealed class InMemoryFixedWindowLimiter(TimeProvider time) : IFixedWindowLimiter
{
    private readonly ConcurrentDictionary<string, Window> _windows = new(StringComparer.Ordinal);
    private long _sweepAt;

    public ValueTask<WindowDecision> HitAsync(Bucket bucket, string key, CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(bucket);
        var now = time.GetTimestamp();
        Sweep(now);
        var windowTicks = (long)(bucket.Window.TotalSeconds * time.TimestampFrequency);
        var window = _windows.AddOrUpdate(key,
            _ => new Window(1, now + windowTicks),
            (_, w) => w.ExpiresAt <= now ? new Window(1, now + windowTicks) : w with { Count = w.Count + 1 });
        var ttlMs = (long)((window.ExpiresAt - now) * 1000d / time.TimestampFrequency);
        return ValueTask.FromResult(RedisFixedWindowLimiter.Decide(bucket, window.Count, ttlMs));
    }

    private void Sweep(long now)
    {
        if (now < Interlocked.Read(ref _sweepAt)) return;
        Interlocked.Exchange(ref _sweepAt, now + time.TimestampFrequency * 30);
        foreach (var (key, window) in _windows)
            if (window.ExpiresAt <= now) _windows.TryRemove(key, out _);
    }

    private sealed record Window(long Count, long ExpiresAt);
}
