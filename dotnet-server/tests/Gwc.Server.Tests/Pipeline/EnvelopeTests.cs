using System.Net;
using System.Net.Http.Headers;
using System.Text;
using System.Text.Json;
using Gwc.Server.Generated;
using Gwc.Server.Platform.Budgets;
using Gwc.Server.Platform.Http;
using Gwc.Server.Tests.Fixtures;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Routing;
using Xunit;

namespace Gwc.Server.Tests.Envelope;

/// <summary>
/// FR-049, FR-017: one error envelope for every route, on a real socket. The endpoints are TEST-ONLY and are held to the same posture rule as
/// any route; they exist because only <c>/health/*</c>, <c>/auth/csrf</c> and unknown paths exist on the real server at this stage.
/// </summary>
public sealed class EnvelopeTests
{
    private const string Leak = "anna.schmidt@example.de";
    private const string LeakedToken = "rt_8fK2mQ9xLp4vN7wZ3bY6cH1dJ5gT0sRa";

    private static KestrelFixture Server() => new KestrelFixture()
        .WithServices(static s => s.AddTestJson())
        .WithTestEndpoints(static app =>
        {
            app.MapPost("/test/json", static (ProbeBody body) => Results.Ok(new { ok = body.Name.Length > 0 })).Declare(Posture.Public(), RouteClasses.PublicPage);
            app.MapPost("/test/upload", static async (HttpRequest request) =>
            {
                await request.Body.CopyToAsync(Stream.Null);
                return Results.Ok();
            }).WithMetadata(new Microsoft.AspNetCore.Mvc.RequestSizeLimitAttribute(100)).Declare(Posture.Public(), RouteClasses.MediaUpload);
            app.MapGet("/test/boom", static () => Throw()).Declare(Posture.Public(), RouteClasses.PublicPage);
            app.MapGet("/test/get-only", static () => Results.Ok()).Declare(Posture.Public(), RouteClasses.PublicPage);
        });

    private static IResult Throw() => throw new InvalidOperationException($"lookup failed for {Leak} with {LeakedToken}");

    private static async Task<JsonElement> BodyOf(HttpResponseMessage response) =>
        JsonDocument.Parse(await response.Content.ReadAsStringAsync()).RootElement.Clone();

    private static StringContent Json(string text) => new(text, Encoding.UTF8, "application/json");

    private static void AssertEnvelope(HttpResponseMessage response, JsonElement body, string type, int status)
    {
        Assert.Equal((HttpStatusCode)status, response.StatusCode);
        Assert.Equal("application/problem+json", response.Content.Headers.ContentType?.MediaType);
        Assert.Equal(type, body.GetProperty("type").GetString());
        Assert.Equal(status, body.GetProperty("status").GetInt32());
        Assert.True(RequestIds.IsRequestId(body.GetProperty("requestId").GetString()));
        Assert.Equal(response.Headers.GetValues("x-request-id").Single(), body.GetProperty("requestId").GetString());
    }

    [Fact]
    public async Task A_malformed_JSON_body_is_a_400_in_the_envelope_and_names_no_internal_type()
    {
        await using var server = await Server().StartAsync();

        using var response = await server.Client.PostAsync("/test/json", Json("{ this is not json"));
        var body = await BodyOf(response);

        AssertEnvelope(response, body, GermanWorldClub.Shared.Contracts.Problems.Conflict.Type, 400);
        Assert.Equal("/test/json", body.GetProperty("instance").GetString());
        Assert.DoesNotContain("ProbeBody", body.GetRawText(), StringComparison.Ordinal);
    }

    [Fact]
    public async Task A_missing_body_is_a_400_in_the_envelope()
    {
        await using var server = await Server().StartAsync();
        using var request = new HttpRequestMessage(HttpMethod.Post, "/test/json") { Content = new ByteArrayContent([]) };
        request.Content.Headers.ContentType = new MediaTypeHeaderValue("application/json");

        using var response = await server.Client.SendAsync(request);

        AssertEnvelope(response, await BodyOf(response), GermanWorldClub.Shared.Contracts.Problems.Conflict.Type, 400);
    }

    [Fact]
    public async Task An_unsupported_content_type_is_a_415_in_the_envelope()
    {
        await using var server = await Server().StartAsync();

        using var response = await server.Client.PostAsync("/test/json", new StringContent("name=x", Encoding.UTF8, "text/plain"));

        AssertEnvelope(response, await BodyOf(response), GermanWorldClub.Shared.Contracts.Problems.Conflict.Type, 415);
    }

