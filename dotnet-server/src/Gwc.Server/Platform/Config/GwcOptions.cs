using System.Globalization;
using System.Text.RegularExpressions;

namespace Gwc.Server.Platform.Config;

public enum GwcLogLevel { Silent, Fatal, Error, Warn, Info, Debug, Trace }

public enum MediaStorageDriver { Local, S3 }

/// <summary>
/// Every variable in <c>specs/052-dotnet-server/contracts/configuration.md</c> §1, typed. The names are Node's, so the
/// host's <c>.env</c> keeps working. This class parses and types; it does NOT decide what production requires (that is
/// the boot gate, T054), so a value is never refused here for being absent, only for being malformed.
/// An unset optional variable is <c>null</c>: "not set" and "set to the default" are different facts to a boot gate.
/// </summary>
public sealed class GwcOptions
{
    // ---------------------------------------------------------------- environment
    public required string EnvironmentName { get; init; }
    public bool IsProduction => EnvironmentName == "Production";
    public bool IsDevelopment => EnvironmentName == "Development";
    public bool IsTesting => EnvironmentName == "Testing";

    // ---------------------------------------------------------------- process
    /// <summary><c>PORT</c>.</summary>
    public int Port { get; init; } = 3000;
    /// <summary><c>LOG_LEVEL</c>.</summary>
    public GwcLogLevel LogLevel { get; init; } = GwcLogLevel.Info;
    /// <summary><c>DATABASE_URL</c>. Never log or print it: it carries the password.</summary>
    public required string DatabaseUrl { get; init; }

    // ---------------------------------------------------------------- Redis and tokens
    public bool RedisEnabled { get; init; }
    public string? RedisUrl { get; init; }
    public string? JwtPrivateKey { get; init; }
    public string? JwtPublicKey { get; init; }

    // ---------------------------------------------------------------- deployment preconditions
    public Uri? CanonicalOrigin { get; init; }
    /// <summary>What the process treats as its own origin: the configured one, else <c>http://localhost:{PORT}</c> (Node's default).</summary>
    public Uri EffectiveCanonicalOrigin => CanonicalOrigin ?? new Uri(string.Create(CultureInfo.InvariantCulture, $"http://localhost:{Port}"));
    public IReadOnlyList<string>? CorsOrigins { get; init; }
    /// <summary><c>TRUST_PROXY</c>: null when unset, 0 for <c>false</c> (trust nobody), otherwise the number of proxy hops. The literal <c>true</c> is refused.</summary>
    public int? TrustProxy { get; init; }
    /// <summary><c>KEEP_ALIVE_TIMEOUT_MS</c> exactly as set. There is no production default (spec Q4).</summary>
    public int? KeepAliveTimeoutMs { get; init; }
    /// <summary>The value to use: the one set, else Node's 72000 outside production, else none (the boot gate refuses that).</summary>
    public int? EffectiveKeepAliveTimeoutMs => KeepAliveTimeoutMs ?? (IsProduction ? null : 72_000);
    public int RequestTimeoutMs { get; init; } = 30_000;
    public int ConnectionTimeoutMs { get; init; } = 35_000;
    public int ServerFaultsPerMinute { get; init; } = 60;

    // ---------------------------------------------------------------- media
    public MediaStorageDriver MediaStorageDriver { get; init; } = MediaStorageDriver.Local;
    public string MediaLocalPath { get; init; } = "./var/media";
    public string FileStoragePath { get; init; } = "./file_storage";
    public long MediaMaxBytes { get; init; } = 26_214_400;
    public long MediaMaxPixels { get; init; } = 50_000_000;
    public long MediaAccountQuotaBytes { get; init; } = 1_073_741_824;
    public string? MediaS3Bucket { get; init; }
    public string? MediaS3Endpoint { get; init; }
    public string MediaS3Region { get; init; } = "us-east-1";
    public string? MediaS3AccessKeyId { get; init; }
    public string? MediaS3SecretAccessKey { get; init; }

    // ---------------------------------------------------------------- SMS
    public string? SmsGlobalApiKey { get; init; }
    public string? SmsGlobalApiSecret { get; init; }
    public string SmsGlobalOrigin { get; init; } = "B P";
    public bool? SmsDevLog { get; init; }
    /// <summary>On when set to true; unset means on in development only. The boot gate refuses it on in production.</summary>
    public bool EffectiveSmsDevLog => SmsDevLog ?? IsDevelopment;
    public string? SmsBlockedCountries { get; init; }
    public string? SmsAllowedCountries { get; init; }

