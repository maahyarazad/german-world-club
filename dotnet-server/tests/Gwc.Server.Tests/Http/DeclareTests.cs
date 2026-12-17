using Gwc.Server.Generated;
using Gwc.Server.Platform.Budgets;
using Gwc.Server.Platform.Http;
using Gwc.Server.Platform.RateLimiting;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Routing;
using Microsoft.Extensions.DependencyInjection;
using Xunit;

namespace Gwc.Server.Tests.Http;

/// <summary>The route declaration: what <c>Declare</c> attaches, what a posture can and cannot say, and <c>validateAuthConfig</c>'s rules.</summary>
public sealed class DeclareTests
{
    private static readonly RouteClass Class = new() { Name = "member-read" };

    private static readonly Bucket SignIn = new()
    {
        Name = "sign-in-ip", Dimension = BucketDimension.Ip, Max = 100, Window = TimeSpan.FromMinutes(15), OnStoreError = StoreErrorPolicy.FailClosed,
    };

    private static IReadOnlyList<Endpoint> Endpoints(Action<WebApplication> map)
    {
        var app = WebApplication.CreateSlimBuilder().Build();
        map(app);
        return [.. ((IEndpointRouteBuilder)app).DataSources.SelectMany(d => d.Endpoints)];
    }

    [Fact]
    public void Declare_attaches_exactly_one_posture_one_route_class_and_the_buckets_in_order()
    {
        var endpoint = Endpoints(a => a.MapPost("/x", () => "ok").Declare(Posture.Public(), Class, SignIn)).Single();

        Assert.Equal(Audience.Public, endpoint.Metadata.GetMetadata<PostureMetadata>()!.Audience);
        Assert.Single(endpoint.Metadata.GetOrderedMetadata<PostureMetadata>());
        Assert.Equal("member-read", endpoint.Metadata.GetMetadata<RouteClassMetadata>()!.Class.Name);
        Assert.Equal(["sign-in-ip"], endpoint.Metadata.GetMetadata<BucketsMetadata>()!.Buckets.Select(b => b.Name));
    }

    [Fact]
    public void An_endpoint_mapped_without_Declare_has_no_posture_which_is_what_the_gate_refuses()
    {
        // Counter-assertion: the metadata above comes from Declare and from nothing else.
        var endpoint = Endpoints(a => a.MapGet("/x", () => "ok")).Single();

        Assert.Null(endpoint.Metadata.GetMetadata<PostureMetadata>());
        Assert.Null(endpoint.Metadata.GetMetadata<RouteClassMetadata>());
    }

    [Fact]
    public void Declaring_twice_is_an_error_at_build_that_names_the_endpoint()
    {
        var e = Assert.Throws<InvalidOperationException>(() =>
            Endpoints(a => a.MapGet("/twice", () => "ok").Declare(Posture.Public(), Class).Declare(Posture.Member(), Class)));

        Assert.Contains("/twice", e.Message);
        Assert.Contains("twice", e.Message);
    }

    [Fact]
    public void DeclaresContentType_adds_the_content_type_and_is_absent_otherwise()
    {
        var endpoints = Endpoints(a =>
        {
            a.MapGet("/robots.txt", () => "x").Declare(Posture.Public(), Class).DeclaresContentType("text/plain");
            a.MapGet("/page", () => "x").Declare(Posture.Public(), Class);
        });

        Assert.Equal("text/plain", endpoints.Single(e => e.DisplayName!.Contains("robots")).Metadata.GetMetadata<ContentTypeMetadata>()!.ContentType);
        Assert.Null(endpoints.Single(e => e.DisplayName!.Contains("page")).Metadata.GetMetadata<ContentTypeMetadata>());
        Assert.Throws<ArgumentException>(() => WebApplication.CreateSlimBuilder().Build().MapGet("/y", () => "x").DeclaresContentType(" "));
    }

