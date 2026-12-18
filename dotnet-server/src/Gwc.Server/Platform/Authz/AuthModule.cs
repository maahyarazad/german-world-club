using Gwc.Server.Platform.Auth;
using Gwc.Server.Platform.Config;
using Gwc.Server.Platform.Persistence;
using Microsoft.Extensions.DependencyInjection.Extensions;

namespace Gwc.Server.Platform.Authz;

public static class AuthModule
{
    /// <summary>
    /// Keys, token, password and session services. A malformed key stops boot (the constructor throws), not one member's sign-in at 2 a.m.; an absent one is allowed in
    /// development and leaves nothing able to issue or verify. TryAdd on the seams a test replaces.
    /// </summary>
    public static IServiceCollection AddGwcAuth(this IServiceCollection services, GwcOptions options)
    {
        services.TryAddSingleton(new AccessTokenKeys(options.JwtPrivateKey, options.JwtPublicKey));
        services.TryAddSingleton<AccessTokenVerifier>();
        services.TryAddSingleton<AccessTokenMinter>();
        services.TryAddSingleton<IPasswordHasher>(new PasswordHasher(options.MaxConcurrentHashes));
        services.TryAddSingleton<SessionService>();
        services.TryAddSingleton<AvailableModules>();
        services.TryAddSingleton<PermissionResolver>();
        services.TryAddSingleton<AuthenticationService>();
        return services;
    }
}
