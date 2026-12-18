using System.Diagnostics;
using System.Text.Json;
using Gwc.Server.Platform.Auth;
using Gwc.Server.Tests.Repo;
using Xunit;

namespace Gwc.Server.Tests.Auth;

/// <summary>T081: hashes Node wrote verify here with the parameters inside each string; ours verify in Node; the legacy value resets; the unknown-account path does real work; at most the configured number run at once.</summary>
public sealed class PasswordHasherTests
{
    private static readonly PasswordHasher Hasher = new(4);

    private static IEnumerable<JsonElement> Recorded() =>
        JsonDocument.Parse(File.ReadAllText(Path.Combine(RepoPaths.DotnetServer, "contracts-generated", "vectors", "argon2.json"))).RootElement.GetProperty("vectors").EnumerateArray().Select(static v => v.Clone());

    public static TheoryData<string> Names() { var d = new TheoryData<string>(); foreach (var v in Recorded()) d.Add(v.GetProperty("name").GetString()!); return d; }

    [Theory, MemberData(nameof(Names))]
    public async Task A_hash_Node_recorded_gives_the_recorded_answer(string name)
    {
        var v = Recorded().Single(x => x.GetProperty("name").GetString() == name);
        Assert.Equal(v.GetProperty("valid").GetBoolean(), await Hasher.VerifyAsync(v.GetProperty("hash").GetString()!, v.GetProperty("password").GetString()!, default));
    }

    [Fact]
    public async Task A_new_hash_has_the_club_parameters_in_standard_order_and_verifies_only_its_own_password()
    {
        var hash = await Hasher.HashAsync("pässwörd-日本語", default);
        Assert.StartsWith("$argon2id$v=19$m=19456,t=2,p=1$", hash, StringComparison.Ordinal);
        Assert.True(await Hasher.VerifyAsync(hash, "pässwörd-日本語", default));
        Assert.False(await Hasher.VerifyAsync(hash, "pässwörd-日本語 ", default));
        Assert.NotEqual(hash, await Hasher.HashAsync("pässwörd-日本語", default)); // a fresh salt each time
    }

    [Fact]
    public async Task A_hash_made_here_verifies_in_Node()
    {
        Needs.Require(Need.NodeModules);
        var hash = await Hasher.HashAsync("interop-Ünicode-🔑", default);
        var result = await Shell.RunAsync("node", ["-e", "require('argon2').verify(process.argv[1],process.argv[2]).then(r=>process.stdout.write('R='+r))", hash, "interop-Ünicode-🔑"], Path.Combine(RepoPaths.DotnetServer, "parity"));
        Assert.Contains("R=true", result.Output, StringComparison.Ordinal);
        var wrong = await Shell.RunAsync("node", ["-e", "require('argon2').verify(process.argv[1],process.argv[2]).then(r=>process.stdout.write('R='+r))", hash, "nope"], Path.Combine(RepoPaths.DotnetServer, "parity"));
        Assert.Contains("R=false", wrong.Output, StringComparison.Ordinal);
    }

    [Theory]
    [InlineData("")] [InlineData("not-a-hash")] [InlineData("5f4dcc3b5aa765d61d8327deb882cf99")] [InlineData("$argon2id$v=19$m=19456,t=2$c2FsdHNhbHQ$aGFzaA")]
    [InlineData("$argon2id$v=19$m=99999999,t=2,p=1$c2FsdHNhbHRzYWx0$aGFzaGhhc2g")] [InlineData("$argon2id$v=19$m=19456,t=2,p=1$!!!$aGFzaA")]
    public async Task A_malformed_or_hostile_stored_value_is_a_failed_verification_never_an_exception_or_a_huge_allocation(string stored) =>
        Assert.False(await Hasher.VerifyAsync(stored, "anything", default));

    [Theory]
    [InlineData(null, false, CredentialState.ResetRequired)]
    [InlineData("", false, CredentialState.ResetRequired)]
    [InlineData("5f4dcc3b5aa765d61d8327deb882cf99", false, CredentialState.ResetRequired)]
    [InlineData("$2b$12$abcdefghijklmnopqrstuv", false, CredentialState.ResetRequired)]
    [InlineData("$argon2id$v=19$m=19456,t=2,p=1$c2FsdA$aGFzaA", true, CredentialState.ResetRequired)]
    [InlineData("$argon2id$v=19$m=19456,t=2,p=1$c2FsdA$aGFzaA", false, CredentialState.Usable)]
    public void Credential_state_follows_the_stored_value(string? hash, bool reset, CredentialState expected) => Assert.Equal(expected, Credentials.StateOf(hash, reset));

    [Fact]
    public async Task An_unknown_account_costs_a_real_verification_and_answers_false()
    {
        using var hasher = new PasswordHasher(4);
        await hasher.VerifyAgainstDummyAsync("x", default); // builds the dummy
        var known = await hasher.HashAsync("pw", default);
        var clock = Stopwatch.StartNew(); await hasher.VerifyAsync(known, "wrong", default); var real = clock.Elapsed;
        clock.Restart(); Assert.False(await hasher.VerifyAgainstDummyAsync("x", default)); var dummy = clock.Elapsed;
        // Same order of magnitude: the dummy is not a no-op (a wrong password would otherwise be the only slow path).
        Assert.True(dummy > real / 4, $"dummy {dummy.TotalMilliseconds:F1} ms vs real {real.TotalMilliseconds:F1} ms");
    }

    [Fact]
    public async Task Ten_simultaneous_verifications_never_run_more_than_four_at_once()
    {
        using var hasher = new PasswordHasher(4);
        var hash = await hasher.HashAsync("pw", default);
        await Task.WhenAll(Enumerable.Range(0, 10).Select(_ => Task.Run(() => hasher.VerifyAsync(hash, "pw", default))));
        Assert.InRange(hasher.PeakConcurrency, 2, 4); // at least two proves they did overlap, so "never above four" is a limit and not an accident of serial execution
    }
}
