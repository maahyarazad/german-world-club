using System.Net;
using Gwc.Server.Platform.Budgets;
using Gwc.Server.Platform.Http;
using Gwc.Server.Tests.Fixtures;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Http;
using Microsoft.Extensions.DependencyInjection;
using Xunit;

namespace Gwc.Server.Tests.Kestrel;

/// <summary>T047: under pressure a normal route is refused fast with <c>Retry-After: 10</c> while the health probes keep answering; without pressure nothing is shed.</summary>
public sealed class LoadSheddingTests
{
    private sealed class Switch : IPressureSource
    {
        public volatile bool Pressured;
        public PressureSample Sample() => new(Pressured ? 1_000_000 : 0, 0, 0);
    }

    private static KestrelFixture Server(Switch pressure) => new KestrelFixture()
        .WithServices(s => s.AddSingleton<IPressureSource>(pressure))
        .WithTestEndpoints(static app => app.MapGet("/test/work", static () => Results.Ok()).Declare(Posture.Public(), RouteClasses.PublicPage));

    [Fact]
    public async Task A_starved_pool_sheds_normal_routes_and_still_answers_the_probes()
    {
        var pressure = new Switch { Pressured = true };
        await using var server = await Server(pressure).StartAsync();

        using var shed = await server.Client.GetAsync("/test/work");
        Assert.Equal(HttpStatusCode.ServiceUnavailable, shed.StatusCode);
        Assert.Equal("10", shed.Headers.GetValues("Retry-After").Single());
        Assert.Contains("service-unavailable", await shed.Content.ReadAsStringAsync(), StringComparison.Ordinal);

        using var live = await server.Client.GetAsync("/health/live");
        Assert.Equal(HttpStatusCode.OK, live.StatusCode);
        // Readiness is exempt too: it answers from its own checks (not-ready here, because the test database is unreachable), and says it is shedding.
        using var ready = await server.Client.GetAsync("/health/ready");
        var body = await ready.Content.ReadAsStringAsync();
        Assert.Contains("\"shedding\":true", body, StringComparison.Ordinal);
        Assert.NotEqual(shed.Headers.GetValues("Retry-After").Single() + "x", body);
    }

    [Fact]
    public async Task Without_pressure_nothing_is_shed()
    {
        await using var server = await Server(new Switch()).StartAsync();
        using var response = await server.Client.GetAsync("/test/work");
        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
    }
}
