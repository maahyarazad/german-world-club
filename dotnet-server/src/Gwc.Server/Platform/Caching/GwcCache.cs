using System.Collections.Concurrent;
using Microsoft.Extensions.Caching.Memory;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Options;

namespace Gwc.Server.Platform.Caching;

/// <summary>How long and how much one cached value counts for. Every entry needs an expiry or an explicit invalidation owner.</summary>
public sealed record CacheEntryOptions
{
    /// <summary>The entry is dropped this long after it was stored. The usual bound on staleness across several instances.</summary>
    public TimeSpan? AbsoluteExpirationRelativeToNow { get; init; }

    /// <summary>The entry is dropped after this long without a read. Combine with an absolute bound, or a hot key never leaves.</summary>
    public TimeSpan? SlidingExpiration { get; init; }

    /// <summary>What the entry counts for against <see cref="GwcCache.SizeLimit"/>. One entry is one unit unless it is much heavier than the rest.</summary>
    public long Size { get; init; } = 1;

    /// <summary>What goes first when the cache is full. <c>NeverRemove</c> is not offered: a cache that cannot shed is not a cache.</summary>
    public CacheItemPriority Priority { get; init; } = CacheItemPriority.Normal;

    /// <summary>
    /// How long a factory may run. It is the FACTORY's bound, not the caller's: a caller that stops waiting does not cancel the work the other
    /// callers are waiting for.
    /// </summary>
    public TimeSpan FactoryTimeout { get; init; } = TimeSpan.FromSeconds(10);
}

/// <summary>What the cache has done since it started, from <c>MemoryCache.GetCurrentStatistics()</c>.</summary>
public sealed record CacheStats(long Hits, long Misses, long Entries, long? EstimatedSize);

/// <summary>
/// The server's in-memory cache (<c>Microsoft.Extensions.Caching.Memory</c>): read-through, with the stampede protection
/// <c>IMemoryCache.GetOrCreate</c> does not give.
/// <para>
/// <b>What it is for, and what it must never hold.</b> Values that are expensive to read, cheap to recompute and harmless to lose: a legacy
/// redirect table, a resolved permission snapshot (30 s, explicitly invalidated). It is <b>bounded</b> (<see cref="SizeLimit"/>), and a bounded
/// cache that is full REFUSES a new entry rather than failing, which for a cache is correct and for a security decision is a vulnerability. So
/// <b>nothing whose absence changes who may do what lives here</b>: the session denylist fallback and the in-memory rate limiter use their own
/// unbounded <c>SecurityMemory</c>, where the only way out is expiry. Keys are logged at Debug, so a key never contains a person's data or a token.
/// </para>
/// </summary>
public sealed class GwcCache : IDisposable
{
    /// <summary>Entries, at one unit each: generous for what this server caches, and a ceiling on memory regardless of what a later feature adds.</summary>
    public const long DefaultSizeLimit = 10_000;

    private readonly MemoryCache _memory;
    private readonly TimeProvider _time;
    private readonly ILogger<GwcCache> _logger;
    private readonly ConcurrentDictionary<string, object> _inFlight = new(StringComparer.Ordinal);

    public GwcCache(TimeProvider time, ILogger<GwcCache> logger, ILoggerFactory loggerFactory, long sizeLimit = DefaultSizeLimit)
    {
        ArgumentOutOfRangeException.ThrowIfLessThan(sizeLimit, 1);
        SizeLimit = sizeLimit;
        _time = time;
        _logger = logger;
        // PRIVATE on purpose, and not the shared IMemoryCache: with a SizeLimit, every Set must name a Size, so one component that is not ours
        // and sets without one (any library that takes an IMemoryCache from DI) would start throwing.
        _memory = new MemoryCache(Options.Create(new MemoryCacheOptions { SizeLimit = sizeLimit, TrackStatistics = true }), loggerFactory);
    }

    public long SizeLimit { get; }

    /// <summary>One cached value of one type. Boxed so that a cached <c>null</c> is a hit and not a miss.</summary>
    private sealed record Box<T>(T Value);

    public bool TryGetValue<T>(string key, out T? value)
    {
        Validate(key);
        if (_memory.TryGetValue(key, out var stored))
        {
            if (stored is Box<T> box) { value = box.Value; _logger.LogDebug("CACHE_HIT {Key}", key); return true; }
            throw WrongType<T>(key, stored);
        }
        _logger.LogDebug("CACHE_MISS {Key}", key);
        value = default;
        return false;
    }

