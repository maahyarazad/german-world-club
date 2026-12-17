namespace Gwc.Server.Platform.Http;

/// <summary>JavaScript string behaviour that a port must reproduce exactly, because a URL rule decides things on its result.</summary>
public static class JsText
{
    /// <summary>
    /// <c>String.prototype.toLowerCase</c>, which differs from .NET's invariant mapping in one place that matters here: it lowers U+0130 (a
    /// capital I with a dot) to <c>i</c> followed by a combining dot, which is NOT the letter <c>i</c>. Mapping it to a plain <c>i</c> would let
    /// <c>/İmprint</c> fold into the public, indexed <c>/imprint</c> surface on this server and not on the other. (Checked against the recorded
    /// canonical-origin and legacy-path vectors, which include it.)
    /// </summary>
    public static string Lower(string value) =>
        value.Contains('İ', StringComparison.Ordinal) ? value.Replace("İ", "i̇", StringComparison.Ordinal).ToLowerInvariant() : value.ToLowerInvariant();
}
