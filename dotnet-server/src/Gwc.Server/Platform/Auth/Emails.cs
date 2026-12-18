using System.Text.RegularExpressions;

namespace Gwc.Server.Platform.Auth;

/// <summary>
/// What Zod 4's <c>z.string().email()</c> accepts, which is what every request schema in <c>@gwc/contracts</c> uses. It is the library's own pattern (not a stricter or looser one of ours), so an address
/// the web form accepted is accepted here and the reverse. <c>\z</c> and not <c>$</c>: .NET's <c>$</c> also matches before a trailing newline, which JavaScript's does not.
/// </summary>
public static partial class Emails
{
    [GeneratedRegex(@"^(?!\.)(?!.*\.\.)([A-Za-z0-9_'+\-\.]*)[A-Za-z0-9_+-]@([A-Za-z0-9][A-Za-z0-9\-]*\.)+[A-Za-z]{2,}\z", RegexOptions.CultureInvariant, matchTimeoutMilliseconds: 250)]
    private static partial Regex Pattern();

    public static bool IsValid(string? value)
    {
        if (value is null) return false;
        try { return Pattern().IsMatch(value); }
        catch (RegexMatchTimeoutException) { return false; }
    }
}
