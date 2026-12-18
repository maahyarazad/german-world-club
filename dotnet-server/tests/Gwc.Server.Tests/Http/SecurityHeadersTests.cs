using System.Net;
using System.Text.Json;
using System.Text.RegularExpressions;
using Gwc.Server.Platform.Budgets;
using Gwc.Server.Platform.Http;
using Gwc.Server.Tests.Repo;
using Gwc.Server.Tests.Fixtures;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Http;
using Xunit;

namespace Gwc.Server.Tests.Http;

/// <summary>
/// T062: the security headers are the ones recorded from the running Node server (<c>parity/golden/headers/</c>), on every response, the error
/// pages included, and the two crawl headers follow the surface's posture. The goldens are the oracle: the expected values are READ from them.
/// </summary>
public sealed partial class SecurityHeadersTests
{
    private static readonly string[] Helmet =
    [
        "content-security-policy", "cross-origin-opener-policy", "cross-origin-resource-policy", "origin-agent-cluster", "referrer-policy",
        "strict-transport-security", "x-content-type-options", "x-dns-prefetch-control", "x-download-options", "x-frame-options",
        "x-permitted-cross-domain-policies", "x-xss-protection",
    ];

    [GeneratedRegex("'nonce-[^']+'")]
    private static partial Regex Nonce();

    private static Dictionary<string, JsonElement> Goldens() => Directory
        .GetFiles(Path.Combine(RepoPaths.DotnetServer, "parity", "golden", "headers"), "*.json")
        .Select(f => JsonDocument.Parse(File.ReadAllText(f)).RootElement.Clone())
        .ToDictionary(g => g.GetProperty("probe").GetProperty("name").GetString()!);

    private static KestrelFixture Server() => new KestrelFixture().WithServices(TestAuth.AllowEveryone).WithTestEndpoints(static app =>
    {
        // The path decides the SURFACE, so each endpoint sits under the prefix whose posture it stands for.
        app.MapGet("/partners/probe", static (HttpContext c) => { c.Response.Headers.CacheControl = "public, max-age=300, stale-while-revalidate=86400"; return Results.Ok(); }).Declare(Posture.Public(), RouteClasses.PublicPage);
        app.MapGet("/health/probe", static () => Results.Ok()).Declare(Posture.Public(), RouteClasses.Health);
        app.MapGet("/member/probe", static () => Results.Ok()).Declare(Posture.Member(), RouteClasses.MemberRead);
        app.MapGet("/marketplace/probe", static () => Results.Ok()).Declare(Posture.Member(), RouteClasses.Marketplace);
        app.MapGet("/threads/probe", static () => Results.Ok()).Declare(Posture.Member(), RouteClasses.Threads);
        app.MapGet("/admin/probe", static () => Results.Ok()).Declare(Posture.AnyStaff(), RouteClasses.AdminRead);
        app.MapGet("/admin/boom", static () => Throw()).Declare(Posture.AnyStaff(), RouteClasses.AdminRead);
        app.MapGet("/partners/own-policy", static (HttpContext c) => { c.Response.Headers.ContentSecurityPolicy = "default-src 'none'"; return Results.Ok(); }).Declare(Posture.Public(), RouteClasses.PublicPage);
        app.MapGet("/partners/page", static (HttpContext c) =>
        {
            var nonce = c.Features.Get<ICspNonceFeature>()!;
            return Results.Content(CspNonces.Stamp("<style>a{}</style><script src=\"/x.js\"></script>", nonce), "text/html");
        }).Declare(Posture.Public(), RouteClasses.PublicPage);
    });

    private static IResult Throw() => throw new InvalidOperationException("boom");

