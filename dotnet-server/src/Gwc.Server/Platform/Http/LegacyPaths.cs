using System.Text.RegularExpressions;

namespace Gwc.Server.Platform.Http;

public static partial class LegacyPaths
{
    [GeneratedRegex("/{2,}", RegexOptions.CultureInvariant)]
    private static partial Regex RunOfSlashes();

    /// <summary>
    /// The key a request URL is looked up under: <c>normalisePath</c> of <c>04-legacy-redirects.ts</c>, which is also what the table's CHECK constraint
    /// requires of <c>legacy_path</c> (lower case, no query, no trailing slash). The query is cut at the first <c>?</c>; folding is JavaScript's.
    /// </summary>
    public static string Normalise(string url)
    {
        ArgumentNullException.ThrowIfNull(url);
        var cut = url.IndexOf('?', StringComparison.Ordinal);
        var rawPath = cut < 0 ? url : url[..cut];
        var lowered = RunOfSlashes().Replace(JsText.Lower(rawPath), "/");
        if (lowered.Length <= 1) return lowered;
        var trimmed = lowered.TrimEnd('/');
        return trimmed.Length == 0 ? "/" : trimmed;
    }
}
