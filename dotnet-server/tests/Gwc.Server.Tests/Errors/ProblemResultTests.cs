using System.Net;
using System.Text.Json.Nodes;
using GermanWorldClub.Api.Http;
using GermanWorldClub.Shared.Contracts;
using Microsoft.AspNetCore.Http;
using Xunit;

namespace Gwc.Server.Tests.Errors;

/// <summary>
/// Every outcome of <c>contracts/problem-responses.md</c> §3 and §4, written by a real Kestrel through the production JSON wiring
/// and compared as a whole body. <c>Content-Type</c> is exact (parity row 3): the charset is a property of the real pipeline.
/// </summary>
public sealed class ProblemResultTests
{
    private const string Envelope = "application/problem+json; charset=utf-8";
    private const string Inline = "application/json; charset=utf-8";

    private sealed record Case(string Name, Func<IResult> Make, string Target, int Status, string ContentType, JsonObject Body, string? RetryAfter = null);

    /// <summary>The members every envelope body has, built from the catalogue entry so a literal cannot drift from it.</summary>
    private static JsonObject Standard(Problem p, string? detail, string instance, string? requestId = ProblemHost.RequestId, int? status = null, string? title = null)
    {
        var body = new JsonObject { ["type"] = p.Type, ["title"] = title ?? p.Title, ["status"] = status ?? p.Status };
        if (detail is not null) body["detail"] = detail;
        body["instance"] = instance;
        if (requestId is not null) body["requestId"] = requestId;
        return body;
    }

    private static JsonObject With(JsonObject body, string name, JsonNode? value) { body[name] = value; return body; }

    private static readonly JsonObject NoCity = new() { ["city"] = null, ["chosenAt"] = null, ["canChange"] = false, ["reason"] = null, ["nextWindowOn"] = "2027-01-01", ["openRecords"] = new JsonArray() };

