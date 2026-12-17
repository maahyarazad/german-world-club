using Gwc.Server.Platform.Audit;
using Gwc.Server.Platform.Config;
using Gwc.Server.Platform.Caching;
using Gwc.Server.Platform.Cqrs;
using Gwc.Server.Platform.Errors;
using Gwc.Server.Platform.Gates;
using Gwc.Server.Platform.Http;
using Gwc.Server.Platform.Http.Json;
using Gwc.Server.Platform.Logging;
using Gwc.Server.Platform;
using Gwc.Server.Platform.Persistence;

namespace Gwc.Server;

/// <summary>
/// The whole composition, in one method, so that the real process (<c>Program</c>) and the tests (<c>KestrelFixture</c>) build the same
/// server: configuration, services, middleware, endpoints, gates. It returns the application un-started. Program runs it; a test starts it
/// on an ephemeral loopback port.
/// <para>
/// It sits at the root of the project, beside <c>Program</c>, and not in <c>Platform/</c>, because it is the one place that must know the
/// platform AND the features (it registers and maps every domain's endpoints). <c>Platform</c> never references <c>Features</c>
/// (slice-conventions rule 3, <c>PlatformIndependenceTests</c>), so the composition root is outside it.
/// </para>
/// </summary>
public static class ServerHost
{
    /// <param name="args">The command line (<c>--urls</c> and the like).</param>
    /// <param name="configure">Runs after the host's own configuration sources and BEFORE the options are parsed, so a test can add an
    /// in-memory source that outranks the environment, and can register test-only services. Production passes nothing.</param>
    /// <param name="mapTestEndpoints">Maps endpoints AFTER the real ones and BEFORE the boot gates, so a test endpoint is held to the same
    /// posture, budget and dependency rules as every other route. Production passes nothing.</param>
    public static WebApplication Build(string[] args, Action<WebApplicationBuilder>? configure = null, Action<WebApplication>? mapTestEndpoints = null)
    {
        var (builder, options) = Prepare(args, configure, environmentName: null);
        if (!string.Equals(builder.Environment.EnvironmentName, options.EnvironmentName, StringComparison.Ordinal))
        {
            // The environment is decided by the configuration (ASPNETCORE_ENVIRONMENT, else NODE_ENV, the .env file, a test's own source),
            // and the configuration is only readable once the builder exists. Assigning builder.Environment.EnvironmentName afterwards does
            // not reach the IHostEnvironment the framework reads (IsDevelopment() stayed false for a Development configuration), so the
            // builder is made again, told the answer. The first one is never built; `configure` is written to run on any fresh builder.
            (builder, options) = Prepare(args, configure, options.EnvironmentName);
        }
        // Before a port is bound or a service built: a configuration that is well-formed and unsafe is refused here (T054).
        ConfigValidator.Validate(options);

        // A scoped service captured by a singleton, or a registration that cannot be built, is a start-up failure in EVERY environment,
        // not only in Development where ASP.NET turns it on by default.
        builder.Host.UseDefaultServiceProvider(static serviceProvider =>
        {
            serviceProvider.ValidateScopes = true;
            serviceProvider.ValidateOnBuild = true;
        });

        builder.AddGwcLogging(options);
        builder.Services.AddSingleton(options);
        builder.Services.AddSingleton<UlidFactory>();
        builder.Services.AddGwcJson();
        builder.Services.AddCqrs();
        builder.Services.AddGwcErrors();
        builder.Services.AddGwcForwardedHeaders(options);
        builder.Services.AddGwcCaching();
        builder.Services.AddSingleton<LegacyRedirectTable>();
        builder.Services.AddAudit();
        // PROVISIONAL: the tightest handler deadline decides the database's statement_timeout. T071 replaces this number with the one derived
        // from the route classes (public-page, 3000 ms today) and tests that the two agree.
        builder.Services.AddPersistence(options, tightestDeadlineMs: 3000);

        var app = builder.Build();
        app.AnnounceLifetime(options);
        Pipeline.Build(app);
        // The feature endpoints are mapped here, one call per domain, from T078 on.
        mapTestEndpoints?.Invoke(app);
        BootGates.Run(app);
        return app;
    }

    private static (WebApplicationBuilder Builder, GwcOptions Options) Prepare(string[] args, Action<WebApplicationBuilder>? configure, string? environmentName)
    {
        var builder = WebApplication.CreateBuilder(new WebApplicationOptions
        {
            Args = args,
            ContentRootPath = Directory.GetCurrentDirectory(),
            EnvironmentName = environmentName,
        });

        // The host's .env ranks LOWEST: below the process environment (a supervised service's real environment is the deployment's decision,
        // the file is a convenience; the same rule as node --env-file-if-exists), below the command line, below whatever a test adds.
        builder.Configuration.Sources.Insert(0, EnvFileLoader.Source(EnvFileLoader.ReadFile(builder.Environment.ContentRootPath)));
        configure?.Invoke(builder);

        return (builder, GwcOptions.Parse(name => builder.Configuration[name]));
    }
}
