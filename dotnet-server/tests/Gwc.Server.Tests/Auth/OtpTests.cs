using Gwc.Server.Platform.Auth;
using Gwc.Server.Tests.Fixtures;
using Gwc.Server.Tests.Repo;
using Microsoft.EntityFrameworkCore;
using System.Text.Json;
using Xunit;

namespace Gwc.Server.Tests.Auth;

public sealed class OtpPureTests
{
    [Fact]
    public void Digests_match_the_ones_Node_recorded()
    {
        var doc = JsonDocument.Parse(File.ReadAllText(Path.Combine(RepoPaths.DotnetServer, "contracts-generated", "vectors", "otp.json"))).RootElement;
        foreach (var v in doc.GetProperty("otp").EnumerateArray())
            Assert.Equal(v.GetProperty("sha256Hex").GetString(), Convert.ToHexStringLower(Otp.HashCode(v.GetProperty("code").GetString()!, Guid.Parse(v.GetProperty("challengeId").GetString()!))));
        foreach (var v in doc.GetProperty("refresh").EnumerateArray())
            Assert.Equal(v.GetProperty("sha256Hex").GetString(), Convert.ToHexStringLower(System.Security.Cryptography.SHA256.HashData(System.Text.Encoding.UTF8.GetBytes(v.GetProperty("plaintext").GetString()!))));
    }

    [Theory]
    [InlineData("password_reset", 6)] [InlineData("login", 4)] [InlineData("a-purpose-nobody-has-heard-of", 4)]
    public void Digits_follow_the_purpose(string purpose, int digits) { Assert.Equal(digits, Otp.DigitsForPurpose(purpose)); Assert.Equal(digits, Otp.GenerateCode(digits).Length); }

    [Fact]
    public void Codes_keep_leading_zeros_and_masking_never_shows_more_than_four_digits()
    {
        Assert.All(Enumerable.Range(0, 300), _ => Assert.Matches("^[0-9]{4}$", Otp.GenerateCode()));
        Assert.Equal("•••• 5678", Otp.MaskPhone("+49 151 1234 5678"));
        Assert.Equal("••••", Otp.MaskPhone("12"));
        Assert.Equal("••••", Otp.MaskPhone(null));
    }
}

[Collection(DatabaseCollection.Name)]
public sealed class OtpDatabaseTests(DbFixture fixture)
{
    private static readonly string[] Signin = ["login", "device_approval"];

    private async Task<(Guid MemberId, Gwc.Server.Platform.Auth.IssuedChallenge Challenge)> IssueAsync(string purpose, string device, ManualClock clock)
    {
        await using var db = fixture.NewContext();
        var member = await TestRows.MemberAsync(db);
        await using var tx = await db.Database.BeginTransactionAsync();
        var issued = await Otp.IssueAsync(db, member.Id, "member", device, purpose, Otp.DigitsForPurpose(purpose), clock, default);
        await tx.CommitAsync();
        return (member.Id, issued);
    }

    private async Task<OtpResult> RedeemAsync(Guid id, string code, string device, string[]? purposes, ManualClock clock)
    {
        await using var db = fixture.NewContext();
        await using var tx = await db.Database.BeginTransactionAsync();
        var result = await Otp.VerifyAsync(db, id, code, device, purposes, clock, default);
        await tx.CommitAsync();
        return result;
    }

    [RepoFact(Need.ScratchDatabase)]
    public async Task The_right_code_on_the_right_device_verifies_once_and_a_second_use_is_expired()
    {
        var clock = new ManualClock(TimeProvider.System.GetUtcNow());
        var (member, c) = await IssueAsync("login", "web", clock);
        var ok = await RedeemAsync(c.ChallengeId, c.Code, "web", Signin, clock);
        Assert.Equal(OtpOutcome.Verified, ok.Outcome);
        Assert.Equal(member, ok.AccountId);
        Assert.Equal(OtpOutcome.Expired, (await RedeemAsync(c.ChallengeId, c.Code, "web", Signin, clock)).Outcome);
    }

