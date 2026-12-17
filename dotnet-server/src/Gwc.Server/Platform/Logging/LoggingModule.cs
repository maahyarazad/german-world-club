using Gwc.Server.Platform.Config;
using Microsoft.AspNetCore.Http.Features;
using Microsoft.AspNetCore.Routing;
using Microsoft.Extensions.Hosting;
using Serilog;
using ILogger = Microsoft.Extensions.Logging.ILogger;
using Serilog.Events;
using Serilog.Formatting.Compact;

namespace Gwc.Server.Platform.Logging;

/// <summary>
/// Serilog, the only logging pipeline (research D22): one JSON object per line on stdout, the supervisor owns the file. Everything the host
/// writes goes through it: Kestrel, EF Core, the CQRS pipeline, the request log and our own messages, all as <see cref="ILogger"/>
/// calls into one sink. Redaction is central: <see cref="LogScrubber"/> removes sensitive property names at any depth and
/// <see cref="ScrubbingFormatter"/> scrubs the finished line.
/// </summary>
public static class LoggingModule
{
    /// <summary><c>LOG_LEVEL</c> to Serilog's. <c>silent</c> is "no sink at all" and has no level, which is the point.</summary>
    public static LogEventLevel? Map(GwcLogLevel level) => level switch
    {
        GwcLogLevel.Silent => null,
        GwcLogLevel.Fatal => LogEventLevel.Fatal,
        GwcLogLevel.Error => LogEventLevel.Error,
        GwcLogLevel.Warn => LogEventLevel.Warning,
        GwcLogLevel.Info => LogEventLevel.Information,
        GwcLogLevel.Debug => LogEventLevel.Debug,
        GwcLogLevel.Trace => LogEventLevel.Verbose,
        _ => LogEventLevel.Information,
    };

    public static WebApplicationBuilder AddGwcLogging(this WebApplicationBuilder builder, GwcOptions options)
    {
        ArgumentNullException.ThrowIfNull(builder);
        ArgumentNullException.ThrowIfNull(options);
        // A test registers a LogOutput instance before this runs; production registers none and the server writes to stdout.
        var output = builder.Services.Select(static d => d.ImplementationInstance).OfType<LogOutput>().LastOrDefault();
        var logger = ConfigureLogger(new LoggerConfiguration(), options, output?.Writer).CreateLogger();
        // Handed over built, not configured by a callback: the host then registers Serilog.ILogger and the diagnostic context over THIS
        // logger, which the request log needs, and it never touches Serilog's static Log.Logger (two servers in one process, two test
        // fixtures, would overwrite each other's). The host disposes it, which flushes it.
        builder.Host.UseSerilog(logger, dispose: true);
        return builder;
    }

    /// <summary>The whole logger configuration, public so a test can build the real one over its own writer.</summary>
    public static LoggerConfiguration ConfigureLogger(LoggerConfiguration configuration, GwcOptions options, TextWriter? output)
    {
        var level = Map(options.LogLevel);
        configuration.MinimumLevel.Is(level ?? LogEventLevel.Fatal);

        // Above debug, the framework's own chatter is held to warnings: its per-request lines are replaced by ours, and EF's SQL text is a
        // debug-level fact. "debug" and "trace" mean everything, framework included. The host's start-up lines ("Now listening on") stay.
        if (level is > LogEventLevel.Debug)
        {
            configuration
                .MinimumLevel.Override("Microsoft", LogEventLevel.Warning)
                .MinimumLevel.Override("Microsoft.Hosting.Lifetime", LogEventLevel.Information)
                .MinimumLevel.Override("System", LogEventLevel.Warning);
        }

        configuration
            .Enrich.FromLogContext()
            .Enrich.With<RequestLogContextEnricher>()
            .Enrich.WithProperty("Application", "gwc-dotnet")
            .Enrich.WithProperty("Environment", options.EnvironmentName)
            .Enrich.WithProperty("Pid", Environment.ProcessId)
            // Last, so it also scrubs what the enrichers above added.
            .Enrich.With<LogScrubber>();

        if (level is not null)
            configuration.WriteTo.Sink(new WriterSink(new ScrubbingFormatter(new RenderedCompactJsonFormatter()), () => output ?? Console.Out));
        return configuration;
    }

