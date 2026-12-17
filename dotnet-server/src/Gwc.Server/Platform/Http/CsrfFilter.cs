using System.Security.Cryptography;
using System.Text;
using GermanWorldClub.Api.Http;
using GermanWorldClub.Shared.Contracts;
using Gwc.Server.Generated;
using Gwc.Server.Platform.Config;

namespace Gwc.Server.Platform.Http;

/// <summary>
/// The double-submit token of <c>@fastify/csrf-protection</c> over <c>@fastify/csrf</c>, reproduced exactly (spike S5b, <c>spike-results.md</c>), because the
/// two servers must accept each other's tokens while both run (SC-004: a token minted by one is valid on the other). The secret is 18 random bytes as
/// base64url, stored in the <c>gwc_csrf</c> cookie; a token is <c>salt "-" base64url(SHA-256(salt "-" secret))</c> with an 8-character base-62 salt, no
/// expiry, no user info, no HMAC key (none of those options is set in <c>app.ts</c>). Verification recomputes the hash from the token's own salt and compares
/// in constant time. Written against the library's source, not its documentation.
/// </summary>
public static class CsrfTokens
{
    private const string Base62 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
    private const int SaltLength = 8;
    private const int SecretBytes = 18;

    public static string NewSecret() => Base64Url(RandomNumberGenerator.GetBytes(SecretBytes));

    public static string Create(string secret) => Tokenize(secret, NewSalt());

    /// <summary>The token's own salt is the part before the first dash; anything that does not recompute to the same text is invalid, including a wrong length (no throw, no early exit).</summary>
    public static bool Verify(string? secret, string? token)
    {
        if (string.IsNullOrEmpty(secret) || string.IsNullOrEmpty(token)) return false;
        var dash = token.IndexOf('-', StringComparison.Ordinal);
        if (dash < 0) return false;
        var expected = Encoding.UTF8.GetBytes(Tokenize(secret, token[..dash]));
        var actual = Encoding.UTF8.GetBytes(token);
        return actual.Length == expected.Length && CryptographicOperations.FixedTimeEquals(actual, expected);
    }

    internal static string Tokenize(string secret, string salt) =>
        $"{salt}-{Base64Url(SHA256.HashData(Encoding.ASCII.GetBytes($"{salt}-{secret}")))}";

    private static string NewSalt() => string.Create(SaltLength, 0, static (span, _) =>
    {
        for (var i = 0; i < span.Length; i++) span[i] = Base62[RandomNumberGenerator.GetInt32(Base62.Length)];
    });

    private static string Base64Url(byte[] bytes) => Convert.ToBase64String(bytes).Replace('+', '-').Replace('/', '_').TrimEnd('=');

    /// <summary>The <c>Set-Cookie</c> value <c>@fastify/cookie</c> writes for these options (<c>httpOnly</c> false so the page can read it, <c>sameSite</c> lax, path <c>/</c>, <c>secure</c> in production). Attribute order is the <c>cookie</c> package's.</summary>
    public static string SetCookieValue(string secret, bool secure) => $"{Cookies.Csrf}={secret}; Path=/{(secure ? "; Secure" : "")}; SameSite=Lax";
}

/// <summary>
/// Checked before routing and before authentication (<c>server/src/hooks/csrf-on-request.ts</c>): a forged request should be refused before the server
/// spends a session lookup on it, and the answer to a cross-site POST must not depend on whether the stolen cookie is still valid. Only an unsafe method that
/// carries an access or refresh cookie and NO bearer token is checked: a bearer client has no ambient credential to forge. The token travels in a header (it
/// is read before the body is parsed), under any of the names the library accepts. Route-agnostic, so a path that does not exist is refused too, as in Node.
/// </summary>
public sealed class CsrfFilter(RequestDelegate next)
{
    private static readonly string[] TokenHeaders = ["csrf-token", "xsrf-token", "x-csrf-token", "x-xsrf-token"];

    public async Task InvokeAsync(HttpContext context)
    {
        var request = context.Request;
        var unsafeMethod = !(HttpMethods.IsGet(request.Method) || HttpMethods.IsHead(request.Method) || HttpMethods.IsOptions(request.Method));
        var cookieBorne = request.Cookies.ContainsKey(Cookies.Access) || request.Cookies.ContainsKey(Cookies.Refresh);
        var bearer = request.Headers.Authorization.ToString().StartsWith("Bearer ", StringComparison.Ordinal);
        if (!unsafeMethod || !cookieBorne || bearer) { await next(context); return; }

        // Absent secret and invalid token are different log lines in Node and the same answer on the wire.
        var secret = request.Cookies[Cookies.Csrf];
        var token = TokenHeaders.Select(h => request.Headers[h].ToString()).FirstOrDefault(static v => v.Length > 0);
        if (CsrfTokens.Verify(secret, token)) { await next(context); return; }

        context.Response.StatusCode = Problems.CsrfTokenInvalid.Status;
        await Problems.CsrfTokenInvalid.ToResult(string.IsNullOrEmpty(secret) ? "Missing csrf secret" : "Invalid csrf token").ExecuteAsync(context);
    }
}