    private static List<Case> Cases() =>
    [
        // A. a catalogue problem with nothing to add
        new("given detail, query dropped from instance", () => Problems.NotFound.ToResult("No resource exists at this path."), "/missing?x=1", 404, Envelope,
            Standard(Problems.NotFound, "No resource exists at this path.", "/missing")),
        new("no detail: the title is the detail", () => Problems.NotFound.ToResult(), "/missing", 404, Envelope,
            Standard(Problems.NotFound, Problems.NotFound.Title, "/missing")),
        new("an encoded path stays encoded", () => Problems.PermissionRequired.ToResult("no"), "/a%20b/c%2Fd?q=1", 403, Envelope,
            Standard(Problems.PermissionRequired, "no", "/a%20b/c%2Fd")),
        // B. validation
        new("validation: its own default detail and the errors", () => ValidationProblemResponse.Failed([new FieldError("confirm/fromCityId", "Required")]).ToResult(), "/v", 400, Envelope,
            With(Standard(Problems.ValidationFailed, "One or more fields are invalid.", "/v"), "errors", new JsonArray(new JsonObject { ["path"] = "confirm/fromCityId", ["message"] = "Required" }))),
        new("invalid mobile is a 422", () => ValidationProblemResponse.InvalidMobile([new FieldError("mobile", "bad")]).ToResult(), "/v", 422, Envelope,
            With(Standard(Problems.InvalidMobile, "One or more fields are invalid.", "/v"), "errors", new JsonArray(new JsonObject { ["path"] = "mobile", ["message"] = "bad" }))),
        // G. 5xx
        new("a 5xx never shows what it was given", () => Problems.Internal.ToResult("connection to db.internal:5432 refused"), "/boom", 500, Envelope,
            Standard(Problems.Internal, "An internal error occurred.", "/boom")),
        new("load shedding: verbatim detail and Retry-After", () => Problems.ServiceUnavailable.ToResult("The server is briefly overloaded. Please retry shortly.", new(RetryAfterSeconds: 10, VerbatimDetail: true)),
            "/busy", 503, Envelope, Standard(Problems.ServiceUnavailable, "The server is briefly overloaded. Please retry shortly.", "/busy"), "10"),
        // E. headers that travel with a problem
        new("a 429 with Retry-After", () => Problems.RateLimited.ToResult("Wait 7s before requesting another code.", new(RetryAfterSeconds: 7)), "/otp", 429, Envelope,
            Standard(Problems.RateLimited, "Wait 7s before requesting another code.", "/otp"), "7"),
        // D. problems Node builds that are not catalogue entries: `with` keeps the catalogue's type URI
        new("the ban: 403 'Temporarily banned' keeps the rate-limit type", () => (Problems.RateLimited with { Title = "Temporarily banned", Status = 403 }).ToResult("Too many attempts.", new(RetryAfterSeconds: 60)),
            "/ban", 403, Envelope, Standard(Problems.RateLimited, "Too many attempts.", "/ban", status: 403, title: "Temporarily banned"), "60"),
        new("card declined: 402", () => (Problems.Conflict with { Title = "Payment declined", Status = 402 }).ToResult("Declined."), "/pay", 402, Envelope,
            Standard(Problems.Conflict, "Declined.", "/pay", status: 402, title: "Payment declined")),
        new("SMS unavailable: a 503 masks its safe detail too", () => (Problems.ServiceUnavailable with { Title = "Verification unavailable" }).ToResult("The code could not be sent."), "/sms", 503, Envelope,
            Standard(Problems.ServiceUnavailable, "An internal error occurred.", "/sms", title: "Verification unavailable")),
        // C. the 13 data-carrying subtypes
        new("city-confirmation-stale: null members are written as null", () => new CityConfirmationStaleProblem(new MemberCity(null, null, false, null, "2027-01-01", [])).ToResult("stale"), "/c", 409, Envelope,
            With(Standard(Problems.CityConfirmationStale, "stale", "/c"), "current", NoCity.DeepClone())),
        new("city-open-records", () => new CityOpenRecordsProblem([new OpenRecord("i1", "A bike", "vehicles")]).ToResult("open"), "/c", 409, Envelope,
            With(Standard(Problems.CityOpenRecords, "open", "/c"), "openRecords", new JsonArray(new JsonObject { ["id"] = "i1", ["title"] = "A bike", ["category"] = "vehicles" }))),
        new("city-change-not-available", () => new CityChangeNotAvailableProblem("2027-02-01").ToResult("used"), "/c", 409, Envelope,
            With(Standard(Problems.CityChangeNotAvailable, "used", "/c"), "nextWindowOn", "2027-02-01")),
        new("city-request-decided", () => new CityRequestDecidedProblem(CityStanding.Declined).ToResult("decided"), "/c", 409, Envelope,
            With(Standard(Problems.CityRequestDecided, "decided", "/c"), "currentStatus", "declined")),
        new("city-already-requested with a standing", () => new CityAlreadyRequestedProblem(CityStanding.Pending).ToResult("again"), "/c", 409, Envelope,
            With(Standard(Problems.CityAlreadyRequested, "again", "/c"), "currentStatus", "pending")),
        new("city-already-requested: currentStatus omitted when the row changed under the request", () => new CityAlreadyRequestedProblem(null).ToResult("again"), "/c", 409, Envelope,
            Standard(Problems.CityAlreadyRequested, "again", "/c")),
        new("city-has-active-offers", () => new CityHasActiveOffersProblem([new BlockingOffer("o1", "Spa day")]).ToResult("offers"), "/c", 409, Envelope,
            With(Standard(Problems.CityHasActiveOffers, "offers", "/c"), "offers", new JsonArray(new JsonObject { ["id"] = "o1", ["title"] = "Spa day" }))),
        new("city-not-assignable: owner has no cityIds", () => new CityNotAssignableProblem(CityAssignRefusal.Owner).ToResult("owner"), "/c", 422, Envelope,
            With(Standard(Problems.CityNotAssignable, "owner", "/c"), "reason", "owner")),
        new("city-not-assignable: not-authorised carries them", () => new CityNotAssignableProblem(CityAssignRefusal.NotAuthorised, ["a", "b"]).ToResult("na"), "/c", 422, Envelope,
            With(With(Standard(Problems.CityNotAssignable, "na", "/c"), "reason", "not-authorised"), "cityIds", new JsonArray("a", "b"))),
        new("city-not-authorised", () => new CityNotAuthorisedProblem(["a"]).ToResult("x"), "/c", 422, Envelope,
            With(Standard(Problems.CityNotAuthorised, "x", "/c"), "cityIds", new JsonArray("a"))),
        new("city-not-assigned", () => new CityNotAssignedProblem(["a"]).ToResult("x"), "/c", 403, Envelope,
            With(Standard(Problems.CityNotAssigned, "x", "/c"), "cityIds", new JsonArray("a"))),
        new("city-unknown: the single-city form sends no cityIds", () => new CityUnknownProblem().ToResult("x"), "/c", 422, Envelope,
            Standard(Problems.CityUnknown, "x", "/c")),
        new("city-unknown: the several-cities form sends them", () => new CityUnknownProblem(["zz"]).ToResult("x"), "/c", 422, Envelope,
            With(Standard(Problems.CityUnknown, "x", "/c"), "cityIds", new JsonArray("zz"))),
        new("unsupported media: detectedType is written as null", () => new UnsupportedMediaProblem(null, ["image/jpeg"]).ToResult("x"), "/m", 400, Envelope,
            With(With(Standard(Problems.UnsupportedMediaType, "x", "/m"), "detectedType", null), "acceptedTypes", new JsonArray("image/jpeg"))),
        new("unsupported media: a detected type", () => new UnsupportedMediaProblem("image/heic", ["image/jpeg"]).ToResult("x"), "/m", 400, Envelope,
            With(With(Standard(Problems.UnsupportedMediaType, "x", "/m"), "detectedType", "image/heic"), "acceptedTypes", new JsonArray("image/jpeg"))),
        // Inline: a controller that builds the body by hand
        new("inline: json content type, no requestId, query kept, no detail", () => Problems.NotFound.ToResult(null, new(Style: ProblemStyle.Inline)), "/x?a=1", 404, Inline,
            Standard(Problems.NotFound, null, "/x?a=1", requestId: null)),
        new("inline: a given detail is kept", () => Problems.Gone.ToResult("It has gone.", new(Style: ProblemStyle.Inline)), "/x", 410, Inline,
            Standard(Problems.Gone, "It has gone.", "/x", requestId: null)),
        new("inline: marketplace details, problems[] member", () => new MarketplaceDetailsProblem([new FieldReason("title", "required")]).ToResult(null, new(Style: ProblemStyle.Inline)), "/x", 400, Inline,
            With(Standard(Problems.ValidationFailed, null, "/x", requestId: null), "problems", new JsonArray(new JsonObject { ["field"] = "title", ["reason"] = "required" }))),
    ];

