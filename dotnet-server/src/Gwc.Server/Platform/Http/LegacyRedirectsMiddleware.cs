using GermanWorldClub.Shared.Contracts;
using GermanWorldClub.Api.Http;
using Gwc.Server.Platform.Config;
using Gwc.Server.Platform.Errors;
using Microsoft.AspNetCore.Http.Features;

namespace Gwc.Server.Platform.Http;

/// <summary>
/// Table-driven legacy redirects (FR-029), before routing: port of <c>plugins/04-legacy-redirects.ts</c>. What the recorded Node behaviour says, which is not
/// what the filename suggests: it applies to EVERY method and to EVERY path, gated ones included, and it runs after the CSRF check and before the route's own
/// guard, so an anonymous request for a retired URL that was once a member page is redirected, not told to sign in. A mapped path redirects even where a live
/// route of the same shape exists: the table is curated by staff, and an entry is a deliberate statement about that URL.
/// </summary>
public sealed class LegacyRedirectsMiddleware(RequestDelegate next, LegacyRedirectTable table, GwcOptions options)
{
    private const string Retired = "This page has been permanently retired.";
    private readonly Uri _origin = options.EffectiveCanonicalOrigin;

    public async Task InvokeAsync(HttpContext context)
    {
        var url = context.Features.Get<IHttpRequestFeature>()?.RawTarget ?? context.Request.Path.Value ?? "/";
        var hit = await table.ResolveAsync(url, context.RequestAborted).ConfigureAwait(false);
        if (hit is null) { await next(context).ConfigureAwait(false); return; }

        if (hit.Status == 410)
        {
            // Deliberately retired: 410 tells a crawler to drop the page, where a 404 only suggests it might come back. Same members as every problem.
            context.Response.StatusCode = StatusCodes.Status410Gone;
            await new ProblemResponse(Problems.Conflict with { Title = Retired, Status = StatusCodes.Status410Gone }).ToResult(detail: null).ExecuteAsync(context).ConfigureAwait(false);
            return;
        }
        await RedirectResponses.Permanent(context, new Uri(_origin, hit.Target).AbsoluteUri).ConfigureAwait(false);
    }
}
