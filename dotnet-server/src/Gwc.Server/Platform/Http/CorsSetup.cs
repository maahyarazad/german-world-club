using Gwc.Server.Platform.Config;
using Microsoft.Net.Http.Headers;

namespace Gwc.Server.Platform.Http;

/// <summary>
/// CORS as <c>@fastify/cors</c> does it with the options of <c>server/src/app.ts</c> (lines 245 to 256), written by hand because the framework's
/// middleware differs in the one way a parity test sees: Fastify sets <c>Access-Control-Allow-Credentials</c>, <c>Access-Control-Expose-Headers</c>
/// and <c>Vary: Origin</c> on EVERY response, with or without an <c>Origin</c> request header (the recorded golden headers show it), while the
/// framework's adds nothing without one. The allowed origins are <c>CORS_ORIGINS</c> or the canonical origin, never <c>*</c>: a credentialed
/// route with a wildcard would be refused by the browser, and relaxing <c>credentials</c> to make it work would expose every member session to any origin.
/// A preflight that is not one (no <c>Origin</c> or no <c>Access-Control-Request-Method</c>) is Fastify's own <c>400 text/plain</c>.
/// </summary>
public sealed class CorsMiddleware(RequestDelegate next, GwcOptions options)
{
    private const string Methods = "GET, POST, PATCH, PUT, DELETE, OPTIONS";
    private const string Exposed = "x-request-id, x-client-request-id";
    private readonly HashSet<string> _origins = [.. Origins(options)];

    public async Task InvokeAsync(HttpContext context)
    {
        var headers = context.Response.Headers;
        // On starting: the exception handler clears the response when it answers, and a refusal must still carry these or a browser cannot read it.
        context.Response.OnStarting(static state =>
        {
            var (response, origin, allowed) = ((HttpResponse, string?, bool))state;
            response.Headers.AppendCommaSeparatedValues(HeaderNames.Vary, "Origin");
            if (allowed) response.Headers[HeaderNames.AccessControlAllowOrigin] = origin;
            response.Headers[HeaderNames.AccessControlAllowCredentials] = "true";
            response.Headers[HeaderNames.AccessControlExposeHeaders] = Exposed;
            return Task.CompletedTask;
        }, (context.Response, context.Request.Headers.Origin.ToString() is { Length: > 0 } o ? o : null, _origins.Contains(context.Request.Headers.Origin.ToString())));

        if (HttpMethods.IsOptions(context.Request.Method))
        {
            var request = context.Request.Headers;
            if (request.Origin.Count == 0 || request.AccessControlRequestMethod.Count == 0)
            {
                context.Response.StatusCode = StatusCodes.Status400BadRequest;
                context.Response.ContentType = "text/plain; charset=utf-8";
                await context.Response.WriteAsync("Invalid Preflight Request");
                return;
            }
            headers[HeaderNames.AccessControlAllowMethods] = Methods;
            headers.AppendCommaSeparatedValues(HeaderNames.Vary, "Access-Control-Request-Headers");
            if (request.AccessControlRequestHeaders.Count > 0) headers[HeaderNames.AccessControlAllowHeaders] = request.AccessControlRequestHeaders;
            context.Response.StatusCode = StatusCodes.Status204NoContent;
            headers.ContentLength = 0;
            return;
        }
        await next(context);
    }

    /// <summary>An origin is scheme + host + port with no path and no trailing slash, which is how a browser sends it; a configured value can carry a slash.</summary>
    public static string[] Origins(GwcOptions options)
    {
        ArgumentNullException.ThrowIfNull(options);
        return [.. (options.CorsOrigins ?? [options.EffectiveCanonicalOrigin.GetLeftPart(UriPartial.Authority)]).Select(static o => o.TrimEnd('/'))];
    }
}

/// <summary>
/// Node's <c>onSend</c> hook for <c>/media/</c> outside production (<c>app.ts</c> line 258): a development web client on another port may embed a media derivative, so
/// <c>Cross-Origin-Resource-Policy</c> is <c>cross-origin</c> there. Production keeps the helmet value (<c>same-origin</c>), which is whatever the golden headers record.
/// It is registered after the security headers, which only fill a header that is still absent, so this one wins.
/// </summary>
public sealed class DevelopmentMediaHeader(RequestDelegate next)
{
    public Task InvokeAsync(HttpContext context)
    {
        if (context.Request.Path.StartsWithSegments("/media", StringComparison.Ordinal))
            context.Response.OnStarting(static state => { ((HttpResponse)state).Headers["Cross-Origin-Resource-Policy"] = "cross-origin"; return Task.CompletedTask; }, context.Response);
        return next(context);
    }
}
