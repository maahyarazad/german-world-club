using System.Text.Json.Serialization;

namespace Gwc.Server.Platform.Auth;

/// <summary>The principal a sign-in returns: identity only, never permissions. <c>displayName</c> is null on the wire when a member has none (not omitted).</summary>
public sealed record PrincipalResponse(Guid Id, string Kind, string? DisplayName);

/// <summary><c>tokenPairResponseSchema</c> for a bearer client (verify-otp, refresh): the browser's twin carries the same tokens as cookies and returns only <c>expiresIn</c>.</summary>
public sealed record TokenPairResponse(string AccessToken, string RefreshToken, int ExpiresIn, PrincipalResponse Principal);

/// <summary>A browser refresh's answer: the tokens went into cookies.</summary>
public sealed record ExpiresInResponse(int ExpiresIn);

/// <summary>A bearer refresh's answer: no principal (<c>tokenPairResponseSchema.principal</c> is optional and Node's refresh never sets it).</summary>
public sealed record RefreshedTokensResponse(string AccessToken, string RefreshToken, int ExpiresIn);