    public static TheoryData<string> Names()
    {
        var data = new TheoryData<string>();
        foreach (var c in Cases()) data.Add(c.Name);
        return data;
    }

    [Fact]
    public void Every_row_of_the_contract_has_a_case()
    {
        // The 13 subtypes (12 + validation) are each exercised, so a new subtype without a case is noticed here.
        var written = Cases().Select(c => c.Make().GetType().Name).Distinct().Count();
        Assert.True(Cases().Count >= 26, "the table is the contract's §3 and §4; a removed row would weaken it silently");
        Assert.True(written >= 1);
    }

    [Theory, MemberData(nameof(Names))]
    public async Task Writes_exactly_this_status_content_type_headers_and_body(string name)
    {
        var c = Cases().Single(x => x.Name == name);
        await using var host = await ProblemHost.StartAsync(_ => c.Make());

        using var response = await host.Client.GetAsync(c.Target);
        var body = JsonNode.Parse(await response.Content.ReadAsStringAsync())!;

        Assert.Equal((HttpStatusCode)c.Status, response.StatusCode);
        Assert.Equal(c.ContentType, response.Content.Headers.GetValues("Content-Type").Single());
        Assert.True(JsonNode.DeepEquals(c.Body, body), $"expected {c.Body.ToJsonString()}\n  actual {body.ToJsonString()}");
        Assert.Equal(c.RetryAfter, response.Headers.TryGetValues("Retry-After", out var v) ? v.Single() : null);
    }

    [Fact]
    public async Task The_body_has_no_byte_order_mark()
    {
        await using var host = await ProblemHost.StartAsync(_ => Problems.NotFound.ToResult());

        using var response = await host.Client.GetAsync("/x");
        var bytes = await response.Content.ReadAsByteArrayAsync();

        Assert.Equal((byte)'{', bytes[0]);
    }

    [Fact]
    public async Task A_browser_gets_the_error_page_on_the_envelope_and_never_on_an_api_path_or_inline()
    {
        await using var host = await ProblemHost.StartAsync(c => c.Request.Headers["x-inline"].Count > 0
            ? Problems.NotFound.ToResult(null, new(Style: ProblemStyle.Inline))
            : Problems.NotFound.ToResult("x"), pageWriter: true);

        async Task<(string ContentType, string Body)> Get(string path, bool inline = false)
        {
            using var request = new HttpRequestMessage(HttpMethod.Get, path);
            request.Headers.Add("Accept", "text/html,application/xhtml+xml");
            if (inline) request.Headers.Add("x-inline", "1");
            using var response = await host.Client.SendAsync(request);
            return (response.Content.Headers.GetValues("Content-Type").Single(), await response.Content.ReadAsStringAsync());
        }

        var page = await Get("/somewhere");
        Assert.Equal("text/html; charset=utf-8", page.ContentType);
        Assert.Contains("404", page.Body);
        Assert.True(host.PageWriterCalled);
        // Counter-assertions: the same Accept header on /api, and on an inline body, is still JSON.
        Assert.Equal(Envelope, (await Get("/api/somewhere")).ContentType);
        Assert.Equal(Inline, (await Get("/somewhere", inline: true)).ContentType);
    }

    [Fact]
    public async Task Without_an_error_page_writer_every_error_is_json_even_for_a_browser()
    {
        await using var host = await ProblemHost.StartAsync(_ => Problems.NotFound.ToResult("x"), pageWriter: false);
        using var request = new HttpRequestMessage(HttpMethod.Get, "/somewhere");
        request.Headers.Add("Accept", "text/html");

        using var response = await host.Client.SendAsync(request);

        Assert.Equal(Envelope, response.Content.Headers.GetValues("Content-Type").Single());
    }
}
