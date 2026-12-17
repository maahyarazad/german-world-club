using Gwc.Server.Platform.Cqrs;

namespace Gwc.Server.Features.Auth.Csrf;

/// <summary>Asks for a token. <paramref name="ExistingSecret"/> is the <c>gwc_csrf</c> cookie the browser already holds, if any.</summary>
public sealed record CsrfQuery(string? ExistingSecret) : IQuery<CsrfQuery, CsrfOutcome>;

/// <summary>What the endpoint needs: the token, and the secret ONLY when it was just minted (so the endpoint sets the cookie once and not on every call).</summary>
public sealed record CsrfOutcome(string Token, string? NewSecret);
