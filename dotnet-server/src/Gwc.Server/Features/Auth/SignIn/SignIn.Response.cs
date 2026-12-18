using System.Text.Json.Serialization;
using Gwc.Server.Platform.Auth;

namespace Gwc.Server.Features.Auth.SignIn;

/// <summary>
/// <c>signInResponseSchema</c>: only the members an outcome carries are written. The tokens are present only for a bearer client (the app); a browser gets them as cookies.
/// </summary>
public sealed record SignInResponse(
    string Outcome,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] string? AccessToken = null,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] string? RefreshToken = null,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] int? ExpiresIn = null,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] PrincipalResponse? Principal = null,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] Guid? ChallengeId = null,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] string? SentTo = null);
