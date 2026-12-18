using System.Security.Cryptography;
using System.Text;
using Konscious.Security.Cryptography;

namespace Gwc.Server.Platform.Auth;

public interface IPasswordHasher
{
    /// <summary>A new Argon2id hash at the club's parameters (m=19456, t=2, p=1), as a PHC string in the standard parameter order.</summary>
    Task<string> HashAsync(string password, CancellationToken cancellationToken);

    /// <summary>Verifies against the parameters INSIDE the stored string, so a hash made before the club chose its own parameters still verifies. A malformed value is false, never an exception.</summary>
    Task<bool> VerifyAsync(string storedHash, string password, CancellationToken cancellationToken);

    /// <summary>The work of a verification for an account that does not exist, so an unknown address costs what a wrong password costs. Always false.</summary>
    Task<bool> VerifyAgainstDummyAsync(string password, CancellationToken cancellationToken);
}

/// <summary>
/// Argon2id (<c>server/src/modules/auth/passwords.ts</c>). Memory cost is the point: 19 MiB per hash is what makes a GPU array a poor tool, and it is also why at most
/// <c>MAX_CONCURRENT_HASHES</c> run at once (Node had libuv's pool of four to limit it implicitly; here nothing does, so ten simultaneous sign-ins would otherwise want
/// 190 MiB and ten cores). A caller beyond the limit waits its turn, bounded by the request's own deadline.
/// <para>
/// Konscious is used until the owner's census of stored hashes says otherwise (spike S4): libsodium cannot verify a hash whose parallelism is above one, Konscious can.
/// The class sits behind <see cref="IPasswordHasher"/> so the choice is one registration.
/// </para>
/// </summary>
public sealed class PasswordHasher(int maxConcurrentHashes) : IPasswordHasher, IDisposable
{
    public const int MemoryKiB = 19456, Iterations = 2, Parallelism = 1, SaltBytes = 16, HashBytes = 32;
    private const string DummyPassword = "gwc-dummy-verification-target";

    private readonly SemaphoreSlim _gate = new(maxConcurrentHashes, maxConcurrentHashes);
    private readonly Lazy<Task<string>> _dummy = new(() => Task.Run(() => Format(Compute("argon2id", DummyPassword, RandomNumberGenerator.GetBytes(SaltBytes), MemoryKiB, Iterations, Parallelism, HashBytes), RandomSalt, MemoryKiB, Iterations, Parallelism)));
    private static byte[] RandomSalt => RandomNumberGenerator.GetBytes(SaltBytes);
    private int _inFlight, _peak;

    /// <summary>The most hashes ever running at the same moment: a diagnostic, and what proves the limit holds.</summary>
    public int PeakConcurrency => Volatile.Read(ref _peak);

    public async Task<string> HashAsync(string password, CancellationToken cancellationToken)
    {
        var salt = RandomNumberGenerator.GetBytes(SaltBytes);
        var hash = await RunAsync(() => Compute("argon2id", password, salt, MemoryKiB, Iterations, Parallelism, HashBytes), cancellationToken);
        return Format(hash, salt, MemoryKiB, Iterations, Parallelism);
    }

    public async Task<bool> VerifyAsync(string storedHash, string password, CancellationToken cancellationToken)
    {
        // Konscious refuses an empty password where Node's argon2 hashes one; no route accepts one (the schema has a minimum length), so it is simply not a match.
        if (password.Length == 0 || !TryParse(storedHash, out var p)) return false;
        var actual = await RunAsync(() => Compute(p.Variant, password, p.Salt, p.MemoryKiB, p.Iterations, p.Parallelism, p.Hash.Length), cancellationToken);
        return CryptographicOperations.FixedTimeEquals(actual, p.Hash);
    }

    public async Task<bool> VerifyAgainstDummyAsync(string password, CancellationToken cancellationToken)
    {
        await VerifyAsync(await _dummy.Value, password, cancellationToken);
        return false;
    }

