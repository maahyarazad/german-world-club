using Gwc.Server.Platform.Budgets;
using Gwc.Server.Platform.Config;
using Gwc.Server.Platform.Errors;
using Gwc.Server.Platform.Http;
using Gwc.Server.Platform.Logging;
using Gwc.Server.Platform.RateLimiting;

namespace Gwc.Server.Platform;

/// <summary>
/// The middleware pipeline, written once, in one file (<c>research.md</c> D6). The numbered plugin filenames of the Node server were
/// invented to make this order visible; here it is the order of the lines below, and <c>PipelineOrderTests</c> asserts the
/// sequence <see cref="Build"/> returns. A slot with nothing in it yet is a comment naming what it will hold, so a later task adds
/// one line in the right place and never decides where.
/// </summary>
public static class Pipeline
{
    /// <summary>Adds every middleware, in order, and returns the name of each one it added.</summary>
    public static IReadOnlyList<string> Build(WebApplication app)
    {
        ArgumentNullException.ThrowIfNull(app);
        var applied = new List<string>();
        void Use(string name, Action<WebApplication> add) { add(app); applied.Add(name); }

        // The sequence is research.md D6 as reconciled in T041, and PipelineOrder.Sequence is the same list as data: a slot with nothing in it yet
        // is a comment naming what it will hold, so a later task adds one line in the right place and never decides where.
        if (ForwardedHeadersSetup.Use(app)) applied.Add("ForwardedHeaders");                // 1: before anything that reads scheme, host or client IP (and before HSTS); adds NOTHING when no hop is trusted (T055)
        Use("RequestId", static a => a.UseMiddleware<RequestIdMiddleware>());                // 2: ULID TraceIdentifier; the client's own id is kept as x-client-request-id (T056)
        Use("RequestLogging", static a => a.UseGwcRequestLogging());                         // 3: Serilog, one line per request, redaction central (T057)
        Use("ExceptionHandler", static a => a.UseGwcErrors());                               // 4: IExceptionHandler -> problem+json (a server_faults row for an INTERNAL), then bodiless 4xx/5xx -> problem+json
        Use("SecurityHeaders", static a => a.UseMiddleware<SecurityHeadersMiddleware>());    // 5: helmet's set, the CSP nonce, and X-Robots-Tag / Cache-Control by posture (T062)
        Use("Compression", static a => a.UseResponseCompression());                          // 6: wraps the body of everything below, redirects included
        Use("ETag", static a => a.UseMiddleware<EtagMiddleware>());                          // 7: a body-derived tag and a 304, inside compression so the tag is of the uncompressed bytes
        Use("LoadShedding", static a => a.UseMiddleware<LoadSheddingMiddleware>());          // 8: 503 first, /health/* exempt: Node's under-pressure is registered before CORS, CSRF and the redirects
        Use("Cors", static a =>                                                              // 9: the preflight answers here (204), and the CORS headers go on every response
        {
            a.UseMiddleware<CorsMiddleware>();
            if (!a.Services.GetRequiredService<GwcOptions>().IsProduction) a.UseMiddleware<DevelopmentMediaHeader>();
        });
        Use("Csrf", static a => a.UseMiddleware<CsrfFilter>());                              // 10: unsafe method + access/refresh cookie + no Bearer: 403, route-agnostic, before legacy-redirects
        Use("CanonicalOrigin", static a => a.UseMiddleware<CanonicalOriginMiddleware>());   // 11: 301 before routing, GET/HEAD and public posture only: a variant never reaches a handler (T063)
        Use("LegacyRedirects", static a => a.UseMiddleware<LegacyRedirectsMiddleware>());    // 12: ANY method and ANY path (gated ones too), 301 or 410, after CSRF (T064)
        Use("HeadAsGet", static a => a.UseMiddleware<HeadAsGet>());                          // 13: Fastify answers HEAD for every GET; a MapGet answers 405 (spike S1)

        // 14 Routing. Explicit on purpose: without this call WebApplication inserts routing at the very START of the pipeline, and
        //    every "before routing" middleware above would run after it and could rewrite nothing.
        Use("Routing", static a => a.UseRouting());

        Use("CaseExactRoutes", static a => a.UseMiddleware<CaseExactRoutes>());              // 15: 404 when the path differs from the matched pattern's literals by case, or has a trailing slash
        Use("RequestTimeouts", static a => a.UseMiddleware<RequestTimeoutSetup>());          // 16: after routing, so the deadline of the route class applies
        Use("RateLimiter", static a => a.UseMiddleware<IpStageLimiter>());                   // 17: after routing, before authentication, so an unauthenticated flood is cheap to refuse
        Use("Authentication", static a => a.UseMiddleware<Authz.AuthenticationMiddleware>());  // 18: EdDSA token -> live session -> principal and the account-state gates, never anything read from the token
        Use("Authorization", static a => a.UseMiddleware<Authz.AuthorizationMiddleware>());    // 19: staff module/flag against a per-request snapshot; superadmin bypasses the matrix

        // 20 Endpoints. Explicit, like routing: the order of the two is the order written here.
        Use("Endpoints", static a => a.UseEndpoints(static _ => { }));

        return applied;
    }
}
