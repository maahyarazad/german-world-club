using System.Collections.Concurrent;
using Gwc.Server.Generated;
using Gwc.Server.Platform.Config;
using Gwc.Server.Platform.Resilience;
using Polly;
using StackExchange.Redis;

namespace Gwc.Server.Platform.Persistence;

/// <summary>Redis did not answer in time, refused the connection, or its breaker is open. What a caller does about it is the bucket's or the denylist's decision, never this class's.</summary>
public sealed class RedisUnavailableException(Exception? inner = null) : Exception("redis unavailable", inner);

/// <summary>
/// The Redis client behind its own 250 ms budget and breaker (port of <c>server/src/plugins/06-redis.ts</c>). "The limiter's own dependency must
/// not become the outage": a Redis that accepts connections and then stalls would otherwise make every request wait out the limiter's lookup
/// before doing any real work. <c>REDIS_ENABLED=false</c> (development and test only; <c>ConfigValidator</c> refuses it in production) swaps in
/// the in-memory fallbacks, and every caller sees the same shape either way.
/// </summary>
public sealed class RedisStore : IAsyncDisposable
{
    private readonly Lazy<Task<IConnectionMultiplexer>>? _connection;
    private readonly ResiliencePipeline _pipeline;
    private readonly TimeProvider _time;
    private readonly ConcurrentDictionary<string, DateTimeOffset> _localDenylist = new(StringComparer.Ordinal);

    public RedisStore(GwcOptions options, [Microsoft.Extensions.DependencyInjection.FromKeyedServices("redis")] ResiliencePipeline pipeline, TimeProvider time)
    {
        ArgumentNullException.ThrowIfNull(options);
        _pipeline = pipeline;
        _time = time;
        Enabled = options.RedisEnabled;
        if (!Enabled) return;
        var configuration = ParseUrl(options.RedisUrl ?? throw new InvalidOperationException("REDIS_URL is required when REDIS_ENABLED is true"));
        // Node: connectTimeout 250, maxRetriesPerRequest 1, enableOfflineQueue false. Fail fast, never queue commands behind a dead socket.
        configuration.AbortOnConnectFail = false;
        configuration.ConnectTimeout = Budgets.OutboundBudgets.Ms["redis"];
        configuration.SyncTimeout = Budgets.OutboundBudgets.Ms["redis"];
        configuration.AsyncTimeout = Budgets.OutboundBudgets.Ms["redis"];
        configuration.ConnectRetry = 1;
        configuration.BacklogPolicy = BacklogPolicy.FailFast;
        _connection = new(async () => await ConnectionMultiplexer.ConnectAsync(configuration));
    }

    public bool Enabled { get; }

    /// <summary>
    /// <c>REDIS_URL</c> is either a StackExchange.Redis connection string (<c>host:6379,password=...</c>) or <c>unix:/run/redis_&lt;login&gt;/redis.sock</c>, the form Hetzner's konsoleH documents for a managed server, where Redis listens on a
    /// Unix socket and has no TCP port at all. The library cannot parse a socket path out of a string, so it is turned into a socket endpoint here. A socket is reachable only by its own user, so it carries no password.
    /// </summary>
    public static ConfigurationOptions ParseUrl(string url)
    {
        ArgumentException.ThrowIfNullOrWhiteSpace(url);
        const string Prefix = "unix:";
        if (!url.StartsWith(Prefix, StringComparison.OrdinalIgnoreCase)) return ConfigurationOptions.Parse(url);
        var path = url[Prefix.Length..].Trim();
        if (!path.StartsWith('/')) throw new InvalidOperationException("REDIS_URL unix: must be an absolute socket path, e.g. unix:/run/redis_<login>/redis.sock");
        var configuration = new ConfigurationOptions();
        configuration.EndPoints.Add(new System.Net.Sockets.UnixDomainSocketEndPoint(path));
        return configuration;
    }

    /// <summary>Runs one command set against Redis. Any failure, including an open breaker, is a <see cref="RedisUnavailableException"/>.</summary>
    public async Task<T> RunAsync<T>(Func<IDatabase, Task<T>> operation, CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(operation);
        if (_connection is null) throw new InvalidOperationException("Redis is disabled; callers use the in-memory fallback instead of asking.");
        try
        {
            return await _pipeline.ExecuteAsync(async ct =>
            {
                var connection = await _connection.Value.WaitAsync(ct);
                return await operation(connection.GetDatabase()).WaitAsync(ct);
            }, cancellationToken);
        }
        catch (OperationCanceledException) when (cancellationToken.IsCancellationRequested) { throw; }
        catch (Exception e)
        {
            throw new RedisUnavailableException(e);
        }
    }

    /// <summary>The readiness probe's view: disabled is "ok, skipped", enabled is a real PING.</summary>
    public async Task<(bool Ok, string? Error, string? Skipped)> PingAsync(CancellationToken cancellationToken)
    {
        if (!Enabled) return (true, null, "disabled");
        try { await RunAsync(async db => await db.PingAsync(), cancellationToken); return (true, null, null); }
        catch (RedisUnavailableException e) { return (false, e.InnerException?.GetType().Name ?? "unavailable", null); }
    }

    // ---- the session denylist (port of createDenylist in modules/auth/sessions.ts) ----

    /// <summary>The key a revoked session's id is stored under. Part of the interop contract: Node reads the same keys while both servers run.</summary>
    public static string DenylistKey(string sessionId) => $"denylist:sid:{sessionId}";

    /// <summary>One lifetime, derived from the access token's, so a denylist entry expires exactly when the token does and can never be shorter.</summary>
    public static int DenylistTtlSeconds => AuthConstants.AccessTokenTtlSeconds;

    public async Task DenyAsync(string sessionId, CancellationToken cancellationToken)
    {
        ArgumentException.ThrowIfNullOrEmpty(sessionId);
        if (!Enabled) { _localDenylist[sessionId] = _time.GetUtcNow().AddSeconds(DenylistTtlSeconds); return; }
        await RunAsync(async db => await db.StringSetAsync(DenylistKey(sessionId), "1", TimeSpan.FromSeconds(DenylistTtlSeconds)), cancellationToken);
    }

    public async Task<bool> IsDeniedAsync(string sessionId, CancellationToken cancellationToken)
    {
        ArgumentException.ThrowIfNullOrEmpty(sessionId);
        if (Enabled) return await RunAsync(async db => await db.KeyExistsAsync(DenylistKey(sessionId)), cancellationToken);
        if (!_localDenylist.TryGetValue(sessionId, out var until)) return false;
        if (until >= _time.GetUtcNow()) return true;
        _localDenylist.TryRemove(sessionId, out _);
        return false;
    }

    /// <summary>Only the in-memory fallback needs a sweep; Redis expires its own keys.</summary>
    public int PruneLocal()
    {
        var now = _time.GetUtcNow();
        var removed = 0;
        foreach (var (sid, until) in _localDenylist)
            if (until < now && _localDenylist.TryRemove(sid, out _)) removed++;
        return removed;
    }

    public async ValueTask DisposeAsync()
    {
        if (_connection is { IsValueCreated: true })
        {
            try { await (await _connection.Value).DisposeAsync(); }
            catch (Exception) { /* a connection that never opened has nothing to close */ }
        }
    }
}

public static class RedisModule
{
    public static IServiceCollection AddRedisStore(this IServiceCollection services)
    {
        services.AddSingleton<RedisStore>();
        return services;
    }
}
