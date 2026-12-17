using Gwc.Server.Platform.Config;
using Xunit;

namespace Gwc.Server.Tests.Config;

public sealed class GwcOptionsTests
{
    private const string Database = "postgres://u:p@127.0.0.1:5432/gwc_scratch_x";

    private static GwcOptions Parse(params (string Key, string? Value)[] vars)
    {
        var map = vars.ToDictionary(v => v.Key, v => v.Value);
        if (!map.ContainsKey("DATABASE_URL")) map["DATABASE_URL"] = Database;
        if (!map.ContainsKey("NODE_ENV")) map["NODE_ENV"] = "test";
        return GwcOptions.Parse(k => map.GetValueOrDefault(k));
    }

    private static ConfigurationRefusedException Refused(params (string Key, string? Value)[] vars) =>
        Assert.Throws<ConfigurationRefusedException>(() => Parse(vars));

    [Fact]
    public void A_database_url_alone_gives_every_documented_default()
    {
        var o = Parse();
        Assert.Equal(3000, o.Port);
        Assert.Equal(GwcLogLevel.Info, o.LogLevel);
        Assert.False(o.RedisEnabled);
        Assert.Null(o.TrustProxy);
        Assert.Null(o.KeepAliveTimeoutMs);
        Assert.Equal(30_000, o.RequestTimeoutMs);
        Assert.Equal(35_000, o.ConnectionTimeoutMs);
        Assert.Equal(60, o.ServerFaultsPerMinute);
        Assert.Equal(MediaStorageDriver.Local, o.MediaStorageDriver);
        Assert.Equal(26_214_400, o.MediaMaxBytes);
        Assert.Equal(50_000_000, o.MediaMaxPixels);
        Assert.Equal(1_073_741_824, o.MediaAccountQuotaBytes);
        Assert.Equal(587, o.SmtpPort);
        Assert.Equal("B P", o.SmsGlobalOrigin);
        Assert.Equal("us-east-1", o.MediaS3Region);
        Assert.Equal(4, o.MaxConcurrentHashes);
        Assert.Equal(25, o.ShutdownTimeoutSeconds);
        Assert.Null(o.JobsEnabled);                       // unset means "do not schedule", on purpose
        Assert.Equal(new Uri("http://localhost:3000"), o.EffectiveCanonicalOrigin);
    }

    [Fact]
    public void A_missing_database_url_is_the_one_variable_that_is_always_required()
    {
        var e = Assert.Throws<ConfigurationRefusedException>(() => GwcOptions.Parse(k => k == "NODE_ENV" ? "test" : null));
        Assert.Equal("DATABASE_URL", Assert.Single(e.Problems).Variable);
    }

    [Theory]
    [InlineData("PORT", "abc")]
    [InlineData("PORT", "0")]
    [InlineData("PORT", "-1")]
    [InlineData("PORT", "3000.5")]
    [InlineData("PORT", "")]            // Node coerces '' to 0 and refuses it, so an empty number is malformed, not unset
    [InlineData("PORT", "1e3")]
    [InlineData("KEEP_ALIVE_TIMEOUT_MS", "soon")]
    [InlineData("REDIS_ENABLED", "1")]
    [InlineData("REDIS_ENABLED", "yes")]
    [InlineData("REDIS_ENABLED", "TRUE")]
    [InlineData("SMS_DEV_LOG", "on")]
    [InlineData("LOG_LEVEL", "verbose")]
    [InlineData("LOG_LEVEL", "INFO")]
    [InlineData("MEDIA_STORAGE_DRIVER", "gcs")]
    [InlineData("TRUST_PROXY", "true")]  // the one value that lets a client forge X-Forwarded-For
    [InlineData("TRUST_PROXY", "one")]
    [InlineData("TRUST_PROXY", "-1")]
    [InlineData("CANONICAL_ORIGIN", "example.com")]
    [InlineData("CANONICAL_ORIGIN", "ftp://example.com")]
    [InlineData("OLLAMA_HOST", "not a url")]
    [InlineData("APPLE_APP_ID", "short.id")]
    [InlineData("ANDROID_APP_CERT_SHA256", "AB:CD")]
    [InlineData("MEDIA_MAX_BYTES", "big")]
    public void A_malformed_value_is_refused_and_named(string variable, string value)
    {
        var e = Refused((variable, value));
        Assert.Equal(variable, Assert.Single(e.Problems).Variable);
    }

