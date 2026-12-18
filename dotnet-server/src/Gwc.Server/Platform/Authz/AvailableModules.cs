using Gwc.Server.Generated;
using Gwc.Server.Platform.Http;
using Microsoft.AspNetCore.Routing;

namespace Gwc.Server.Platform.Authz;

/// <summary>
/// The staff modules that have a working server surface (<c>availableModules</c> in <c>11-rbac.ts</c>): derived from the endpoints that actually registered, so it cannot drift. A module appears the moment its first route
/// declares it. Sorted by ordinal comparison, which is what JavaScript's default sort does to these ASCII names. Read once, after boot: routes do not change afterwards.
/// </summary>
public sealed class AvailableModules(EndpointDataSource endpoints)
{
    private readonly Lazy<IReadOnlyList<string>> _modules = new(() => endpoints.Endpoints
        .Select(static e => e.Metadata.GetMetadata<PostureMetadata>()?.Module)
        .Where(static m => m is not null)
        .Select(static m => m!.Value.ToWire())
        .Distinct(StringComparer.Ordinal)
        .Order(StringComparer.Ordinal)
        .ToList());

    public IReadOnlyList<string> Modules => _modules.Value;
}
