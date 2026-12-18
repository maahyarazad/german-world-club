namespace Gwc.Server.Platform.Http;

/// <summary>The four kinds of account that can sign in. A merchant and a partner are not members (§5), and staff are <c>admin</c> in the database's own enum.</summary>
public enum PrincipalKind { Member, Admin, Merchant, Partner }

/// <summary>
/// Who is asking, rebuilt on EVERY request from the database (<c>data-model.md</c> B5). <c>CityId</c>, <c>OrganisationId</c>, <c>Role</c> and the
/// permissions are never read from the token: a revoked grant takes effect on the next request, not when the token happens to expire.
/// </summary>
public sealed record Principal(
    Guid Id,
    PrincipalKind Kind,
    Guid SessionId,
    Guid? DeviceId = null,
    Guid? OrganisationId = null,
    string? Role = null,
    string? CityId = null)
{
    /// <summary>The lower-case name the wire, the audit log and <c>server_faults</c> use.</summary>
    public string KindName => Kind switch
    {
        PrincipalKind.Member => "member",
        PrincipalKind.Admin => "admin",
        PrincipalKind.Merchant => "merchant",
        PrincipalKind.Partner => "partner",
        _ => throw new InvalidOperationException($"Unknown principal kind {Kind}."),
    };
}

/// <summary>Set by authentication once it has resolved a session; absent on a public route and before authentication has run.</summary>
public interface IPrincipalFeature
{
    Principal Principal { get; }
}

public sealed class PrincipalFeature(Principal principal) : IPrincipalFeature
{
    public Principal Principal { get; } = principal;
}
