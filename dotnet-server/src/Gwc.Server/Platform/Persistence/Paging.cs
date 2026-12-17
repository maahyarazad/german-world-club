using System.Globalization;
using System.Text;

namespace Gwc.Server.Platform.Persistence;

/// <summary>
/// Keyset paging, the way the Node server does it. A page is "the rows after this one" in a total order, so the cursor is the
/// last row's sort key: <c>base64url("&lt;created_at&gt;|&lt;id&gt;")</c>, with the instant to the microsecond in the same
/// shape the row version uses. The comparison itself is written in the slice as a row-value comparison, which EF translates
/// to <c>(created_at, id) &lt; (@at, @id)</c>, the form Node writes in five places (<c>KeysetTests</c> pins it):
/// <code>.Where(p =&gt; EF.Functions.LessThan(ValueTuple.Create(p.CreatedAt, p.Id), ValueTuple.Create(at, id)))</code>
/// </summary>
public static class Paging
{
    private const string InstantFormat = "yyyy-MM-dd'T'HH:mm:ss.ffffff'Z'";

    /// <summary>A cursor from its parts, as Node builds it: joined with <c>|</c>, then base64url without padding.</summary>
    public static string Encode(params string[] parts) =>
        Convert.ToBase64String(Encoding.UTF8.GetBytes(string.Join('|', parts))).TrimEnd('=').Replace('+', '-').Replace('/', '_');

    /// <summary>
    /// The parts of a cursor, or null when it is absent or is not one. A malformed cursor is the CLIENT'S mistake and is read
    /// as "from the start", exactly as the Node decoders treat it: it must never become a 500.
    /// </summary>
    public static string[]? Decode(string? cursor, int expectedParts)
    {
        if (string.IsNullOrEmpty(cursor)) return null;
        try
        {
            var padded = cursor.Replace('-', '+').Replace('_', '/');
            padded = padded.PadRight(padded.Length + (4 - padded.Length % 4) % 4, '=');
            var parts = Encoding.UTF8.GetString(Convert.FromBase64String(padded)).Split('|');
            return parts.Length == expectedParts ? parts : null;
        }
        catch (FormatException)
        {
            return null;
        }
    }

    /// <summary>An instant in the cursor's shape (UTC, six fractional digits).</summary>
    public static string FormatInstant(DateTime instant) => instant.ToUniversalTime().ToString(InstantFormat, CultureInfo.InvariantCulture);

    /// <summary>The instant a cursor holds, as UTC, or null when it is not one: a hand-edited cursor is not an error to report.</summary>
    public static DateTime? ParseInstant(string? text) =>
        DateTime.TryParseExact(text, InstantFormat, CultureInfo.InvariantCulture, DateTimeStyles.AssumeUniversal | DateTimeStyles.AdjustToUniversal, out var instant) ? instant : null;
}
