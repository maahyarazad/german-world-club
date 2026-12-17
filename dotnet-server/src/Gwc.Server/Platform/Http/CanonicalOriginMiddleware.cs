using Gwc.Server.Platform.Config;
using Microsoft.AspNetCore.Http.Features;

namespace Gwc.Server.Platform.Http;

/// <summary>
/// 301 to the one canonical origin, BEFORE routing, so a variant never reaches a handler and never produces a second indexable copy of the same page.
/// Port of <c>plugins/03-canonical-origin.ts</c>; where it sits among the other early answers was recorded, not assumed (<c>research.md</c> D6).
/// <list type="bullet">
/// <item>Only GET and HEAD. A 301 on a POST is a hazard: clients differ on whether they re-send the body, so a redirected sign-in or upload can silently become an empty GET.</item>
/// <item><c>/health/</c> is exempt, by a case-sensitive prefix: a liveness probe must answer on whatever host it used. (<c>/health</c> without the slash is not, which is how Node behaves.)</item>
/// <item>Only a PUBLIC posture is canonicalised. Gated surfaces are machine and member interfaces, not indexable content, and an unmatched path is gated, so a mistyped URL on the wrong host is a 404 and not a redirect to a 404.</item>
/// </list>
/// </summary>
public sealed class CanonicalOriginMiddleware(RequestDelegate next, GwcOptions options)
{
    private readonly Uri _origin = options.EffectiveCanonicalOrigin;

    public Task InvokeAsync(HttpContext context)
    {
        var method = context.Request.Method;
        if (method != HttpMethods.Get && method != HttpMethods.Head) return next(context);

        // The target as it arrived, query included: Node decides on request.url, not on a decoded path.
        var url = context.Features.Get<IHttpRequestFeature>()?.RawTarget ?? context.Request.Path.Value ?? "/";
        if (url.StartsWith("/health/", StringComparison.Ordinal)) return next(context);
        if (!SurfacePosture.For(audience: null, url).Public) return next(context);

        var host = context.Request.Headers.Host.Count == 0 ? null : context.Request.Headers.Host.ToString();
        var target = CanonicalUrl.Canonicalise(url, host, context.Request.Scheme, _origin);
        return target is null ? next(context) : RedirectResponses.Permanent(context, target);
    }
}