    [Fact]
    public void Every_problem_is_reported_at_once_not_one_per_restart()
    {
        var e = Refused(("PORT", "x"), ("REDIS_ENABLED", "maybe"), ("TRUST_PROXY", "true"), ("LOG_LEVEL", "loud"));
        Assert.Equal(["LOG_LEVEL", "PORT", "REDIS_ENABLED", "TRUST_PROXY"], e.Problems.Select(p => p.Variable).Order());
    }

    [Fact]
    public void No_message_ever_contains_a_value()
    {
        // The values below stand in for a password, a key and a token. A refusal that quoted them would put a secret in a log.
        var e = Refused(("PORT", "SECRET-PORT-VALUE"), ("TRUST_PROXY", "SECRET-PROXY-VALUE"), ("REDIS_ENABLED", "SECRET-FLAG-VALUE"),
            ("DATABASE_URL", Database), ("JWT_PRIVATE_KEY", "SECRET-KEY-VALUE"));
        foreach (var secret in new[] { "SECRET-PORT-VALUE", "SECRET-PROXY-VALUE", "SECRET-FLAG-VALUE", "SECRET-KEY-VALUE", "u:p@" })
            Assert.DoesNotContain(secret, e.Message);
    }

    [Theory]
    [InlineData("false", 0)]
    [InlineData("0", 0)]
    [InlineData("1", 1)]
    [InlineData("2", 2)]
    public void TRUST_PROXY_is_a_hop_count_or_false(string value, int hops) => Assert.Equal(hops, Parse(("TRUST_PROXY", value)).TrustProxy);

    [Fact]
    public void Blank_optional_text_is_unset_like_every_truthiness_check_in_Node()
    {
        var o = Parse(("REDIS_URL", "   "), ("JWT_PRIVATE_KEY", ""), ("CORS_ORIGINS", " , "));
        Assert.Null(o.RedisUrl);
        Assert.Null(o.JwtPrivateKey);
        Assert.Null(o.CorsOrigins);
    }

    [Fact]
    public void Lists_are_split_trimmed_and_emptied_of_blanks()
    {
        var o = Parse(("CORS_ORIGINS", " https://a.example , ,https://b.example "), ("TRUSTED_PROXY_CIDRS", "10.0.0.0/8,192.168.0.0/16"));
        Assert.Equal(["https://a.example", "https://b.example"], o.CorsOrigins);
        Assert.Equal(["10.0.0.0/8", "192.168.0.0/16"], o.TrustedProxyCidrs);
    }

    [Fact]
    public void Certificate_fingerprints_are_upper_cased_and_checked_entry_by_entry()
    {
        var good = string.Join(':', Enumerable.Repeat("ab", 32));
        Assert.Equal([good.ToUpperInvariant()], Parse(("ANDROID_APP_CERT_SHA256", good)).AndroidAppCertSha256);
        Refused(("ANDROID_APP_CERT_SHA256", good + ",nope")); // one bad entry spoils the list
    }

    [Theory]
    [InlineData("production", true, false)]
    [InlineData("development", false, true)]
    [InlineData("test", false, false)]
    public void SMS_DEV_LOG_defaults_on_in_development_only(string node, bool production, bool smsDevLog)
    {
        var o = Parse(("NODE_ENV", node));
        Assert.Equal(production, o.IsProduction);
        Assert.Equal(smsDevLog, o.EffectiveSmsDevLog);
    }

    [Fact]
    public void SMS_DEV_LOG_false_turns_it_off_in_development()
    {
        Assert.False(Parse(("NODE_ENV", "development"), ("SMS_DEV_LOG", "false")).EffectiveSmsDevLog);
        Assert.True(Parse(("NODE_ENV", "test"), ("SMS_DEV_LOG", "true")).EffectiveSmsDevLog);
    }

    [Fact]
    public void KEEP_ALIVE_has_no_production_default_but_has_one_in_development()
    {
        Assert.Null(Parse(("NODE_ENV", "production")).EffectiveKeepAliveTimeoutMs);
        Assert.Equal(72_000, Parse(("NODE_ENV", "development")).EffectiveKeepAliveTimeoutMs);
        Assert.Equal(90_000, Parse(("NODE_ENV", "production"), ("KEEP_ALIVE_TIMEOUT_MS", "90000")).EffectiveKeepAliveTimeoutMs);
    }

    [Fact]
    public void The_mail_sender_and_the_RAG_database_fall_back_the_way_Node_does()
    {
        var o = Parse(("SMTP_USER", "club@example.com"));
        Assert.Equal("club@example.com", o.EffectiveMailFrom);
        Assert.Equal(Database, o.EffectiveRagDatabaseUrl);
        Assert.Equal("rag", Parse(("RAG_DATABASE_URL", "rag")).EffectiveRagDatabaseUrl);
    }
}