    [RepoFact(Need.ScratchDatabase)]
    public async Task A_wrong_code_a_wrong_device_and_a_wrong_purpose_all_answer_invalid_and_each_costs_an_attempt()
    {
        var clock = new ManualClock(TimeProvider.System.GetUtcNow());
        var (_, c) = await IssueAsync("login", "device-1", clock);
        var wrongCode = await RedeemAsync(c.ChallengeId, c.Code == "0000" ? "1111" : "0000", "device-1", Signin, clock);
        var wrongDevice = await RedeemAsync(c.ChallengeId, c.Code, "device-2", Signin, clock);
        var wrongPurpose = await RedeemAsync(c.ChallengeId, c.Code, "device-1", ["email_verification"], clock);
        Assert.Equal([(OtpOutcome.Invalid, 1), (OtpOutcome.Invalid, 2), (OtpOutcome.Invalid, 3)], new[] { wrongCode, wrongDevice, wrongPurpose }.Select(r => (r.Outcome, r.Attempts!.Value)));
        Assert.Equal(OtpOutcome.Verified, (await RedeemAsync(c.ChallengeId, c.Code, "device-1", Signin, clock)).Outcome); // counter-assertion: the code was never spoiled
    }

    [RepoFact(Need.ScratchDatabase)]
    public async Task The_fifth_wrong_try_kills_the_challenge_even_for_the_right_code()
    {
        var clock = new ManualClock(TimeProvider.System.GetUtcNow());
        var (_, c) = await IssueAsync("login", "web", clock);
        var bad = c.Code == "0000" ? "1111" : "0000";
        for (var i = 1; i < 5; i++) Assert.Equal(OtpOutcome.Invalid, (await RedeemAsync(c.ChallengeId, bad, "web", Signin, clock)).Outcome);
        Assert.Equal(OtpOutcome.AttemptsExceeded, (await RedeemAsync(c.ChallengeId, bad, "web", Signin, clock)).Outcome);
        Assert.Equal(OtpOutcome.Expired, (await RedeemAsync(c.ChallengeId, c.Code, "web", Signin, clock)).Outcome);
    }

    [RepoFact(Need.ScratchDatabase)]
    public async Task A_code_is_expired_after_five_minutes_and_not_before()
    {
        var clock = new ManualClock(TimeProvider.System.GetUtcNow());
        var (_, c) = await IssueAsync("login", "web", clock);
        clock.Advance(TimeSpan.FromSeconds(299));
        var early = await RedeemAsync(c.ChallengeId, "x-wrong", "web", Signin, clock);
        Assert.Equal(OtpOutcome.Invalid, early.Outcome);
        clock.Advance(TimeSpan.FromSeconds(2));
        Assert.Equal(OtpOutcome.Expired, (await RedeemAsync(c.ChallengeId, c.Code, "web", Signin, clock)).Outcome);
    }

    [RepoFact(Need.ScratchDatabase)]
    public async Task A_reset_challenge_is_invisible_to_an_endpoint_that_does_not_redeem_resets_and_is_left_untouched()
    {
        var clock = new ManualClock(TimeProvider.System.GetUtcNow());
        var (_, c) = await IssueAsync("password_reset", "web", clock);
        Assert.Equal(6, c.Code.Length);
        for (var i = 0; i < 8; i++) Assert.Equal(new OtpResult(OtpOutcome.Invalid), await RedeemAsync(c.ChallengeId, c.Code, "web", Signin, clock));
        // Untouched: eight probes counted nothing and consumed nothing, so its own endpoint still redeems it.
        Assert.Equal(OtpOutcome.Verified, (await RedeemAsync(c.ChallengeId, c.Code, "web", ["password_reset"], clock)).Outcome);
        Assert.Equal(new OtpResult(OtpOutcome.Invalid), await RedeemAsync(Guid.NewGuid(), "000000", "web", Signin, clock));
    }
}
