using System.Text.RegularExpressions;

namespace Gwc.Server.Platform.Errors;

/// <summary>
/// Free-text scrubbing: the port of <c>server/src/ops/scrub.ts</c> (feature 012, research R4). The logger's property-name list protects
/// KEYS (<c>email</c>, <c>token</c>) and cannot see inside a string, and an error message is exactly where a value ends up anyway: "no
/// member with email a@b.c", a driver echoing a token back. So the text of a fault record and every rendered log line pass through here.
/// Deliberately conservative about what counts: a scrub that also ate file paths, UUIDs and ISO dates would make a record useless for the
/// one thing it is for, working out what failed.
/// </summary>
public static partial class FaultScrubber
{
    public const string Redacted = "[redacted]";

    // JavaScript's \d is ASCII only and .NET's is not, so digits are spelled out: a Unicode digit must not change what is scrubbed.
    [GeneratedRegex(@"[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}", RegexOptions.CultureInvariant)]
    private static partial Regex Email();

    // Three base64url segments of some length: a JWT or JWS. The floor keeps a.b.c-shaped identifiers and file names out of it.
    [GeneratedRegex(@"[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}", RegexOptions.CultureInvariant)]
    private static partial Regex Jwt();

    // A long unbroken run of token characters: refresh tokens, API keys, hashes. Judged in LongRunEvaluator so a UUID or a word survives.
    [GeneratedRegex(@"[A-Za-z0-9_+=-]{32,}", RegexOptions.CultureInvariant)]
    private static partial Regex LongRun();

    [GeneratedRegex(@"^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$", RegexOptions.CultureInvariant | RegexOptions.IgnoreCase)]
    private static partial Regex Uuid();

    // A phone-like run: an optional +, then digits with optional spaces or dashes. Counted in PhoneEvaluator, which needs seven digits.
    [GeneratedRegex(@"\+?[0-9][0-9 -]{5,}[0-9]", RegexOptions.CultureInvariant)]
    private static partial Regex Phone();

    [GeneratedRegex(@"^[0-9]{4}-[0-9]{2}-[0-9]{2}", RegexOptions.CultureInvariant)]
    private static partial Regex IsoDate();

    private static string LongRunEvaluator(Match m)
    {
        var text = m.Value;
        if (Uuid().IsMatch(text)) return text;
        // A token mixes letters and digits; a long identifier or word does not.
        var hasDigit = false;
        var hasLetter = false;
        foreach (var c in text)
        {
            if (c is >= '0' and <= '9') hasDigit = true;
            else if (c is (>= 'A' and <= 'Z') or (>= 'a' and <= 'z')) hasLetter = true;
        }
        return hasDigit && hasLetter ? Redacted : text;
    }

    private static string PhoneEvaluator(Match m)
    {
        if (IsoDate().IsMatch(m.Value)) return m.Value;
        var digits = m.Value.Count(static c => c is >= '0' and <= '9');
        return digits >= 7 ? Redacted : m.Value;
    }

    /// <summary>Scrubs <paramref name="text"/>, then truncates it to <paramref name="max"/> characters (the order matters: a cut token would no longer match).</summary>
    public static string Scrub(string text, int max)
    {
        ArgumentNullException.ThrowIfNull(text);
        var scrubbed = Phone().Replace(LongRun().Replace(Jwt().Replace(Email().Replace(text, Redacted), Redacted), LongRunEvaluator), PhoneEvaluator);
        return scrubbed.Length > max ? scrubbed[..max] : scrubbed;
    }

    /// <summary>
    /// What a rendered log LINE gets: emails, JWTs and long token runs, but not phone numbers. A JSON log line is full of numbers (elapsed
    /// time, ids, byte counts) and a seven-digit rule would shred them; a phone number in a log arrives under a property named
    /// <c>mobile</c> or <c>phone</c>, which the property-name list already removes. The trace id the compact JSON format writes as
    /// <c>"@tr"</c> is exempt: it is 32 hex characters, exactly the shape of a token, and it is the one id that ties a line to a trace.
    /// </summary>
    public static string ScrubSecrets(string text)
    {
        ArgumentNullException.ThrowIfNull(text);
        var withoutJwt = Jwt().Replace(Email().Replace(text, Redacted), Redacted);
        return LongRun().Replace(withoutJwt, m => IsTraceId(withoutJwt, m) ? m.Value : LongRunEvaluator(m));
    }

    private const string TraceIdPrefix = "\"@tr\":\"";

    private static bool IsTraceId(string line, Match m) =>
        m.Length == 32 && m.Index >= TraceIdPrefix.Length && line.AsSpan(m.Index - TraceIdPrefix.Length, TraceIdPrefix.Length).SequenceEqual(TraceIdPrefix);
}
