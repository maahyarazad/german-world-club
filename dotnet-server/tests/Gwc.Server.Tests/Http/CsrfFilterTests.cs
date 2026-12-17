using System.Net;
using System.Text.Json;
using Gwc.Server.Platform.Budgets;
using Gwc.Server.Platform.Http;
using Gwc.Server.Tests.Fixtures;
using Gwc.Server.Tests.Repo;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Http;
using Xunit;

namespace Gwc.Server.Tests.Http;

/// <summary>T052 (CSRF half): the double-submit check and its token, on a real socket with a TEST-ONLY unsafe endpoint plus the real <c>GET /auth/csrf</c>. The vectors were recorded from Node's own library.</summary>
public sealed class CsrfFilterTests
{
    private static KestrelFixture Server() => new KestrelFixture().WithTestEndpoints(static app =>
        app.MapPost("/test/unsafe", static () => Results.Ok()).Declare(Posture.Public(), RouteClasses.MemberRead));

    private static HttpRequestMessage Post(string path, string? cookie, string? token = null, string? bearer = null)
    {
        var request = new HttpRequestMessage(HttpMethod.Post, path);
        if (cookie is not null) request.Headers.Add("Cookie", cookie);
        if (token is not null) request.Headers.Add("x-csrf-token", token);
        if (bearer is not null) request.Headers.Add("Authorization", "Bearer " + bearer);
        return request;
    }

    [Fact]
    public async Task A_cookie_borne_unsafe_request_without_a_token_is_refused_and_with_a_minted_token_is_accepted()
    {
        await using var server = await Server().StartAsync();

        using var refused = await server.Client.SendAsync(Post("/test/unsafe", "gwc_at=x"));
        Assert.Equal(HttpStatusCode.Forbidden, refused.StatusCode);
        Assert.Contains("csrf-token-invalid", await refused.Content.ReadAsStringAsync(), StringComparison.Ordinal);

        using var minted = await server.Client.GetAsync("/auth/csrf");
        Assert.Equal(HttpStatusCode.OK, minted.StatusCode);
        Assert.Equal(["no-store", "private"], minted.Headers.CacheControl!.ToString().Split(", ").Order());
        var secret = minted.Headers.GetValues("Set-Cookie").Single().Split(';')[0]["gwc_csrf=".Length..];
        var token = JsonDocument.Parse(await minted.Content.ReadAsStringAsync()).RootElement.GetProperty("csrfToken").GetString();

        using var accepted = await server.Client.SendAsync(Post("/test/unsafe", $"gwc_at=x; gwc_csrf={secret}", token));
        Assert.Equal(HttpStatusCode.OK, accepted.StatusCode);

        // A second call from the same browser reuses its secret: no new cookie, a different token.
        using var again = new HttpRequestMessage(HttpMethod.Get, "/auth/csrf");
        again.Headers.Add("Cookie", $"gwc_csrf={secret}");
        using var second = await server.Client.SendAsync(again);
        Assert.False(second.Headers.Contains("Set-Cookie"));
        Assert.NotEqual(token, JsonDocument.Parse(await second.Content.ReadAsStringAsync()).RootElement.GetProperty("csrfToken").GetString());
    }

    [Fact]
    public async Task A_bearer_request_a_safe_method_and_a_cookieless_request_are_exempt_and_a_wrong_token_is_not()
    {
        await using var server = await Server().StartAsync();

        using var bearer = await server.Client.SendAsync(Post("/test/unsafe", "gwc_at=x", bearer: "t"));
        Assert.Equal(HttpStatusCode.OK, bearer.StatusCode);
        using var cookieless = await server.Client.SendAsync(Post("/test/unsafe", null));
        Assert.Equal(HttpStatusCode.OK, cookieless.StatusCode);

        // Counter-assertion: the exemptions above are not "the filter does nothing".
        using var wrong = await server.Client.SendAsync(Post("/test/unsafe", "gwc_at=x; gwc_csrf=Q6dZFINyOLHQs6qAU5IdXNQK", "AAAAAAAA-nope"));
        Assert.Equal(HttpStatusCode.Forbidden, wrong.StatusCode);
    }

    [Fact]
    public void Tokens_recorded_from_the_Node_library_verify_and_the_tampered_ones_do_not()
    {
        using var doc = JsonDocument.Parse(File.ReadAllText(Path.Combine(RepoPaths.DotnetServer, "contracts-generated", "vectors", "csrf.json")));
        var vectors = doc.RootElement.GetProperty("vectors").EnumerateArray().ToList();
        Assert.Contains(vectors, v => v.GetProperty("valid").GetBoolean());
        Assert.Contains(vectors, v => !v.GetProperty("valid").GetBoolean());
        foreach (var v in vectors)
            Assert.Equal(v.GetProperty("valid").GetBoolean(), CsrfTokens.Verify(v.GetProperty("secret").GetString(), v.GetProperty("token").GetString()));
    }

    [Fact]
    public void A_token_made_here_has_the_shape_Node_verifies()
    {
        var secret = CsrfTokens.NewSecret();
        var token = CsrfTokens.Create(secret);
        Assert.Matches("^[A-Za-z0-9]{8}-[A-Za-z0-9_-]{43}$", token);
        Assert.Matches("^[A-Za-z0-9_-]{24}$", secret);
        Assert.True(CsrfTokens.Verify(secret, token));
        Assert.False(CsrfTokens.Verify(CsrfTokens.NewSecret(), token));
    }
}
