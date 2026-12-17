using DispatchR;
using Gwc.Server.Generated;
using Gwc.Server.Platform.Budgets;
using Gwc.Server.Platform.Config;
using Gwc.Server.Platform.Http;

namespace Gwc.Server.Features.Auth.Csrf;

public static class CsrfEndpoint
{
    /// <summary>The public token endpoint. A public route on the <c>auth</c> class with no bucket, as in Node: it hands out a token, and the unsafe request that uses it is what is limited.</summary>
    public static RouteHandlerBuilder MapCsrf(this RouteGroupBuilder group) =>
        group.MapGet("/csrf", Handle)
            .Declare(Posture.Public(), RouteClasses.Auth)
            .Produces<CsrfTokenResponse>(StatusCodes.Status200OK);

    private static async ValueTask<IResult> Handle(HttpContext http, IMediator mediator, GwcOptions options, CancellationToken cancellationToken)
    {
        var outcome = await mediator.Send(new CsrfQuery(http.Request.Cookies[Cookies.Csrf]), cancellationToken);
        if (outcome.IsFailure) return outcome.ToResult();

        http.Response.Headers.CacheControl = "private, no-store";
        if (outcome.Value!.NewSecret is { } secret) http.Response.Headers.Append("Set-Cookie", CsrfTokens.SetCookieValue(secret, options.IsProduction));
        return Results.Ok(new CsrfTokenResponse(outcome.Value.Token));
    }
}
