using System.Collections.Frozen;
using System.Text.RegularExpressions;
using Gwc.Server.Generated;

namespace Gwc.Server.Platform.Integrations;

public enum SmsRefusal { Unparseable, UnknownCountry, CountryBlocked, NanpAreaNotAllowed, CountryNotAllowed }

/// <summary>The decision for one destination. <see cref="MaskedDestination"/> (all but the last four digits hidden) is the only form a number may be logged in.</summary>
public sealed record SmsDecision(bool Allowed, string? DialingCode, string? Name, SmsRefusal? Reason, string MaskedDestination);

/// <summary>
/// Outbound SMS country policy (<c>integrations/sms-country-policy.ts</c>): normalise a destination, resolve its country, decide whether it may be dispatched to. Pure, no I/O,
/// configuration read once at construction. PRECEDENCE IS FIXED AND LOAD-BEARING: the denylist, then the US-only +1 area codes, then the allowlist. The first two refuse
/// destinations that ARE in the business's accepted list (the sanctioned jurisdictions; Canada and the Caribbean, which share +1); moving either below the allowlist silently reverses
/// them while every happy-path check still passes.
/// </summary>
public sealed partial class SmsCountryPolicy
{
    private const int MaxCodeLength = 3;
    private readonly FrozenSet<string> _blocked;
    private readonly FrozenSet<string> _matchIndex;
    private readonly FrozenDictionary<string, ApprovedCountry> _codeIndex;
    private readonly FrozenSet<string> _activeCodes;

    /// <param name="blockedOverride"><c>SMS_BLOCKED_COUNTRIES</c>: dialing codes; REPLACES the shipped denylist so a code can be removed as well as added.</param>
    /// <param name="allowedFilter"><c>SMS_ALLOWED_COUNTRIES</c>: ISO alpha-2 codes that NARROW the allowlist by matching the START of each zone name (best-effort, as in Node: "DE" does not match "Germany").</param>
    public SmsCountryPolicy(string? blockedOverride = null, string? allowedFilter = null, Action<string>? warn = null)
    {
        var overrides = Csv(blockedOverride);
        if (overrides.Count == 0) _blocked = SmsCountries.BlockedDialingCodes;
        else
        {
            var valid = new List<string>();
            foreach (var code in overrides)
            {
                if (DialingCode().IsMatch(code)) valid.Add(code);
                // Never fatal: a typo in .env must not take the API down.
                else warn?.Invoke($"ignoring invalid SMS_BLOCKED_COUNTRIES entry \"{code}\" (expected a dialing code such as 850)");
            }
            _blocked = valid.ToFrozenSet(StringComparer.Ordinal);
        }

        var iso = Csv(allowedFilter).Select(static v => v.ToUpperInvariant()).ToList();
        _codeIndex = SmsCountries.Approved.ToFrozenDictionary(static c => c.DialingCode);
        // Matching runs against every code the zone map can identify, so a refusal can say WHICH country was refused. Membership here never permits a dispatch.
        _matchIndex = SmsCountries.KnownDialingCodes.Concat(_codeIndex.Keys).ToFrozenSet(StringComparer.Ordinal);

        Active = SmsCountries.Approved.Where(c => !_blocked.Contains(c.DialingCode) && (iso.Count == 0 || c.Zones.Any(z => iso.Any(i => z.ToUpperInvariant().StartsWith(i, StringComparison.Ordinal))))).ToList();
        _activeCodes = Active.Select(static c => c.DialingCode).ToFrozenSet(StringComparer.Ordinal);
    }

    public IReadOnlyList<ApprovedCountry> Active { get; }
    public IReadOnlySet<string> BlockedCodes => _blocked;

    [GeneratedRegex("^[1-9][0-9]{0,3}$")] private static partial Regex DialingCode();
    [GeneratedRegex("^[0-9]+$")] private static partial Regex Digits();
    [GeneratedRegex(@"[\s\-().]")] private static partial Regex Separators();
    [GeneratedRegex(@"\d(?=(?:\D*\d){4})")] private static partial Regex MaskedDigit();

    private static List<string> Csv(string? raw) => raw is null ? [] : [.. raw.Split(',').Select(static p => p.Trim()).Where(static p => p.Length > 0)];

    /// <summary>Reduces a destination to bare digits, or null when it is unusable. Fails closed: anything it cannot confidently parse is null.</summary>
    public static string? Normalize(string? value)
    {
        // Strip separators and a single leading +, then one international access prefix: 00 (most of the world) or 011 (NANP).
        var text = (value ?? "").Trim();
        if (text.StartsWith('+')) text = text[1..];
        var digits = Separators().Replace(text, "");
        if (digits.StartsWith("011", StringComparison.Ordinal) && digits.Length > 3) digits = digits[3..];
        else if (digits.StartsWith("00", StringComparison.Ordinal) && digits.Length > 2) digits = digits[2..];
        // Anything left that is not a digit means we are guessing: refuse instead. No real destination is shorter than four digits.
        return Digits().IsMatch(digits) && digits.Length >= 4 ? digits : null;
    }

    public static string Mask(string? value) => MaskedDigit().Replace(value ?? "", "*");

    public SmsDecision Resolve(string? value)
    {
        var digits = Normalize(value);
        if (digits is null) return new(false, null, null, SmsRefusal.Unparseable, Mask(value));
        var masked = Mask(digits);

        // Longest-prefix match: 3 digits, then 2, then 1, so 351 (Portugal) is not shadowed by a shorter entry.
        string? matched = null;
        for (var len = MaxCodeLength; len >= 1; len--)
        {
            if (digits.Length < len) continue; // JavaScript's slice would return the whole string here; a shorter prefix cannot be a code.
            var candidate = digits[..len];
            if (_matchIndex.Contains(candidate)) { matched = candidate; break; }
        }
        if (matched is null) return new(false, null, null, SmsRefusal.UnknownCountry, masked);

        var name = _codeIndex.TryGetValue(matched, out var country) ? country.Zones.FirstOrDefault() : null;
        SmsDecision Refuse(SmsRefusal why) => new(false, matched, name, why, masked);

        if (_blocked.Contains(matched)) return Refuse(SmsRefusal.CountryBlocked);
        if (matched == "1")
        {
            var area = digits.Length >= 4 ? digits[1..4] : digits[1..];
            if (area.Length < 3 || !SmsCountries.NanpUsAreaCodes.Contains(area)) return Refuse(SmsRefusal.NanpAreaNotAllowed);
        }
        if (!_activeCodes.Contains(matched)) return Refuse(SmsRefusal.CountryNotAllowed);
        return new(true, matched, name, null, masked);
    }

    public static string Wire(SmsRefusal r) => r switch
    {
        SmsRefusal.Unparseable => "unparseable", SmsRefusal.UnknownCountry => "unknown_country", SmsRefusal.CountryBlocked => "country_blocked",
        SmsRefusal.NanpAreaNotAllowed => "nanp_area_not_allowed", _ => "country_not_allowed",
    };
}
