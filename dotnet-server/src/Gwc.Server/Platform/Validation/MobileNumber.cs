using System.Text.RegularExpressions;
using PhoneNumbers;

namespace Gwc.Server.Platform.Validation;

/// <summary>Why a typed number was refused. The wire values are the ones the web form and the app already switch on.</summary>
public enum MobileProblem { Empty, TooShort, TooLong, Invalid }

public readonly record struct MobileCheck(bool Ok, string? E164 = null, bool Corrected = false, MobileProblem? Reason = null)
{
    public string? ReasonWire => Reason switch
    {
        MobileProblem.Empty => "empty",
        MobileProblem.TooShort => "too-short",
        MobileProblem.TooLong => "too-long",
        MobileProblem.Invalid => "invalid",
        _ => null,
    };
}

/// <summary>
/// The one mobile-number rule (<c>packages/contracts/src/mobile.ts</c>, feature 031): the web form, the app and the server all ask it. The old regex alone let <c>+49971585831595</c> through, which has the right shape and is not a number, so the SMS provider refused it
/// and the server called that an outage. Now a number that does not exist is refused, a number typed with its country code but no <c>+</c> is read as international (<c>Corrected</c>), and a landline is refused.
/// "Mobile" means what libphonenumber-js's <c>/mobile</c> bundle means: valid, and of a type that can receive a text. Metadata differs between releases; <c>spike-results.md</c> S13 records which vectors differ and why.
/// </summary>
public static partial class MobileNumber
{
    private const int MinDigits = 6;
    private const int MaxDigits = 17;
    private static readonly PhoneNumberUtil Util = PhoneNumberUtil.GetInstance();

    [GeneratedRegex(@"[\s\-().]", RegexOptions.CultureInvariant)] private static partial Regex Separators();
    [GeneratedRegex(@"\D", RegexOptions.CultureInvariant)] private static partial Regex NonDigits();

    private static string Strip(string typed) => Separators().Replace(typed, "");

    private static PhoneNumber? Parse(string text, string? country)
    {
        // libphonenumber-js allows ONE leading plus; the .NET library normalises any number of them away, so "++971..." would read as a real number.
        if (text.StartsWith("++", StringComparison.Ordinal)) return null;
        try { return Util.Parse(text, string.IsNullOrEmpty(country) ? null : country); }
        catch (NumberParseException) { return null; }
    }

    private static bool IsValidMobile(PhoneNumber? number)
    {
        if (number is null || !Util.IsValidNumber(number)) return false;
        // Metadata where a country does not separate fixed from mobile answers FIXED_LINE_OR_MOBILE; those can receive a text.
        return Util.GetNumberType(number) is PhoneNumberType.MOBILE or PhoneNumberType.FIXED_LINE_OR_MOBILE;
    }

    public static MobileCheck Check(string country, string typed)
    {
        ArgumentNullException.ThrowIfNull(typed);
        var text = Strip(typed);
        if (text.Length == 0) return new(false, Reason: MobileProblem.Empty);

        var digits = NonDigits().Replace(text, "");
        var international = text.StartsWith('+') || text.StartsWith("00", StringComparison.Ordinal);

        if (international)
        {
            var number = Parse(text.StartsWith("00", StringComparison.Ordinal) ? "+" + text[2..] : text, null);
            if (IsValidMobile(number)) return new(true, Util.Format(number!, PhoneNumberFormat.E164), false);
        }
        else
        {
            // A full-width plus (U+FF0B) is not "+" to JavaScript's startsWith, and libphonenumber-js does not read it as international either, so the number is tried as a national one and then as a country code
            // typed without its plus. The .NET library would read it as international at once and report "not corrected".
            var national = Parse(text.TrimStart('\uFF0B'), country);
            if (IsValidMobile(national)) return new(true, Util.Format(national!, PhoneNumberFormat.E164), false);
            // The country code, typed without its "+": read it as international and say so, so the field can show "Read as ...".
            var asInternational = digits.Length >= MinDigits ? Parse("+" + digits, null) : null;
            if (IsValidMobile(asInternational)) return new(true, Util.Format(asInternational!, PhoneNumberFormat.E164), true);
        }

        if (digits.Length < MinDigits) return new(false, Reason: MobileProblem.TooShort);
        if (digits.Length > MaxDigits) return new(false, Reason: MobileProblem.TooLong);
        return new(false, Reason: MobileProblem.Invalid);
    }

    /// <summary>The server's check on a stored or submitted E.164 value: it must already be international, and it must be a real mobile number.</summary>
    public static bool IsValidMobileE164(string e164)
    {
        ArgumentNullException.ThrowIfNull(e164);
        return e164.StartsWith('+') && IsValidMobile(Parse(e164, null));
    }

    public static string FormatInternational(string e164)
    {
        if (!e164.StartsWith('+')) return e164;
        var number = Parse(e164, null);
        return number is null ? e164 : Util.Format(number, PhoneNumberFormat.INTERNATIONAL);
    }
}
