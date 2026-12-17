using System.Net;

namespace Gwc.Server.Platform.Resilience;

/// <summary>A dependency answered, and the answer was "no" (a declined card, a malformed destination): a business outcome, never a failure of the dependency.</summary>
public sealed class DependencyRejectedException(string dependency, int status, string? code = null)
    : Exception($"{dependency} rejected the request with {status}")
{
    public string Dependency { get; } = dependency;
    public int Status { get; } = status;
    public string? Code { get; } = code;
}

/// <summary>The breaker is open, or the dependency timed out or answered 5xx. Mapped to <c>503 service-unavailable</c>; carries no cause text.</summary>
public sealed class DependencyUnavailableException(string dependency, Exception? inner = null)
    : Exception($"{dependency} is unavailable", inner)
{
    public string Dependency { get; } = dependency;
}

/// <summary>
/// The shared <c>errorFilter</c> of <c>breakers.ts</c> and the load-bearing detail of FR-036: which errors must NOT count toward a breaker.
/// A declined card, an invalid phone number, or any 4xx is a business outcome. Without this a busy evening of legitimately declined cards trips
/// the payment breaker and takes payments down for everyone, an outage manufactured by the protection itself (SC-012).
/// </summary>
public static class DependencyFailure
{
    public static bool IsBusinessRejection(Exception exception)
    {
        ArgumentNullException.ThrowIfNull(exception);
        return exception switch
        {
            DependencyRejectedException r => r.Status is >= 400 and < 500 || r.Code is "CARD_DECLINED" or "DeviceNotRegistered" or "UNREGISTERED",
            HttpRequestException { StatusCode: { } status } => (int)status is >= 400 and < 500,
            _ => false,
        };
    }

    /// <summary>What the circuit breaker counts: everything except a business rejection and the caller's own cancellation.</summary>
    public static bool CountsAgainstBreaker(Exception exception) =>
        !IsBusinessRejection(exception) && exception is not OperationCanceledException { InnerException: null } and not TaskCanceledException { InnerException: null }
        || exception is Polly.Timeout.TimeoutRejectedException;

    internal static HttpStatusCode? StatusOf(Exception e) => (e as HttpRequestException)?.StatusCode;
}