    // ---------------------------------------------------------------- mail
    public string? SmtpHost { get; init; }
    public int SmtpPort { get; init; } = 587;
    public string? SmtpUser { get; init; }
    public string? SmtpPass { get; init; }
    public string? MailFrom { get; init; }
    public string? EffectiveMailFrom => MailFrom ?? SmtpUser;

    // ---------------------------------------------------------------- push
    public string? ExpoAccessToken { get; init; }
    public string? FcmServiceAccountFile { get; init; }
    public string? FcmProjectId { get; init; }
    public string? FcmClientEmail { get; init; }
    public string? FcmPrivateKey { get; init; }

    // ---------------------------------------------------------------- app links
    public string AppleAppId { get; init; } = "YQFY6269ZL.com.buenapublica.germanworldclub";
    public string AndroidAppPackage { get; init; } = "com.buenapublica.germanworldclub";
    public IReadOnlyList<string> AndroidAppCertSha256 { get; init; } = [];

    // ---------------------------------------------------------------- retrieval-augmented answering
    public string? RagDatabaseUrl { get; init; }
    public string EffectiveRagDatabaseUrl => RagDatabaseUrl ?? DatabaseUrl;
    public string? AnthropicApiKey { get; init; }
    public Uri OllamaHost { get; init; } = new("http://host.docker.internal:11434");
    public string RagModel { get; init; } = "claude-sonnet-4-5";
    public string RagEmbedModel { get; init; } = "nomic-embed-text";

    // ---------------------------------------------------------------- new in dotnet-server
    /// <summary><c>JOBS_ENABLED</c>: unset means "do not schedule", on purpose (jobs.md §4).</summary>
    public bool? JobsEnabled { get; init; }
    public string? FfmpegPath { get; init; }
    public string? ClientDistPath { get; init; }
    public IReadOnlyList<string> TrustedProxyCidrs { get; init; } = [];
    public int MaxConcurrentHashes { get; init; } = 4;
    public int ShutdownTimeoutSeconds { get; init; } = 25;
    public bool GwcOpenApiBuild { get; init; }

