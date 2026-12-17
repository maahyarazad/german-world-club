using System.Security.Cryptography;
using System.Text.RegularExpressions;

namespace Gwc.Server.Platform.Http;

/// <summary>
/// The per-response nonces the Content-Security-Policy names (port of <c>reply.cspNonce</c> from <c>02-security-headers.ts</c>). A page that
/// carries an inline <c>&lt;style&gt;</c> or <c>&lt;script&gt;</c> stamps the matching value on it, and the policy admits exactly those
/// elements: the page runs no JavaScript it did not ship and styles nothing it did not ship, with no <c>'unsafe-inline'</c>.
/// </summary>
public interface ICspNonceFeature
{
    string Script { get; }
    string Style { get; }
}

public sealed class CspNonceFeature : ICspNonceFeature
{
    public string Script { get; } = Mint();
    public string Style { get; } = Mint();

    /// <summary>128 random bits as 32 lower-case hex characters, the shape Node's helmet mints: unguessable, new for every response.</summary>
    private static string Mint() => Convert.ToHexStringLower(RandomNumberGenerator.GetBytes(16));
}

/// <summary>Stamps a response's nonces onto the shell's tags: the port of <c>withCspNonces</c>.</summary>
public static partial class CspNonces
{
    // The negative lookahead keeps a tag that already carries a nonce (a page that stamped its own) from getting a second attribute.
    [GeneratedRegex(@"<script\b(?![^>]*\bnonce=)", RegexOptions.CultureInvariant)]
    private static partial Regex ScriptTag();

    [GeneratedRegex(@"<style\b(?![^>]*\bnonce=)", RegexOptions.CultureInvariant)]
    private static partial Regex StyleTag();

    [GeneratedRegex("""<link\b(?=[^>]*\brel="stylesheet")(?![^>]*\bnonce=)""", RegexOptions.CultureInvariant)]
    private static partial Regex StylesheetLink();

    /// <summary>
    /// The policy allows scripts and styles ONLY by nonce (no <c>'self'</c>) and the build emits plain tags, so without this the browser
    /// blocks the bundle and the console never leaves its loading placeholder. The nonce changes on every response, which is why this runs per
    /// response and never on the cached shell.
    /// </summary>
    public static string Stamp(string html, ICspNonceFeature nonce)
    {
        ArgumentNullException.ThrowIfNull(html);
        ArgumentNullException.ThrowIfNull(nonce);
        var withScripts = ScriptTag().Replace(html, $"<script nonce=\"{nonce.Script}\"");
        var withStyles = StyleTag().Replace(withScripts, $"<style nonce=\"{nonce.Style}\"");
        return StylesheetLink().Replace(withStyles, $"<link nonce=\"{nonce.Style}\"");
    }
}
