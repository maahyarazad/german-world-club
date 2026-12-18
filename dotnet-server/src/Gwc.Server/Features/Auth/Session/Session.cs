using DispatchR;
using DispatchR.Abstractions.Send;
using GermanWorldClub.Shared.Contracts;
using Gwc.Server.Generated;
using Gwc.Server.Platform.Authz;
using Gwc.Server.Platform.Budgets;
using Gwc.Server.Platform.Cqrs;
using Gwc.Server.Platform.Errors;
using Gwc.Server.Platform.Http;
using Gwc.Server.Platform.Persistence;
using Microsoft.EntityFrameworkCore;

namespace Gwc.Server.Features.Auth.Session;

public sealed record EntitlementResponse(int? Package, string? ValidUntil, double? EventDiscountPct);

/// <summary><c>GET /auth/me</c> for a member. Capabilities and entitlement cross the wire here and nowhere else, both computed at request time.</summary>
public sealed record MeMemberResponse(string Kind, Guid Id, string? DisplayName, bool EmailConfirmed, IReadOnlyList<string> Permissions, EntitlementResponse? Entitlement);

/// <summary><c>GET /auth/me</c> and <c>/auth/staff/me</c> for staff: the full matrix, every module with every flag, absent grants written <c>false</c>.</summary>
public sealed record MeAdminResponse(string Kind, Guid Id, string? DisplayName, bool IsAdmin, bool IsSuperadmin, IReadOnlyDictionary<string, IReadOnlyDictionary<string, bool>> Modules);

/// <summary><c>GET /auth/session</c> for staff: only the modules where at least one flag is true (absence is denial everywhere), a superadmin as every flag on every module.</summary>
public sealed record StaffSessionResponse(string Kind, Guid Id, string? DisplayName, bool IsSuperadmin, IReadOnlyDictionary<string, IReadOnlyDictionary<string, bool>> Modules, IReadOnlyList<string> Available);

public sealed record OrganisationSessionResponse(
    string Kind, Guid Id, string? DisplayName, Guid OrganisationId, string OrganisationName, string OrganisationStatus, string Role, IReadOnlyList<string> Available);

public sealed record MeQuery(Principal Principal, PermissionSnapshot? Staff) : IQuery<MeQuery, object>;
public sealed record SessionQuery(Principal Principal, PermissionSnapshot? Staff) : IQuery<SessionQuery, object>;

public sealed class MeHandler(GwcDbContext db, PermissionResolver resolver) : IRequestHandler<MeQuery, ValueTask<Result<object>>>
{
    private sealed record MemberRow(string? DisplayName, bool EmailConfirmed);

    public async ValueTask<Result<object>> Handle(MeQuery request, CancellationToken cancellationToken)
    {
        var p = request.Principal;
        if (p.Kind == PrincipalKind.Admin)
        {
            var snapshot = request.Staff ?? await resolver.ResolveAsync(p.Id, cancellationToken);
            return new MeAdminResponse("admin", p.Id, snapshot.DisplayName, snapshot.IsAdmin, snapshot.IsSuperadmin, SessionMatrix.Full(snapshot));
        }
        var row = await db.Database.SqlQuery<MemberRow>($"""SELECT display_name AS "DisplayName", email_confirmed_at IS NOT NULL AS "EmailConfirmed" FROM members WHERE id = {p.Id}""").FirstOrDefaultAsync(cancellationToken);
        var flags = await db.Database.SqlQuery<string>($"""SELECT key AS "Value" FROM members, jsonb_each(permissions) WHERE members.id = {p.Id} AND value = 'true'::jsonb""").ToListAsync(cancellationToken);
        // No membership-card table is in scope, so entitlement resolves to null: the contract is fixed, and a cached tier column is exactly how a lapsed card would keep granting free events.
        return new MeMemberResponse("member", p.Id, row?.DisplayName, row?.EmailConfirmed ?? false, flags, null);
    }
}

public sealed class SessionHandler(GwcDbContext db, PermissionResolver resolver, AvailableModules available) : IRequestHandler<SessionQuery, ValueTask<Result<object>>>
{
    private sealed record OrgRow(string? DisplayName, string Role, Guid OrganisationId, string LegalName, string Status);