    /// <summary>
    /// Reads every variable through <paramref name="lookup"/> (a missing one is <c>null</c>). Every malformed value is
    /// collected and thrown together as one <see cref="ConfigurationRefusedException"/>, so one restart shows them all.
    /// </summary>
    public static GwcOptions Parse(Func<string, string?> lookup)
    {
        var environment = EnvFileLoader.ResolveEnvironmentName(lookup);
        var r = new Reader(lookup);

        var options = new GwcOptions
        {
            EnvironmentName = environment,
            Port = r.Int("PORT", 3000),
            LogLevel = r.Enum("LOG_LEVEL", GwcLogLevel.Info),
            DatabaseUrl = r.Required("DATABASE_URL"),

            RedisEnabled = r.Bool("REDIS_ENABLED") ?? false,
            RedisUrl = r.Text("REDIS_URL"),
            JwtPrivateKey = r.Text("JWT_PRIVATE_KEY"),
            JwtPublicKey = r.Text("JWT_PUBLIC_KEY"),

            CanonicalOrigin = r.HttpUrl("CANONICAL_ORIGIN"),
            CorsOrigins = r.List("CORS_ORIGINS") is { Count: > 0 } cors ? cors : null,
            TrustProxy = r.TrustProxy("TRUST_PROXY"),
            KeepAliveTimeoutMs = r.OptionalInt("KEEP_ALIVE_TIMEOUT_MS"),
            RequestTimeoutMs = r.Int("REQUEST_TIMEOUT_MS", 30_000),
            ConnectionTimeoutMs = r.Int("CONNECTION_TIMEOUT_MS", 35_000),
            ServerFaultsPerMinute = r.Int("SERVER_FAULTS_PER_MINUTE", 60),

            MediaStorageDriver = r.Enum("MEDIA_STORAGE_DRIVER", MediaStorageDriver.Local),
            MediaLocalPath = r.Text("MEDIA_LOCAL_PATH") ?? "./var/media",
            FileStoragePath = r.Text("FILE_STORAGE_PATH") ?? "./file_storage",
            MediaMaxBytes = r.Long("MEDIA_MAX_BYTES", 26_214_400),
            MediaMaxPixels = r.Long("MEDIA_MAX_PIXELS", 50_000_000),
            MediaAccountQuotaBytes = r.Long("MEDIA_ACCOUNT_QUOTA_BYTES", 1_073_741_824),
            MediaS3Bucket = r.Text("MEDIA_S3_BUCKET"),
            MediaS3Endpoint = r.Text("MEDIA_S3_ENDPOINT"),
            MediaS3Region = r.Text("MEDIA_S3_REGION") ?? "us-east-1",
            MediaS3AccessKeyId = r.Text("MEDIA_S3_ACCESS_KEY_ID"),
            MediaS3SecretAccessKey = r.Text("MEDIA_S3_SECRET_ACCESS_KEY"),

            SmsGlobalApiKey = r.Text("SMSGLOBAL_API_KEY"),
            SmsGlobalApiSecret = r.Text("SMSGLOBAL_API_SECRET"),
            SmsGlobalOrigin = r.Text("SMSGLOBAL_ORIGIN") ?? "B P",
            SmsDevLog = r.Bool("SMS_DEV_LOG"),
            SmsBlockedCountries = r.Text("SMS_BLOCKED_COUNTRIES"),
            SmsAllowedCountries = r.Text("SMS_ALLOWED_COUNTRIES"),

            SmtpHost = r.Text("SMTP_HOST"),
            SmtpPort = r.Int("SMTP_PORT", 587),
            SmtpUser = r.Text("SMTP_USER"),
            SmtpPass = r.Text("SMTP_PASS"),
            MailFrom = r.Text("MAIL_FROM"),

            ExpoAccessToken = r.Text("EXPO_ACCESS_TOKEN"),
            FcmServiceAccountFile = r.Text("FCM_SERVICE_ACCOUNT_FILE"),
            FcmProjectId = r.Text("FCM_PROJECT_ID"),
            FcmClientEmail = r.Text("FCM_CLIENT_EMAIL"),
            FcmPrivateKey = r.Text("FCM_PRIVATE_KEY"),

            AppleAppId = r.Pattern("APPLE_APP_ID", Patterns.AppleAppId(), "must be <Team ID>.<bundle id>, for example ABCDE12345.com.example.app") ?? "YQFY6269ZL.com.buenapublica.germanworldclub",
            AndroidAppPackage = r.Text("ANDROID_APP_PACKAGE") ?? "com.buenapublica.germanworldclub",
            AndroidAppCertSha256 = r.Sha256Fingerprints("ANDROID_APP_CERT_SHA256"),

            RagDatabaseUrl = r.Text("RAG_DATABASE_URL"),
            AnthropicApiKey = r.Text("ANTHROPIC_API_KEY"),
            OllamaHost = r.HttpUrl("OLLAMA_HOST") ?? new Uri("http://host.docker.internal:11434"),
            RagModel = r.Text("RAG_MODEL") ?? "claude-sonnet-4-5",
            RagEmbedModel = r.Text("RAG_EMBED_MODEL") ?? "nomic-embed-text",

            JobsEnabled = r.Bool("JOBS_ENABLED"),
            FfmpegPath = r.Text("FFMPEG_PATH"),
            ClientDistPath = r.Text("CLIENT_DIST_PATH"),
            TrustedProxyCidrs = r.List("TRUSTED_PROXY_CIDRS") ?? [],
            MaxConcurrentHashes = r.Int("MAX_CONCURRENT_HASHES", 4),
            ShutdownTimeoutSeconds = r.Int("SHUTDOWN_TIMEOUT_SECONDS", 25),
            GwcOpenApiBuild = r.Bool("GWC_OPENAPI_BUILD") ?? false,
        };

        if (r.Problems.Count > 0) throw new ConfigurationRefusedException(r.Problems);
        return options;
    }

    /// <summary>Collects problems instead of throwing on the first, and never puts a value into a message.</summary>
    private sealed class Reader(Func<string, string?> lookup)
    {
        public List<ConfigProblem> Problems { get; } = [];

        private void Bad(string variable, string reason) => Problems.Add(new ConfigProblem(variable, reason));

        /// <summary>Unset and blank are the same thing, as they are to every truthiness check in the Node code.</summary>
        public string? Text(string name) => lookup(name) is { } v && !string.IsNullOrWhiteSpace(v) ? v.Trim() : null;

