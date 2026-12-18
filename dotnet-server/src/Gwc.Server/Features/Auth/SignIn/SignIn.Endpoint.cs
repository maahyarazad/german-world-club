using DispatchR;
using Gwc.Server.Generated;
using Gwc.Server.Platform.Auth;
using Gwc.Server.Platform.Budgets;
using Gwc.Server.Platform.Config;
using Gwc.Server.Platform.Http;
using Gwc.Server.Platform.RateLimiting;

namespace Gwc.Server.Features.Auth.SignIn;

public static class SignInEndpoint
{
    /// <summary>
    /// Sign-in texts a code, so it runs on the SMS route class (the 5 s <c>auth</c> deadline was shorter than one SMSGlobal send). Two limits: the address (100 per 15 minutes) at the edge and the
    /// ACCOUNT (5 per 15 minutes, keyed on the lower-cased email) once the body is read, because a per-address limit alone lets one address enumerate the member base.
    /// </summary>
    public static RouteHandlerBuilder MapSignIn(this RouteGroupBuilder group) =>
        group.MapPost("/sign-in", Handle)
            .Declare(Posture.Public(), RouteClasses.OtpSend, Buckets.SignInIp, Buckets.SignInAccount)
            .Produces<SignInResponse>(StatusCodes.Status200OK);

    private static async ValueTask<IResult> Handle(SignInBody body, HttpContext http, IMediator mediator, GwcOptions options, CancellationToken cancellationToken)
    {
        var face = string.IsNullOrEmpty(body.DeviceId) ? "web" : "mobile";
        // A browser gets an id of its own so each browser is one entry in the member's device list; a phone already has one.
        var browser = face == "web" ? BrowserId.ReadOrIssue(http.Request.Cookies[Cookies.Browser]) : default;
        var outcome = await mediator.Send(new SignInCommand(
            body.Email, body.Password, body.DeviceId, body.DeviceLabel, face, face == "web" ? browser.Key : null, http.Connection.RemoteIpAddress?.ToString(),
            http.Request.Headers.UserAgent.ToString() is { Length: > 0 } ua ? ua : null, http.TraceIdentifier), cancellationToken);
        if (outcome.IsFailure) return outcome.ToResult();

        var o = outcome.Value!;
        if (o.Outcome != "authenticated")
            return Results.Ok(new SignInResponse(o.Outcome, ExpiresIn: o.ExpiresIn, ChallengeId: o.ChallengeId, SentTo: o.SentTo));

        if (face == "web")
        {
            AuthCookies.Set(http.Response, o.Token!, o.RefreshToken, options.IsProduction, persistent: body.KeepSignedIn != false);
            if (browser.Issued) AuthCookies.SetBrowser(http.Response, browser.Id, options.IsProduction);
            return Results.Ok(new SignInResponse("authenticated", ExpiresIn: o.ExpiresIn, Principal: new(o.Principal!.Id, o.Principal.Kind, o.Principal.DisplayName)));
        }
        return Results.Ok(new SignInResponse("authenticated", o.Token, o.RefreshToken, o.ExpiresIn, new(o.Principal!.Id, o.Principal.Kind, o.Principal.DisplayName)));
    }
}