    /// <summary>Which test endpoint stands for which recorded probe.</summary>
    private static readonly Dictionary<string, (string Path, string? Accept)> Stand = new()
    {
        ["public-page"] = ("/partners/probe", null),
        ["health"] = ("/health/probe", null),
        ["member-read"] = ("/member/probe", null),
        ["marketplace"] = ("/marketplace/probe", null),
        ["threads"] = ("/threads/probe", null),
        ["admin-read"] = ("/admin/probe", null),
        ["not-found-json"] = ("/no/such/path", null),
        ["not-found-html"] = ("/no/such/path", "text/html"),
    };

    public static TheoryData<string> Probes() => new(Stand.Keys);

    /// <summary>The header as it went over the wire: <c>GetValues</c> and the typed <c>CacheControl</c> property both re-serialise a well-known header and re-order its directives; <c>NonValidated</c> does not.</summary>
    private static string? Raw(HttpResponseMessage response, string name) => response.Headers.NonValidated.TryGetValues(name, out var values) ? string.Join(", ", values) : null;

    private static string Masked(string value) => Nonce().Replace(value, "'nonce-<nonce>'");

    [Theory]
    [MemberData(nameof(Probes))]
    public async Task Every_response_carries_exactly_the_headers_Node_recorded(string probe)
    {
        var golden = Goldens()[probe].GetProperty("response").GetProperty("headers");
        await using var server = await Server().StartAsync();
        var (path, accept) = Stand[probe];
        using var request = new HttpRequestMessage(HttpMethod.Get, path);
        if (accept is not null) request.Headers.Accept.ParseAdd(accept);

        using var response = await server.Client.SendAsync(request);

        // The endpoints answer 200 and an unknown path 404: a theory that was really reading the exception handler's 500 would pass for the wrong reason.
        Assert.Equal(probe.StartsWith("not-found", StringComparison.Ordinal) ? HttpStatusCode.NotFound : HttpStatusCode.OK, response.StatusCode);

        foreach (var name in Helmet)
        {
            var expected = golden.GetProperty(name).GetString()!;
            Assert.True(response.Headers.TryGetValues(name, out var values) || response.Content.Headers.TryGetValues(name, out values), $"{name} is missing on {probe}");
            Assert.Equal(expected, Masked(values!.Single()));
        }

        // The crawl directives, from the golden: present with the recorded value or absent as recorded.
        Assert.Equal(
            golden.TryGetProperty("x-robots-tag", out var robots) ? robots.GetString() : null,
            response.Headers.TryGetValues("x-robots-tag", out var r) ? r.Single() : null);
        var recordedCache = golden.TryGetProperty("cache-control", out var cache) ? cache.GetString() : null;
        if (recordedCache == "private, no-store")
            Assert.Equal("private, no-store", Raw(response, "Cache-Control"));
        else
            Assert.NotEqual("private, no-store", Raw(response, "Cache-Control"));
    }

    [Fact]
    public async Task The_fixed_set_is_every_header_the_recording_has_apart_from_the_ones_other_middleware_owns()
    {
        // Guards the list above against the recording gaining a security header this middleware does not know: that would be a silent gap.
        var golden = Goldens()["admin-read"].GetProperty("response").GetProperty("headers");
        var owned = new HashSet<string>(Helmet) { "x-robots-tag", "cache-control", "x-request-id", "content-type", "etag", "content-length", "date", "vary", "access-control-allow-credentials", "access-control-expose-headers", "ratelimit-limit", "ratelimit-remaining", "ratelimit-reset", "content-encoding" };
        var unexplained = golden.EnumerateObject().Select(p => p.Name).Where(n => !owned.Contains(n)).ToArray();

        Assert.Empty(unexplained);
        await Task.CompletedTask;
    }

    [Fact]
    public async Task A_new_nonce_is_minted_for_every_response_and_has_at_least_128_bits()
    {
        await using var server = await Server().StartAsync();

        var seen = new HashSet<string>();
        for (var i = 0; i < 20; i++)
        {
            using var response = await server.Client.GetAsync("/partners/probe");
            var policy = response.Headers.GetValues("Content-Security-Policy").Single();
            var nonces = Nonce().Matches(policy).Select(m => m.Value).ToArray();
            Assert.Equal(2, nonces.Length);
            Assert.NotEqual(nonces[0], nonces[1]);
            foreach (var n in nonces)
            {
                Assert.Matches("^'nonce-[0-9a-f]{32}'$", n);
                Assert.True(seen.Add(n), "a nonce was reused");
            }
        }
    }