    [Fact]
    public void The_factories_build_the_posture_each_audience_means()
    {
        Assert.Equal(Audience.Public, Posture.Public().Metadata.Audience);
        Assert.Equal(Audience.Merchant, Posture.Merchant().Metadata.Audience);
        Assert.Equal(Audience.Partner, Posture.Partner().Metadata.Audience);
        Assert.True(Posture.AnyStaff().Metadata.AnyStaff);

        var staff = Posture.Staff(PermissionModule.Settings, PermissionFlag.Read).Metadata;
        Assert.Equal((Audience.Staff, PermissionModule.Settings, PermissionFlag.Read), (staff.Audience, staff.Module!.Value, staff.Flag!.Value));

        var member = Posture.Member(Lifts.Onboarding | Lifts.City, MemberPermission.ThreadModerate).Metadata;
        Assert.True(member.Onboarding);
        Assert.False(member.Profiling);
        Assert.True(member.City);
        Assert.Equal(MemberPermission.ThreadModerate, member.Requires);
    }

    [Fact]
    public void A_member_posture_that_lifts_nothing_says_nothing_and_an_empty_set_is_refused()
    {
        var plain = Posture.Member().Metadata;

        Assert.False(plain.Onboarding || plain.Profiling || plain.City);
        Assert.Empty(plain.Validate());
        // "onboarding: false" is an omission spelled out, so there is no way to write it.
        Assert.Throws<ArgumentException>(() => Posture.Member(default(Lifts)));
    }

    [Fact]
    public void Every_valid_factory_posture_validates()
    {
        foreach (var posture in new[] { Posture.Public(), Posture.Member(), Posture.Member(Lifts.Profiling), Posture.Staff(PermissionModule.Settings, PermissionFlag.Edit), Posture.AnyStaff(), Posture.Merchant(), Posture.Partner() })
            Assert.Empty(posture.Metadata.Validate());
    }

    public static TheoryData<string, PostureMetadata, string> Invalid() => new()
    {
        { "unknown audience", new PostureMetadata { Audience = (Audience)99 }, "audience must be one of" },
        { "staff without a module", new PostureMetadata { Audience = Audience.Staff, Flag = PermissionFlag.Read }, "known module" },
        { "staff without a flag", new PostureMetadata { Audience = Audience.Staff, Module = PermissionModule.Settings }, "one of read | write" },
        { "staff with an unknown module", new PostureMetadata { Audience = Audience.Staff, Module = (PermissionModule)999, Flag = PermissionFlag.Read }, "known module" },
        { "anyStaff with a module", new PostureMetadata { Audience = Audience.Staff, AnyStaff = true, Module = PermissionModule.Settings }, "must not also declare" },
        { "module on a public route", new PostureMetadata { Audience = Audience.Public, Module = PermissionModule.Settings }, "only meaningful on a staff route" },
        { "anyStaff on a member route", new PostureMetadata { Audience = Audience.Member, AnyStaff = true }, "anyStaff is only meaningful" },
        { "onboarding on a merchant route", new PostureMetadata { Audience = Audience.Merchant, Onboarding = true }, "onboarding must be true" },
        { "profiling on a staff route", new PostureMetadata { Audience = Audience.Staff, AnyStaff = true, Profiling = true }, "profiling must be true" },
        { "city on a public route", new PostureMetadata { Audience = Audience.Public, City = true }, "city must be true" },
        { "requires on a public route", new PostureMetadata { Audience = Audience.Public, Requires = MemberPermission.ThreadModerate }, "requires must name" },
    };

    [Theory, MemberData(nameof(Invalid))]
    public void Each_rule_of_validateAuthConfig_refuses_its_case(string name, PostureMetadata posture, string expected)
    {
        var problems = posture.Validate();

        Assert.True(problems.Any(p => p.Contains(expected, StringComparison.Ordinal)), $"{name}: expected a problem containing '{expected}', got [{string.Join("; ", problems)}]");
    }
}
