using System.Text.Json.Nodes;
using DispatchR;
using DispatchR.Abstractions.Send;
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

namespace Gwc.Server.Features.Auth.SignOut;

/// <param name="Audit">Staff sign-out writes no <c>session_revoked</c> entry: Node never did, and the entry is not added by a port.</param>
public sealed record SignOutCommand(Principal Principal, bool Audit, string? RequestId) : ICommand<SignOutCommand, SignedOut>;

public sealed record SignedOut;

public sealed class SignOutHandler(GwcDbContext db, SessionService sessions, AuditWriter audit, RedisStore redis) : IRequestHandler<SignOutCommand, ValueTask<Result<SignedOut>>>
{
    public async ValueTask<Result<SignedOut>> Handle(SignOutCommand request, CancellationToken cancellationToken)
    {
        var principal = request.Principal;
        await sessions.RevokeAsync(db, principal.SessionId, "logout", principal.Kind == PrincipalKind.Member, cancellationToken);
        await redis.DenyAsync(principal.SessionId.ToString(), cancellationToken);
        if (request.Audit)
            await audit.AuditAsync(new AuditEvent
            {
                Action = "session_revoked", RequestId = request.RequestId, ActorId = principal.Id,
                ActorKind = Enum.Parse<AccountKind>(principal.KindName, ignoreCase: true),
                Detail = new Dictionary<string, JsonNode?> { ["reason"] = "logout", ["sessionId"] = principal.SessionId.ToString() },
            }, cancellationToken);
        return new SignedOut();
    }
}

/// <summary>
/// One sign-out per audience, because a route's audience is part of its posture and cannot be two things at once. Each is reachable by anyone holding a session of its kind, applicants included
/// (<c>onboarding</c>) and staff with no grant (<c>anyStaff</c>): a gate somebody else controls must never be what keeps you signed in.
/// </summary>
public static class SignOutEndpoint
{
    public static RouteHandlerBuilder MapMemberSignOut(this RouteGroupBuilder group) =>
        group.MapPost("/sign-out", MemberHandle).Declare(Posture.Member(Lifts.Onboarding), RouteClasses.Auth);

    public static RouteHandlerBuilder MapStaffSignOut(this RouteGroupBuilder group) =>
        group.MapPost("/staff/sign-out", StaffHandle).Declare(Posture.AnyStaff(), RouteClasses.Auth);

    public static RouteHandlerBuilder MapMerchantSignOut(this RouteGroupBuilder group) =>
        group.MapPost("/merchant/sign-out", MemberHandle).Declare(Posture.Merchant(), RouteClasses.Auth);

    public static RouteHandlerBuilder MapPartnerSignOut(this RouteGroupBuilder group) =>
        group.MapPost("/partner/sign-out", MemberHandle).Declare(Posture.Partner(), RouteClasses.Auth);

    private static ValueTask<IResult> MemberHandle(HttpContext http, IMediator mediator, CancellationToken cancellationToken) => Run(http, mediator, audit: true, cancellationToken);
    private static ValueTask<IResult> StaffHandle(HttpContext http, IMediator mediator, CancellationToken cancellationToken) => Run(http, mediator, audit: false, cancellationToken);

    private static async ValueTask<IResult> Run(HttpContext http, IMediator mediator, bool audit, CancellationToken cancellationToken)
    {
        var principal = http.Features.Get<IPrincipalFeature>()!.Principal;
        var outcome = await mediator.Send(new SignOutCommand(principal, audit, http.TraceIdentifier), cancellationToken);
        if (outcome.IsFailure) return outcome.ToResult();
        AuthCookies.Clear(http.Response);
        return Results.NoContent();
    }
}
