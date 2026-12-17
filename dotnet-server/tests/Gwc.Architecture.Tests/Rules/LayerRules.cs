using Gwc.Architecture.Tests.Support;
using Mono.Cecil;

namespace Gwc.Architecture.Tests.Rules;

/// <summary>Where a type sits in <c>Features/&lt;Domain&gt;/&lt;UseCase&gt;</c>, read from its namespace.</summary>
internal readonly record struct Place(PlaceKind Kind, string Domain, string Slice)
{
    public static Place Of(string ns, string root)
    {
        var features = root + ".Features";
        if (ns == features) return new Place(PlaceKind.Root, "", "");
        var segments = ns[(features.Length + 1)..].Split('.');
        return segments.Length == 1 ? new Place(PlaceKind.Domain, segments[0], "")
            : segments[1] == "_Shared" ? new Place(PlaceKind.Shared, segments[0], "")
            : segments[1] == "Contracts" ? new Place(PlaceKind.Contracts, segments[0], "")
            : new Place(PlaceKind.Slice, segments[0], segments[1]);
    }

    public override string ToString() => Kind switch
    {
        PlaceKind.Root => "the Features root",
        PlaceKind.Domain => $"the {Domain} domain's endpoints",
        PlaceKind.Shared => $"{Domain}._Shared",
        PlaceKind.Contracts => $"{Domain}.Contracts",
        _ => $"the {Domain}.{Slice} slice",
    };
}

internal enum PlaceKind { Root, Domain, Shared, Contracts, Slice }

/// <summary>
/// The rules about who may reference whom, read from the IL (slice-conventions section 2). They take a <see cref="Binary"/> and the
/// layout root, so the same code runs over the real server and over a violator assembly.
/// </summary>
internal static class LayerRules
{
    private static readonly string[] HttpTypes =
    [
        "Microsoft.AspNetCore.Http.HttpContext", "Microsoft.AspNetCore.Http.HttpRequest", "Microsoft.AspNetCore.Http.HttpResponse",
        // The back door: it hands any class an HttpContext without the word appearing in its own signatures.
        "Microsoft.AspNetCore.Http.IHttpContextAccessor", "Microsoft.AspNetCore.Http.HttpContextAccessor", "Microsoft.AspNetCore.Http.DefaultHttpContext",
    ];

    private static bool In(string ns, string prefix) => ns == prefix || ns.StartsWith(prefix + ".", StringComparison.Ordinal);

    /// <summary>
    /// Rules 1 and 2: a slice references <c>Platform</c>, <c>Integrations</c> interfaces, <c>Generated</c>, its own folder and its domain's
    /// <c>_Shared</c>, and another domain only through that domain's <c>Contracts</c>; never another slice, never another domain's <c>_Shared</c>.
    /// Shared code never depends on a slice (it is what slices depend on), and no feature depends on a concrete integration adapter.
    /// </summary>
    public static IEnumerable<string> SliceIsolation(Binary binary)
    {
        var root = binary.Root;
        var features = root + ".Features";
        var integrations = root + ".Integrations";
        var adapters = Adapters(binary, integrations);

        foreach (var type in binary.InNamespace(features))
        {
            var from = Place.Of(type.Namespace, root);
            foreach (var reference in Binary.Dependencies(type))
            {
                var target = Binary.Outermost(reference);
                if (In(target.Namespace, features))
                {
                    var to = Place.Of(target.Namespace, root);
                    if (from.Kind != PlaceKind.Root && !MayReference(from, to))
                        yield return $"{type.FullName} ({from}) references {target.FullName} ({to})";
                }
                else if (In(target.Namespace, integrations) && adapters.Contains(target.FullName))
                    yield return $"{type.FullName} ({from}) references the integration adapter {target.FullName}: depend on its interface";
            }
        }
    }

    private static bool MayReference(Place from, Place to) => from.Kind switch
    {
        PlaceKind.Slice => to.Kind == PlaceKind.Contracts || (to.Domain == from.Domain && (to.Kind == PlaceKind.Shared || (to.Kind == PlaceKind.Slice && to.Slice == from.Slice))),
        PlaceKind.Domain => to.Kind == PlaceKind.Contracts || (to.Domain == from.Domain && to.Kind is PlaceKind.Domain or PlaceKind.Slice or PlaceKind.Shared),
        PlaceKind.Shared => to.Kind == PlaceKind.Contracts || (to.Domain == from.Domain && to.Kind == PlaceKind.Shared),
        PlaceKind.Contracts => to.Kind == PlaceKind.Contracts || (to.Domain == from.Domain && to.Kind == PlaceKind.Shared),
        _ => true,
    };

    /// <summary>A concrete class that implements an interface declared in <c>Integrations</c>: the adapter the interface exists to hide.</summary>
    private static HashSet<string> Adapters(Binary binary, string integrations)
    {
        var interfaces = binary.InNamespace(integrations).Where(t => t.IsInterface).Select(t => t.FullName).ToHashSet(StringComparer.Ordinal);
        return binary.InNamespace(integrations)
            .Where(t => t.IsClass && !t.IsAbstract && t.Interfaces.Any(i => interfaces.Contains(Binary.Outermost(i.InterfaceType).FullName)))
            .Select(t => t.FullName)
            .ToHashSet(StringComparer.Ordinal);
    }

    /// <summary>Rule 3: <c>Platform</c> (and, by the same reasoning, <c>Integrations</c> and <c>Generated</c>) never reference <c>Features</c>.</summary>
    public static IEnumerable<string> PlatformIndependence(Binary binary)
    {
        var features = binary.Root + ".Features";
        foreach (var layer in new[] { "Platform", "Integrations", "Generated" })
            foreach (var type in binary.InNamespace(binary.Root + "." + layer))
                foreach (var reference in Binary.Dependencies(type).Select(Binary.Outermost).Where(r => In(r.Namespace, features)))
                    yield return $"{type.FullName} ({layer}) references {reference.FullName}";
    }

    /// <summary>
    /// Rule 4: inside <c>Features</c> only an endpoint class (<c>*Endpoint</c>, <c>*Endpoints</c>) sees <c>HttpContext</c>, <c>HttpRequest</c> or
    /// <c>HttpResponse</c>. A handler takes a request record and returns a value, which is what lets it be tested without a web server and
    /// what FR-004 (no behaviour that depends on the transport) relies on. Lambdas and closures belong to the class that holds them.
    /// </summary>
    public static IEnumerable<string> HttpContextOutsideEndpoints(Binary binary)
    {
        foreach (var type in binary.InNamespace(binary.Root + ".Features"))
        {
            if (type.Name.EndsWith("Endpoint", StringComparison.Ordinal) || type.Name.EndsWith("Endpoints", StringComparison.Ordinal)) continue;
            foreach (var reference in Binary.Dependencies(type).Where(r => HttpTypes.Contains(r.FullName)))
                yield return $"{type.FullName} references {reference.Name}: only a *Endpoint or *Endpoints class may";
        }
    }
}