    [Fact]
    public async Task A_body_over_the_limit_is_a_413_and_is_media_too_large()
    {
        await using var server = await Server().StartAsync();

        using var response = await server.Client.PostAsync("/test/upload", new ByteArrayContent(new byte[5000]));

        AssertEnvelope(response, await BodyOf(response), GermanWorldClub.Shared.Contracts.Problems.MediaTooLarge.Type, 413);
    }

    [Fact]
    public async Task A_body_inside_the_limit_is_accepted_which_is_what_makes_the_413_a_decision()
    {
        // Counter-assertion: the same route, a small body, no refusal.
        await using var server = await Server().StartAsync();

        using var response = await server.Client.PostAsync("/test/upload", new ByteArrayContent(new byte[50]));

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
    }

    [Fact]
    public async Task An_unexpected_fault_is_the_generic_INTERNAL_problem_with_no_message_stack_or_value()
    {
        await using var server = await Server().StartAsync();

        using var response = await server.Client.GetAsync("/test/boom");
        var text = await response.Content.ReadAsStringAsync();
        var body = JsonDocument.Parse(text).RootElement;

        AssertEnvelope(response, body, GermanWorldClub.Shared.Contracts.Problems.Internal.Type, 500);
        Assert.Equal("An internal error occurred.", body.GetProperty("detail").GetString());
        Assert.DoesNotContain(Leak, text, StringComparison.Ordinal);
        Assert.DoesNotContain(LeakedToken, text, StringComparison.Ordinal);
        Assert.DoesNotContain("InvalidOperationException", text, StringComparison.Ordinal);
        Assert.DoesNotContain(" at ", text, StringComparison.Ordinal);
    }

    [Fact]
    public async Task An_unknown_path_is_a_404_problem_with_Nodes_detail()
    {
        await using var server = await Server().StartAsync();

        using var response = await server.Client.GetAsync("/no/such/path?x=1");
        var body = await BodyOf(response);

        AssertEnvelope(response, body, GermanWorldClub.Shared.Contracts.Problems.NotFound.Type, 404);
        Assert.Equal("No resource exists at this path.", body.GetProperty("detail").GetString());
        Assert.Equal("/no/such/path", body.GetProperty("instance").GetString());
    }

    [Fact]
    public async Task A_method_the_route_does_not_register_is_the_same_404_and_reveals_no_Allow_header()
    {
        await using var server = await Server().StartAsync();

        using var response = await server.Client.PostAsync("/test/get-only", Json("{}"));
        var body = await BodyOf(response);

        AssertEnvelope(response, body, GermanWorldClub.Shared.Contracts.Problems.NotFound.Type, 404);
        Assert.Empty(response.Content.Headers.Allow);
    }

    [Fact]
    public async Task A_browser_gets_the_HTML_page_noindex_with_the_reference_and_without_the_path()
    {
        await using var server = await Server().StartAsync();
        using var request = new HttpRequestMessage(HttpMethod.Get, "/very/secret/<script>alert(1)</script>");
        request.Headers.Accept.ParseAdd("text/html");

        using var response = await server.Client.SendAsync(request);
        var html = await response.Content.ReadAsStringAsync();

        Assert.Equal(HttpStatusCode.NotFound, response.StatusCode);
        Assert.Equal("text/html", response.Content.Headers.ContentType?.MediaType);
        Assert.Equal("noindex, nofollow", response.Headers.GetValues("x-robots-tag").Single());
        Assert.Contains(response.Headers.GetValues("x-request-id").Single(), html, StringComparison.Ordinal);
        Assert.DoesNotContain("secret", html, StringComparison.Ordinal);
        Assert.DoesNotContain("<script", html, StringComparison.OrdinalIgnoreCase);
        Assert.DoesNotContain(" style=", html, StringComparison.Ordinal);
    }

    [Fact]
    public async Task Without_Accept_html_the_same_path_is_JSON_which_is_what_makes_the_page_a_choice()
    {
        await using var server = await Server().StartAsync();

        using var response = await server.Client.GetAsync("/no/such/path");

        Assert.Equal("application/problem+json", response.Content.Headers.ContentType?.MediaType);
    }

    [Fact]
    public async Task A_client_request_id_is_echoed_only_on_its_own_header_and_never_in_the_body_as_the_id()
    {
        await using var server = await Server().StartAsync();
        using var request = new HttpRequestMessage(HttpMethod.Get, "/no/such/path");
        request.Headers.TryAddWithoutValidation("x-request-id", "client-trace-0001");

        using var response = await server.Client.SendAsync(request);
        var body = await BodyOf(response);

        Assert.Equal("client-trace-0001", response.Headers.GetValues("x-client-request-id").Single());
        Assert.NotEqual("client-trace-0001", body.GetProperty("requestId").GetString());
    }
}
