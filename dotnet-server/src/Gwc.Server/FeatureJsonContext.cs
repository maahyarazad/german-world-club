using System.Text.Json.Serialization;
using Gwc.Server.Features.Auth.Csrf;

namespace Gwc.Server;

/// <summary>
/// The wire DTOs of the feature slices, the second half of the response allow-list. <c>Platform</c> may not name a <c>Features</c> type (slice rule 3), so
/// <see cref="Platform.Http.Json.GwcJsonContext"/> cannot list them; this context lives in the composition root, which knows both, and <c>ServerHost</c> combines
/// the two. Two source-generated contexts only: no reflection resolver is ever chained, so a type in neither is still refused, and <c>PostureGate</c> checks
/// every endpoint's body and response types against the combined resolver at boot.
/// </summary>
[JsonSourceGenerationOptions(PropertyNamingPolicy = JsonKnownNamingPolicy.CamelCase)]
[JsonSerializable(typeof(CsrfTokenResponse))]
[JsonSerializable(typeof(Features.Auth.SignIn.SignInBody))]
[JsonSerializable(typeof(Features.Auth.SignIn.SignInResponse))]
[JsonSerializable(typeof(Features.Auth.VerifyOtp.VerifyOtpBody))]
[JsonSerializable(typeof(Features.Auth.ResendOtp.ResendOtpBody))]
[JsonSerializable(typeof(Features.Auth.Refresh.RefreshBody))]
[JsonSerializable(typeof(Features.Auth.PasswordReset.RequestLink.RequestLinkBody))]
[JsonSerializable(typeof(Features.Auth.PasswordReset.RequestLink.RequestLinkResponse))]
[JsonSerializable(typeof(Features.Auth.PasswordReset.ConfirmLink.ConfirmLinkBody))]
[JsonSerializable(typeof(Features.Auth.PasswordReset.ConfirmLink.ResetResponse))]
[JsonSerializable(typeof(Features.Auth.PasswordReset.RequestCode.RequestCodeBody))]
[JsonSerializable(typeof(Features.Auth.PasswordReset.RequestCode.RequestCodeResponse))]
[JsonSerializable(typeof(Features.Auth.PasswordReset.ConfirmCode.ConfirmCodeBody))]
[JsonSerializable(typeof(Platform.Auth.ExpiresInResponse))]
[JsonSerializable(typeof(Platform.Auth.RefreshedTokensResponse))]
[JsonSerializable(typeof(Features.Auth.Session.MeMemberResponse))]
[JsonSerializable(typeof(Features.Auth.Session.MeAdminResponse))]
[JsonSerializable(typeof(Features.Auth.Session.StaffSessionResponse))]
[JsonSerializable(typeof(Features.Auth.Session.OrganisationSessionResponse))]
[JsonSerializable(typeof(Platform.Auth.TokenPairResponse))]
[JsonSerializable(typeof(Features.Auth.ResendOtp.ResendOtpResponse))]
public partial class FeatureJsonContext : JsonSerializerContext;
