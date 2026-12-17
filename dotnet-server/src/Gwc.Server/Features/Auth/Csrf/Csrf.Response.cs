namespace Gwc.Server.Features.Auth.Csrf;

/// <summary>The body of <c>GET /auth/csrf</c>: the token the page sends back in <c>x-csrf-token</c>. The secret never leaves the cookie.</summary>
public sealed record CsrfTokenResponse(string CsrfToken);
