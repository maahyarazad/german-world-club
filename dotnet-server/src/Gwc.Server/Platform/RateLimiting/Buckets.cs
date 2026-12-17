namespace Gwc.Server.Platform.RateLimiting;

/// <summary>
/// The 17 buckets of <c>server/src/config/rate-limits.ts</c>. A bucket is NOT a quota: a 429 means "retry later and it will work"; a
/// business quota lives in PostgreSQL (<c>Counters.cs</c>). Only the three read buckets fail open when Redis is unreachable, and every
/// other bucket fails closed: a lockout that stops holding when the store is down is a bypass. <c>BudgetGateTests</c> compares this
/// table with the recorded one.
/// </summary>
public static class Buckets
{
    private static Bucket Make(string name, BucketDimension dimension, int max, TimeSpan window, StoreErrorPolicy onStoreError) =>
        new() { Name = name, Dimension = dimension, Max = max, Window = window, OnStoreError = onStoreError };

    private static readonly TimeSpan Minute = TimeSpan.FromMinutes(1);
    private static readonly TimeSpan Hour = TimeSpan.FromHours(1);

    public static Bucket PublicRead { get; } = Make("public-read", BucketDimension.Ip, 300, Minute, StoreErrorPolicy.FailOpen);
    public static Bucket SignInIp { get; } = Make("sign-in-ip", BucketDimension.Ip, 100, TimeSpan.FromMinutes(15), StoreErrorPolicy.FailClosed);
    public static Bucket SignInAccount { get; } = Make("sign-in-account", BucketDimension.Account, 5, TimeSpan.FromMinutes(15), StoreErrorPolicy.FailClosed);
    public static Bucket OtpSend { get; } = Make("otp-send", BucketDimension.Phone, 60, Hour, StoreErrorPolicy.FailClosed);
    public static Bucket OtpVerify { get; } = Make("otp-verify", BucketDimension.Challenge, 60, TimeSpan.FromMinutes(10), StoreErrorPolicy.FailClosed);
    public static Bucket Register { get; } = Make("register", BucketDimension.Ip, 60, Hour, StoreErrorPolicy.FailClosed);
    public static Bucket EmailCodeSend { get; } = Make("email-code-send", BucketDimension.Account, 5, Hour, StoreErrorPolicy.FailClosed);
    public static Bucket PasswordReset { get; } = Make("password-reset", BucketDimension.Account, 3, Hour, StoreErrorPolicy.FailClosed);
    public static Bucket PasswordResetSms { get; } = Make("password-reset-sms", BucketDimension.Phone, 3, Hour, StoreErrorPolicy.FailClosed);
    public static Bucket PasswordResetIp { get; } = Make("password-reset-ip", BucketDimension.Ip, 20, Hour, StoreErrorPolicy.FailClosed);
    public static Bucket Refresh { get; } = Make("refresh", BucketDimension.Session, 60, Hour, StoreErrorPolicy.FailClosed);
    public static Bucket MemberApi { get; } = Make("member-api", BucketDimension.Account, 600, Minute, StoreErrorPolicy.FailOpen);
    public static Bucket AdminApi { get; } = Make("admin-api", BucketDimension.Account, 1200, Minute, StoreErrorPolicy.FailOpen);
    public static Bucket WriteHeavy { get; } = Make("write-heavy", BucketDimension.Account, 60, Minute, StoreErrorPolicy.FailClosed);
    public static Bucket Upload { get; } = Make("upload", BucketDimension.Account, 30, Hour, StoreErrorPolicy.FailClosed);
    public static Bucket Messages { get; } = Make("messages", BucketDimension.Account, 120, Minute, StoreErrorPolicy.FailClosed);
    public static Bucket RagAsk { get; } = Make("rag-ask", BucketDimension.Ip, 10, Minute, StoreErrorPolicy.FailClosed);

    public static IReadOnlyList<Bucket> All { get; } =
    [
        PublicRead, SignInIp, SignInAccount, OtpSend, OtpVerify, Register, EmailCodeSend, PasswordReset, PasswordResetSms,
        PasswordResetIp, Refresh, MemberApi, AdminApi, WriteHeavy, Upload, Messages, RagAsk,
    ];

    public static Bucket? ByName(string name) => All.FirstOrDefault(b => string.Equals(b.Name, name, StringComparison.Ordinal));

    /// <summary>User agents that are never limited on a public route: search engines and link-preview bots (the recorded <c>crawlerAllowlist</c>).</summary>
    public static IReadOnlyList<string> CrawlerAllowlist { get; } =
        ["Googlebot", "bingbot", "DuckDuckBot", "Applebot", "facebookexternalhit", "Twitterbot", "LinkedInBot", "Slackbot", "WhatsApp", "TelegramBot"];
}
