using Gwc.Server.Generated;
using Microsoft.AspNetCore.Diagnostics;
using Microsoft.AspNetCore.Http.Features;
using Microsoft.Net.Http.Headers;

namespace Gwc.Server.Platform.Http;

/// <summary>
/// The security headers on EVERY response, and the crawl-directive half of FR-025: the port of <c>plugins/02-security-headers.ts</c>
/// (helmet's set, then an <c>onSend</c> that stamps <c>X-Robots-Tag</c> and <c>Cache-Control: private, no-store</c> from the surface's posture).
/// The values are the ones recorded from the running Node server (<c>parity/golden/headers/</c>), not ones remembered.
/// <list type="bullet">
/// <item>Everything is applied when the response STARTS, not on the way in: the exception handler clears a response's headers before it writes
/// its problem, and a header set earlier would be gone from exactly the responses that most need them.</item>
/// <item>helmet's set is added only where the handler has not set the header itself (a handler may serve its own policy); the two posture
/// headers are forced, as they are in Node, because a gated answer that a proxy cached would be a PII breach and a gated URL that leaked
/// through a referrer must still not be listed.</item>
/// <item><c>X-Robots-Tag</c> is in addition to the 401, not instead of it: URL shapes leak through referrers and shared links (§10.1).</item>
/// </list>
/// </summary>
public sealed class SecurityHeadersMiddleware(RequestDelegate next)
{
    /// <summary>
    /// helmet's defaults merged with the club's directives, in the order Node emits them. <c>{script}</c> and <c>{style}</c> are the response's
    /// nonces. No <c>'self'</c> on scripts and styles: only a tag carrying the nonce runs.
    /// </summary>
    internal const string PolicyTemplate =
        "default-src 'self';base-uri 'self';font-src 'self' https: data:;form-action 'self';frame-ancestors 'none';img-src 'self' data:;" +
        "object-src 'none';script-src 'nonce-{script}';script-src-attr 'none';style-src 'nonce-{style}';upgrade-insecure-requests";

    /// <summary>The fixed part of helmet's set; the CSP is built per response.</summary>
    internal static readonly IReadOnlyList<KeyValuePair<string, string>> Fixed =
    [
        new("Cross-Origin-Opener-Policy", "same-origin"),
        new("Cross-Origin-Resource-Policy", "same-origin"),
        new("Origin-Agent-Cluster", "?1"),
        new("Referrer-Policy", "strict-origin-when-cross-origin"),
        new("Strict-Transport-Security", "max-age=31536000; includeSubDomains"),
        new("X-Content-Type-Options", "nosniff"),
        new("X-DNS-Prefetch-Control", "off"),
        new("X-Download-Options", "noopen"),
        new("X-Frame-Options", "SAMEORIGIN"),
        new("X-Permitted-Cross-Domain-Policies", "none"),
        new("X-XSS-Protection", "0"),
    ];

    public Task InvokeAsync(HttpContext context)
    {
        // The nonce exists from the start, because a handler that renders HTML needs it before the response starts.
        var nonce = new CspNonceFeature();
        context.Features.Set<ICspNonceFeature>(nonce);
        context.Response.OnStarting(static state => { Apply((HttpContext)state, ((HttpContext)state).Features.Get<ICspNonceFeature>()!); return Task.CompletedTask; }, context);
        return next(context);
    }

    internal static void Apply(HttpContext context, ICspNonceFeature nonce)
    {
        var headers = context.Response.Headers;

        if (!headers.ContainsKey(HeaderNames.ContentSecurityPolicy))
            headers[HeaderNames.ContentSecurityPolicy] = PolicyTemplate.Replace("{script}", nonce.Script, StringComparison.Ordinal).Replace("{style}", nonce.Style, StringComparison.Ordinal);
        foreach (var (name, value) in Fixed)
            if (!headers.ContainsKey(name)) headers[name] = value;

        var posture = PostureOf(context);
        if (!posture.Indexed) headers["X-Robots-Tag"] = "noindex, nofollow";
        // Credentials and gated state are never cached by a browser or a proxy: every /auth/ response, public posture or not (auth routes' onSend hook in Node).
        var rawTarget = context.Features.Get<IHttpRequestFeature>()?.RawTarget ?? context.Request.Path.Value ?? "/";
        if (!posture.Public || rawTarget.StartsWith("/auth/", StringComparison.Ordinal)) headers[HeaderNames.CacheControl] = "private, no-store";
    }

    /// <summary>
    /// The route's own declared audience wins over the table, and a request no route matched has none. A response written by the exception
    /// handler has lost its endpoint (the middleware clears it), so the one the request was routed to is read from the feature that keeps it.
    /// </summary>
    private static ResolvedPosture PostureOf(HttpContext context)
    {
        var endpoint = context.GetEndpoint() ?? context.Features.Get<IExceptionHandlerFeature>()?.Endpoint;
        var audience = endpoint?.Metadata.GetMetadata<PostureMetadata>()?.Audience;
        // The raw target, not the decoded path: Node resolves the posture from the URL as it arrived.
        var target = context.Features.Get<IHttpRequestFeature>()?.RawTarget ?? context.Request.Path.Value ?? "/";
        return SurfacePosture.For(audience, target);
    }
}
