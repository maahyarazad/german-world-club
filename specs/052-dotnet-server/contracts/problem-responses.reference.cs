// REFERENCE IMPLEMENTATION (not compiled by dotnet-server). Task T024 copies it into
// src/Gwc.Server/Platform/Errors/ as the two files marked below.
//
// Compiled and run on .NET 10.0.400 through a real Kestrel on 2026-12-17; the cases it passed
// are listed in problem-responses.md ("What was proven"). Two facts from that run decide how it
// MUST be wired, and both are tests in T023:
//   1. GwcJsonContext must REPLACE the HTTP JSON resolver (`SerializerOptions.TypeInfoResolver =
//      GwcJsonContext.Default`). Chaining it in front of the default resolver compiled and ran, and
//      silently serialised an unregistered response type through reflection. Only replacement makes
//      "not in the context" an error, which is the Principle VI allow-list.
//   2. Every ProblemResponse subtype is declared in ProblemResponses.cs and nowhere else.
//
// The owner-supplied `Problem` and `Problems` (73 entries) are used unchanged. Delete the owner's
// `ProblemResponse` record and `ProblemExtensions` class from the copy of Problems.cs: they live here.

using System.Text.Json;
using System.Text.Json.Serialization;
using GermanWorldClub.Shared.Contracts;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Http.Features;

// =======================================================================================
// File 1: Platform/Errors/ProblemResponses.cs      (wire shapes; no ASP.NET Core types)
// =======================================================================================
namespace GermanWorldClub.Shared.Contracts
{
    // ---- values that appear inside a problem body --------------------------------------------------

    /// <summary>One entry of <c>errors[]</c>. <c>Path</c> is the JSON pointer without its leading slash
    /// (<c>confirm/fromCityId</c>), or <c>(body)</c> when the body as a whole is wrong.</summary>
    public sealed record FieldError(
        [property: JsonPropertyName("path")] string Path,
        [property: JsonPropertyName("message")] string Message);

    /// <summary>One entry of the marketplace's <c>problems[]</c> (a different member from <c>errors[]</c>, on purpose: Node's).</summary>
    public sealed record FieldReason(
        [property: JsonPropertyName("field")] string Field,
        [property: JsonPropertyName("reason")] string Reason);

    public sealed record OpenRecord(
        [property: JsonPropertyName("id")] string Id,
        [property: JsonPropertyName("title")] string Title,
        [property: JsonPropertyName("category")] string Category);

    public sealed record BlockingOffer(
        [property: JsonPropertyName("id")] string Id,
        [property: JsonPropertyName("title")] string Title);

    public sealed record CityRef(
        [property: JsonPropertyName("id")] string Id,
        [property: JsonPropertyName("name")] string Name,
        [property: JsonPropertyName("countryName")] string CountryName);

    [JsonConverter(typeof(JsonStringEnumConverter<CityChangeBlockReason>))]
    public enum CityChangeBlockReason
    {
        [JsonStringEnumMemberName("month-used")] MonthUsed,
        [JsonStringEnumMemberName("open-records")] OpenRecords,
    }

    [JsonConverter(typeof(JsonStringEnumConverter<CityStanding>))]
    public enum CityStanding
    {
        [JsonStringEnumMemberName("pending")] Pending,
        [JsonStringEnumMemberName("authorised")] Authorised,
        [JsonStringEnumMemberName("declined")] Declined,
    }

    [JsonConverter(typeof(JsonStringEnumConverter<CityAssignRefusal>))]
    public enum CityAssignRefusal
    {
        [JsonStringEnumMemberName("owner")] Owner,
        [JsonStringEnumMemberName("not-authorised")] NotAuthorised,
    }

    /// <summary>A member's city and what blocks changing it. <c>city</c>, <c>chosenAt</c> and <c>reason</c> are always written, null included.</summary>
    public sealed record MemberCity(
        [property: JsonPropertyName("city")] CityRef? City,
        [property: JsonPropertyName("chosenAt")] string? ChosenAt,
        [property: JsonPropertyName("canChange")] bool CanChange,
        [property: JsonPropertyName("reason")] CityChangeBlockReason? Reason,
        [property: JsonPropertyName("nextWindowOn")] string NextWindowOn,
        [property: JsonPropertyName("openRecords")] IReadOnlyList<OpenRecord> OpenRecords);

    // ---- the base: a problem with nothing to add ---------------------------------------------------

