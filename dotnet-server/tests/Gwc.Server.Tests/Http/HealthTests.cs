using System.Net;
using System.Text.Json;
using Gwc.Server.Platform.Health;
using Gwc.Server.Tests.Fixtures;
using Gwc.Server.Tests.Repo;
using Microsoft.Extensions.DependencyInjection;
using Xunit;

namespace Gwc.Server.Tests.Http;

/// <summary>T052 (health half) and T075 against the scratch database: ready when every migration is recorded, and not-ready the moment draining begins.</summary>
public sealed class HealthTests
{
    [Fact]
    public async Task Ready_names_each_dependency_when_every_migration_is_recorded()
    {
        Needs.Require(Need.ScratchDatabase);
        await using var server = await new KestrelFixture().StartAsync();

        using var ready = await server.Client.GetAsync("/health/ready");
        var body = JsonDocument.Parse(await ready.Content.ReadAsStringAsync()).RootElement;
        Assert.Equal(HttpStatusCode.OK, ready.StatusCode);
        Assert.Equal("ready", body.GetProperty("status").GetString());
        Assert.True(body.GetProperty("dependencies").GetProperty("database").GetProperty("ok").GetBoolean());
        Assert.Equal("disabled", body.GetProperty("dependencies").GetProperty("redis").GetProperty("skipped").GetString());
        Assert.Empty(body.GetProperty("dependencies").GetProperty("migrations").GetProperty("pending").EnumerateArray());
    }

    [Fact]
    public async Task Draining_fails_readiness_first_and_liveness_never()
    {
        Needs.Require(Need.ScratchDatabase);
        await using var server = await new KestrelFixture().StartAsync();
        server.Services.GetRequiredService<DrainState>().Begin();

        using var ready = await server.Client.GetAsync("/health/ready");
        Assert.Equal(HttpStatusCode.ServiceUnavailable, ready.StatusCode);
        Assert.True(JsonDocument.Parse(await ready.Content.ReadAsStringAsync()).RootElement.GetProperty("draining").GetBoolean());
        using var live = await server.Client.GetAsync("/health/live");
        Assert.Equal(HttpStatusCode.OK, live.StatusCode);
    }
}