    public async ValueTask<Result<object>> Handle(SessionQuery request, CancellationToken cancellationToken)
    {
        var p = request.Principal;
        if (p.Kind is PrincipalKind.Merchant or PrincipalKind.Partner)
        {
            var row = await db.Database.SqlQuery<OrgRow>($"""
                SELECT ou.display_name AS "DisplayName", ou.role::text AS "Role", o.id AS "OrganisationId", o.legal_name AS "LegalName", o.status::text AS "Status"
                  FROM organisation_users ou JOIN organisations o ON o.id = ou.organisation_id
                 WHERE ou.id = {p.Id} AND o.id = {p.OrganisationId}
                """).FirstOrDefaultAsync(cancellationToken);
            // The gate ran on this same request, so a missing row means the account or its organisation changed in between: the same answer the gate gives.
            if (row is null) return Result<object>.Fail(Problems.SessionRevoked, "This account no longer exists.");
            // `available` is empty, not the staff list: that answers "which staff modules have a surface", and would offer an organisation the Admin Panel's navigation.
            return new OrganisationSessionResponse(p.KindName, p.Id, row.DisplayName, row.OrganisationId, row.LegalName, row.Status, row.Role, []);
        }
        var snapshot = request.Staff ?? await resolver.ResolveAsync(p.Id, cancellationToken);
        return new StaffSessionResponse("staff", p.Id, snapshot.DisplayName, snapshot.IsSuperadmin, SessionMatrix.Granted(snapshot), available.Modules);
    }
}

public static class SessionMatrix
{
    private static IReadOnlyDictionary<string, bool> Flags(Func<string, bool> has) => PermissionFlagWire.All.ToDictionary(static f => f, has, StringComparer.Ordinal);

    public static IReadOnlyDictionary<string, IReadOnlyDictionary<string, bool>> Full(PermissionSnapshot s) =>
        PermissionModuleWire.All.ToDictionary(static m => m, m => Flags(f => s.Grants.TryGetValue(m, out var set) && set.Contains(f)), StringComparer.Ordinal);

    /// <summary>A superadmin bypasses the matrix at enforcement (the absence of the check, not a wildcard grant), so they are reported as every flag on every module: the console needs the effective answer, not the stored one.</summary>
    public static IReadOnlyDictionary<string, IReadOnlyDictionary<string, bool>> Granted(PermissionSnapshot s)
    {
        if (s.IsSuperadmin) return PermissionModuleWire.All.ToDictionary(static m => m, static _ => Flags(static _ => true), StringComparer.Ordinal);
        var granted = new Dictionary<string, IReadOnlyDictionary<string, bool>>(StringComparer.Ordinal);
        foreach (var module in PermissionModuleWire.All)
            if (s.Grants.TryGetValue(module, out var set) && PermissionFlagWire.All.Any(set.Contains))
                granted[module] = Flags(set.Contains);
        return granted;
    }
}

public static class SessionEndpoint
{
    // The member route and the two staff-profile ones share a handler and differ only in posture, because a route's audience cannot be two things at once.
    public static RouteHandlerBuilder MapMe(this RouteGroupBuilder group) =>
        group.MapGet("/me", MeHandleAsync).Declare(Posture.Member(), RouteClasses.MemberRead);

    public static RouteHandlerBuilder MapStaffMe(this RouteGroupBuilder group) =>
        group.MapGet("/staff/me", MeHandleAsync).Declare(Posture.Staff(PermissionModule.Settings, PermissionFlag.Read), RouteClasses.MemberRead);

    /// <summary>Declared <c>anyStaff</c> rather than gated on a module: a staff member must be able to read their own grants without already holding one.</summary>
    public static RouteHandlerBuilder MapSession(this RouteGroupBuilder group) =>
        group.MapGet("/session", SessionHandleAsync).Declare(Posture.AnyStaff(), RouteClasses.MemberRead);

    public static RouteHandlerBuilder MapMerchantSession(this RouteGroupBuilder group) =>
        group.MapGet("/merchant/session", SessionHandleAsync).Declare(Posture.Merchant(), RouteClasses.MemberRead);

    public static RouteHandlerBuilder MapPartnerSession(this RouteGroupBuilder group) =>
        group.MapGet("/partner/session", SessionHandleAsync).Declare(Posture.Partner(), RouteClasses.MemberRead);

    private static async ValueTask<IResult> MeHandleAsync(HttpContext http, IMediator mediator, CancellationToken cancellationToken)
    {
        var outcome = await mediator.Send(new MeQuery(http.Features.Get<IPrincipalFeature>()!.Principal, http.Features.Get<IRequestPermissionsFeature>()?.Staff), cancellationToken);
        return outcome.IsFailure ? outcome.ToResult() : Body(outcome.Value!);
    }

    private static async ValueTask<IResult> SessionHandleAsync(HttpContext http, IMediator mediator, CancellationToken cancellationToken)
    {
        var outcome = await mediator.Send(new SessionQuery(http.Features.Get<IPrincipalFeature>()!.Principal, http.Features.Get<IRequestPermissionsFeature>()?.Staff), cancellationToken);
        return outcome.IsFailure ? outcome.ToResult() : Body(outcome.Value!);
    }

    // The handler answers one of several records; the runtime type picks its source-generated serializer (the response allow-list), never a reflection one.
    private static IResult Body(object value) => value switch
    {
        MeMemberResponse m => Results.Ok(m),
        MeAdminResponse a => Results.Ok(a),
        StaffSessionResponse s => Results.Ok(s),
        OrganisationSessionResponse o => Results.Ok(o),
        _ => throw new InvalidOperationException($"{value.GetType().Name} is not a session response"),
    };
}
