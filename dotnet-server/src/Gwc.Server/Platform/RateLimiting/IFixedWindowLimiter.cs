namespace Gwc.Server.Platform.RateLimiting;

/// <summary>The outcome of counting one request against one bucket's window. <see cref="ResetSeconds"/> is whole seconds, rounded up, as <c>ratelimit-reset</c> and <c>retry-after</c> carry it.</summary>
public readonly record struct WindowDecision(bool Allowed, int Limit, int Remaining, int ResetSeconds);

/// <summary>
/// A fixed window per key, the same algorithm the Node plugin uses (<c>@fastify/rate-limit</c>: INCR, then PEXPIRE on the first hit). Two
/// implementations: Redis for production (so a limit holds across instances) and an in-memory twin for development and test.
/// </summary>
public interface IFixedWindowLimiter
{
    /// <exception cref="Persistence.RedisUnavailableException">The store cannot be reached. <c>OnStoreError</c> of the bucket decides what the caller does.</exception>
    ValueTask<WindowDecision> HitAsync(Bucket bucket, string key, CancellationToken cancellationToken);
}
