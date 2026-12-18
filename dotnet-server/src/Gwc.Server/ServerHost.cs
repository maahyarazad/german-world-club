using Gwc.Server.Platform.Authz;
using Gwc.Server.Platform.Integrations;
using Gwc.Server.Features.Auth.Csrf;
using Gwc.Server.Features.Auth.PasswordReset.ConfirmCode;
using Gwc.Server.Features.Auth.PasswordReset.ConfirmLink;
using Gwc.Server.Features.Auth.PasswordReset.RequestCode;
using Gwc.Server.Features.Auth.PasswordReset.RequestLink;
using Gwc.Server.Features.Auth.Refresh;
using Gwc.Server.Features.Auth.ResendOtp;
using Gwc.Server.Features.Auth.Session;
using Gwc.Server.Features.Auth.SignOut;
using Gwc.Server.Features.Auth.SignIn;
using Gwc.Server.Features.Auth.VerifyOtp;
using Microsoft.Extensions.DependencyInjection.Extensions;
using Gwc.Server.Platform.Audit;
using Gwc.Server.Platform.Budgets;
using Gwc.Server.Platform.Health;
using Gwc.Server.Platform.RateLimiting;
using Gwc.Server.Platform.Resilience;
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
        builder.Services.ConfigureHttpJsonOptions(static json =>
            json.SerializerOptions.TypeInfoResolver = System.Text.Json.Serialization.Metadata.JsonTypeInfoResolver.Combine(json.SerializerOptions.TypeInfoResolver, FeatureJsonContext.Default));
        builder.Services.AddCqrs();
        builder.Services.AddGwcErrors();
        builder.Services.AddGwcForwardedHeaders(options);
        builder.Services.AddGwcCaching();
        builder.Services.AddGwcAuth(options);
        builder.Services.AddGwcSms(options);
        builder.Services.AddGwcMail();
        builder.Services.AddSingleton<LegacyRedirectTable>();
        builder.Services.AddAudit();
        // The tightest handler deadline decides the database's statement_timeout, as in Node (db/pool.ts): derived from the route classes, never a second number.
        builder.Services.AddPersistence(options, tightestDeadlineMs: RouteClasses.TightestDeadlineMs);
        builder.Services.AddDependencyPipelines();
        builder.Services.AddRedisStore();
        builder.Services.AddRateLimiting(options);
        builder.Services.AddGwcCompression();
        builder.Services.AddSingleton<DrainState>();
        // TryAdd: a test host registers its own sources first (configure runs before this) and must win.
        builder.Services.TryAddSingleton<IPressureSource, RuntimePressure>();
        builder.Services.AddSingleton(PressureLimits.Default);
        builder.WebHost.ConfigureKestrel(kestrel => RequestTimeoutSetup.ConfigureKestrel(kestrel, options));
        // Loopback only unless told otherwise: the proxy in front is the public face, and an unconfigured server must not listen on every interface.
        if (string.IsNullOrEmpty(builder.Configuration["urls"]) && string.IsNullOrEmpty(builder.Configuration["ASPNETCORE_URLS"]))
            builder.WebHost.UseUrls($"http://127.0.0.1:{options.Port}");

        var app = builder.Build();
        app.AnnounceLifetime(options);
        // Readiness fails the moment shutdown begins, before the drain, so the load balancer stops sending work to a process that is stopping (FR-046).
        app.Lifetime.ApplicationStopping.Register(app.Services.GetRequiredService<DrainState>().Begin);
        var applied = Pipeline.Build(app);
        if (PipelineOrder.Problems(applied) is { Count: > 0 } misordered) throw new BootRefusedException("PipelineOrder", misordered);

        // The platform's own endpoints, then the feature endpoints, one call per domain.
        app.MapHealth();
        var auth = app.MapGroup("/auth");
        auth.MapCsrf();
        auth.MapSignIn();
        auth.MapVerifyOtp();
        auth.MapResendOtp();
        auth.MapRefresh();
        auth.MapMemberSignOut();
        auth.MapStaffSignOut();
        auth.MapMerchantSignOut();
        auth.MapPartnerSignOut();
        auth.MapMe();
        auth.MapStaffMe();
        auth.MapSession();
        auth.MapMerchantSession();
        auth.MapPartnerSession();
        auth.MapRequestLink();
        auth.MapRequestCode();
        auth.MapConfirmCode();
        auth.MapConfirmLink();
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
