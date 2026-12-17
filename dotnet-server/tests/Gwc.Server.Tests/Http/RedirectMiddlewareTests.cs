using System.Net;
using Gwc.Server.Generated.Model;
using Gwc.Server.Platform.Budgets;
using Gwc.Server.Platform.Http;
using Gwc.Server.Tests.Fixtures;
using Gwc.Server.Tests.Repo;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Http;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Xunit;

namespace Gwc.Server.Tests.Http;

/// <summary>
/// T063 and T064 on a real socket. The fixture's canonical origin is its own address, so a request to it is canonical and another <c>Host</c> header is a
/// variant. What is asserted is what the recorded Node server did (<c>research.md</c> D6, <c>parity/golden/routing/corpus.json</c>).
/// </summary>
[Collection("scratch database")]
public sealed class RedirectMiddlewareTests(DbFixture fixture)
{
    private static KestrelFixture Server(string? databaseUrl = null)
    {
        var server = new KestrelFixture().WithTestEndpoints(static app =>
        {
            app.MapGet("/health/probe", static () => Results.Ok()).Declare(Posture.Public(), RouteClasses.Health);
            app.MapGet("/member/legacy-probe", static () => Results.Ok()).Declare(Posture.Member(), RouteClasses.MemberRead);
            app.MapMethods("/partners/echo", ["GET", "POST"], static () => Results.Ok()).Declare(Posture.Public(), RouteClasses.PublicPage);
        });
        return databaseUrl is null ? server : server.WithSetting("DATABASE_URL", databaseUrl);
    }

    private const string Dead = "postgres://gwc_test:gwc_test@127.0.0.1:1/gwc_test";

    private static async Task<HttpResponseMessage> Send(KestrelFixture server, string method, string target, string? host = null, string? cookie = null)
    {
        using var request = new HttpRequestMessage(new HttpMethod(method), target);
        if (host is not null) request.Headers.Host = host;
        if (cookie is not null) request.Headers.TryAddWithoutValidation("Cookie", cookie);
        return await server.Client.SendAsync(request);
    }

    private static string Origin(KestrelFixture server) => server.BaseAddress.GetLeftPart(UriPartial.Authority);

    // ------------------------------------------------------------------ canonical origin (no database needed)

    [Theory]
    [InlineData("/ABOUT", "/about")]
    [InlineData("/about/", "/about")]
    [InlineData("/about?utm=1", "/about")]
    [InlineData("/About/Team/", "/about/team")]
    public async Task A_public_path_in_a_variant_form_is_a_301_to_the_one_form(string target, string canonical)
    {
        await using var server = await Server(Dead).StartAsync();

        using var response = await Send(server, "GET", target);

        Assert.Equal(HttpStatusCode.MovedPermanently, response.StatusCode);
        Assert.Equal(Origin(server) + canonical, response.Headers.Location?.ToString());
        Assert.Equal("public, max-age=3600", response.Headers.NonValidated["Cache-Control"].ToString());
        Assert.Equal(0, response.Content.Headers.ContentLength ?? 0);
    }

    [Fact]
    public async Task A_different_host_is_a_variant_and_the_canonical_host_is_not()
    {
        await using var server = await Server(Dead).StartAsync();

        using var variant = await Send(server, "GET", "/about", host: "other.example");
        using var canonical = await Send(server, "GET", "/about");

        Assert.Equal(HttpStatusCode.MovedPermanently, variant.StatusCode);
        Assert.Equal(Origin(server) + "/about", variant.Headers.Location?.ToString());
        // Counter-assertion: with the canonical host the same path is not redirected; it is simply a route that does not exist.
        Assert.Equal(HttpStatusCode.NotFound, canonical.StatusCode);
    }

    [Fact]
    public async Task A_redirect_is_a_response_like_any_other_and_carries_the_security_headers_and_an_id()
    {
        await using var server = await Server(Dead).StartAsync();

        using var response = await Send(server, "GET", "/ABOUT");

        Assert.Equal(HttpStatusCode.MovedPermanently, response.StatusCode);
        Assert.True(response.Headers.Contains("Content-Security-Policy"));
        Assert.True(response.Headers.Contains("x-request-id"));
        // The posture is the surface's: /about is public and indexed, so no noindex and no no-store on the redirect.
        Assert.False(response.Headers.Contains("X-Robots-Tag"));
    }

