// Wire shapes of every problem body: ProblemResponse and its sealed subtypes. No ASP.NET Core types here.
// A new data-carrying problem is a new sealed subtype IN THIS FILE, chained to one catalogue entry, with a row in
// contracts/problem-responses.md section 3 and a registration in GwcJsonContext. Never an open dictionary.
using System.Text.Json.Serialization;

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
