using Gwc.Server.Platform.Persistence;
using StackExchange.Redis;

namespace Gwc.Server.Platform.RateLimiting;

/// <summary>
/// The Redis window: one Lua script, so the increment and its expiry are atomic (a crash between INCR and PEXPIRE would otherwise leave a key that
/// never expires and locks an account out for good). The expiry is set on the first hit, and re-set if the key somehow has none.
/// A store failure is thrown as <see cref="RedisUnavailableException"/> and the CALLER applies the bucket's <c>OnStoreError</c>: this class has
/// no opinion on whether a lockout may stop holding while Redis is down.
/// </summary>
public sealed class RedisFixedWindowLimiter(RedisStore redis) : IFixedWindowLimiter
{
    private const string Script = """
        local count = redis.call('INCR', KEYS[1])
        if count == 1 then redis.call('PEXPIRE', KEYS[1], ARGV[1]) end
        local ttl = redis.call('PTTL', KEYS[1])
        if ttl < 0 then redis.call('PEXPIRE', KEYS[1], ARGV[1]); ttl = tonumber(ARGV[1]) end
        return {count, ttl}
        """;

    public async ValueTask<WindowDecision> HitAsync(Bucket bucket, string key, CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(bucket);
        var windowMs = (long)bucket.Window.TotalMilliseconds;
        var reply = await redis.RunAsync(async db =>
            (RedisResult[]?)await db.ScriptEvaluateAsync(Script, [(RedisKey)("fastify-rate-limit-" + key)], [(RedisValue)windowMs]) ?? [], cancellationToken);
        var count = (long)reply[0];
        var ttlMs = (long)reply[1];
        return Decide(bucket, count, ttlMs);
    }

    internal static WindowDecision Decide(Bucket bucket, long count, long ttlMs) =>
        new(count <= bucket.Max, bucket.Max, (int)Math.Max(0, bucket.Max - count), (int)Math.Max(1, (ttlMs + 999) / 1000));
}
