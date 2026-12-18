using System.Security.Cryptography;
using System.Text;
using Gwc.Server.Generated;
using Gwc.Server.Generated.Model;
using Gwc.Server.Platform.Persistence;
using Gwc.Server.Platform.Persistence.Sql;
using Microsoft.EntityFrameworkCore;

namespace Gwc.Server.Platform.Auth;

public enum OtpOutcome { Verified, Invalid, Expired, AttemptsExceeded }

/// <summary>What a redeemed challenge says; null members are only set when <see cref="Outcome"/> is <see cref="OtpOutcome.Verified"/>.</summary>
public sealed record OtpResult(OtpOutcome Outcome, int? Attempts = null, Guid? AccountId = null, string? AccountKind = null, string? DeviceId = null, string? Purpose = null);

public sealed record IssuedChallenge(Guid ChallengeId, string Code, DateTimeOffset ExpiresAt);

/// <summary>
/// One-time codes (<c>server/src/modules/auth/otp.ts</c>). A four-digit code is only 10,000 possibilities; what makes it safe is the five-attempt ceiling that
/// kills the challenge, the five-minute expiry and the binding to the device that asked, all enforced here. A device or purpose mismatch answers exactly like
/// a wrong code, because a distinct answer would let one endpoint, or one device, probe another's challenges.
/// </summary>
public static class Otp
{
    public const int MaxAttempts = 5;
    /// <summary>A browser's challenges name this: the column is NOT NULL, and only a deviceless request presents it back, so a browser code cannot be redeemed as a phone's.</summary>
    public const string WebDevice = "web";

    public static string GenerateCode(int digits = 4) => RandomNumberGenerator.GetInt32(0, (int)Math.Pow(10, digits)).ToString(System.Globalization.CultureInfo.InvariantCulture).PadLeft(digits, '0');

    /// <summary>Six for a password reset, four for everything else, including a purpose this code has not heard of (a new purpose is never silently longer).</summary>
    public static int DigitsForPurpose(string purpose) => purpose == "password_reset" ? AuthConstants.PasswordResetCodeLength : 4;

    /// <summary>SHA-256 of "challengeId:code", so two challenges sharing a code do not share a digest.</summary>
    public static byte[] HashCode(string code, Guid challengeId) => SHA256.HashData(Encoding.UTF8.GetBytes($"{challengeId}:{code}"));

    /// <summary>"•••• 1234", never the whole number: sign-in is reachable before authentication.</summary>
    public static string MaskPhone(string? mobile)
    {
        var digits = new string((mobile ?? "").Where(char.IsAsciiDigit).ToArray());
        return digits.Length >= 4 ? $"•••• {digits[^4..]}" : "••••";
    }

    private sealed record Row(Guid Id, Guid AccountId, string AccountKind, byte[] CodeHash, string DeviceId, string Purpose, int Attempts, DateTime ExpiresAt, DateTime? ConsumedAt);
    private sealed record AttemptsRow(int Attempts);
    private sealed record IdRow(Guid Id);

    /// <summary>Inserts the challenge and then writes the digest, which is salted with the row id and so only exists after the insert. Runs in the caller's transaction.</summary>
    /// <summary>What the resend path needs to know about a challenge without redeeming it.</summary>
    public sealed record ChallengeInfo(Guid Id, Guid AccountId, string AccountKind, string DeviceId, string Purpose, DateTime? ConsumedAt, DateTime CreatedAt);

    public static Task<ChallengeInfo?> LoadAsync(GwcDbContext db, Guid challengeId, CancellationToken cancellationToken) =>
        db.Database.SqlQuery<ChallengeInfo>($"""
            SELECT id AS "Id", account_id AS "AccountId", account_kind::text AS "AccountKind", device_id AS "DeviceId", purpose AS "Purpose", consumed_at AS "ConsumedAt", created_at AS "CreatedAt"
              FROM otp_challenges WHERE id = {challengeId}
            """).FirstOrDefaultAsync(cancellationToken);

