using GermanWorldClub.Shared.Contracts;
using Gwc.Server.Generated;
using Gwc.Server.Platform.Budgets;
using Gwc.Server.Platform.Gates;
using Gwc.Server.Platform.Http;
using Gwc.Server.Tests.Fixtures;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Routing;
using Microsoft.AspNetCore.Routing.Patterns;
using Microsoft.AspNetCore.Builder;
using Xunit;

namespace Gwc.Server.Tests.Gates;

/// <summary>T037: an endpoint with no posture, or an invalid one, stops boot, naming <c>METHOD /pattern</c> (Principle II; <c>validateAuthConfig</c> of <c>11-rbac.ts</c>).</summary>
public sealed class PostureGateTests
{
    private static Endpoint Make(string pattern, PostureMetadata? posture, bool routeClass = true)
    {
        var items = new List<object> { new HttpMethodMetadata(["GET"]) };
        if (posture is not null) items.Add(posture);
        if (routeClass) items.Add(new RouteClassMetadata(RouteClasses.MemberRead));
        return new RouteEndpoint(static _ => Task.CompletedTask, RoutePatternFactory.Parse(pattern), 0, new EndpointMetadataCollection(items), pattern);
    }

    private static PostureMetadata Valid(Posture p) => p.Metadata;

    [Fact]
    public void An_endpoint_with_no_declaration_is_named_by_method_and_pattern()
    {
        var problems = PostureGate.Problems([Make("/x", null), Make("/ok", Valid(Posture.Public()))]);
        var single = Assert.Single(problems);
        Assert.StartsWith("GET /x ", single, StringComparison.Ordinal);
    }

    [Fact]
    public void Each_validateAuthConfig_rule_is_applied()
    {
        var staff = Valid(Posture.Staff(PermissionModule.Admins, PermissionFlag.Read));
        var bad = new[]
        {
            staff with { Module = (PermissionModule)999 },                       // an unknown module
            staff with { Flag = (PermissionFlag)999 },                            // an unknown flag
            Valid(Posture.AnyStaff()) with { Module = PermissionModule.Admins },  // anyStaff plus a module
            Valid(Posture.Merchant()) with { Onboarding = true },                 // onboarding off a member route
            Valid(Posture.Partner()) with { Profiling = true },
            Valid(Posture.Staff(PermissionModule.Admins, PermissionFlag.Read)) with { City = true },
        };
        foreach (var posture in bad)
            Assert.NotEmpty(PostureGate.Problems([Make("/bad", posture)]));
    }

    [Fact]
    public void A_fully_declared_set_passes_and_a_missing_route_class_does_not()
    {
        Assert.Empty(PostureGate.Problems(
        [
            Make("/a", Valid(Posture.Public())), Make("/b", Valid(Posture.Member(Lifts.Onboarding | Lifts.City))),
            Make("/c", Valid(Posture.Staff(PermissionModule.Admins, PermissionFlag.Edit))), Make("/d", Valid(Posture.AnyStaff())),
            Make("/e", Valid(Posture.Merchant())), Make("/f", Valid(Posture.Partner())),
        ]));
        Assert.NotEmpty(PostureGate.Problems([Make("/g", Valid(Posture.Public()), routeClass: false)]));
    }

    [Fact]
    public async Task The_real_boot_refuses_an_undeclared_map_and_names_it()
    {
        var e = await Assert.ThrowsAsync<BootRefusedException>(async () =>
        {
            await using var refused = await new KestrelFixture().WithTestEndpoints(static app => app.MapGet("/test/undeclared", static () => Results.Ok())).StartAsync();
        });
        Assert.Contains("GET /test/undeclared", e.Message, StringComparison.Ordinal);

        // Counter-assertion: the same map, declared, boots.
        await using var ok = await new KestrelFixture().WithTestEndpoints(static app =>
            app.MapGet("/test/declared", static () => Results.Ok()).Declare(Posture.Public(), RouteClasses.PublicPage)).StartAsync();
        using var response = await ok.Client.GetAsync("/test/declared");
        Assert.Equal(System.Net.HttpStatusCode.OK, response.StatusCode);
    }
}
