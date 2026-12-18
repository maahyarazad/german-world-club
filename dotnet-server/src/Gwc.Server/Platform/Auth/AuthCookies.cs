using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;
using Gwc.Server.Generated;

namespace Gwc.Server.Platform.Auth;

/// <summary>
/// The browser face's session cookies (<c>modules/auth/cookies.ts</c>), written as raw <c>Set-Cookie</c> strings in the attribute ORDER <c>@fastify/cookie</c> uses
/// (<c>Max-Age</c>, <c>Path</c>, <c>HttpOnly</c>, <c>Secure</c>, <c>SameSite</c>) because a parity run compares the header text, and a framework's own cookie writer orders them differently.
/// There is no <c>Expires</c> beside <c>Max-Age</c>: Node writes none.
/// </summary>
public static class AuthCookies
{
    public static void Set(HttpResponse response, string accessToken, string? refreshToken, bool secure, bool persistent = true)
    {
        // persistent=false ("Keep me signed in" unticked) writes every cookie WITHOUT a lifetime, a browser-session cookie. The server-side session and refresh token keep their own expiry either way.
        int? Life(int seconds) => persistent ? seconds : null;
        Append(response, Cookies.Access, accessToken, "Lax", "/", secure, Life(AuthConstants.AccessTokenTtlSeconds));
        if (string.IsNullOrEmpty(refreshToken)) return;
        // Scoped to the one path that consumes it and SameSite=Strict: the credential that outlives the browser session travels as narrowly as possible.
        var refreshLife = Life(AuthConstants.RefreshTtlDaysWeb * 86_400);
        Append(response, Cookies.Refresh, refreshToken, "Strict", "/auth/refresh", secure, refreshLife);
        // Which kind of session this is, so the next refresh renews it the same way. No credential in it.
        Append(response, Cookies.Keep, persistent ? "1" : "0", "Strict", "/auth/refresh", secure, refreshLife);
    }

    /// <summary>The cookie's value says whether the session was "kept"; a MISSING cookie counts as kept, or every browser that predates it would be signed out.</summary>
    public static bool IsKept(string? keepCookie) => keepCookie != "0";

    public static void Clear(HttpResponse response)
    {
        Expire(response, Cookies.Access, "/");
        Expire(response, Cookies.Refresh, "/auth/refresh");
        Expire(response, Cookies.Keep, "/auth/refresh");
    }

    /// <summary>The browser's own id: long-lived on purpose (it names a browser, it is not a credential), scoped to /auth where it is read at sign-in, httpOnly so a script cannot read it.</summary>
    public static void SetBrowser(HttpResponse response, string id, bool secure) =>
        Append(response, Cookies.Browser, id, "Lax", "/auth", secure, 400 * 86_400);

    private static void Append(HttpResponse response, string name, string value, string sameSite, string path, bool secure, int? maxAge)
    {
        var sb = new StringBuilder().Append(name).Append('=').Append(Uri.EscapeDataString(value));
        if (maxAge is { } age) sb.Append("; Max-Age=").Append(age);
        sb.Append("; Path=").Append(path).Append("; HttpOnly");
        if (secure) sb.Append("; Secure");
        sb.Append("; SameSite=").Append(sameSite);
        response.Headers.Append("Set-Cookie", sb.ToString());
    }

    // What clearCookie writes: no HttpOnly or Secure, and always Lax, whatever the cookie was set with.
    private static void Expire(HttpResponse response, string name, string path) =>
        response.Headers.Append("Set-Cookie", $"{name}=; Max-Age=0; Path={path}; Expires=Thu, 01 Jan 1970 00:00:00 GMT; SameSite=Lax");
}

/// <summary>
/// A browser's identity on the web face (feature 026). The web sends no device id, so each browser is given one: a random value in an httpOnly cookie. Only its SHA-256 is stored
/// (<c>member_devices.device_key</c>), so reading the table never yields a value that could be replayed as the cookie. A browser that loses it appears as a new entry, which is the honest answer.
/// </summary>
public static partial class BrowserId
{
    [GeneratedRegex("^[A-Za-z0-9_-]{22,64}$")]
    private static partial Regex Valid();

