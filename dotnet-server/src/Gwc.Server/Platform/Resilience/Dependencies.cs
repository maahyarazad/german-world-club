using Gwc.Server.Platform.Budgets;

namespace Gwc.Server.Platform.Resilience;

/// <summary>
/// The nine breaker policies of <c>server/src/config/breakers.ts</c>, with the same thresholds and the same reasons. Timeouts come from
/// <see cref="OutboundBudgets"/> so the two tables cannot disagree. Compared with the recorded table by <c>FailClosedGateTests</c>.
/// </summary>
public static class Dependencies
{
    private static DependencyPolicy Make(string name, string budget, int errorPct, int volume, int resetMs, Unavailable unavailable, bool retrySafe, string why) => new()
    {
        Name = name,
        TimeoutMs = OutboundBudgets.Ms[budget],
        ErrorThresholdPercentage = errorPct,
        VolumeThreshold = volume,
        ResetTimeout = TimeSpan.FromMilliseconds(resetMs),
        Unavailable = unavailable,
        RetrySafe = retrySafe,
        Why = why,
    };

    public static DependencyPolicy Payments { get; } = Make("payments", "payments", 50, 10, 60_000, Unavailable.FailClosed, false,
        "No fallback may let checkout proceed: free cards and event seats");
    public static DependencyPolicy Sms { get; } = Make("sms", "sms", 50, 20, 30_000, Unavailable.RefuseRetryLater, true,
        "Refuse sign-in with otp-unavailable; the same code stays valid");
    public static DependencyPolicy Mail { get; } = Make("mail", "mail", 60, 20, 60_000, Unavailable.EnqueueForLater, true,
        "Queued by message id, so a repeat delivers once");
    public static DependencyPolicy Geocoding { get; } = Make("geocoding", "geocoding", 50, 10, 120_000, Unavailable.SaveWithoutCoordinates, true,
        "An address without coordinates is still a usable record; backfill later");
    public static DependencyPolicy Redis { get; } = Make("redis", "redis", 50, 50, 10_000, Unavailable.PerBucketSkipOnError, true,
        "The limiter's own dependency must not become the outage");
    public static DependencyPolicy MediaImage { get; } = Make("mediaImage", "mediaImage", 50, 10, 30_000, Unavailable.FailClosed, true,
        "Content-addressed, so a retry after recovery writes identical bytes");
    public static DependencyPolicy MediaVideo { get; } = Make("mediaVideo", "mediaVideoJob", 50, 5, 60_000, Unavailable.FailClosed, true,
        "A failed transcode sets failed + reason, never a stuck processing row");
    public static DependencyPolicy PushExpo { get; } = Make("pushExpo", "pushExpo", 50, 5, 60_000, Unavailable.RetryLater, true,
        "A push that can't be delivered now can wait; nothing is lost");
    public static DependencyPolicy PushFcm { get; } = Make("pushFcm", "pushFcm", 50, 10, 60_000, Unavailable.RetryLater, true,
        "A push that can't be delivered now can wait; nothing is lost");

    public static IReadOnlyList<DependencyPolicy> All { get; } = [Payments, Sms, Mail, Geocoding, Redis, MediaImage, MediaVideo, PushExpo, PushFcm];

    public static DependencyPolicy? ByName(string name) => All.FirstOrDefault(p => string.Equals(p.Name, name, StringComparison.Ordinal));
}