    public static async Task<IssuedChallenge> IssueAsync(GwcDbContext db, Guid accountId, string accountKind, string deviceId, string purpose, int digits, TimeProvider time, CancellationToken cancellationToken, int ttlSeconds = AuthConstants.OtpTtlSeconds)
    {
        var code = GenerateCode(digits);
        var expiresAt = time.GetUtcNow().AddSeconds(ttlSeconds);
        var id = (await db.Database.SqlQuery<IdRow>($"""
            INSERT INTO otp_challenges (account_id, account_kind, code_hash, device_id, purpose, expires_at)
            VALUES ({accountId}, {accountKind}::account_kind, '\x00'::bytea, {deviceId}, {purpose}, {expiresAt.UtcDateTime})
            RETURNING id AS "Id"
            """).ToListAsync(cancellationToken))[0].Id;
        var hash = HashCode(code, id);
        await db.Database.ExecuteSqlAsync($"UPDATE otp_challenges SET code_hash = {hash} WHERE id = {id}", cancellationToken);
        return new IssuedChallenge(id, code, expiresAt);
    }

    /// <summary>
    /// Redeems a code. NOT gated by the SMS country policy: a code that was legitimately sent stays redeemable even if the allowlist narrows while the member types.
    /// A password-reset challenge is INVISIBLE to a caller that does not redeem resets (answered <c>invalid</c>, not counted, not consumed): its id is handed to an
    /// unauthenticated caller and, for an identifier nobody owns, is a random uuid, so any difference would be an account-existence oracle (research R17).
    /// </summary>
    public static async Task<OtpResult> VerifyAsync(GwcDbContext db, Guid challengeId, string? code, string deviceId, IReadOnlyCollection<string>? purposes, TimeProvider time, CancellationToken cancellationToken)
    {
        InTransaction.Require(db.Database, "Redeeming a code");
        var rows = await db.Database.SqlQuery<Row>($"""
            SELECT id AS "Id", account_id AS "AccountId", account_kind::text AS "AccountKind", code_hash AS "CodeHash", device_id AS "DeviceId", purpose AS "Purpose",
                   attempts AS "Attempts", expires_at AS "ExpiresAt", consumed_at AS "ConsumedAt"
              FROM otp_challenges WHERE id = {challengeId} FOR UPDATE
            """).ToListAsync(cancellationToken);
        if (rows.Count == 0) return new(OtpOutcome.Invalid);
        var c = rows[0];

        if (c.Purpose == "password_reset" && purposes is not null && !purposes.Contains("password_reset")) return new(OtpOutcome.Invalid);
        if (c.ConsumedAt is not null) return new(OtpOutcome.Expired);
        if (new DateTimeOffset(DateTime.SpecifyKind(c.ExpiresAt, DateTimeKind.Utc)) <= time.GetUtcNow()) return new(OtpOutcome.Expired);

        if (c.Attempts >= MaxAttempts)
        {
            await db.Database.ExecuteSqlAsync($"UPDATE otp_challenges SET consumed_at = now() WHERE id = {challengeId}", cancellationToken);
            return new(OtpOutcome.AttemptsExceeded);
        }

        var codeMatches = CryptographicOperations.FixedTimeEquals(c.CodeHash, HashCode(code ?? "", challengeId));
        var deviceMatches = c.DeviceId == deviceId;
        var purposeMatches = purposes is null || purposes.Contains(c.Purpose);
        if (!codeMatches || !deviceMatches || !purposeMatches)
        {
            var attempts = (await db.Database.SqlQuery<AttemptsRow>($"""UPDATE otp_challenges SET attempts = attempts + 1 WHERE id = {challengeId} RETURNING attempts AS "Attempts" """).ToListAsync(cancellationToken))[0].Attempts;
            if (attempts >= MaxAttempts)
            {
                await db.Database.ExecuteSqlAsync($"UPDATE otp_challenges SET consumed_at = now() WHERE id = {challengeId}", cancellationToken);
                return new(OtpOutcome.AttemptsExceeded);
            }
            return new(OtpOutcome.Invalid, attempts);
        }

        await db.Database.ExecuteSqlAsync($"UPDATE otp_challenges SET consumed_at = now() WHERE id = {challengeId}", cancellationToken);
        return new(OtpOutcome.Verified, null, c.AccountId, c.AccountKind, c.DeviceId, c.Purpose);
    }
}