        public string Required(string name)
        {
            var v = Text(name);
            if (v is null) Bad(name, "is required");
            return v ?? "";
        }

        public int Int(string name, int fallback) => OptionalInt(name) ?? fallback;

        /// <summary>A positive whole number, as Node's <c>z.coerce.number().int().positive()</c>. An empty value is not "unset" for a number: Node refuses it too.</summary>
        public int? OptionalInt(string name)
        {
            var raw = lookup(name);
            if (raw is null) return null;
            if (int.TryParse(raw.Trim(), NumberStyles.None, CultureInfo.InvariantCulture, out var n) && n > 0) return n;
            Bad(name, "must be a positive whole number");
            return null;
        }

        public long Long(string name, long fallback)
        {
            var raw = lookup(name);
            if (raw is null) return fallback;
            if (long.TryParse(raw.Trim(), NumberStyles.None, CultureInfo.InvariantCulture, out var n) && n > 0) return n;
            Bad(name, "must be a positive whole number");
            return fallback;
        }

        /// <summary>Exactly <c>true</c> or <c>false</c>, as Node's <c>z.enum(['true','false'])</c>: <c>1</c> and <c>yes</c> are refused, not guessed.</summary>
        public bool? Bool(string name)
        {
            var raw = lookup(name);
            if (raw is null) return null;
            switch (raw.Trim())
            {
                case "true": return true;
                case "false": return false;
                default:
                    Bad(name, "must be exactly true or false");
                    return null;
            }
        }

        /// <summary>The wire spelling is lower case (<c>warn</c>, <c>s3</c>); a member matches when its lower-cased name equals the value exactly.</summary>
        public T Enum<T>(string name, T fallback) where T : struct, Enum
        {
            var raw = lookup(name);
            if (raw is null) return fallback;
            foreach (var member in System.Enum.GetValues<T>())
                if (string.Equals(member.ToString().ToLowerInvariant(), raw.Trim(), StringComparison.Ordinal))
                    return member;
            Bad(name, "must be one of " + string.Join(", ", System.Enum.GetNames<T>().Select(n => n.ToLowerInvariant())));
            return fallback;
        }

        public Uri? HttpUrl(string name)
        {
            var v = Text(name);
            if (v is null) return null;
            if (Uri.TryCreate(v, UriKind.Absolute, out var uri) && uri.Scheme is "http" or "https") return uri;
            Bad(name, "must be an absolute http or https URL");
            return null;
        }

        public IReadOnlyList<string>? List(string name)
        {
            var v = Text(name);
            return v is null ? null : v.Split(',').Select(s => s.Trim()).Where(s => s.Length > 0).ToList();
        }

        public string? Pattern(string name, Regex pattern, string reason)
        {
            var v = Text(name);
            if (v is null) return null;
            if (pattern.IsMatch(v)) return v;
            Bad(name, reason);
            return null;
        }

        /// <summary>A hop count or <c>false</c>. <c>true</c> lets a client forge X-Forwarded-For and bypass every limit, so it is refused outright.</summary>
        public int? TrustProxy(string name)
        {
            var v = Text(name);
            if (v is null) return null;
            if (v == "false") return 0;
            if (Patterns.Digits().IsMatch(v) && int.TryParse(v, NumberStyles.None, CultureInfo.InvariantCulture, out var hops)) return hops;
            Bad(name, "must be a hop count (for example 1) or false, never true");
            return null;
        }

        public IReadOnlyList<string> Sha256Fingerprints(string name)
        {
            var entries = (lookup(name) ?? "").Split(',').Select(s => s.Trim().ToUpperInvariant()).Where(s => s.Length > 0).ToList();
            if (entries.Any(e => !Patterns.Sha256Fingerprint().IsMatch(e))) Bad(name, "every entry must be a colon-separated SHA-256 fingerprint");
            return entries;
        }
    }
}

internal static partial class Patterns
{
    // \z, not $: .NET's $ also matches before a trailing newline (see the request-id patterns in Constants.g.cs).
    [GeneratedRegex(@"^[A-Z0-9]{10}\.[A-Za-z0-9.-]+\z")] public static partial Regex AppleAppId();
    [GeneratedRegex(@"^([0-9A-F]{2}:){31}[0-9A-F]{2}\z")] public static partial Regex Sha256Fingerprint();
    [GeneratedRegex(@"^[0-9]+\z")] public static partial Regex Digits();
}
