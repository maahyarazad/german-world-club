using System.Text.RegularExpressions;

namespace Gwc.Server.Platform.Logging;

/// <summary>
/// The request URL with the typed text of a search hidden (feature 042, research R15), the port of <c>maskSearchQuery</c>. A person who
/// searches for a name, an email address or a phone number would otherwise have it written to every request log line, and the
/// property-name list cannot help: it protects keys, not the inside of a string. Every other parameter is kept, because a mask that ate
/// the whole query string would hide the category a failing request used. The name is exact: <c>q</c>, not <c>query</c> or <c>qq</c>.
/// </summary>
public static partial class QueryMasker
{
    [GeneratedRegex(@"(^|&)q=[^&]*", RegexOptions.CultureInvariant)]
    private static partial Regex SearchParameter();

    public static string Mask(string url)
    {
        ArgumentNullException.ThrowIfNull(url);
        var at = url.IndexOf('?', StringComparison.Ordinal);
        return at < 0 ? url : string.Concat(url.AsSpan(0, at), "?", SearchParameter().Replace(url[(at + 1)..], "$1q=[redacted]"));
    }
}