    [Fact]
    public async Task A_public_indexed_page_is_not_noindexed_and_keeps_the_cache_header_its_handler_set()
    {
        await using var server = await Server().StartAsync();

        using var response = await server.Client.GetAsync("/partners/probe");

        Assert.False(response.Headers.Contains("X-Robots-Tag"));
        Assert.Equal("public, max-age=300, stale-while-revalidate=86400", Raw(response, "Cache-Control"));
    }

    [Fact]
    public async Task A_handler_may_serve_its_own_policy_which_is_how_Node_behaves()
    {
        await using var server = await Server().StartAsync();

        using var response = await server.Client.GetAsync("/partners/own-policy");

        Assert.Equal("default-src 'none'", response.Headers.GetValues("Content-Security-Policy").Single());
        // The rest of the set is still there.
        Assert.True(response.Headers.Contains("X-Frame-Options"));
    }

    [Fact]
    public async Task The_exception_handlers_answer_carries_the_headers_and_the_posture_of_the_route_that_failed()
    {
        // The exception middleware clears the response's headers and the matched endpoint before it writes; a set made on the way in would be gone.
        await using var server = await Server().StartAsync();

        using var response = await server.Client.GetAsync("/admin/boom");

        Assert.Equal(HttpStatusCode.InternalServerError, response.StatusCode);
        Assert.True(response.Headers.Contains("Content-Security-Policy"));
        Assert.Equal("nosniff", response.Headers.GetValues("X-Content-Type-Options").Single());
        Assert.Equal("noindex, nofollow", response.Headers.GetValues("X-Robots-Tag").Single());
        Assert.Equal("private, no-store", Raw(response, "Cache-Control"));
    }

    [Fact]
    public async Task The_nonce_the_page_carries_is_the_one_in_its_policy()
    {
        await using var server = await Server().StartAsync();

        using var response = await server.Client.GetAsync("/partners/page");
        var html = await response.Content.ReadAsStringAsync();
        var policy = response.Headers.GetValues("Content-Security-Policy").Single();
        var script = Regex.Match(policy, "script-src 'nonce-([0-9a-f]{32})'").Groups[1].Value;
        var style = Regex.Match(policy, "style-src 'nonce-([0-9a-f]{32})'").Groups[1].Value;

        Assert.Contains($"<style nonce=\"{style}\">", html, StringComparison.Ordinal);
        Assert.Contains($"<script nonce=\"{script}\" src=", html, StringComparison.Ordinal);
    }

    [Fact]
    public void Stamping_leaves_a_tag_that_already_has_a_nonce_alone_and_covers_stylesheet_links()
    {
        var nonce = new CspNonceFeature();
        var html = "<script nonce=\"mine\">x</script><link rel=\"stylesheet\" href=\"/a.css\"><link rel=\"icon\" href=\"/i.png\"><style>a{}</style>";

        var stamped = CspNonces.Stamp(html, nonce);

        Assert.Contains("<script nonce=\"mine\">", stamped, StringComparison.Ordinal);
        Assert.DoesNotContain(nonce.Script, stamped, StringComparison.Ordinal);
        Assert.Contains($"<link nonce=\"{nonce.Style}\" rel=\"stylesheet\"", stamped, StringComparison.Ordinal);
        // A link that is not a stylesheet is not a style source.
        Assert.Contains("<link rel=\"icon\"", stamped, StringComparison.Ordinal);
        Assert.Contains($"<style nonce=\"{nonce.Style}\">", stamped, StringComparison.Ordinal);
    }
}
