using Gwc.Server.Generated;

namespace Gwc.Server.Platform.Http;

/// <summary>What a request's surface is: whether anyone may reach it and whether a search engine may list it.</summary>
public sealed record ResolvedPosture(string Name, bool Public, bool Indexed, bool Shell);

/// <summary>
/// The §10.1 crawl-posture answer for a request (feature 003 and 008): the port of <c>postureFor</c> in
/// <c>server/src/modules/seo/surfaces.ts</c>, over the table that file exports (<c>Generated/Surfaces.g.cs</c>). It drives two response
/// headers, <c>X-Robots-Tag</c> and <c>Cache-Control: private, no-store</c>, and the comparison with the manifest's <c>crawl</c> column.
/// <para>
/// <b>An unmatched path is gated.</b> Silence must never widen exposure: a surface nobody declared is treated as one nobody may index.
/// A route's own declared audience wins over the table for the two flags, because that is what the boot gate checked.
/// </para>
/// </summary>
public static class SurfacePosture
{
    private static readonly ResolvedPosture GatedDefault = new("unknown", Public: false, Indexed: false, Shell: false);

    /// <param name="audience">The route's declared audience, or <c>null</c> when no route matched (a 404, an unknown path).</param>
    /// <param name="urlOrPath">A path, with or without a query string.</param>
    /// <param name="table">The surface table. Defaults to Node's; a test passes a doctored one to prove a row matters.</param>
    public static ResolvedPosture For(Audience? audience, string urlOrPath, IReadOnlyList<Surface>? table = null)
    {
        var surface = Match(urlOrPath, table ?? Surfaces.All);
        var matched = surface is null ? null : new ResolvedPosture(surface.Name, surface.Public, surface.Indexed, surface.Shell);

        switch (audience)
        {
            case Audience.Public:
                // Public because the route says so; indexed only if the surface says so, and an unmatched path is never indexed.
                return (matched ?? GatedDefault) with { Public = true, Indexed = matched?.Indexed ?? false };
            case Audience.Member or Audience.Staff:
                return (matched ?? GatedDefault) with { Public = false, Indexed = false };
            default:
                // Merchant, partner and "no route": the table's own answer, gated when it has none.
                return matched ?? GatedDefault;
        }
    }

    /// <summary>The surface a path belongs to: case-folded, <c>/</c> only for the root, the longest prefix wins.</summary>
    public static Surface? Match(string urlOrPath, IReadOnlyList<Surface> table)
    {
        ArgumentNullException.ThrowIfNull(urlOrPath);
        var query = urlOrPath.IndexOf('?', StringComparison.Ordinal);
        // Case-folded, because a surface's posture cannot depend on how a crawler or an attacker happened to spell the path: /ADMIN is admin.
        var path = JsText.Lower(query < 0 ? urlOrPath : urlOrPath[..query]);

        Surface? best = null;
        var bestLength = -1;
        foreach (var surface in table)
        {
            if (!surface.Prefixes.Any(p => Matches(p, path))) continue;
            // The surface's longest prefix, as Node's sort key is; the first declared wins a tie, like a stable sort.
            var length = surface.Prefixes.Max(static p => p.Length);
            if (length > bestLength) { best = surface; bestLength = length; }
        }
        return best;
    }

    private static bool Matches(string prefix, string path) =>
        prefix == "/" ? path == "/" : path == prefix || path.StartsWith(prefix + "/", StringComparison.Ordinal);
}
