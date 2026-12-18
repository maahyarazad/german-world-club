using System.Buffers.Text;
using System.Text;
using System.Text.Json;
using Gwc.Server.Generated;
using Gwc.Server.Platform.Http;
using NSec.Cryptography;

namespace Gwc.Server.Platform.Auth;

/// <summary>What a verified token says. Nothing else in it is trusted: permissions, status and city are read from the database on every request.</summary>
public sealed record AccessClaims(string Subject, string SessionId, string Audience, string TokenId, long IssuedAt, long ExpiresAt);

public enum TokenVerdict { Ok, Unauthenticated, WrongAudience }

/// <summary>
/// The Ed25519 key pair shared with the Node server (<c>JWT_PRIVATE_KEY</c> PKCS#8 PEM, <c>JWT_PUBLIC_KEY</c> SPKI PEM). A malformed key stops boot, not one member's sign-in.
/// Either may be absent in development, in which case nothing can be issued or verified, and <see cref="CanVerify"/> says so.
/// </summary>
public sealed class AccessTokenKeys
{
    private static readonly SignatureAlgorithm Algorithm = SignatureAlgorithm.Ed25519;

    public AccessTokenKeys(string? privatePem, string? publicPem)
    {
        if (!string.IsNullOrWhiteSpace(publicPem)) Public = PublicKey.Import(Algorithm, Der(publicPem), KeyBlobFormat.PkixPublicKey);
        if (!string.IsNullOrWhiteSpace(privatePem))
            Private = Key.Import(Algorithm, Der(privatePem), KeyBlobFormat.PkixPrivateKey, new KeyCreationParameters { ExportPolicy = KeyExportPolicies.None });
    }

    public PublicKey? Public { get; }
    public Key? Private { get; }
    public bool CanVerify => Public is not null;
    public bool CanSign => Private is not null;
    internal static SignatureAlgorithm Ed25519 => Algorithm;

    /// <summary>The base64 body of a PEM block; the <c>\n</c> of a one-line <c>.env</c> value is accepted too.</summary>
    private static byte[] Der(string pem)
    {
        var body = string.Concat(pem.Replace("\\n", "\n", StringComparison.Ordinal).Split('\n', '\r')
            .Select(static l => l.Trim()).Where(static l => l.Length > 0 && !l.StartsWith("-----", StringComparison.Ordinal)));
        return Convert.FromBase64String(body);
    }
}

/// <summary>
/// Verifies a compact JWS the way <c>09-jwt.ts</c> does and a good deal more strictly where Node's library is silent (security-critical, so one small file). Accepts
/// ONLY <c>alg = EdDSA</c> with a 64-byte signature, claim <c>typ = "access"</c>, a numeric <c>exp</c> not more than 30 s past, canonical unpadded base64url in all three parts,
/// no <c>crit</c> header and at most 4 KiB. The audience is judged by the caller's expectation but reported as a DISTINCT verdict, so a staff token on a member route is a 403 and
/// not a "please sign in again" 401.
/// </summary>
public sealed class AccessTokenVerifier(AccessTokenKeys keys, TimeProvider time)
{
    public const int MaxTokenLength = 4096;
    public static readonly TimeSpan ClockTolerance = TimeSpan.FromSeconds(30);

