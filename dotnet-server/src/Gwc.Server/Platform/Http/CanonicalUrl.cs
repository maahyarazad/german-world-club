using System.Text.RegularExpressions;

namespace Gwc.Server.Platform.Http;

/// <summary>
/// One origin, one URL form (FR-028, §10.6): the pure half of <c>plugins/03-canonical-origin.ts</c>. Every duplicate form (a different host, <c>http</c>
/// for <c>https</c>, an upper-case path, a trailing slash, a parameter that changes nothing) splits one page's ranking signals across several URLs, so
/// each is answered with a redirect to the one form. Checked against the vectors recorded by RUNNING Node's <c>canonicalise</c>
/// (<c>contracts-generated/vectors/canonical-origin.json</c>), including the places a naive port differs from JavaScript.
/// </summary>
public static partial class CanonicalUrl
{
    /// <summary>
    /// Query parameters that change what a public page shows (§10.6: parameters that do not change content are stripped). Empty, because no public
    /// surface reads one; a paginated listing adds <c>page</c> here, which is a reviewable line in a diff. Inverting it into an allow-list is what
    /// makes it hold for a parameter nobody has thought of: a campaign tag, a scanner's probe, a click id.
    /// </summary>
    public static readonly IReadOnlyList<string> MeaningfulParams = [];

    // Paths whose exact bytes matter and which are never case-folded.
    [GeneratedRegex(@"^/(media|health)/", RegexOptions.IgnoreCase | RegexOptions.CultureInvariant)]
    private static partial Regex MediaOrHealth();

    [GeneratedRegex(@"^/(robots\.txt|sitemap\.xml)$", RegexOptions.IgnoreCase | RegexOptions.CultureInvariant)]
    private static partial Regex CrawlControl();

    [GeneratedRegex("/{2,}", RegexOptions.CultureInvariant)]
    private static partial Regex RunOfSlashes();

    private static bool Verbatim(string path) => MediaOrHealth().IsMatch(path) || CrawlControl().IsMatch(path);

    /// <summary><c>http://example.com:80/</c> and <c>http://example.com/</c> are the same URL, so the scheme's default port is stripped before comparing.</summary>
    public static string? NormaliseHost(string? host, string? protocol)
    {
        if (string.IsNullOrEmpty(host)) return host;
        var lowered = JsText.Lower(host);
        var defaultPort = protocol == "https" ? ":443" : ":80";
        return lowered.EndsWith(defaultPort, StringComparison.Ordinal) ? lowered[..^defaultPort.Length] : lowered;
    }

    /// <summary>The canonical URL when this request is a variant, else <c>null</c>.</summary>
    /// <param name="requestUrl">The raw request target: path and query, as it arrived.</param>
    /// <param name="host">The <c>Host</c> header, or <c>null</c> when there is none (then the host is not compared).</param>
    /// <param name="protocol"><c>http</c> or <c>https</c>, or <c>null</c> when unknown (then the scheme is not compared).</param>
    public static string? Canonicalise(string requestUrl, string? host, string? protocol, Uri canonicalOrigin)
    {
        ArgumentNullException.ThrowIfNull(requestUrl);
        ArgumentNullException.ThrowIfNull(canonicalOrigin);

        // JavaScript's split('?') and a destructure: the query is what lies between the FIRST and the SECOND '?', and anything after a second
        // one is dropped. So "/about??x" has an empty query, which is not a variant.
        var parts = requestUrl.Split('?');
        var rawPath = parts[0];
        var rawQuery = parts.Length > 1 ? parts[1] : "";

        var pathname = rawPath;
        if (!Verbatim(pathname)) pathname = JsText.Lower(pathname);
        // One trailing-slash convention: no trailing slash, except the root itself.
        pathname = RunOfSlashes().Replace(pathname, "/");
        if (pathname.Length > 1)
        {
            var trimmed = pathname.TrimEnd('/');
            pathname = trimmed.Length == 0 ? "/" : trimmed;
        }

        // No parameter is meaningful, so none is kept. A non-empty list needs the form-urlencoded round trip JavaScript's URLSearchParams does,
        // and a recorded vector for it: refuse to guess.
        if (MeaningfulParams.Count > 0) throw new NotSupportedException("MeaningfulParams is not empty: port URLSearchParams and record a vector first.");
        const string query = "";

        var hostMismatch = host is not null && NormaliseHost(host, protocol) != NormaliseHost(canonicalOrigin.Authority, canonicalOrigin.Scheme);
        var schemeMismatch = protocol is not null && protocol != canonicalOrigin.Scheme;
        var pathMismatch = pathname != rawPath;
        var queryMismatch = query != rawQuery;

        if (!hostMismatch && !schemeMismatch && !pathMismatch && !queryMismatch) return null;

        return $"{canonicalOrigin.GetLeftPart(UriPartial.Authority)}{pathname}{(query.Length > 0 ? "?" + query : "")}";
    }
}
