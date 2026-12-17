using System.Net;
using System.Net.Http.Headers;
using Gwc.Server.Platform.Budgets;
using Gwc.Server.Platform.Http;
using Gwc.Server.Tests.Fixtures;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Http;
using Xunit;

namespace Gwc.Server.Tests.Http;

/// <summary>T051 and T065 on a real socket: CORS as <c>@fastify/cors</c> does it, <c>@fastify/etag</c>, compression negotiation, HEAD answered as GET, and case-exact routes.</summary>
public sealed class CorsEtagHeadTests
{
    private static KestrelFixture Server() => new KestrelFixture().WithTestEndpoints(static app =>
    {
        app.MapGet("/test/page", static () => Results.Text(new string('a', 4000), "text/plain")).Declare(Posture.Public(), RouteClasses.PublicPage);
        app.MapPost("/test/only-post", static () => Results.Ok()).Declare(Posture.Public(), RouteClasses.MemberRead);
    });

    private async Task<(KestrelFixture, string)> Started()
    {
        var server = await Server().StartAsync();
        return (server, server.BaseAddress.GetLeftPart(UriPartial.Authority));
    }

    [Fact]
    public async Task An_allow_listed_origin_is_echoed_with_credentials_and_an_unlisted_one_is_not()
    {
        var (server, origin) = await Started();
        await using var _ = server;

        using var good = new HttpRequestMessage(HttpMethod.Get, "/test/page");
        good.Headers.Add("Origin", origin);
        using var allowed = await server.Client.SendAsync(good);
        Assert.Equal(origin, allowed.Headers.GetValues("Access-Control-Allow-Origin").Single());
        Assert.Equal("true", allowed.Headers.GetValues("Access-Control-Allow-Credentials").Single());
        Assert.Equal("x-request-id, x-client-request-id", allowed.Headers.GetValues("Access-Control-Expose-Headers").Single());
        Assert.Contains("Origin", allowed.Headers.Vary);

        using var bad = new HttpRequestMessage(HttpMethod.Get, "/test/page");
        bad.Headers.Add("Origin", "https://evil.example");
        using var refused = await server.Client.SendAsync(bad);
        Assert.False(refused.Headers.Contains("Access-Control-Allow-Origin"));
        Assert.NotEqual("*", allowed.Headers.GetValues("Access-Control-Allow-Origin").Single());
    }

    [Fact]
    public async Task A_preflight_answers_204_with_the_methods_and_a_non_preflight_options_is_400()
    {
        var (server, origin) = await Started();
        await using var _ = server;

        using var preflight = new HttpRequestMessage(HttpMethod.Options, "/test/only-post");
        preflight.Headers.Add("Origin", origin);
        preflight.Headers.Add("Access-Control-Request-Method", "POST");
        preflight.Headers.Add("Access-Control-Request-Headers", "x-csrf-token");
        using var ok = await server.Client.SendAsync(preflight);
        Assert.Equal(HttpStatusCode.NoContent, ok.StatusCode);
        Assert.Equal("GET, POST, PATCH, PUT, DELETE, OPTIONS", ok.Headers.GetValues("Access-Control-Allow-Methods").Single());
        Assert.Equal("x-csrf-token", ok.Headers.GetValues("Access-Control-Allow-Headers").Single());

        using var plain = await server.Client.SendAsync(new HttpRequestMessage(HttpMethod.Options, "/test/page"));
        Assert.Equal(HttpStatusCode.BadRequest, plain.StatusCode);
    }

    [Fact]
    public async Task A_body_gets_an_etag_and_a_matching_if_none_match_is_a_304()
    {
        var (server, _) = await Started();
        await using var _s = server;

        using var first = await server.Client.GetAsync("/test/page");
        var etag = first.Headers.ETag!.ToString();
        Assert.StartsWith("\"", etag, StringComparison.Ordinal);

        using var conditional = new HttpRequestMessage(HttpMethod.Get, "/test/page");
        conditional.Headers.TryAddWithoutValidation("If-None-Match", etag);
        using var notModified = await server.Client.SendAsync(conditional);
        Assert.Equal(HttpStatusCode.NotModified, notModified.StatusCode);
        Assert.Empty(await notModified.Content.ReadAsByteArrayAsync());

        using var stale = new HttpRequestMessage(HttpMethod.Get, "/test/page");
        stale.Headers.TryAddWithoutValidation("If-None-Match", "\"other\"");
        using var full = await server.Client.SendAsync(stale);
        Assert.Equal(HttpStatusCode.OK, full.StatusCode);
    }

    [Theory]
    [InlineData("br")]
    [InlineData("gzip")]
    [InlineData("deflate")]
    public async Task Each_declared_encoding_is_negotiated_and_the_etag_is_of_the_uncompressed_body(string encoding)
    {
        var (server, _) = await Started();
        await using var _s = server;
        using var plain = await server.Client.GetAsync("/test/page");

        using var request = new HttpRequestMessage(HttpMethod.Get, "/test/page");
        request.Headers.AcceptEncoding.Add(new StringWithQualityHeaderValue(encoding));
        using var response = await new HttpClient(new SocketsHttpHandler { AutomaticDecompression = DecompressionMethods.None }) { BaseAddress = server.BaseAddress }.SendAsync(request);
        Assert.Equal(encoding, response.Content.Headers.ContentEncoding.Single());
        Assert.Equal(plain.Headers.ETag, response.Headers.ETag);
    }

    [Fact]
    public async Task HEAD_is_the_GET_without_a_body_and_a_POST_only_path_is_a_404_for_both()
    {
        var (server, _) = await Started();
        await using var _s = server;

        using var get = await server.Client.GetAsync("/test/page");
        using var head = await server.Client.SendAsync(new HttpRequestMessage(HttpMethod.Head, "/test/page"));
        Assert.Equal(HttpStatusCode.OK, head.StatusCode);
        Assert.Equal(get.Headers.ETag, head.Headers.ETag);
        Assert.Equal(4000, head.Content.Headers.ContentLength);
        Assert.Empty(await head.Content.ReadAsByteArrayAsync());

        Assert.Equal(HttpStatusCode.NotFound, (await server.Client.GetAsync("/test/only-post")).StatusCode);
        Assert.Equal(HttpStatusCode.NotFound, (await server.Client.SendAsync(new HttpRequestMessage(HttpMethod.Head, "/test/only-post"))).StatusCode);
    }

    [Theory]
    [InlineData("/TEST/page")]
    [InlineData("/test/Page")]
    [InlineData("/test/page/")]
    public async Task A_route_is_case_exact_and_strict_about_the_trailing_slash(string path)
    {
        var (server, _) = await Started();
        await using var _s = server;
        Assert.Equal(HttpStatusCode.NotFound, (await server.Client.GetAsync(path)).StatusCode);
        Assert.Equal(HttpStatusCode.OK, (await server.Client.GetAsync("/test/page")).StatusCode); // counter-assertion
    }
}
