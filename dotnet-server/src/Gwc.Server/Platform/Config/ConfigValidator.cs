using Gwc.Server.Platform.Http;

namespace Gwc.Server.Platform.Config;

/// <summary>
/// What production requires and what no environment accepts, ported rule for rule from <c>server/src/config/env.ts</c> (configuration.md §2).
/// <see cref="GwcOptions.Parse"/> refuses a malformed value; this refuses a configuration that is well-formed and unsafe: a deployment that
/// would boot, serve traffic and quietly be wrong (no proxy trust declared, per-instance rate limits, a revoked session alive until it expires).
/// Every problem is collected and thrown together, each naming the variable and the rule and never a value, because a value may be a key.
/// </summary>
public static class ConfigValidator
{
    public static void Validate(GwcOptions options) => Validate(options, File.Exists);

    /// <param name="fileExists">Injected so the FCM key-file rule can be tested without a file on disk.</param>
    public static void Validate(GwcOptions options, Func<string, bool> fileExists)
    {
        ArgumentNullException.ThrowIfNull(options);
        var problems = Problems(options, fileExists);
        if (problems.Count > 0) throw new ConfigurationRefusedException(problems);
    }

    public static IReadOnlyList<ConfigProblem> Problems(GwcOptions o, Func<string, bool> fileExists)
    {
        var problems = new List<ConfigProblem>();

        if (o.IsProduction)
        {
            Require(problems, "CANONICAL_ORIGIN", o.CanonicalOrigin is not null, "is required in production: it is the one origin every public URL and redirect uses");
            Require(problems, "TRUST_PROXY", o.TrustProxy is not null, "is required in production: set the number of proxy hops in front of the process, or false for none; there is no safe default");
            Require(problems, "KEEP_ALIVE_TIMEOUT_MS", o.KeepAliveTimeoutMs is not null, "is required in production: it must exceed the proxy's idle timeout, and no default is safe for every proxy");
            Require(problems, "REDIS_URL", !string.IsNullOrWhiteSpace(o.RedisUrl), "is required in production");
            Require(problems, "JWT_PRIVATE_KEY", !string.IsNullOrWhiteSpace(o.JwtPrivateKey), "is required in production");
            Require(problems, "JWT_PUBLIC_KEY", !string.IsNullOrWhiteSpace(o.JwtPublicKey), "is required in production");
            Require(problems, "EXPO_ACCESS_TOKEN", !string.IsNullOrWhiteSpace(o.ExpoAccessToken), "is required in production");
            Require(problems, "REDIS_ENABLED", o.RedisEnabled, "must be true in production: per-instance limits and an in-memory denylist multiply every limit by the instance count and let a revoked session live out its token");
            Require(problems, "SMS_DEV_LOG", o.SmsDevLog != true, "must not be on in production: it prints one-time codes to the log");
        }

        Require(problems, "REDIS_URL", !o.RedisEnabled || !string.IsNullOrWhiteSpace(o.RedisUrl), "is required when REDIS_ENABLED is true");
        Require(problems, "CONNECTION_TIMEOUT_MS", o.ConnectionTimeoutMs > o.RequestTimeoutMs, "must be greater than REQUEST_TIMEOUT_MS, or a connection is closed before its request's deadline can answer");

        foreach (var cidr in o.TrustedProxyCidrs)
            if (ForwardedHeadersSetup.ProblemWith(cidr) is { } problem) problems.Add(new ConfigProblem("TRUSTED_PROXY_CIDRS", problem));

        var inline = new[] { o.FcmProjectId, o.FcmClientEmail, o.FcmPrivateKey };
        if (!string.IsNullOrWhiteSpace(o.FcmServiceAccountFile))
        {
            if (!fileExists(o.FcmServiceAccountFile))
                problems.Add(new ConfigProblem("FCM_SERVICE_ACCOUNT_FILE", $"cannot be read at '{o.FcmServiceAccountFile}'"));
        }
        else
        {
            var set = inline.Count(v => !string.IsNullOrWhiteSpace(v));
            if (set is > 0 and < 3)
                problems.Add(new ConfigProblem("FCM_PROJECT_ID", "FCM_PROJECT_ID, FCM_CLIENT_EMAIL and FCM_PRIVATE_KEY are all-or-nothing: some are set and some are not"));
        }

        return problems;
    }

    private static void Require(List<ConfigProblem> into, string variable, bool satisfied, string reason)
    {
        if (!satisfied && !into.Any(p => p.Variable == variable && p.Reason == reason)) into.Add(new ConfigProblem(variable, reason));
    }
}
