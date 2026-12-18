using System.Text.Json.Nodes;
using DispatchR;
using DispatchR.Abstractions.Send;
using FluentValidation;
using GermanWorldClub.Shared.Contracts;
using Gwc.Server.Generated;
using Gwc.Server.Generated.Model;
using Gwc.Server.Platform.Audit;
using Gwc.Server.Platform.Auth;
using Gwc.Server.Platform.Budgets;
using Gwc.Server.Platform.Config;
using Gwc.Server.Platform.Cqrs;
using Gwc.Server.Platform.Errors;
using Gwc.Server.Platform.Http;
using Gwc.Server.Platform.Persistence;
using Gwc.Server.Platform.RateLimiting;

namespace Gwc.Server.Features.Auth.Refresh;

/// <summary>Absent for a browser, which presents the token as a cookie.</summary>
public sealed record RefreshBody(string? RefreshToken = null);

public sealed record RefreshCommand(string? Presented, string Face, string? RequestId) : ICommand<RefreshCommand, RefreshedSession>;

public sealed record RefreshedSession(string Token, int ExpiresIn, string RefreshToken);

public sealed class RefreshCommandValidator : AbstractValidator<RefreshCommand>
{
    // The body's own bound. A cookie is not validated by length: whatever it holds is simply not a token we issued.
    public RefreshCommandValidator() => RuleFor(x => x.Presented).MinimumLength(16).MaximumLength(512).When(static x => x.Face == "mobile").WithName("refreshToken");
}

/// <summary>
/// Rotate a refresh token (<c>application/refresh.ts</c>). A refresh token is single-use: presenting a spent one is a replay and ends the whole session (the lineage), which is why that refusal KEEPS its changes,
/// the revocation must outlive the 401.
/// </summary>
public sealed class RefreshHandler(GwcDbContext db, SessionService sessions, AccessTokenMinter minter, AuditWriter audit, RedisStore redis)
    : IRequestHandler<RefreshCommand, ValueTask<Result<RefreshedSession>>>
{
    public async ValueTask<Result<RefreshedSession>> Handle(RefreshCommand request, CancellationToken cancellationToken)
    {
        if (string.IsNullOrEmpty(request.Presented)) return Result<RefreshedSession>.Fail(Problems.InvalidRefreshToken, "No refresh token was presented.");

        var result = await sessions.RotateAsync(db, request.Presented, request.Face, cancellationToken);

        if (result.Outcome == RefreshOutcome.Replayed)
        {
            await redis.DenyAsync(result.SessionId!.Value.ToString(), cancellationToken);
            await audit.AuditAsync(new AuditEvent
            {
                Action = "token_reuse", Outcome = AuditOutcome.Denied, RequestId = request.RequestId,
                ActorId = result.AccountId, ActorKind = Enum.Parse<AccountKind>(result.AccountKind!, ignoreCase: true),
                Detail = new Dictionary<string, JsonNode?> { ["sessionId"] = result.SessionId.ToString(), ["reason"] = "refresh-token-replay" },
            }, cancellationToken);
            return Result<RefreshedSession>.Fail(Problems.SessionRevoked, "This session has been ended.").KeepingChanges();
        }
        if (result.Outcome != RefreshOutcome.Rotated) return Result<RefreshedSession>.Fail(Problems.InvalidRefreshToken, "That refresh token is not valid.").KeepingChanges();

        var (token, _, expiresIn) = minter.Mint(result.AccountId!.Value, result.SessionId!.Value, result.AccountKind!);
        return new RefreshedSession(token, expiresIn, result.RefreshToken!);
    }
}

public static class RefreshEndpoint
{
    public static RouteHandlerBuilder MapRefresh(this RouteGroupBuilder group) =>
        group.MapPost("/refresh", Handle)
            .Declare(Posture.Public(), RouteClasses.Auth, Buckets.Refresh)
            .Produces<RefreshedTokensResponse>(StatusCodes.Status200OK);

    private static async ValueTask<IResult> Handle(RefreshBody? body, HttpContext http, IMediator mediator, GwcOptions options, CancellationToken cancellationToken)
    {
        // A token in the body is the app (a bearer client); otherwise the browser's cookie.
        var fromBody = body?.RefreshToken;
        var face = fromBody is not null ? "mobile" : "web";
        var presented = fromBody ?? http.Request.Cookies[Cookies.Refresh];
        var outcome = await mediator.Send(new RefreshCommand(presented, face, http.TraceIdentifier), cancellationToken);

        if (outcome.IsFailure)
        {
            // A token that was presented and refused ends the browser's cookies too; "none presented" has nothing to clear.
            if (!string.IsNullOrEmpty(presented)) AuthCookies.Clear(http.Response);
            return outcome.ToResult();
        }

        var refreshed = outcome.Value!;
        if (face == "web")
        {
            // Renewed as the kind of session it is: one opened without "Keep me signed in" stays a browser-session cookie. No keep cookie at all (a session from before it existed) counts as kept.
            AuthCookies.Set(http.Response, refreshed.Token, refreshed.RefreshToken, options.IsProduction, persistent: AuthCookies.IsKept(http.Request.Cookies[Cookies.Keep]));
            return Results.Ok(new ExpiresInResponse(refreshed.ExpiresIn));
        }
        return Results.Ok(new RefreshedTokensResponse(refreshed.Token, refreshed.RefreshToken, refreshed.ExpiresIn));
    }
}
