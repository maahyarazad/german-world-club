namespace Gwc.Server.Platform.RateLimiting;

/// <summary>
/// A verified crawler is never throttled (FR-041, SC-014). The check is exactly <c>server/src/plugins/07-rate-limit.ts</c>'s: the user-agent CONTAINS
/// one of the names. That is spoofable, and it is recorded as a known weakness in <c>research.md</c> section 1; it is deliberately not "fixed" here,
/// because a different answer would be a behaviour change this port does not get to make. It applies to every bucket (Node's allowList is global).
/// </summary>
public static class CrawlerAllowList
{
    public static bool Allows(string? userAgent)
    {
        if (string.IsNullOrEmpty(userAgent)) return false;
        foreach (var name in Buckets.CrawlerAllowlist)
            if (userAgent.Contains(name, StringComparison.Ordinal)) return true;
        return false;
    }
}