    [Fact]
    public async Task Only_GET_and_HEAD_are_canonicalised_a_301_on_a_POST_can_become_an_empty_GET()
    {
        await using var server = await Server(Dead).StartAsync();

        using var head = await Send(server, "HEAD", "/ABOUT", host: "other.example");
        using var post = await Send(server, "POST", "/ABOUT", host: "other.example");

        Assert.Equal(HttpStatusCode.MovedPermanently, head.StatusCode);
        Assert.Equal(HttpStatusCode.NotFound, post.StatusCode);
    }

    [Fact]
    public async Task A_gated_or_unknown_path_is_never_canonicalised_so_a_mistyped_URL_is_a_404_and_not_a_redirect_to_one()
    {
        await using var server = await Server(Dead).StartAsync();

        using var unknown = await Send(server, "GET", "/NO/SUCH", host: "other.example");
        using var doubled = await Send(server, "GET", Origin(server) + "//about", host: "other.example");
        using var gated = await Send(server, "GET", "/admin/Anything", host: "other.example");

        Assert.Equal(HttpStatusCode.NotFound, unknown.StatusCode);
        Assert.Equal(HttpStatusCode.NotFound, doubled.StatusCode);
        Assert.Equal(HttpStatusCode.NotFound, gated.StatusCode);
    }

    [Fact]
    public async Task Health_answers_on_whatever_host_the_probe_used()
    {
        await using var server = await Server(Dead).StartAsync();

        using var probe = await Send(server, "GET", "/health/probe", host: "load-balancer.internal");
        // Node's exemption is the prefix "/health/", case-sensitive: "/health" alone is NOT exempt, which is recorded behaviour.
        using var bare = await Send(server, "GET", "/health", host: "load-balancer.internal");

        Assert.Equal(HttpStatusCode.OK, probe.StatusCode);
        Assert.Equal(HttpStatusCode.MovedPermanently, bare.StatusCode);
    }

    [Fact]
    public async Task A_dead_database_does_not_stop_a_request_being_answered()
    {
        // The legacy lookup runs for every request and must turn into a miss, never into a 500.
        await using var server = await Server(Dead).StartAsync();

        using var response = await Send(server, "GET", "/no/such/path");

        Assert.Equal(HttpStatusCode.NotFound, response.StatusCode);
    }

    // ------------------------------------------------------------------ legacy redirects (scratch database)

    private async Task<(string Gone, string Moved, string Gated, string Existing)> Rows(Func<string, Task>? around = null)
    {
        var tag = Guid.NewGuid().ToString("N")[..10];
        var rows = (Gone: $"/retired-{tag}", Moved: $"/old-{tag}", Gated: "/member/legacy-probe", Existing: "/partners/echo");
        await using var db = fixture.NewContext();
        await db.Database.ExecuteSqlAsync($"DELETE FROM legacy_redirects WHERE legacy_path IN ({rows.Gated}, {rows.Existing})");
        db.LegacyRedirects.AddRange(
            new LegacyRedirect { LegacyPath = rows.Gone, TargetPath = "/gone", Status = 410, Note = "test" },
            new LegacyRedirect { LegacyPath = rows.Moved, TargetPath = "/about", Status = 301, Note = "test" },
            new LegacyRedirect { LegacyPath = rows.Gated, TargetPath = "/about", Status = 301, Note = "test" },
            new LegacyRedirect { LegacyPath = rows.Existing, TargetPath = "/about", Status = 301, Note = "test" });
        await db.SaveChangesAsync();
        if (around is not null) await around(tag);
        return rows;
    }

    private async Task Clean((string Gone, string Moved, string Gated, string Existing) rows)
    {
        await using var db = fixture.NewContext();
        await db.Database.ExecuteSqlAsync($"DELETE FROM legacy_redirects WHERE legacy_path IN ({rows.Gone}, {rows.Moved}, {rows.Gated}, {rows.Existing})");
    }

