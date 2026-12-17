using Gwc.Server.Platform.Caching;
using Microsoft.Extensions.Caching.Memory;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Logging.Abstractions;
using Xunit;

namespace Gwc.Server.Tests.Caching;

/// <summary>
/// The in-memory cache: what it gives that <c>IMemoryCache.GetOrCreate</c> does not (one factory per key under load), and the bounds that
/// make it safe to leave running. Expiry uses real, short delays: the memory cache's own clock is not injectable any more.
/// </summary>
public sealed class GwcCacheTests : IDisposable
{
    private readonly List<GwcCache> _caches = [];

    private GwcCache Cache(long limit = 100, ILoggerFactory? logs = null)
    {
        var factory = logs ?? NullLoggerFactory.Instance;
        var cache = new GwcCache(TimeProvider.System, factory.CreateLogger<GwcCache>(), factory, limit);
        _caches.Add(cache);
        return cache;
    }

    public void Dispose() { foreach (var c in _caches) c.Dispose(); }

    private static readonly CacheEntryOptions Minute = new() { AbsoluteExpirationRelativeToNow = TimeSpan.FromMinutes(1) };

    [Fact]
    public async Task The_factory_runs_once_and_the_second_call_is_a_hit()
    {
        var cache = Cache();
        var runs = 0;

        var first = await cache.GetOrCreateAsync("k", _ => Task.FromResult(++runs), Minute);
        var second = await cache.GetOrCreateAsync("k", _ => Task.FromResult(++runs), Minute);

        Assert.Equal(1, first);
        Assert.Equal(1, second);
        Assert.Equal(1, runs);
        Assert.True(cache.Stats().Hits >= 1);
    }

    [Fact]
    public async Task Fifty_callers_at_once_run_the_factory_once_and_all_get_its_value()
    {
        var cache = Cache();
        var runs = 0;
        var release = new TaskCompletionSource();

        async Task<string> Slow(CancellationToken _)
        {
            Interlocked.Increment(ref runs);
            await release.Task;
            return "table";
        }

        var callers = Enumerable.Range(0, 50).Select(_ => cache.GetOrCreateAsync("k", Slow, Minute)).ToArray();
        await Task.Delay(100);
        release.SetResult();
        var results = await Task.WhenAll(callers);

        Assert.Equal(1, runs);
        Assert.All(results, r => Assert.Equal("table", r));
    }

    [Fact]
    public async Task A_factory_that_throws_caches_nothing_and_everyone_waiting_gets_the_exception()
    {
        var cache = Cache();
        var release = new TaskCompletionSource();
        var runs = 0;

        async Task<int> Fails(CancellationToken _)
        {
            Interlocked.Increment(ref runs);
            await release.Task;
            throw new InvalidOperationException("the database is down");
        }

        var waiting = Enumerable.Range(0, 5).Select(_ => cache.GetOrCreateAsync("k", Fails, Minute)).ToArray();
        await Task.Delay(50);
        release.SetResult();

        foreach (var w in waiting) await Assert.ThrowsAsync<InvalidOperationException>(() => w);
        Assert.Equal(1, runs);
        // Nothing was stored, so the next call is a fresh attempt that can succeed.
        Assert.False(cache.TryGetValue<int>("k", out _));
        Assert.Equal(7, await cache.GetOrCreateAsync("k", _ => Task.FromResult(7), Minute));
    }

    [Fact]
    public async Task A_caller_that_stops_waiting_does_not_cancel_the_work_the_others_are_waiting_for()
    {
        var cache = Cache();
        var release = new TaskCompletionSource();
        using var impatient = new CancellationTokenSource();

        async Task<string> Slow(CancellationToken token)
        {
            await release.Task;
            token.ThrowIfCancellationRequested();
            return "done";
        }

        var patient = cache.GetOrCreateAsync("k", Slow, Minute);
        var gone = cache.GetOrCreateAsync("k", Slow, Minute, impatient.Token);
        await Task.Delay(50);
        await impatient.CancelAsync();
        await Assert.ThrowsAnyAsync<OperationCanceledException>(() => gone);
        release.SetResult();

        Assert.Equal("done", await patient);
        Assert.True(cache.TryGetValue<string>("k", out var stored));
        Assert.Equal("done", stored);
    }

    [Fact]
    public async Task A_factory_has_its_own_bound()
    {
        var cache = Cache();
        var options = new CacheEntryOptions { AbsoluteExpirationRelativeToNow = TimeSpan.FromMinutes(1), FactoryTimeout = TimeSpan.FromMilliseconds(100) };

        await Assert.ThrowsAnyAsync<OperationCanceledException>(() => cache.GetOrCreateAsync<int>("k", async token => { await Task.Delay(Timeout.Infinite, token); return 1; }, options));
        Assert.False(cache.TryGetValue<int>("k", out _));
    }

    [Fact]
    public async Task A_cached_null_is_a_hit_and_not_a_miss()
    {
        var cache = Cache();
        var runs = 0;

        await cache.GetOrCreateAsync<string?>("k", _ => { runs++; return Task.FromResult<string?>(null); }, Minute);
        await cache.GetOrCreateAsync<string?>("k", _ => { runs++; return Task.FromResult<string?>(null); }, Minute);

        Assert.Equal(1, runs);
        Assert.True(cache.TryGetValue<string?>("k", out var value));
        Assert.Null(value);
    }

