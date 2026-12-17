namespace Gwc.Server.Platform.Resilience;

/// <summary>
/// What a caller does while a dependency is unavailable. There is no default and no "none": a dependency whose outage behaviour nobody
/// decided is one that propagates a 500 and takes the whole route with it, so <see cref="DependencyPolicy.Unavailable"/> is
/// <c>required</c> and <c>DependencyGate</c> refuses to boot on an undefined value (FR-037).
/// </summary>
public enum Unavailable
{
    /// <summary>A loud, explicit failure. Payments and media derivation: a "ready" asset with no derivatives, or a checkout that proceeds, is worse than a refusal.</summary>
    FailClosed = 1,
    /// <summary>Refuse the request with a retry-later answer; the same one-time code stays valid (SMS).</summary>
    RefuseRetryLater,
    /// <summary>Queue it, so a repeat delivers once (mail).</summary>
    EnqueueForLater,
    /// <summary>An address without coordinates is still a usable record; backfill later (geocoding).</summary>
    SaveWithoutCoordinates,
    /// <summary>Each rate-limit bucket decides: the three read buckets fail open, every other one fails closed (Redis).</summary>
    PerBucketSkipOnError,
    /// <summary>Leave the work pending for the next tick; nothing is lost (push providers).</summary>
    RetryLater,
}

/// <summary>
/// One outbound dependency's circuit-breaker policy (<c>server/src/config/breakers.ts</c>). A breaker answers "is this dependency healthy?",
/// a different question from "how long may this take?" (the timeout) and "how often may this caller ask?" (the rate limit).
/// </summary>
public sealed record DependencyPolicy
{
    public required string Name { get; init; }
    /// <summary>The outbound budget, <c>OUTBOUND[name]</c>. The pipeline's timeout strategy uses it.</summary>
    public required int TimeoutMs { get; init; }
    /// <summary>Node's <c>errorThresholdPercentage</c>; Polly's <c>FailureRatio</c> is this divided by 100.</summary>
    public required int ErrorThresholdPercentage { get; init; }
    /// <summary>Node's <c>volumeThreshold</c>; Polly's <c>MinimumThroughput</c>.</summary>
    public required int VolumeThreshold { get; init; }
    /// <summary>Node's <c>resetTimeout</c>; Polly's <c>BreakDuration</c>.</summary>
    public required TimeSpan ResetTimeout { get; init; }
    public required Unavailable Unavailable { get; init; }
    public required bool RetrySafe { get; init; }
    /// <summary>Why the policy is what it is: the table must stay reviewable.</summary>
    public required string Why { get; init; }
}