    private async Task<byte[]> RunAsync(Func<byte[]> work, CancellationToken cancellationToken)
    {
        await _gate.WaitAsync(cancellationToken);
        try
        {
            var now = Interlocked.Increment(ref _inFlight);
            int seen; while ((seen = Volatile.Read(ref _peak)) < now && Interlocked.CompareExchange(ref _peak, now, seen) != seen) { }
            try { return await Task.Run(work, CancellationToken.None); }
            finally { Interlocked.Decrement(ref _inFlight); }
        }
        finally { _gate.Release(); }
    }

    private static byte[] Compute(string variant, string password, byte[] salt, int memoryKiB, int iterations, int parallelism, int length)
    {
        var bytes = Encoding.UTF8.GetBytes(password);
        Argon2 argon = variant switch
        {
            "argon2i" => new Argon2i(bytes),
            "argon2d" => new Argon2d(bytes),
            _ => new Argon2id(bytes),
        };
        argon.Salt = salt;
        argon.MemorySize = memoryKiB;
        argon.Iterations = iterations;
        argon.DegreeOfParallelism = parallelism;
        try { return argon.GetBytes(length); }
        finally { argon.Dispose(); }
    }

    /// <summary>Standard PHC order (<c>m,t,p</c>). Node's package writes <c>m,p,t</c> and verifies either, so both are read here.</summary>
    internal static string Format(byte[] hash, byte[] salt, int memoryKiB, int iterations, int parallelism) =>
        $"$argon2id$v=19$m={memoryKiB},t={iterations},p={parallelism}${Convert.ToBase64String(salt).TrimEnd('=')}${Convert.ToBase64String(hash).TrimEnd('=')}";

    internal sealed record Phc(string Variant, int MemoryKiB, int Iterations, int Parallelism, byte[] Salt, byte[] Hash);

    internal static bool TryParse(string? value, out Phc phc)
    {
        phc = null!;
        // "$argon2id$v=19$m=..,t=..,p=..$salt$hash" splits into ["", variant, v, params, salt, hash].
        var parts = value?.Split('$');
        if (parts is not { Length: 6 } || parts[0].Length != 0 || parts[1] is not ("argon2id" or "argon2i" or "argon2d") || parts[2] != "v=19") return false;

        int? m = null, t = null, p = null;
        foreach (var pair in parts[3].Split(','))
        {
            var kv = pair.Split('=');
            if (kv.Length != 2 || !int.TryParse(kv[1], System.Globalization.NumberStyles.None, System.Globalization.CultureInfo.InvariantCulture, out var n) || n <= 0) return false;
            switch (kv[0]) { case "m": m = n; break; case "t": t = n; break; case "p": p = n; break; default: return false; }
        }
        if (m is null || t is null || p is null || m > 1 << 21 || t > 64 || p > 64) return false; // a stored value must not be able to ask for an absurd amount of memory

        try
        {
            phc = new Phc(parts[1], m.Value, t.Value, p.Value, Convert.FromBase64String(Pad(parts[4])), Convert.FromBase64String(Pad(parts[5])));
            return phc.Salt.Length >= 8 && phc.Hash.Length >= 4;
        }
        catch (FormatException) { return false; }
    }

    private static string Pad(string s) => s + new string('=', (4 - s.Length % 4) % 4);

    public void Dispose() => _gate.Dispose();
}

/// <summary>The outcomes a stored credential allows BEFORE the password is considered (FR-014): an unsalted MD5 from the legacy system is treated as already public and never verified.</summary>
public enum CredentialState { Usable, ResetRequired }

public static class Credentials
{
    public static CredentialState StateOf(string? passwordHash, bool passwordResetRequired)
    {
        if (passwordResetRequired || string.IsNullOrEmpty(passwordHash)) return CredentialState.ResetRequired;
        if (passwordHash.Length == 32 && passwordHash.All(Uri.IsHexDigit)) return CredentialState.ResetRequired;
        // Anything that is not an Argon2 PHC string is not something this codebase produced, so it is not something it will trust.
        return passwordHash.StartsWith("$argon2", StringComparison.Ordinal) ? CredentialState.Usable : CredentialState.ResetRequired;
    }
}
