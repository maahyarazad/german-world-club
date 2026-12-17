namespace Gwc.Server.Platform.Caching;

/// <summary>Where the in-memory cache's keys are named, so two features cannot pick the same string.</summary>
public static class CacheKeys
{
    /// <summary>The whole <c>legacy_redirects</c> table, as a lookup. Invalidated when staff change a slug.</summary>
    public const string LegacyRedirects = "legacy-redirects:table";
}

public static class CachingModule
{
    /// <summary>The bounded read-through cache (<see cref="GwcCache"/>). The framework's own <c>IMemoryCache</c> is registered too, untouched, for any library that expects it.</summary>
    public static IServiceCollection AddGwcCaching(this IServiceCollection services)
    {
        services.AddMemoryCache();
        services.AddSingleton<GwcCache>();
        return services;
    }
}