    [RepoFact(Need.ScratchDatabase)]
    public async Task A_mapped_path_is_a_301_a_retired_one_is_a_410_and_an_unmapped_one_is_left_alone()
    {
        var rows = await Rows();
        try
        {
            await using var server = await Server().StartAsync();

            using var moved = await Send(server, "GET", rows.Moved);
            using var gone = await Send(server, "GET", rows.Gone);
            using var other = await Send(server, "GET", "/not-in-the-table");

            Assert.Equal(HttpStatusCode.MovedPermanently, moved.StatusCode);
            Assert.Equal(Origin(server) + "/about", moved.Headers.Location?.ToString());
            Assert.Equal((HttpStatusCode)410, gone.StatusCode);
            Assert.Equal("application/problem+json", gone.Content.Headers.ContentType?.MediaType);
            Assert.Contains("This page has been permanently retired.", await gone.Content.ReadAsStringAsync(), StringComparison.Ordinal);
            Assert.Equal(HttpStatusCode.NotFound, other.StatusCode);
        }
        finally { await Clean(rows); }
    }

    [RepoFact(Need.ScratchDatabase)]
    public async Task The_lookup_ignores_case_a_trailing_slash_and_the_query_like_the_table_s_own_constraint()
    {
        var rows = await Rows();
        try
        {
            await using var server = await Server().StartAsync();

            using var response = await Send(server, "GET", rows.Moved.ToUpperInvariant() + "/?utm=1");

            Assert.Equal(HttpStatusCode.MovedPermanently, response.StatusCode);
        }
        finally { await Clean(rows); }
    }

    [RepoFact(Need.ScratchDatabase)]
    public async Task It_applies_to_every_method_and_beats_both_a_live_route_and_the_routes_own_guard()
    {
        var rows = await Rows();
        try
        {
            await using var server = await Server().StartAsync();

            using var post = await Send(server, "POST", rows.Moved);
            using var existing = await Send(server, "GET", rows.Existing);
            using var gated = await Send(server, "GET", rows.Gated);
            using var badBearer = new HttpRequestMessage(HttpMethod.Get, rows.Gated);
            badBearer.Headers.TryAddWithoutValidation("Authorization", "Bearer garbage");
            using var withBadCredential = await server.Client.SendAsync(badBearer);

            Assert.Equal(HttpStatusCode.MovedPermanently, post.StatusCode);
            // A live route of the same shape: the table is a deliberate statement about the URL, so it wins.
            Assert.Equal(HttpStatusCode.MovedPermanently, existing.StatusCode);
            // A member route, anonymous: redirected, not "401, sign in". Authentication does not refuse at this stage.
            Assert.Equal(HttpStatusCode.MovedPermanently, gated.StatusCode);
            Assert.Equal(HttpStatusCode.MovedPermanently, withBadCredential.StatusCode);
        }
        finally { await Clean(rows); }
    }

    [RepoFact(Need.ScratchDatabase)]
    public async Task The_table_is_read_once_and_kept_until_it_is_invalidated()
    {
        var rows = await Rows();
        try
        {
            await using var server = await Server().StartAsync();
            using var first = await Send(server, "GET", rows.Moved);
            Assert.Equal(HttpStatusCode.MovedPermanently, first.StatusCode);

            var added = $"/added-later-{Guid.NewGuid():N}"[..24];
            await using (var db = fixture.NewContext())
            {
                db.LegacyRedirects.Add(new LegacyRedirect { LegacyPath = added, TargetPath = "/about", Status = 301, Note = "test" });
                await db.SaveChangesAsync();
            }
            try
            {
                using var beforeInvalidation = await Send(server, "GET", added);
                server.Services.GetRequiredService<LegacyRedirectTable>().Invalidate();
                using var afterInvalidation = await Send(server, "GET", added);

                // The cache is the reason the lookup is cheap enough to run for every request; invalidation is what a slug change calls.
                Assert.Equal(HttpStatusCode.NotFound, beforeInvalidation.StatusCode);
                Assert.Equal(HttpStatusCode.MovedPermanently, afterInvalidation.StatusCode);
            }
            finally
            {
                await using var db = fixture.NewContext();
                await db.Database.ExecuteSqlAsync($"DELETE FROM legacy_redirects WHERE legacy_path = {added}");
            }
        }
        finally { await Clean(rows); }
    }
}
