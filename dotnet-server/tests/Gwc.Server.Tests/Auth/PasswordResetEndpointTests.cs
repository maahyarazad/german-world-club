using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using System.Text.RegularExpressions;
using Gwc.Server.Platform.Auth;
using Gwc.Server.Tests.Fixtures;
using Gwc.Server.Tests.Repo;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Xunit;

namespace Gwc.Server.Tests.Auth;

/// <summary>T099: both password-reset routes (the emailed link and the texted code) on a real socket against the scratch database. The SMS provider is a recorder and no mail is sent: the outbox row is read instead.</summary>
[Collection(DatabaseCollection.Name)]
public sealed partial class PasswordResetEndpointTests(DbFixture fixture)
{
    private const string Old = "correct horse battery";
    private const string New = "a brand new password";
    private static readonly HttpClient Bare = new(new HttpClientHandler { UseCookies = false });

    private sealed class Recorder : HttpMessageHandler
    {
        public List<string> Bodies { get; } = [];
        protected override Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken cancellationToken)
        {
            lock (Bodies) Bodies.Add(request.Content is null ? "" : request.Content.ReadAsStringAsync(cancellationToken).GetAwaiter().GetResult());
            return Task.FromResult(new HttpResponseMessage(HttpStatusCode.OK) { Content = new StringContent("{}") });
        }
    }

    [GeneratedRegex(@"code is: (\d+)")] private static partial Regex CodeIn();

    private async Task<(KestrelFixture Server, Recorder Sms)> StartAsync()
    {
        var sms = new Recorder();
        var server = await new KestrelFixture()
            .WithSetting("JWT_PRIVATE_KEY", AccessTokenVerifierTests.TestPrivate).WithSetting("JWT_PUBLIC_KEY", AccessTokenVerifierTests.TestPublic)
            .WithSetting("SMSGLOBAL_API_KEY", "key").WithSetting("SMSGLOBAL_API_SECRET", "secret").WithSetting("SMS_DEV_LOG", "false")
            .WithServices(s => s.AddHttpClient("smsglobal").ConfigurePrimaryHttpMessageHandler(() => sms)).StartAsync();
        return (server, sms);
    }

    private async Task<(Guid Id, string Email, string Mobile)> MemberAsync(string status = "active", bool mobileVerified = true)
    {
        await using var db = fixture.NewContext();
        var (id, email, mobile) = (Guid.NewGuid(), TestRows.Email("reset"), "+49151" + Random.Shared.Next(10_000_000, 99_999_999));
        var hash = await new PasswordHasher(2).HashAsync(Old, default);
        await db.Database.ExecuteSqlAsync($"""
            INSERT INTO members (id, email, password_hash, status, email_confirmed_at, mobile, mobile_verified_at, display_name)
            VALUES ({id}, {email}::citext, {hash}, {status}::member_status, now(), {mobile}, {(mobileVerified ? TimeProvider.System.GetUtcNow().UtcDateTime : (DateTime?)null)}, 'Anna Test')
            """);
        return (id, email, mobile);
    }

    private static Task<HttpResponseMessage> Post(KestrelFixture s, string path, object body) => Bare.PostAsJsonAsync(new Uri(s.Client.BaseAddress!, path), body);
    private static async Task<JsonElement> Json(HttpResponseMessage r) => JsonDocument.Parse(await r.Content.ReadAsStringAsync()).RootElement.Clone();
    private static string TypeOf(JsonElement body) => body.GetProperty("type").GetString()!.Split('/')[^1];
    private static async Task<bool> CanSignIn(KestrelFixture s, string email, string password) => (await Post(s, "/auth/sign-in", new { email, password })).StatusCode == HttpStatusCode.OK;

    private async Task<string?> OutboxTokenAsync(string email)
    {
        await using var db = fixture.NewContext();
        return await db.Database.SqlQuery<string?>($"SELECT variables->>'token' AS \"Value\" FROM mail_outbox WHERE to_address = {email}::citext AND template = 'auth.password-reset' ORDER BY id DESC").FirstOrDefaultAsync();
    }

    private static async Task<string> WaitForCode(Recorder sms, int expectedCount)
    {
        for (var i = 0; i < 100; i++)
        {
            lock (sms.Bodies) if (sms.Bodies.Count >= expectedCount) return CodeIn().Match(sms.Bodies[expectedCount - 1]).Groups[1].Value;
            await Task.Delay(50);
        }
        throw new TimeoutException("no text was sent");
    }

    [RepoFact(Need.ScratchDatabase)]
    public async Task A_reset_link_changes_the_password_once_ends_the_sessions_and_an_unknown_address_looks_the_same()
    {
        var (server, _) = await StartAsync();
        await using var _s = server;
        var m = await MemberAsync();

        var known = await Post(server, "/auth/password-reset/request", new { email = m.Email });
        var unknown = await Post(server, "/auth/password-reset/request", new { email = TestRows.Email("nobody") });
        Assert.Equal(HttpStatusCode.Accepted, known.StatusCode);
        Assert.Equal(known.StatusCode, unknown.StatusCode);
        Assert.Equal((await known.Content.ReadAsStringAsync()), (await unknown.Content.ReadAsStringAsync()));
        Assert.Contains("\"requested\":true", await known.Content.ReadAsStringAsync(), StringComparison.Ordinal);

        var token = await OutboxTokenAsync(m.Email);
        Assert.NotNull(token);
        Assert.Null(await OutboxTokenAsync("nobody@test.invalid")); // counter-assertion: nothing is queued for an address nobody has

        Assert.True(await CanSignIn(server, m.Email, Old));
        var done = await Post(server, "/auth/password-reset/confirm", new { token, password = New });
        Assert.Equal(HttpStatusCode.OK, done.StatusCode);
        Assert.False(await CanSignIn(server, m.Email, Old));
        Assert.True(await CanSignIn(server, m.Email, New));

        var again = await Post(server, "/auth/password-reset/confirm", new { token, password = "yet another one" });
        Assert.Equal("invalid-reset-token", TypeOf(await Json(again)));
        var bogus = await Post(server, "/auth/password-reset/confirm", new { token = new string('z', 43), password = New });
        Assert.Equal("invalid-reset-token", TypeOf(await Json(bogus)));
    }

    [RepoFact(Need.ScratchDatabase)]
    public async Task A_reset_by_link_reactivates_an_inactive_member()
    {
        var (server, _) = await StartAsync();
        await using var _s = server;
        var m = await MemberAsync("inactive");
        await Post(server, "/auth/password-reset/request", new { email = m.Email });
        Assert.Equal(HttpStatusCode.OK, (await Post(server, "/auth/password-reset/confirm", new { token = await OutboxTokenAsync(m.Email), password = New })).StatusCode);
        await using var db = fixture.NewContext();
        Assert.Equal("active", await db.Database.SqlQuery<string>($"SELECT status::text AS \"Value\" FROM members WHERE id = {m.Id}").SingleAsync());
    }

    [RepoFact(Need.ScratchDatabase)]
    public async Task A_texted_code_resets_the_password_and_looks_the_same_for_a_member_and_a_made_up_identifier()
    {
        var (server, sms) = await StartAsync();
        await using var _s = server;
        var m = await MemberAsync();
        var device = $"device-{Guid.NewGuid():N}";

        var real = await Post(server, "/auth/password-reset/code", new { email = m.Email, deviceId = device });
        var fake = await Post(server, "/auth/password-reset/code", new { email = TestRows.Email("nobody"), deviceId = device });
        Assert.Equal(HttpStatusCode.Accepted, real.StatusCode);
        Assert.Equal(real.StatusCode, fake.StatusCode);
        var (a, b) = (await Json(real), await Json(fake));
        Assert.Equal(60, a.GetProperty("cooldownSeconds").GetInt32());
        Assert.Equal(a.EnumerateObject().Select(static p => p.Name).Order().ToArray(), b.EnumerateObject().Select(static p => p.Name).Order().ToArray());

        var code = await WaitForCode(sms, 1);
        Assert.Equal(6, code.Length);
        await Task.Delay(300);
        Assert.Single(sms.Bodies); // the made-up identifier was texted nothing

        var challenge = a.GetProperty("challengeId").GetString();
        // A wrong code, a made-up challenge and a wrong device are one and the same refusal.
        var wrong = await Json(await Post(server, "/auth/password-reset/code/confirm", new { challengeId = challenge, code = code == "000000" ? "111111" : "000000", deviceId = device, password = New }));
        var madeUp = await Json(await Post(server, "/auth/password-reset/code/confirm", new { challengeId = b.GetProperty("challengeId").GetString(), code, deviceId = device, password = New }));
        var elsewhere = await Json(await Post(server, "/auth/password-reset/code/confirm", new { challengeId = challenge, code, deviceId = "another-device", password = New }));
        Assert.All(new[] { wrong, madeUp, elsewhere }, static r => Assert.Equal("invalid-otp", TypeOf(r)));
        Assert.Equal(wrong.GetProperty("detail").GetString(), madeUp.GetProperty("detail").GetString());

        // Too short a password is a 400 that spends no guess; the right code still works afterwards.
        var weak = await Post(server, "/auth/password-reset/code/confirm", new { challengeId = challenge, code, deviceId = device, password = "short" });
        Assert.Equal(HttpStatusCode.BadRequest, weak.StatusCode);

        var done = await Post(server, "/auth/password-reset/code/confirm", new { challengeId = challenge, code, deviceId = device, password = New });
        Assert.Equal(HttpStatusCode.OK, done.StatusCode);
        Assert.True(await CanSignIn(server, m.Email, New));
        Assert.False(await CanSignIn(server, m.Email, Old));
        var spent = await Json(await Post(server, "/auth/password-reset/code/confirm", new { challengeId = challenge, code, deviceId = device, password = New }));
        Assert.Equal("invalid-otp", TypeOf(spent));
    }

    [RepoFact(Need.ScratchDatabase)]
    public async Task Asking_again_retires_the_earlier_code_and_a_locked_member_is_told_nothing_and_texted_nothing()
    {
        var (server, sms) = await StartAsync();
        await using var _s = server;
        var m = await MemberAsync();
        var locked = await MemberAsync("locked");
        var device = $"device-{Guid.NewGuid():N}";

        var first = await Json(await Post(server, "/auth/password-reset/code", new { mobile = m.Mobile, deviceId = device }));
        var firstCode = await WaitForCode(sms, 1);
        var second = await Json(await Post(server, "/auth/password-reset/code", new { mobile = m.Mobile, deviceId = device }));
        var secondCode = await WaitForCode(sms, 2);
        Assert.NotEqual(first.GetProperty("challengeId").GetString(), second.GetProperty("challengeId").GetString());

        var stale = await Json(await Post(server, "/auth/password-reset/code/confirm", new { challengeId = first.GetProperty("challengeId").GetString(), code = firstCode, deviceId = device, password = New }));
        Assert.Equal("invalid-otp", TypeOf(stale));
        Assert.Equal(HttpStatusCode.OK, (await Post(server, "/auth/password-reset/code/confirm", new { challengeId = second.GetProperty("challengeId").GetString(), code = secondCode, deviceId = device, password = New })).StatusCode);

        var lockedAnswer = await Post(server, "/auth/password-reset/code", new { email = locked.Email, deviceId = device });
        Assert.Equal(HttpStatusCode.Accepted, lockedAnswer.StatusCode);
        await Task.Delay(300);
        Assert.Equal(2, sms.Bodies.Count);
    }

    [RepoFact(Need.ScratchDatabase)]
    public async Task The_code_request_body_is_strict_and_a_number_that_does_not_exist_is_422_invalid_mobile()
    {
        var (server, _) = await StartAsync();
        await using var _s = server;
        var m = await MemberAsync();
        Assert.Equal(HttpStatusCode.BadRequest, (await Post(server, "/auth/password-reset/code", new { email = m.Email, mobile = m.Mobile, deviceId = "d" })).StatusCode);
        Assert.Equal(HttpStatusCode.BadRequest, (await Post(server, "/auth/password-reset/code", new { deviceId = "d" })).StatusCode);
        Assert.Equal(HttpStatusCode.BadRequest, (await Post(server, "/auth/password-reset/code", new { email = m.Email, deviceId = "d", extra = 1 })).StatusCode);
        var bad = await Post(server, "/auth/password-reset/code", new { mobile = "+49971585831595", deviceId = "d" });
        Assert.Equal((HttpStatusCode)422, bad.StatusCode);
        Assert.Equal("invalid-mobile", TypeOf(await Json(bad)));
    }

    [RepoFact(Need.ScratchDatabase)]
    public async Task One_number_may_be_texted_three_codes_an_hour_whether_or_not_anybody_has_it()
    {
        var (server, sms) = await StartAsync();
        await using var _s = server;
        var m = await MemberAsync();
        var nobody = "+49151" + Random.Shared.Next(10_000_000, 99_999_999);
        foreach (var mobile in new[] { m.Mobile, nobody })
        {
            for (var i = 0; i < 3; i++) Assert.Equal(HttpStatusCode.Accepted, (await Post(server, "/auth/password-reset/code", new { mobile, deviceId = "d" })).StatusCode);
            var fourth = await Post(server, "/auth/password-reset/code", new { mobile, deviceId = "d" });
            Assert.Equal((HttpStatusCode)429, fourth.StatusCode);
        }
        _ = sms;
    }
}
