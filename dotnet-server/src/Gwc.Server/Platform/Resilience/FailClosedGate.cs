using Polly;
using Polly.CircuitBreaker;
using Polly.Timeout;

namespace Gwc.Server.Platform.Resilience;

/// <summary>
/// A call to a dependency that has no safe fallback (payments, media derivation). It has NO fallback parameter, on purpose, and a test proves
/// it by reflection: a breaker's usual kindness is a fallback value, and for payments the only safe fallback is a loud failure. Any outage
/// (open breaker, timeout, 5xx) becomes <see cref="DependencyUnavailableException"/>; a business rejection passes through unchanged and
/// does not count toward the breaker.
/// </summary>
public static class FailClosedGate
{
    public static async Task<T> RunAsync<T>(ResiliencePipeline pipeline, string dependency, Func<CancellationToken, ValueTask<T>> operation, CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(pipeline);
        ArgumentNullException.ThrowIfNull(operation);
        try
        {
            return await pipeline.ExecuteAsync(operation, cancellationToken);
        }
        catch (Exception e) when (e is BrokenCircuitException or TimeoutRejectedException or IsolatedCircuitException)
        {
            throw new DependencyUnavailableException(dependency, e);
        }
        catch (Exception e) when (e is not OperationCanceledException && !DependencyFailure.IsBusinessRejection(e) && e is not DependencyUnavailableException)
        {
            throw new DependencyUnavailableException(dependency, e);
        }
    }
}