    public (TokenVerdict Verdict, AccessClaims? Claims) Verify(string? token, string? expectedAudience)
    {
        if (keys.Public is null || string.IsNullOrEmpty(token) || token.Length > MaxTokenLength) return (TokenVerdict.Unauthenticated, null);
        var parts = token.Split('.');
        if (parts.Length != 3) return (TokenVerdict.Unauthenticated, null);
        if (!TryDecode(parts[0], out var header) || !TryDecode(parts[1], out var payload) || !TryDecode(parts[2], out var signature) || signature.Length != 64)
            return (TokenVerdict.Unauthenticated, null);

        try
        {
            using var h = JsonDocument.Parse(header);
            if (h.RootElement.ValueKind != JsonValueKind.Object || h.RootElement.TryGetProperty("crit", out _)) return (TokenVerdict.Unauthenticated, null);
            if (!h.RootElement.TryGetProperty("alg", out var alg) || alg.ValueKind != JsonValueKind.String || alg.GetString() != "EdDSA") return (TokenVerdict.Unauthenticated, null);

            // The signature covers the ASCII text of "header.payload" exactly as received, not a re-encoding of it.
            if (!AccessTokenKeys.Ed25519.Verify(keys.Public, Encoding.ASCII.GetBytes(token.AsSpan(0, parts[0].Length + 1 + parts[1].Length).ToString()), signature))
                return (TokenVerdict.Unauthenticated, null);

            using var p = JsonDocument.Parse(payload);
            var root = p.RootElement;
            if (root.ValueKind != JsonValueKind.Object) return (TokenVerdict.Unauthenticated, null);
            if (Str(root, "typ") != "access" || Str(root, "sub") is not { Length: > 0 } sub || Str(root, "sid") is not { Length: > 0 } sid || Str(root, "aud") is not { Length: > 0 } aud)
                return (TokenVerdict.Unauthenticated, null);
            if (!root.TryGetProperty("exp", out var exp) || exp.ValueKind != JsonValueKind.Number || !exp.TryGetInt64(out var expiresAt)) return (TokenVerdict.Unauthenticated, null);
            if (time.GetUtcNow().ToUnixTimeSeconds() > expiresAt + (long)ClockTolerance.TotalSeconds) return (TokenVerdict.Unauthenticated, null);

            var issuedAt = root.TryGetProperty("iat", out var iat) && iat.ValueKind == JsonValueKind.Number && iat.TryGetInt64(out var i) ? i : 0;
            var claims = new AccessClaims(sub, sid, aud, Str(root, "jti") ?? "", issuedAt, expiresAt);
            return expectedAudience is not null && !string.Equals(aud, expectedAudience, StringComparison.Ordinal) ? (TokenVerdict.WrongAudience, claims) : (TokenVerdict.Ok, claims);
        }
        catch (JsonException) { return (TokenVerdict.Unauthenticated, null); }
    }

    private static string? Str(JsonElement e, string name) => e.TryGetProperty(name, out var v) && v.ValueKind == JsonValueKind.String ? v.GetString() : null;

    /// <summary>Canonical base64url only: no padding, no foreign characters, and the text re-encodes to itself (so unused trailing bits cannot hide a second spelling of one signature).</summary>
    internal static bool TryDecode(string text, out byte[] bytes)
    {
        bytes = [];
        if (text.Length == 0 || text.Length % 4 == 1) return false;
        try { bytes = Base64Url.DecodeFromChars(text); }
        catch (FormatException) { return false; }
        return string.Equals(Base64Url.EncodeToString(bytes), text, StringComparison.Ordinal);
    }
}

/// <summary>Mints the access token of <c>tokens.ts</c> <c>buildClaims</c>: exactly <c>sub, sid, aud, typ, jti, iat, exp = iat + 86400</c>, in that order, nothing more.</summary>
public sealed class AccessTokenMinter(AccessTokenKeys keys, TimeProvider time, UlidFactory ids)
{
    public (string Token, AccessClaims Claims, int ExpiresIn) Mint(Guid accountId, Guid sessionId, string audience)
    {
        ArgumentException.ThrowIfNullOrEmpty(audience);
        var privateKey = keys.Private ?? throw new InvalidOperationException("JWT_PRIVATE_KEY is not set: no token can be issued.");
        var iat = time.GetUtcNow().ToUnixTimeSeconds();
        var claims = new AccessClaims(accountId.ToString(), sessionId.ToString(), audience, ids.Next(), iat, iat + AuthConstants.AccessTokenTtlSeconds);

        var header = Base64Url.EncodeToString("""{"alg":"EdDSA","typ":"JWT"}"""u8);
        var payload = Base64Url.EncodeToString(Encoding.UTF8.GetBytes(
            $$"""{"sub":"{{claims.Subject}}","sid":"{{claims.SessionId}}","aud":"{{audience}}","typ":"access","jti":"{{claims.TokenId}}","iat":{{claims.IssuedAt}},"exp":{{claims.ExpiresAt}}}"""));
        var signature = AccessTokenKeys.Ed25519.Sign(privateKey, Encoding.ASCII.GetBytes($"{header}.{payload}"));
        return ($"{header}.{payload}.{Base64Url.EncodeToString(signature)}", claims, AuthConstants.AccessTokenTtlSeconds);
    }
}
