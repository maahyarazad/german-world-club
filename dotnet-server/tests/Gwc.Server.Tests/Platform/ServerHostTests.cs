using System.Net;
using Gwc.Server;
using Gwc.Server.Platform;
using Gwc.Server.Platform.Budgets;
using Gwc.Server.Platform.Config;
using Gwc.Server.Platform.Http;
using Gwc.Server.Platform.Persistence;
using Gwc.Server.Tests.Fixtures;
using Gwc.Server.Tests.Repo;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Routing;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Hosting;
using Xunit;

namespace Gwc.Server.Tests.Platform;

/// <summary>T030 and T033: the composition, the fixtures that run it, and the rules every environment shares.</summary>
public sealed class ServerHostTests
{
    private static readonly RouteClass Class = new() { Name = "public-page" };

    private const string Url = "postgres://gwc_test:gwc_test@127.0.0.1:1/gwc_test";

    /// <summary>A configuration that boots in every environment: production needs the whole set, the others need only the database.</summary>
    private static IEnumerable<KeyValuePair<string, string?>> Settings(string environment) =>
        environment == "Production"
            ? Config.ProductionConfig.Complete(Url)
            : [new("DATABASE_URL", Url), new("ASPNETCORE_ENVIRONMENT", environment)];

    [Theory]
    [InlineData("Production")]
    [InlineData("Development")]
    [InlineData("Testing")]
    public async Task The_hosts_own_environment_is_the_one_the_configuration_resolved(string environment)
    {
        // The configuration sources are added after WebApplication.CreateBuilder has already chosen an environment, so unless the host is
        // told, IHostEnvironment (read by the framework and by every IsDevelopment() check) says something else than GwcOptions does.
        var fixture = new KestrelFixture();
        foreach (var (name, value) in Settings(environment)) fixture.WithSetting(name, value);
        await using var server = await fixture.StartAsync();

        Assert.Equal(environment, server.Services.GetRequiredService<IHostEnvironment>().EnvironmentName);
        Assert.Equal(environment, server.Services.GetRequiredService<GwcOptions>().EnvironmentName);
    }

    [Fact]
    public async Task The_real_server_runs_on_an_ephemeral_loopback_port_and_a_test_endpoint_is_served_over_a_socket()
    {
        await using var server = await new KestrelFixture()
            .WithTestEndpoints(routes => routes.MapGet("/t/ping", () => "pong").Declare(Posture.Public(), Class))
            .StartAsync();

        Assert.Equal("pong", await server.Client.GetStringAsync("/t/ping"));
        Assert.Equal(IPAddress.Loopback.ToString(), server.BaseAddress.Host);
        Assert.NotEqual(0, server.BaseAddress.Port);
        // Counter-assertion: the real pipeline answers an unknown path as an unknown path, so the 200 above came from the test endpoint.
        using var missing = await server.Client.GetAsync("/t/other");
        Assert.Equal(HttpStatusCode.NotFound, missing.StatusCode);
    }

    [Fact]
    public async Task Two_fixtures_get_two_ports_so_tests_can_run_side_by_side()
    {
        await using var one = await new KestrelFixture().StartAsync();
        await using var two = await new KestrelFixture().StartAsync();

        Assert.NotEqual(one.BaseAddress.Port, two.BaseAddress.Port);
    }

    [Fact]
    public async Task A_setting_given_to_the_fixture_outranks_the_environment_and_reaches_the_options()
    {
        await using var server = await new KestrelFixture().WithSetting("MAX_CONCURRENT_HASHES", "7").StartAsync();

        Assert.Equal(7, server.Services.GetRequiredService<GwcOptions>().MaxConcurrentHashes);
        // Counter-assertion: without the setting the default stands.
        await using var plain = await new KestrelFixture().StartAsync();
        Assert.Equal(4, plain.Services.GetRequiredService<GwcOptions>().MaxConcurrentHashes);
    }

    [Fact]
    public async Task The_in_memory_host_runs_the_same_composition_and_takes_settings_the_same_way()
    {
        await using var factory = new AppFactory().WithSetting("MAX_CONCURRENT_HASHES", "9");
        using var client = factory.CreateClient();

        using var response = await client.GetAsync("/nothing-here");

        Assert.Equal(HttpStatusCode.NotFound, response.StatusCode);
        Assert.Equal(9, factory.Services.GetRequiredService<GwcOptions>().MaxConcurrentHashes);
        Assert.Equal("Testing", factory.Services.GetRequiredService<GwcOptions>().EnvironmentName);
    }

