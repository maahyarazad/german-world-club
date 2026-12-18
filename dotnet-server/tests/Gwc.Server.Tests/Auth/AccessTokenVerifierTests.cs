using System.Text.Json;
using Gwc.Server.Platform.Auth;
using Gwc.Server.Platform.Http;
using Gwc.Server.Tests.Fixtures;
using Gwc.Server.Tests.Repo;
using Xunit;

namespace Gwc.Server.Tests.Auth;

/// <summary>T080 (spike S5): every token Node would mint is accepted, and every attack in the interop contract is refused. The vectors are recorded from Node's own signing path.</summary>
public sealed class AccessTokenVerifierTests
{
    // The public TEST pair of server/tests/setup.ts: generated for tests only, public in the repository, never read by a deployed environment.
    internal const string TestPrivate = "-----BEGIN PRIVATE KEY-----\nMC4CAQAwBQYDK2VwBCIEINTuctv5E1hK1bbY8fdp+K06/nwoy/HU++CXqI9EdVhC\n-----END PRIVATE KEY-----";
    internal const string TestPublic = "-----BEGIN PUBLIC KEY-----\nMCowBQYDK2VwAyEAGb9ECWmEzf6FQbrBZ9w7lshQhqowtrbLDFw4rXAxZuE=\n-----END PUBLIC KEY-----";

    private static JsonElement Vectors()
    {
        var text = File.ReadAllText(Path.Combine(RepoPaths.DotnetServer, "contracts-generated", "vectors", "jwt.json"));
        return JsonDocument.Parse(text).RootElement.Clone();
    }

    public static TheoryData<string> Names()
    {
        var data = new TheoryData<string>();
        foreach (var v in Vectors().GetProperty("vectors").EnumerateArray()) data.Add(v.GetProperty("name").GetString()!);
        return data;
    }

    [Theory, MemberData(nameof(Names))]
    public void Each_recorded_vector_gets_the_recorded_verdict(string name)
    {
        var v = Vectors().GetProperty("vectors").EnumerateArray().Single(x => x.GetProperty("name").GetString() == name);
        var clock = new ManualClock(DateTimeOffset.FromUnixTimeSeconds(v.GetProperty("now").GetInt64()));
        var verifier = new AccessTokenVerifier(new AccessTokenKeys(null, TestPublic), clock);

        var expected = v.GetProperty("expect").GetString() switch { "ok" => TokenVerdict.Ok, "wrong-audience" => TokenVerdict.WrongAudience, _ => TokenVerdict.Unauthenticated };
        var audience = v.GetProperty("expectedAudience").GetString();

        var (verdict, claims) = verifier.Verify(v.GetProperty("token").GetString(), audience);
        Assert.Equal(expected, verdict);
        Assert.Equal(expected == TokenVerdict.Unauthenticated, claims is null);
    }

    [Fact]
    public void The_suite_holds_both_accepting_and_refusing_vectors_so_it_cannot_pass_against_a_verifier_that_says_yes_to_all()
    {
        var verdicts = Vectors().GetProperty("vectors").EnumerateArray().Select(v => v.GetProperty("expect").GetString()).ToHashSet();
        Assert.Contains("ok", verdicts);
        Assert.Contains("unauthenticated", verdicts);
        Assert.Contains("wrong-audience", verdicts);
        Assert.True(Vectors().GetProperty("vectors").GetArrayLength() >= 15);
    }

    [Fact]
    public void A_missing_public_key_verifies_nothing()
    {
        var token = Vectors().GetProperty("vectors")[0].GetProperty("token").GetString();
        var (verdict, _) = new AccessTokenVerifier(new AccessTokenKeys(null, null), new ManualClock(DateTimeOffset.FromUnixTimeSeconds(1_800_000_010))).Verify(token, "member");
        Assert.Equal(TokenVerdict.Unauthenticated, verdict);
    }

    [Fact]
    public void A_token_minted_here_verifies_here_with_exactly_the_seven_claims_and_a_day_of_life()
    {
        var clock = new ManualClock(DateTimeOffset.FromUnixTimeSeconds(1_800_000_000));
        var keys = new AccessTokenKeys(TestPrivate, TestPublic);
        var (token, claims, expiresIn) = new AccessTokenMinter(keys, clock, new UlidFactory(clock)).Mint(Guid.NewGuid(), Guid.NewGuid(), "member");

        Assert.Equal(86_400, expiresIn);
        Assert.Equal(claims.IssuedAt + 86_400, claims.ExpiresAt);
        var payload = JsonDocument.Parse(Convert.FromBase64String(PadBase64(token.Split('.')[1]))).RootElement;
        Assert.Equal(["sub", "sid", "aud", "typ", "jti", "iat", "exp"], payload.EnumerateObject().Select(p => p.Name));

        var (verdict, verified) = new AccessTokenVerifier(keys, clock).Verify(token, "member");
        Assert.Equal(TokenVerdict.Ok, verdict);
        Assert.Equal(claims.SessionId, verified!.SessionId);
        Assert.Equal(TokenVerdict.WrongAudience, new AccessTokenVerifier(keys, clock).Verify(token, "admin").Verdict);
    }

    [Fact]
    public async Task A_token_minted_here_verifies_in_Node_with_the_shared_public_key()
    {
        Needs.Require(Need.NodeModules);
        var clock = new ManualClock(TimeProvider.System.GetUtcNow());
        var (token, _, _) = new AccessTokenMinter(new AccessTokenKeys(TestPrivate, TestPublic), clock, new UlidFactory(clock)).Mint(Guid.NewGuid(), Guid.NewGuid(), "member");

        // node:crypto, as Node's own verification of an EdDSA JWS reduces to: the signature over "header.payload" with the SPKI public key.
        const string script = "const c=require('node:crypto');const [h,p,s]=process.argv[1].split('.');"
            + "const ok=c.verify(null,Buffer.from(h+'.'+p),c.createPublicKey(process.argv[2].replace(/\\\\n/g,'\\n')),Buffer.from(s,'base64url'));process.stdout.write(String(ok))";
        var result = await Shell.RunAsync("node", ["-e", script, token, TestPublic], RepoPaths.DotnetServer);
        Assert.Equal("true", result.Output.Trim().Split('\n')[^1].Trim());

        var tampered = await Shell.RunAsync("node", ["-e", script, token[..^3] + "AAA", TestPublic], RepoPaths.DotnetServer);
        Assert.NotEqual("true", tampered.Output.Trim().Split('\n')[^1].Trim());
    }

    private static string PadBase64(string url) => url.Replace('-', '+').Replace('_', '/') + new string('=', (4 - url.Length % 4) % 4);
}
