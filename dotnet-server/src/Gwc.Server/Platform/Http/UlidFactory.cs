using System.Security.Cryptography;

namespace Gwc.Server.Platform.Http;

/// <summary>
/// A monotonic ULID generator (the port of <c>monotonicFactory()</c> from the <c>ulid</c> package Node uses): 26 Crockford base-32
/// characters, a 48-bit millisecond timestamp then 80 random bits. Monotonic: two ids minted in the same millisecond still sort in the
/// order they were issued, because the random part is INCREMENTED instead of redrawn, and a clock that steps backwards cannot make an id
/// sort before one already issued. That is what makes a log scan over a time window cheap, and why a client can never choose one.
/// </summary>
public sealed class UlidFactory(TimeProvider time)
{
    private const string Alphabet = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
    private static readonly UInt128 RandomMask = (UInt128.One << 80) - 1;

    private readonly Lock _gate = new();
    private long _lastMs = -1;
    private UInt128 _random;

    public string Next()
    {
        lock (_gate)
        {
            var now = time.GetUtcNow().ToUnixTimeMilliseconds();
            if (now > _lastMs)
            {
                _lastMs = now;
                _random = Draw();
            }
            else
            {
                // Same millisecond, or the clock went back: keep the last timestamp and step the random part, so the order holds.
                _random += 1;
                if (_random > RandomMask)
                {
                    // 2^80 ids in one millisecond is not a thing that happens; if it did, borrow the next millisecond.
                    _lastMs++;
                    _random = Draw();
                }
            }
            return Encode(_lastMs, _random);
        }
    }

    private static UInt128 Draw()
    {
        Span<byte> bytes = stackalloc byte[10];
        RandomNumberGenerator.Fill(bytes);
        UInt128 value = 0;
        foreach (var b in bytes) value = (value << 8) | b;
        return value;
    }

    private static string Encode(long milliseconds, UInt128 random)
    {
        var value = ((UInt128)(ulong)milliseconds << 80) | random;
        Span<char> text = stackalloc char[26];
        for (var i = 25; i >= 0; i--)
        {
            text[i] = Alphabet[(int)(value & 31)];
            value >>= 5;
        }
        return new string(text);
    }
}