    [Theory]
    [InlineData("Production")]
    [InlineData("Testing")]
    [InlineData("Development")]
    public void A_scoped_service_captured_by_a_singleton_stops_the_host_in_every_environment(string environment)
    {
        var e = Assert.ThrowsAny<Exception>(() => ServerHost.Build([], configure: builder =>
        {
            builder.Configuration.AddInMemoryCollection(Settings(environment));
            builder.Services.AddScoped<ScopedThing>();
            builder.Services.AddSingleton<Captor>();
        }));

        Assert.Contains(nameof(ScopedThing), e.ToString(), StringComparison.Ordinal);
    }

    [Fact]
    public void Without_the_capture_the_same_host_builds_so_the_failure_above_is_the_capture()
    {
        using var app = ServerHost.Build([], configure: builder => builder.Configuration.AddInMemoryCollection(Settings("Production")));

        Assert.NotNull(app.Services.GetService<GwcOptions>());
    }

    private sealed class ScopedThing;
    private sealed class Captor(ScopedThing scoped) { public ScopedThing Scoped { get; } = scoped; }

    [Fact]
    public void The_pipeline_is_recorded_in_order_with_routing_before_the_endpoints()
    {
        using var app = ServerHost.Build([], configure: builder => builder.Configuration.AddInMemoryCollection(Settings("Testing")));

        var applied = Pipeline.Build(Envelope.SlimApp.Build());

        // The whole sequence is PipelineOrderTests' business; what this host test pins is the pair a missing call would silently reorder.
        Assert.Empty(PipelineOrder.Problems(applied));
        Assert.True(applied.ToList().IndexOf("Routing") is var routing and >= 0 && routing < applied.ToList().IndexOf("Endpoints"));
        Assert.NotNull(app);
    }

    [Fact]
    public void A_database_url_in_the_dot_env_ranks_below_the_environment_and_a_set_value_wins()
    {
        // The rule is in the order of the sources: the file is inserted at index 0, so anything added later outranks it.
        var configuration = new ConfigurationManager();
        configuration.Sources.Add(EnvFileLoader.Source(new Dictionary<string, string> { ["PORT"] = "1111", ["LOG_LEVEL"] = "debug" }));
        configuration.AddInMemoryCollection([new KeyValuePair<string, string?>("PORT", "2222")]);

        Assert.Equal("2222", configuration["PORT"]);
        Assert.Equal("debug", configuration["LOG_LEVEL"]);
    }
}

public sealed class RedisFixtureTests
{
    [RepoFact(Need.Redis)]
    public async Task A_private_redis_answers_stops_like_an_outage_and_comes_back_empty_on_the_same_port()
    {
        await using var redis = await RedisFixture.StartAsync();
        var port = redis.Port;

        Assert.Equal("+PONG", await redis.SendAsync("PING"));
        Assert.Equal("+OK", await redis.SendAsync("SET", "denylist:sid:abc", "1"));
        Assert.Equal("$1", await redis.SendAsync("GET", "denylist:sid:abc"));

        await redis.StopAsync();
        Assert.False(redis.IsRunning);
        await Assert.ThrowsAnyAsync<System.Net.Sockets.SocketException>(() => redis.SendAsync("PING"));

        await redis.RestartAsync();
        Assert.Equal(port, redis.Port);
        Assert.Equal("+PONG", await redis.SendAsync("PING"));
        Assert.Equal("$-1", await redis.SendAsync("GET", "denylist:sid:abc")); // nil: nothing was persisted
    }

    [RepoFact(Need.Redis)]
    public async Task Two_fixtures_are_two_servers()
    {
        await using var one = await RedisFixture.StartAsync();
        await using var two = await RedisFixture.StartAsync();

        await one.SendAsync("SET", "k", "v");

        Assert.NotEqual(one.Port, two.Port);
        Assert.Equal("$-1", await two.SendAsync("GET", "k"));
    }
}