    /// <summary>
    /// The cached value, or the one <paramref name="factory"/> makes. At most one factory runs per key at a time: callers that arrive while it
    /// runs wait for the same result. A factory that throws caches nothing, and every caller then waiting gets the exception; the next call
    /// starts again.
    /// </summary>
    public async Task<T> GetOrCreateAsync<T>(string key, Func<CancellationToken, Task<T>> factory, CacheEntryOptions options, CancellationToken cancellationToken = default)
    {
        ArgumentNullException.ThrowIfNull(factory);
        ArgumentNullException.ThrowIfNull(options);
        if (TryGetValue<T>(key, out var cached)) return cached!;

        var flight = (Lazy<Task<Box<T>>>)_inFlight.GetOrAdd(key, static (k, state) => new Lazy<Task<Box<T>>>(() => state.self.RunAsync(k, state.factory, state.options), LazyThreadSafetyMode.ExecutionAndPublication), (self: this, factory, options));
        // The caller's token only ends THIS caller's wait. The factory belongs to everyone who is waiting for it.
        return (await flight.Value.WaitAsync(cancellationToken).ConfigureAwait(false)).Value;
    }

    private async Task<Box<T>> RunAsync<T>(string key, Func<CancellationToken, Task<T>> factory, CacheEntryOptions options)
    {
        try
        {
            using var timeout = new CancellationTokenSource(options.FactoryTimeout, _time);
            var value = await factory(timeout.Token).ConfigureAwait(false);
            Set(key, value, options);
            return new Box<T>(value);
        }
        finally
        {
            _inFlight.TryRemove(key, out _);
        }
    }

    public void Set<T>(string key, T value, CacheEntryOptions options)
    {
        Validate(key);
        ArgumentNullException.ThrowIfNull(options);
        if (options.AbsoluteExpirationRelativeToNow is null && options.SlidingExpiration is null)
            _logger.LogDebug("CACHE_NO_EXPIRY {Key} lives until it is removed or evicted", key);

        var entry = new MemoryCacheEntryOptions
        {
            Size = options.Size,
            Priority = options.Priority == CacheItemPriority.NeverRemove ? CacheItemPriority.High : options.Priority,
            AbsoluteExpirationRelativeToNow = options.AbsoluteExpirationRelativeToNow,
            SlidingExpiration = options.SlidingExpiration,
        };
        entry.RegisterPostEvictionCallback(OnEvicted, _logger);
        _memory.Set(key, new Box<T>(value), entry);

        // Over the limit, the entry is not added and nothing says so. For a cache that is right; for the person sizing it, it is not.
        if (!_memory.TryGetValue(key, out _)) _logger.LogWarning("CACHE_ENTRY_REJECTED {Key} (size {Size}); the cache is at its limit of {Limit}", key, options.Size, SizeLimit);
    }

    public void Remove(string key)
    {
        Validate(key);
        _memory.Remove(key);
    }

    public CacheStats Stats()
    {
        var s = _memory.GetCurrentStatistics();
        return new CacheStats(s?.TotalHits ?? 0, s?.TotalMisses ?? 0, s?.CurrentEntryCount ?? 0, s?.CurrentEstimatedSize);
    }

    private static void OnEvicted(object key, object? value, EvictionReason reason, object? state)
    {
        var logger = (ILogger<GwcCache>)state!;
        if (reason == EvictionReason.Capacity) logger.LogWarning("CACHE_EVICTED_FOR_CAPACITY {Key}: the cache is too small for what is cached", key);
        else if (reason is not (EvictionReason.Removed or EvictionReason.Replaced)) logger.LogDebug("CACHE_EVICTED {Key} {Reason}", key, reason);
    }

    private static void Validate(string key)
    {
        if (string.IsNullOrWhiteSpace(key)) throw new ArgumentException("A cache key must not be empty.", nameof(key));
    }

    private static InvalidCastException WrongType<T>(string key, object? stored) =>
        new($"Cache key '{key}' holds a {stored?.GetType().GetGenericArguments().FirstOrDefault()?.Name ?? "different type"}, not a {typeof(T).Name}. A key names one type.");

    public void Dispose() => _memory.Dispose();
}
