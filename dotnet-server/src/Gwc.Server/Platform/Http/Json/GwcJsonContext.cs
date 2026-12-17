using System.Text.Json.Serialization;
using GermanWorldClub.Shared.Contracts;

namespace Gwc.Server.Platform.Http.Json;

/// <summary>
/// THE response allow-list (constitution Principle VI). A type that is not registered here cannot be written to a client: the
/// HTTP JSON resolver is REPLACED by this context (<see cref="GwcJson.Configure"/>), never chained in front of the default one,
/// because a chained context lets an unregistered type through by reflection and says nothing (proven in
/// <c>contracts/problem-responses.md</c> §5). Every wire DTO of a later slice is added below, in the slice that introduces it.
/// <c>EntitiesStayInsideTests</c> (T036) fails the build if a <c>Gwc.Server.Generated.Model</c> entity is ever listed.
/// </summary>
[JsonSourceGenerationOptions(PropertyNamingPolicy = JsonKnownNamingPolicy.CamelCase)]
// The error family: the base and its twelve other sealed subtypes (ProblemResponses.cs is the only place a subtype may be declared).
[JsonSerializable(typeof(ProblemResponse))]
[JsonSerializable(typeof(ValidationProblemResponse))]
[JsonSerializable(typeof(CityConfirmationStaleProblem))]
[JsonSerializable(typeof(CityOpenRecordsProblem))]
[JsonSerializable(typeof(CityChangeNotAvailableProblem))]
[JsonSerializable(typeof(CityRequestDecidedProblem))]
[JsonSerializable(typeof(CityAlreadyRequestedProblem))]
[JsonSerializable(typeof(CityHasActiveOffersProblem))]
[JsonSerializable(typeof(CityNotAssignableProblem))]
[JsonSerializable(typeof(CityNotAuthorisedProblem))]
[JsonSerializable(typeof(CityNotAssignedProblem))]
[JsonSerializable(typeof(CityUnknownProblem))]
[JsonSerializable(typeof(UnsupportedMediaProblem))]
[JsonSerializable(typeof(MarketplaceDetailsProblem))]
// Health
[JsonSerializable(typeof(Gwc.Server.Platform.Health.LivenessResponse))]
[JsonSerializable(typeof(Gwc.Server.Platform.Health.ReadinessResponse))]
public partial class GwcJsonContext : JsonSerializerContext;