    [Fact]
    public async Task An_entry_leaves_when_it_expires_and_the_next_call_runs_the_factory_again()
    {
        var cache = Cache();
        var runs = 0;
        var shortLived = new CacheEntryOptions { AbsoluteExpirationRelativeToNow = TimeSpan.FromMilliseconds(80) };

        await cache.GetOrCreateAsync("k", _ => Task.FromResult(++runs), shortLived);
        Assert.True(cache.TryGetValue<int>("k", out _));
        await Task.Delay(300);

        Assert.False(cache.TryGetValue<int>("k", out _));
        Assert.Equal(2, await cache.GetOrCreateAsync("k", _ => Task.FromResult(++runs), shortLived));
    }

    [Fact]
    public async Task Sliding_expiry_is_extended_by_a_read_and_an_absolute_bound_still_wins()
    {
        var cache = Cache();
        cache.Set("k", 1, new CacheEntryOptions { SlidingExpiration = TimeSpan.FromMilliseconds(400), AbsoluteExpirationRelativeToNow = TimeSpan.FromMilliseconds(1200) });

        for (var i = 0; i < 3; i++) { await Task.Delay(250); Assert.True(cache.TryGetValue<int>("k", out _), "a read inside the window keeps it"); }
        await Task.Delay(700);

        Assert.False(cache.TryGetValue<int>("k", out _));
    }

    [Fact]
    public async Task Removing_a_key_is_what_invalidation_means()
    {
        var cache = Cache();
        await cache.GetOrCreateAsync("k", _ => Task.FromResult(1), Minute);

        cache.Remove("k");

        Assert.False(cache.TryGetValue<int>("k", out _));
        Assert.Equal(2, await cache.GetOrCreateAsync("k", _ => Task.FromResult(2), Minute));
    }

    [Fact]
    public async Task The_cache_is_bounded_and_never_holds_more_than_its_limit()
    {
        var cache = Cache(limit: 5);

        for (var i = 0; i < 40; i++) cache.Set($"k{i}", i, Minute);
        await Task.Delay(300);

        Assert.True(cache.Stats().Entries <= 5, $"held {cache.Stats().Entries} entries with a limit of 5");
        Assert.True(cache.Stats().EstimatedSize <= 5);
    }

    [Fact]
    public void An_entry_heavier_than_the_whole_cache_is_refused_and_says_so_in_the_log()
    {
        var logs = new CapturingLoggerFactory();
        var cache = Cache(limit: 5, logs);

        cache.Set("huge", 1, new CacheEntryOptions { Size = 50, AbsoluteExpirationRelativeToNow = TimeSpan.FromMinutes(1) });

        Assert.False(cache.TryGetValue<int>("huge", out _));
        Assert.Contains(logs.Lines, l => l.StartsWith("CACHE_ENTRY_REJECTED huge", StringComparison.Ordinal));
    }

    [Fact]
    public void A_key_names_one_type_and_a_different_one_is_an_error_not_a_silent_miss()
    {
        var cache = Cache();
        cache.Set("k", "text", Minute);

        Assert.Throws<InvalidCastException>(() => cache.TryGetValue<int>("k", out _));
        Assert.True(cache.TryGetValue<string>("k", out var text));
        Assert.Equal("text", text);
    }

    [Theory]
    [InlineData("")]
    [InlineData("   ")]
    public void An_empty_key_is_refused(string key)
    {
        var cache = Cache();

        Assert.Throws<ArgumentException>(() => cache.TryGetValue<int>(key, out _));
        Assert.Throws<ArgumentException>(() => cache.Set(key, 1, Minute));
    }

    [Fact]
    public async Task Statistics_count_hits_and_misses()
    {
        var cache = Cache();
        var before = cache.Stats();

        cache.TryGetValue<int>("absent", out _);
        await cache.GetOrCreateAsync("present", _ => Task.FromResult(1), Minute);
        cache.TryGetValue<int>("present", out _);

        var after = cache.Stats();
        Assert.True(after.Misses > before.Misses);
        Assert.True(after.Hits > before.Hits);
        Assert.Equal(1, after.Entries);
    }

    [Fact]
    public async Task The_framework_IMemoryCache_is_a_different_cache_so_an_unsized_Set_elsewhere_cannot_fail_this_one()
    {
        // The reason GwcCache owns its MemoryCache: with a SizeLimit, a Set that names no Size throws, and a shared registration would
        // hand that cache to every library that takes IMemoryCache.
        var services = new ServiceCollection();
        services.AddLogging();
        services.AddSingleton(TimeProvider.System);
        services.AddGwcCaching();
        await using var provider = services.BuildServiceProvider();

        var shared = provider.GetRequiredService<IMemoryCache>();
        shared.Set("by-a-library", 1);

        Assert.True(shared.TryGetValue("by-a-library", out _));
        Assert.False(provider.GetRequiredService<GwcCache>().TryGetValue<int>("by-a-library", out _));
    }

    private sealed class CapturingLoggerFactory : ILoggerFactory
    {
        private readonly List<string> _lines = [];
        // A copy taken under the lock: the cache logs an eviction from a thread-pool thread, so enumerating the live list could meet an add.
        public string[] Lines { get { lock (_lines) return [.. _lines]; } }
        public void AddProvider(ILoggerProvider provider) { }
        public ILogger CreateLogger(string categoryName) => new Capture(_lines);
        public void Dispose() { }

        private sealed class Capture(List<string> lines) : ILogger
        {
            public IDisposable? BeginScope<TState>(TState state) where TState : notnull => null;
            public bool IsEnabled(LogLevel logLevel) => true;
            public void Log<TState>(LogLevel logLevel, EventId eventId, TState state, Exception? exception, Func<TState, Exception?, string> formatter)
            {
                lock (lines) lines.Add(formatter(state, exception));
            }
        }
    }
}