    /// <summary>
    /// Every RFC 9457 problem body. <c>type</c>, <c>title</c> and <c>status</c> come from a catalogue entry
    /// and are fixed at construction. <c>detail</c>, <c>instance</c> and <c>requestId</c> belong to one
    /// occurrence and are filled when the response is written (<c>ProblemResult</c> copies with <c>with</c>).
    /// A problem that carries data a client acts on is a sealed subtype below, declared in THIS file only,
    /// and fixes its own catalogue entry in its base call, so a pairing of the wrong problem and the wrong
    /// data cannot be written. Subtypes add typed members; there is no open dictionary, so no member can
    /// be undeclared and none can shadow a standard one.
    /// </summary>
    public record ProblemResponse
    {
        public ProblemResponse(Problem problem)
        {
            Type = problem.Type;
            Title = problem.Title;
            Status = problem.Status;
        }

        [JsonPropertyName("type")] public string Type { get; init; }
        [JsonPropertyName("title")] public string Title { get; init; }
        [JsonPropertyName("status")] public int Status { get; init; }

        [JsonPropertyName("detail"), JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
        public string? Detail { get; init; }

        [JsonPropertyName("instance"), JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
        public string? Instance { get; init; }

        [JsonPropertyName("requestId"), JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
        public string? RequestId { get; init; }
    }

    // ---- validation: validation-failed (400) and invalid-mobile (422) -----------------------------

    public sealed record ValidationProblemResponse : ProblemResponse
    {
        public const string DefaultDetail = "One or more fields are invalid.";

        private ValidationProblemResponse(Problem problem, IReadOnlyList<FieldError> errors) : base(problem)
        {
            Errors = errors;
            Detail = DefaultDetail;
        }

        [JsonPropertyName("errors")] public IReadOnlyList<FieldError> Errors { get; init; }

        public static ValidationProblemResponse Failed(IReadOnlyList<FieldError> errors) => new(Problems.ValidationFailed, errors);
        public static ValidationProblemResponse InvalidMobile(IReadOnlyList<FieldError> errors) => new(Problems.InvalidMobile, errors);
    }

    // ---- cities: Node's cityProblem(...) extensions ------------------------------------------------

    public sealed record CityConfirmationStaleProblem(
        [property: JsonPropertyName("current")] MemberCity Current) : ProblemResponse(Problems.CityConfirmationStale);

    public sealed record CityOpenRecordsProblem(
        [property: JsonPropertyName("openRecords")] IReadOnlyList<OpenRecord> OpenRecords) : ProblemResponse(Problems.CityOpenRecords);

    public sealed record CityChangeNotAvailableProblem(
        [property: JsonPropertyName("nextWindowOn")] string NextWindowOn) : ProblemResponse(Problems.CityChangeNotAvailable);

    public sealed record CityRequestDecidedProblem(
        [property: JsonPropertyName("currentStatus")] CityStanding CurrentStatus) : ProblemResponse(Problems.CityRequestDecided);

    /// <summary><c>currentStatus</c> is absent when the row changed while the request was being made (Node request.ts:192).</summary>
    public sealed record CityAlreadyRequestedProblem(
        [property: JsonPropertyName("currentStatus"), JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] CityStanding? CurrentStatus)
        : ProblemResponse(Problems.CityAlreadyRequested);

    public sealed record CityHasActiveOffersProblem(
        [property: JsonPropertyName("offers")] IReadOnlyList<BlockingOffer> Offers) : ProblemResponse(Problems.CityHasActiveOffers);

    /// <summary><c>reason: owner</c> carries no <c>cityIds</c>; <c>reason: not-authorised</c> carries them.</summary>
    public sealed record CityNotAssignableProblem(
        [property: JsonPropertyName("reason")] CityAssignRefusal Reason,
        [property: JsonPropertyName("cityIds"), JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] IReadOnlyList<string>? CityIds = null)
        : ProblemResponse(Problems.CityNotAssignable);

    public sealed record CityNotAuthorisedProblem(
        [property: JsonPropertyName("cityIds")] IReadOnlyList<string> CityIds) : ProblemResponse(Problems.CityNotAuthorised);

    public sealed record CityNotAssignedProblem(
        [property: JsonPropertyName("cityIds")] IReadOnlyList<string> CityIds) : ProblemResponse(Problems.CityNotAssigned);

    /// <summary>The single-city forms send no <c>cityIds</c>; the several-cities forms send the ones not in the catalogue.</summary>
    public sealed record CityUnknownProblem(
        [property: JsonPropertyName("cityIds"), JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] IReadOnlyList<string>? CityIds = null)
        : ProblemResponse(Problems.CityUnknown);

    // ---- media -------------------------------------------------------------------------------------

    /// <summary><c>detectedType</c> is null when the bytes match nothing; it is written as null, not omitted (Node validate.ts:155).</summary>
    public sealed record UnsupportedMediaProblem(
        [property: JsonPropertyName("detectedType")] string? DetectedType,
        [property: JsonPropertyName("acceptedTypes")] IReadOnlyList<string> AcceptedTypes) : ProblemResponse(Problems.UnsupportedMediaType);

    // ---- marketplace: the one hand-built body that carries data ------------------------------------

    /// <summary>Node controller.ts:73. Always written in the <see cref="ProblemStyle.Inline"/> style, and the member is <c>problems</c>.</summary>
    public sealed record MarketplaceDetailsProblem(
        [property: JsonPropertyName("problems")] IReadOnlyList<FieldReason> Fields) : ProblemResponse(Problems.ValidationFailed);
}

// =======================================================================================
// File 2: Platform/Errors/ProblemResults.cs        (writes a ProblemResponse; Minimal APIs only)
// =======================================================================================
namespace GermanWorldClub.Api.Http
{
    /// <summary>Set by the request-id middleware (T056); read when a problem is written.</summary>
    public interface IRequestIdFeature { string Id { get; } }

    /// <summary>
    /// Implemented in Platform/Errors (T059, the port of modules/public/templates/error-page.ts) and registered at
    /// start-up. Absent, as in a unit test: every error is JSON.
    /// </summary>
    public interface IErrorPageWriter
    {
        Task WriteAsync(HttpContext context, int status, string title, string? requestId);
    }

    /// <summary>
    /// Node answers in two body families. <b>Envelope</b> is the error handler, the not-found handler and
    /// load shedding. <b>Inline</b> is a controller that builds the body by hand (marketplace, messaging,
    /// RAG): <c>application/json</c>, no <c>requestId</c>, <c>instance</c> keeps the query string, and
    /// <c>detail</c> is present only when the call site gave one. Inline exists so parity can be exact;
    /// unifying it is a decision for node-drift-notes.md, not a quiet change.
    /// </summary>
    public enum ProblemStyle { Envelope, Inline }

    public readonly record struct ProblemOptions(
        ProblemStyle Style = ProblemStyle.Envelope,
        int? RetryAfterSeconds = null,
        bool VerbatimDetail = false);

    public static class ProblemResults
    {
        /// <summary>A problem with nothing to add.</summary>
        public static IResult ToResult(this Problem problem, string? detail = null, ProblemOptions options = default)
            => new ProblemResult(new ProblemResponse(problem), detail, options);

        /// <summary>A problem that carries typed data. The catalogue entry comes from the record itself.</summary>
        public static IResult ToResult(this ProblemResponse response, string? detail = null, ProblemOptions options = default)
            => new ProblemResult(response, detail, options);
    }

    internal sealed class ProblemResult(ProblemResponse body, string? detail, ProblemOptions options) : IResult
    {
        public async Task ExecuteAsync(HttpContext httpContext)
        {
            var inline = options.Style == ProblemStyle.Inline;
            var raw = httpContext.Features.Get<IHttpRequestFeature>()?.RawTarget ?? httpContext.Request.Path.Value ?? "/";
            var q = raw.IndexOf('?');
            var requestId = httpContext.Features.Get<IRequestIdFeature>()?.Id;

            // Node's detailFor: a 5xx never leaks; a 4xx is the raiser's text, else the type's own default, else the title.
            var shownDetail = inline ? detail ?? body.Detail
                : body.Status >= 500 && !options.VerbatimDetail ? "An internal error occurred."
                : detail ?? body.Detail ?? body.Title;

            var final = body with
            {
                Detail = shownDetail,
                // request.url.split('?')[0] on the envelope; request.url on a hand-built body. Raw: still encoded.
                Instance = inline || q < 0 ? raw : raw[..q],
                RequestId = inline ? null : requestId,
            };

            var response = httpContext.Response;
            response.StatusCode = final.Status;
            if (options.RetryAfterSeconds is { } seconds)
                response.Headers.RetryAfter = seconds.ToString(System.Globalization.CultureInfo.InvariantCulture);

            // Node's wantsHtml: the envelope answers a browser's navigation with the club's error page.
            if (!inline && WantsHtml(httpContext) && httpContext.RequestServices.GetService<IErrorPageWriter>() is { } page)
            {
                await page.WriteAsync(httpContext, final.Status, final.Title, requestId);
                return;
            }

            // The RUNTIME type is written, so a subtype's members land in the same object, and the type must be
            // in GwcJsonContext. That is an error only if the context REPLACES the resolver (see the file header).
            await response.WriteAsJsonAsync(final, final.GetType(), (JsonSerializerOptions?)null,
                inline ? "application/json; charset=utf-8" : "application/problem+json; charset=utf-8",
                httpContext.RequestAborted);
        }

        private static bool WantsHtml(HttpContext c)
            => c.Request.Headers.Accept.ToString().Contains("text/html", StringComparison.Ordinal)
               && !(c.Request.Path.Value ?? "").StartsWith("/api", StringComparison.Ordinal);
    }
}
