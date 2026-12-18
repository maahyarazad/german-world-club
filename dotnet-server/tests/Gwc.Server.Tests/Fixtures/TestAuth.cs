using Gwc.Server.Generated;
using Gwc.Server.Platform.Authz;
using Gwc.Server.Platform.Http;
using Microsoft.AspNetCore.Http;
using Microsoft.Extensions.DependencyInjection;

namespace Gwc.Server.Tests.Fixtures;

/// <summary>
/// For a test about something OTHER than authentication that probes a gated route (response headers, the exception handler): it signs the caller in as a fixed member or an active staff
/// account without a token or a database. Registered through <c>WithServices</c>, which runs before the host's own <c>TryAdd</c> registrations, so it wins. A test of the real gates
/// does not use this: <c>PrincipalGateTests</c> does it with real rows.
/// </summary>
public static class TestAuth
{
    public static void AllowEveryone(IServiceCollection services)
    {
        services.AddSingleton<AuthenticationService>(new Everyone());
        services.AddSingleton<PermissionResolver>(new ActiveStaff());
    }

    private sealed class Everyone : AuthenticationService
    {
        public Everyone() : base(null!, null!, null!, null!, null!, null!) { }

        public override Task<AuthRefusal?> AuthenticateAsync(HttpContext http, PostureMetadata posture, bool audit, CancellationToken cancellationToken)
        {
            var kind = posture.Audience switch { Audience.Staff => PrincipalKind.Admin, Audience.Merchant => PrincipalKind.Merchant, Audience.Partner => PrincipalKind.Partner, _ => PrincipalKind.Member };
            http.Features.Set<IPrincipalFeature>(new PrincipalFeature(new Principal(Guid.NewGuid(), kind, Guid.NewGuid())));
            return Task.FromResult<AuthRefusal?>(null);
        }
    }

    private sealed class ActiveStaff : PermissionResolver
    {
        public ActiveStaff() : base(null!, TimeProvider.System) { }

        public override Task<PermissionSnapshot> ResolveAsync(Guid adminId, CancellationToken cancellationToken) =>
            Task.FromResult(new PermissionSnapshot(adminId, true, true, true, true, "Test", new Dictionary<string, IReadOnlySet<string>>()));
    }
}