    public static string Hash(string id) => Convert.ToHexStringLower(SHA256.HashData(Encoding.UTF8.GetBytes(id)));

    /// <summary>Reuse a well-formed cookie value, else mint one; <c>Issued</c> tells the caller to set the cookie.</summary>
    public static (string Id, string Key, bool Issued) ReadOrIssue(string? cookieValue)
    {
        if (cookieValue is not null && Valid().IsMatch(cookieValue)) return (cookieValue, Hash(cookieValue), false);
        var id = Convert.ToBase64String(RandomNumberGenerator.GetBytes(24)).TrimEnd('=').Replace('+', '-').Replace('/', '_');
        return (id, Hash(id), true);
    }
}

/// <summary>
/// Short, human display names for the device list (feature 026). Only a browser name and an operating system ever leave here, never the raw User-Agent, which can carry build numbers
/// and extension hints that identify a person more precisely than a settings screen needs. No parsing library: the list only has to tell a member's own devices apart.
/// </summary>
public static partial class DeviceLabel
{
    private const int Max = 64;
    private static readonly (Regex Pattern, string Name)[] Browsers =
    [
        (Edge(), "Edge"), (Opera(), "Opera"), (Firefox(), "Firefox"), (Chrome(), "Chrome"), (Safari(), "Safari"),
    ];
    // Order matters: iPhone/iPad user agents also say "like Mac OS X", and Android ones say "Linux".
    private static readonly (Regex Pattern, string Name)[] Systems =
    [
        (Ios(), "iOS"), (Android(), "Android"), (Windows(), "Windows"), (MacOs(), "macOS"), (ChromeOs(), "ChromeOS"), (Linux(), "Linux"),
    ];

    [GeneratedRegex("edg(e|a|ios)?/", RegexOptions.IgnoreCase)] private static partial Regex Edge();
    [GeneratedRegex("opr/|opera", RegexOptions.IgnoreCase)] private static partial Regex Opera();
    [GeneratedRegex("firefox|fxios", RegexOptions.IgnoreCase)] private static partial Regex Firefox();
    [GeneratedRegex("chrome|crios|chromium", RegexOptions.IgnoreCase)] private static partial Regex Chrome();
    [GeneratedRegex("safari", RegexOptions.IgnoreCase)] private static partial Regex Safari();
    [GeneratedRegex("iphone|ipad|ipod", RegexOptions.IgnoreCase)] private static partial Regex Ios();
    [GeneratedRegex("android", RegexOptions.IgnoreCase)] private static partial Regex Android();
    [GeneratedRegex("windows", RegexOptions.IgnoreCase)] private static partial Regex Windows();
    [GeneratedRegex("mac os x|macintosh", RegexOptions.IgnoreCase)] private static partial Regex MacOs();
    [GeneratedRegex("cros", RegexOptions.IgnoreCase)] private static partial Regex ChromeOs();
    [GeneratedRegex("linux|x11", RegexOptions.IgnoreCase)] private static partial Regex Linux();
    [GeneratedRegex(@"[\u0000-\u001f\u007f]")] private static partial Regex Control();
    [GeneratedRegex(@"\s+")] private static partial Regex Spaces();

    /// <summary>"Chrome on macOS", "Safari on iOS", or "Web browser" when nothing is recognisable.</summary>
    public static string ForWeb(string? userAgent)
    {
        var ua = userAgent ?? "";
        var browser = Browsers.FirstOrDefault(b => b.Pattern.IsMatch(ua)).Name;
        var system = Systems.FirstOrDefault(s => s.Pattern.IsMatch(ua)).Name;
        if (browser is not null && system is not null) return $"{browser} on {system}";
        return browser ?? system ?? "Web browser";
    }

    /// <summary>What the phone calls itself (e.g. "iPhone 15"), trimmed and capped; "Phone" if it sent nothing.</summary>
    public static string ForPhone(string? deviceLabel)
    {
        var label = Spaces().Replace(Control().Replace(deviceLabel ?? "", " "), " ").Trim();
        // JavaScript's slice counts UTF-16 units, as a .NET string does, so the cap is the same one.
        if (label.Length > Max) label = label[..Max];
        label = label.Trim();
        return label.Length > 0 ? label : "Phone";
    }
}
