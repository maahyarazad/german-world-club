using Gwc.Server.Platform.Persistence;
using Microsoft.Extensions.Logging;

namespace Gwc.Server.Platform.RateLimiting;

/// <summary>
/// One acquire against one bucket, shared by both stages. It is where <c>OnStoreError</c> is applied: fail-open buckets (<c>public-read</c>,
/// <c>member-api</c>, <c>admin-api</c>) let the request through when Redis is down, every other bucket refuses it.
/// </summary>
public sealed class RateLimitEngine(IFixedWindowLimiter limiter, ILogger<RateLimitEngine> logger)
{
    public enum Outcome { Allowed, Limited, StoreDownRefuse }

    public async ValueTask<(Outcome Outcome, WindowDecision Decision)> AcquireAsync(Bucket bucket, string key, CancellationToken cancellationToken)
    {
        try
        {
            var decision = await limiter.HitAsync(bucket, key, cancellationToken);
            return (decision.Allowed ? Outcome.Allowed : Outcome.Limited, decision);
        }
        catch (RedisUnavailableException)
        {
            logger.LogWarning("RATE_LIMIT_STORE_DOWN bucket {Bucket} {Policy}", bucket.Name, bucket.OnStoreError);
            return (bucket.OnStoreError == StoreErrorPolicy.FailOpen ? Outcome.Allowed : Outcome.StoreDownRefuse, default);
        }
    }
}
