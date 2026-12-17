using GermanWorldClub.Api.Http;
using GermanWorldClub.Shared.Contracts;

namespace Gwc.Server.Platform.Errors;

/// <summary>
/// A real 404, in the envelope (FR-017, §12.13). The single-page-app shell is served only at its own declared routes, never as a fallback: a
/// success response carrying fallback content creates unlimited duplicate indexable URLs. So a path with no route, and any other response that
/// leaves with an error status and no body, becomes a problem here, with the same members as every other.
/// </summary>
public static class StatusCodeProblems
{
    public const string NotFoundDetail = "No resource exists at this path.";

    public static WebApplication UseGwcStatusPages(this WebApplication app)
    {
        app.UseStatusCodePages(static async context =>
        {
            var http = context.HttpContext;
            var status = http.Response.StatusCode;
            // Node answers 404 for a method a route does not register; a mapped route answers 405 here. The path exists for another verb, but
            // the answer a client sees must not reveal which verbs a path accepts, and must match the Node server's.
            if (status == StatusCodes.Status405MethodNotAllowed)
            {
                http.Response.Headers.Remove("Allow");
                status = StatusCodes.Status404NotFound;
            }

            var response = ProblemExceptionHandler.ForStatus(status);
            await response.ToResult(status == StatusCodes.Status404NotFound ? NotFoundDetail : null).ExecuteAsync(http);
        });
        return app;
    }
}
