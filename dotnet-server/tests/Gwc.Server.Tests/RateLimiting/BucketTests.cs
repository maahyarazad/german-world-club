using System.Net;
using Gwc.Server.Platform.Budgets;
using Gwc.Server.Platform.Http;
using Gwc.Server.Platform.Persistence;
using Gwc.Server.Platform.RateLimiting;
using Gwc.Server.Tests.Fixtures;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Http;
using Microsoft.Extensions.DependencyInjection;
using Xunit;

namespace Gwc.Server.Tests.RateLimiting;

/// <summary>
/// T044 on a real socket with TEST-ONLY endpoints, each declared with one real bucket, so no User Story 2 route is needed. The store is the in-memory twin
/// (<c>REDIS_ENABLED</c> is off in the test environment); the store-down behaviour is proved with a limiter that throws, which is exactly what a dead Redis looks like to the engine.
/// </summary>
public sealed class BucketTests
{
    private static KestrelFixture Server(IFixedWindowLimiter? limiter = null) => new KestrelFixture()
        .WithServices(s => { if (limiter is not null) s.AddSingleton(limiter); })
        .WithTestEndpoints(static app =>
        {
            app.MapPost("/test/sign-in", static () => Results.Ok()).Declare(Posture.Public(), RouteClasses.Auth, Buckets.SignInIp, Buckets.SignInAccount);
            app.MapGet("/test/public", static () => Results.Ok()).Declare(Posture.Public(), RouteClasses.PublicPage, Buckets.PublicRead);
            app.MapGet("/test/member", static () => Results.Ok()).Declare(Posture.Public(), RouteClasses.MemberRead, Buckets.MemberApi);
            app.MapPost("/test/refresh", static () => Results.Ok()).Declare(Posture.Public(), RouteClasses.Auth, Buckets.Refresh);
            app.MapGet("/test/unlimited", static () => Results.Ok()).Declare(Posture.Public(), RouteClasses.PublicPage);
        });

    private static async Task<HttpStatusCode> Status(KestrelFixture s, HttpMethod method, string path, string? userAgent = null)
    {
        using var request = new HttpRequestMessage(method, path);
        if (userAgent is not null) request.Headers.UserAgent.ParseAdd(userAgent);
        using var response = await s.Client.SendAsync(request);
        return response.StatusCode;
    }

    [Fact]
    public async Task The_sixth_wrong_attempt_for_one_account_in_the_window_is_a_429_with_retry_after()
    {
        await using var server = await Server().StartAsync();
        // Without a body the account key falls back to the address, the same key for every call here, which is what a single attacker is.
        for (var i = 0; i < 5; i++) Assert.Equal(HttpStatusCode.OK, await Status(server, HttpMethod.Post, "/test/sign-in"));

        using var sixth = await server.Client.PostAsync("/test/sign-in", null);
        Assert.Equal(HttpStatusCode.TooManyRequests, sixth.StatusCode);
        Assert.Contains("rate-limited", await sixth.Content.ReadAsStringAsync(), StringComparison.Ordinal);
        Assert.InRange(int.Parse(sixth.Headers.GetValues("retry-after").Single()), 1, 15 * 60);
        Assert.Equal("0", sixth.Headers.GetValues("ratelimit-remaining").Single());
    }

    [Fact]
    public async Task The_hundred_and_first_request_from_one_address_is_refused_and_ratelimit_headers_ride_every_success()
    {
        await using var server = await Server().StartAsync();
        // The ip bucket allows 100; the account bucket (5) would stop sooner, so use a route with only the ip bucket: refresh has a session bucket, public has the ip one.
        var public300 = await server.Client.GetAsync("/test/public");
        Assert.Equal("300", public300.Headers.GetValues("ratelimit-limit").Single());
        Assert.Equal("299", public300.Headers.GetValues("ratelimit-remaining").Single());
        Assert.True(int.Parse(public300.Headers.GetValues("ratelimit-reset").Single()) is >= 1 and <= 60);
        Assert.False(public300.Headers.Contains("retry-after"));

        for (var i = 0; i < 299; i++) Assert.Equal(HttpStatusCode.OK, await Status(server, HttpMethod.Get, "/test/public"));
        Assert.Equal(HttpStatusCode.TooManyRequests, await Status(server, HttpMethod.Get, "/test/public"));
    }

    [Fact]
    public async Task A_search_engine_is_never_limited_and_a_route_with_no_bucket_is_never_counted()
    {
        await using var server = await Server().StartAsync();
        for (var i = 0; i < 310; i++) Assert.Equal(HttpStatusCode.OK, await Status(server, HttpMethod.Get, "/test/public", "Mozilla/5.0 (compatible; Googlebot/2.1)"));

        // Counter-assertion: the same address as an ordinary browser is limited, and the unbucketed route never is.
        for (var i = 0; i < 300; i++) await Status(server, HttpMethod.Get, "/test/public");
        Assert.Equal(HttpStatusCode.TooManyRequests, await Status(server, HttpMethod.Get, "/test/public"));
        for (var i = 0; i < 400; i++) Assert.Equal(HttpStatusCode.OK, await Status(server, HttpMethod.Get, "/test/unlimited"));
    }

    private sealed class DeadStore : IFixedWindowLimiter
    {
        public ValueTask<WindowDecision> HitAsync(Bucket bucket, string key, CancellationToken cancellationToken) => throw new RedisUnavailableException();
    }

    [Fact]
    public async Task When_the_store_is_down_the_read_buckets_fail_open_and_every_other_bucket_refuses()
    {
        await using var server = await Server(new DeadStore()).StartAsync();

        Assert.Equal(HttpStatusCode.OK, await Status(server, HttpMethod.Get, "/test/public"));   // public-read
        Assert.Equal(HttpStatusCode.OK, await Status(server, HttpMethod.Get, "/test/member"));   // member-api
        Assert.Equal(HttpStatusCode.OK, await Status(server, HttpMethod.Get, "/test/unlimited")); // counter-assertion: nothing to ask the store

        using var closed = await server.Client.PostAsync("/test/sign-in", null);                 // sign-in-ip is fail-closed
        Assert.Equal(HttpStatusCode.ServiceUnavailable, closed.StatusCode);
        Assert.Equal("10", closed.Headers.GetValues("retry-after").Single());
        Assert.Equal(HttpStatusCode.ServiceUnavailable, await Status(server, HttpMethod.Post, "/test/refresh"));
    }

    [Fact]
    public async Task A_real_redis_stopped_mid_test_does_the_same()
    {
        await using var redis = await RedisFixture.StartAsync();
        await using var server = await new KestrelFixture()
            .WithSetting("REDIS_ENABLED", "true").WithSetting("REDIS_URL", redis.Url.ToString().TrimEnd('/'))
            .WithTestEndpoints(static app =>
            {
                app.MapGet("/test/member", static () => Results.Ok()).Declare(Posture.Public(), RouteClasses.MemberRead, Buckets.MemberApi);
                app.MapPost("/test/refresh", static () => Results.Ok()).Declare(Posture.Public(), RouteClasses.Auth, Buckets.Refresh);
            }).StartAsync();

        Assert.Equal(HttpStatusCode.OK, await Status(server, HttpMethod.Get, "/test/member"));
        await redis.StopAsync();
        Assert.Equal(HttpStatusCode.OK, await Status(server, HttpMethod.Get, "/test/member"));
        Assert.Equal(HttpStatusCode.ServiceUnavailable, await Status(server, HttpMethod.Post, "/test/refresh"));
    }
}
