using Microsoft.AspNetCore.Routing;
using Microsoft.AspNetCore.Routing.Patterns;

namespace Gwc.Server.Platform.Http;

/// <summary>
/// Fastify routes are case-sensitive and strict about the trailing slash (<c>caseSensitive</c> and <c>ignoreTrailingSlash</c> both default to the strict
/// answer): <c>/Health/Live</c> and <c>/health/live/</c> are 404. ASP.NET routing is case-INsensitive and tolerant of a trailing slash, and would answer 200 to both,
/// which is a different server to a crawler (two URLs for one page) and to the parity suite. After routing, a matched endpoint whose literal segments differ from the
/// request's by case, or whose path has a trailing slash, is a 404. Paths the canonical-origin redirect already handled (public pages are lower-cased and de-slashed
/// with a 301) never get here. A parameter segment keeps whatever case the client sent; only the pattern's own words are held to exact case (spike S9).
/// The framework's own answer to "this path exists, not for this method" is a <c>405</c>; Fastify has no such answer, so it is the same 404 as an absent route.
/// </summary>
public sealed class CaseExactRoutes(RequestDelegate next)
{
    private const string MethodNotAllowedName = "405 HTTP Method Not Supported";

    public async Task InvokeAsync(HttpContext context)
    {
        var endpoint = context.GetEndpoint();
        if (endpoint is not null && (IsMethodFallback(endpoint) || (endpoint is RouteEndpoint route && !MatchesExactly(route.RoutePattern, context.Request.Path.Value ?? "/"))))
        {
            // A bodiless 404: the status-code middleware upstream turns it into the same problem+json or HTML page an unknown path gets.
            context.SetEndpoint(null);
            context.Response.StatusCode = StatusCodes.Status404NotFound;
            return;
        }
        await next(context);
    }

    private static bool IsMethodFallback(Endpoint endpoint) => string.Equals(endpoint.DisplayName, MethodNotAllowedName, StringComparison.Ordinal);

    /// <summary>True when every literal segment of the pattern appears in the path exactly as written, and there is no trailing slash (except the root).</summary>
    public static bool MatchesExactly(RoutePattern pattern, string path)
    {
        ArgumentNullException.ThrowIfNull(pattern);
        if (path.Length > 1 && path[^1] == '/') return false;

        var parts = path.Split('/', StringSplitOptions.RemoveEmptyEntries);
        for (var i = 0; i < pattern.PathSegments.Count && i < parts.Length; i++)
        {
            var segment = pattern.PathSegments[i];
            // A catch-all swallows the rest, whatever case it has.
            if (segment.Parts.Any(static p => p is RoutePatternParameterPart { IsCatchAll: true })) break;
            // A segment of nothing but one literal is compared exactly; a parameter or a mixed segment is the client's.
            if (segment.Parts is [RoutePatternLiteralPart literal] && !string.Equals(literal.Content, parts[i], StringComparison.Ordinal)) return false;
        }
        return true;
    }
}