    /// <summary>
    /// One line per request: method, URL with the search text masked, route pattern, status, timing and (from the log context) the request id.
    /// Never headers or bodies, which carry tokens. A 5xx is an error, a probe is debug (an orchestrator asks every few seconds), the rest info.
    /// </summary>
    public static WebApplication UseGwcRequestLogging(this WebApplication app)
    {
        ArgumentNullException.ThrowIfNull(app);
        app.UseSerilogRequestLogging(options =>
        {
            // The middleware writes to Serilog's STATIC logger unless told otherwise, and this server never assigns that one (two servers in
            // one process would overwrite each other's): hand it the host's own, or the request line is silently dropped.
            options.Logger = app.Services.GetService<Serilog.ILogger>();
            options.MessageTemplate = "HTTP {RequestMethod} {RequestUrl} responded {StatusCode} in {Elapsed:0.0} ms";
            options.GetLevel = static (context, _, exception) =>
                exception is not null || context.Response.StatusCode >= 500 ? LogEventLevel.Error
                : context.Request.Path.StartsWithSegments("/health", StringComparison.OrdinalIgnoreCase) ? LogEventLevel.Debug
                : LogEventLevel.Information;
            options.GetMessageTemplateProperties = static (context, _, elapsed, statusCode) =>
            [
                new LogEventProperty("RequestMethod", new ScalarValue(context.Request.Method)),
                new LogEventProperty("RequestUrl", new ScalarValue(QueryMasker.Mask(RawUrl(context)))),
                new LogEventProperty("StatusCode", new ScalarValue(statusCode)),
                new LogEventProperty("Elapsed", new ScalarValue(elapsed)),
            ];
            options.EnrichDiagnosticContext = static (diagnostics, context) =>
                diagnostics.Set("RouteUrl", (context.GetEndpoint() as RouteEndpoint)?.RoutePattern.RawText);
        });
        return app;
    }

    private static string RawUrl(HttpContext context) =>
        context.Features.Get<IHttpRequestFeature>()?.RawTarget is { Length: > 0 } raw ? raw : $"{context.Request.Path}{context.Request.QueryString}";

    /// <summary>One line when the server is listening and one when it is asked to stop: what it is, where it listens, and the non-secret settings that decide how it behaves.</summary>
    public static void AnnounceLifetime(this WebApplication app, GwcOptions options)
    {
        ArgumentNullException.ThrowIfNull(app);
        ArgumentNullException.ThrowIfNull(options);
        var log = app.Services.GetRequiredService<ILoggerFactory>().CreateLogger("Gwc.Server.Lifetime");
        app.Lifetime.ApplicationStarted.Register(() => LifetimeLog.Started(log, options.EnvironmentName, string.Join(',', app.Urls),
            options.RedisEnabled, options.TrustProxy, options.EffectiveKeepAliveTimeoutMs, options.JobsEnabled ?? false));
        app.Lifetime.ApplicationStopping.Register(() => LifetimeLog.Stopping(log));
        app.Lifetime.ApplicationStopped.Register(() => LifetimeLog.Stopped(log));
    }
}

internal static partial class LifetimeLog
{
    [LoggerMessage(EventId = 100, Level = LogLevel.Information, Message = "GWC_STARTED environment {EnvironmentName} listening on {Urls} (redis {RedisEnabled}, trust-proxy hops {TrustProxy}, keep-alive {KeepAliveMs} ms, jobs {JobsEnabled})")]
    public static partial void Started(ILogger logger, string environmentName, string urls, bool redisEnabled, int? trustProxy, int? keepAliveMs, bool jobsEnabled);

    [LoggerMessage(EventId = 101, Level = LogLevel.Information, Message = "GWC_STOPPING draining in-flight requests")]
    public static partial void Stopping(ILogger logger);

    [LoggerMessage(EventId = 102, Level = LogLevel.Information, Message = "GWC_STOPPED")]
    public static partial void Stopped(ILogger logger);
}
