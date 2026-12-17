using Microsoft.Net.Http.Headers;

namespace Gwc.Server.Platform.Http;

internal static class RedirectResponses
{
    /// <summary>A permanent redirect with no body, cached for an hour: the alternative forms are not coming back, and a temporary redirect leaves the duplicate indexed.</summary>
    public static Task Permanent(HttpContext context, string location)
    {
        var response = context.Response;
        response.StatusCode = StatusCodes.Status301MovedPermanently;
        response.Headers[HeaderNames.Location] = location;
        response.Headers[HeaderNames.CacheControl] = "public, max-age=3600";
        response.ContentLength = 0;
        return Task.CompletedTask;
    }
}
