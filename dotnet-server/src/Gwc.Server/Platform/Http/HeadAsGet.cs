namespace Gwc.Server.Platform.Http;

/// <summary>
/// Fastify answers <c>HEAD</c> for every <c>GET</c> route (<c>exposeHeadRoutes</c>), with the GET's status and headers and no body. A <c>MapGet</c> answers
/// <c>405</c> to HEAD, which is what a crawler or an uptime probe sees first. So, BEFORE routing, a HEAD becomes a GET; the method is put back afterwards, and
/// the response body is dropped by <see cref="EtagMiddleware"/> (which sees the original method, because it sits outside this one) after it has measured the
/// body, so the <c>Content-Length</c> and <c>ETag</c> are exactly the GET's, as the HTTP spec asks.
/// A path that only has a POST handler is a 404 for a HEAD, as it is for a GET (see <see cref="CaseExactRoutes"/>, which turns the framework's 405 into the 404 Fastify gives).
/// </summary>
public sealed class HeadAsGet(RequestDelegate next)
{
    public async Task InvokeAsync(HttpContext context)
    {
        if (!HttpMethods.IsHead(context.Request.Method)) { await next(context); return; }

        context.Request.Method = HttpMethods.Get;
        context.Items[WasHeadKey] = true;
        try { await next(context); }
        finally { context.Request.Method = HttpMethods.Head; }
    }

    internal const string WasHeadKey = "gwc.head-as-get";
    internal static bool WasHead(HttpContext context) => context.Items.ContainsKey(WasHeadKey);
}
