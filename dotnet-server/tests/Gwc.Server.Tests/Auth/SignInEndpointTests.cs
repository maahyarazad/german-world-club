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

/// <summary>T097: sign-in, verify-otp and resend on a real socket against the scratch database, with the SMS provider replaced by a recorder (nothing here can text a number).</summary>
[Collection(DatabaseCollection.Name)]
public sealed partial class SignInEndpointTests(DbFixture fixture)
{
    private const string Password = "correct horse battery";

    private sealed class Recorder : HttpMessageHandler
    {
        public List<string> Bodies { get; } = [];
        protected override async Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken cancellationToken)
        {
            lock (Bodies) Bodies.Add(request.Content is null ? "" : request.Content.ReadAsStringAsync(cancellationToken).GetAwaiter().GetResult());
            return await Task.FromResult(new HttpResponseMessage(HttpStatusCode.OK) { Content = new StringContent("{}") });
        }
    }

    [GeneratedRegex(@"code is: (\d+)")]
    private static partial Regex CodeIn();

    private async Task<(KestrelFixture Server, Recorder Sms)> StartAsync()
    {
        var sms = new Recorder();
        var server = await new KestrelFixture()
            .WithSetting("JWT_PRIVATE_KEY", AccessTokenVerifierTests.TestPrivate).WithSetting("JWT_PUBLIC_KEY", AccessTokenVerifierTests.TestPublic)
            .WithSetting("SMSGLOBAL_API_KEY", "key").WithSetting("SMSGLOBAL_API_SECRET", "secret").WithSetting("SMS_DEV_LOG", "false")
            .WithServices(s => s.AddHttpClient("smsglobal").ConfigurePrimaryHttpMessageHandler(() => sms))
            .StartAsync();
        return (server, sms);
    }

    private async Task<(Guid Id, string Email, string Mobile)> MemberAsync(string status = "active", bool mobileVerified = true)
    {
        await using var db = fixture.NewContext();
        var id = Guid.NewGuid();
        var email = TestRows.Email("signin");
        var mobile = "+49151" + Random.Shared.Next(10_000_000, 99_999_999);
        var hash = await new PasswordHasher(2).HashAsync(Password, default);
        await db.Database.ExecuteSqlAsync($"""
            INSERT INTO members (id, email, password_hash, status, email_confirmed_at, mobile, mobile_verified_at, display_name)
            VALUES ({id}, {email}::citext, {hash}, {status}::member_status, now(), {mobile}, {(mobileVerified ? TimeProvider.System.GetUtcNow().UtcDateTime : (DateTime?)null)}, 'Anna Test')
            """);
        return (id, email, mobile);
    }

    // A browser would send the session cookie it was just given, and CSRF would (rightly) refuse the next unsafe request; these tests are many callers, so none keeps cookies.
    private static readonly HttpClient Bare = new(new HttpClientHandler { UseCookies = false });
    private static Task<HttpResponseMessage> Post(KestrelFixture s, string path, object body) => Bare.PostAsJsonAsync(new Uri(s.Client.BaseAddress!, path), body);
    private static async Task<JsonElement> Json(HttpResponseMessage r) => JsonDocument.Parse(await r.Content.ReadAsStringAsync()).RootElement.Clone();
    private static string TypeOf(JsonElement body) => body.GetProperty("type").GetString()!.Split('/')[^1];

    [RepoFact(Need.ScratchDatabase)]
    public async Task A_browser_sign_in_sets_cookies_and_returns_no_tokens_and_keep_signed_in_false_makes_them_session_cookies()
    {
        var (server, _) = await StartAsync();
        await using var _s = server;
        var m = await MemberAsync();

        var kept = await Post(server, "/auth/sign-in", new { email = m.Email, password = Password });
        Assert.Equal(HttpStatusCode.OK, kept.StatusCode);
        var body = await Json(kept);
        Assert.Equal("authenticated", body.GetProperty("outcome").GetString());
        Assert.False(body.TryGetProperty("accessToken", out _)); // a browser gets cookies, never tokens in the body
        Assert.Equal("Anna Test", body.GetProperty("principal").GetProperty("displayName").GetString());
        Assert.Equal("private, no-store", string.Join(",", kept.Headers.NonValidated["Cache-Control"]));
        var cookies = kept.Headers.GetValues("Set-Cookie").ToList();
        Assert.Contains(cookies, c => c.StartsWith("gwc_at=", StringComparison.Ordinal) && c.Contains("Max-Age", StringComparison.Ordinal));
        Assert.Contains(cookies, c => c.StartsWith("gwc_rt=", StringComparison.Ordinal));
        Assert.Contains(cookies, c => c.StartsWith("gwc_bid=", StringComparison.Ordinal));

        var session = await Post(server, "/auth/sign-in", new { email = m.Email, password = Password, keepSignedIn = false });
        var sessionCookies = session.Headers.GetValues("Set-Cookie").Where(c => c.StartsWith("gwc_at=", StringComparison.Ordinal) || c.StartsWith("gwc_rt=", StringComparison.Ordinal)).ToList();
        Assert.Equal(2, sessionCookies.Count);
        Assert.All(sessionCookies, c => Assert.DoesNotContain("Max-Age", c, StringComparison.Ordinal)); // until the browser closes
    }

    [RepoFact(Need.ScratchDatabase)]
    public async Task An_unknown_address_and_a_wrong_password_are_the_same_answer_and_a_locked_account_gets_its_own()
    {
        var (server, _) = await StartAsync();
        await using var _s = server;
        var m = await MemberAsync();
        var locked = await MemberAsync("locked");

        var wrong = await Post(server, "/auth/sign-in", new { email = m.Email, password = "not the password" });
        var unknown = await Post(server, "/auth/sign-in", new { email = TestRows.Email("nobody"), password = "not the password" });
        Assert.Equal(wrong.StatusCode, unknown.StatusCode);
        var (a, b) = (await Json(wrong), await Json(unknown));
        Assert.Equal("invalid-credentials", TypeOf(a));
        Assert.Equal(a.GetProperty("detail").GetString(), b.GetProperty("detail").GetString());

        var l = await Post(server, "/auth/sign-in", new { email = locked.Email, password = Password });
        Assert.Equal("account-locked", TypeOf(await Json(l)));
        Assert.Empty(l.Headers.TryGetValues("Set-Cookie", out var c) ? c : []); // counter-assertion: a refusal issues nothing

        var bad = await Post(server, "/auth/sign-in", new { email = "not-an-email", password = Password });
        Assert.Equal(HttpStatusCode.BadRequest, bad.StatusCode);
    }

    [RepoFact(Need.ScratchDatabase)]
    public async Task A_new_phone_is_sent_a_code_redeems_it_for_tokens_and_is_known_afterwards()
    {
        var (server, sms) = await StartAsync();
        await using var _s = server;
        var m = await MemberAsync();
        var device = $"device-{Guid.NewGuid():N}";

        var first = await Json(await Post(server, "/auth/sign-in", new { email = m.Email, password = Password, deviceId = device, deviceLabel = "Anna's phone" }));
        Assert.Equal("otp_required", first.GetProperty("outcome").GetString());
        Assert.False(first.TryGetProperty("accessToken", out _));
        Assert.Equal(300, first.GetProperty("expiresIn").GetInt32());
        Assert.DoesNotContain(m.Mobile, first.GetProperty("sentTo").GetString(), StringComparison.Ordinal); // masked: never the full number before authentication
        var code = CodeIn().Match(Assert.Single(sms.Bodies)).Groups[1].Value;

        var wrong = await Post(server, "/auth/verify-otp", new { challengeId = first.GetProperty("challengeId").GetString(), code = code == "0000" ? "1111" : "0000", deviceId = device });
        Assert.Equal("invalid-otp", TypeOf(await Json(wrong)));

        var verified = await Json(await Post(server, "/auth/verify-otp", new { challengeId = first.GetProperty("challengeId").GetString(), code, deviceId = device }));
        Assert.False(string.IsNullOrEmpty(verified.GetProperty("accessToken").GetString()));
        Assert.False(string.IsNullOrEmpty(verified.GetProperty("refreshToken").GetString()));
        Assert.Equal(m.Id, verified.GetProperty("principal").GetProperty("id").GetGuid());

        // The same code is spent, and the phone is now known: the password alone signs it in, with no second text.
        var replay = await Post(server, "/auth/verify-otp", new { challengeId = first.GetProperty("challengeId").GetString(), code, deviceId = device });
        Assert.Equal("otp-expired", TypeOf(await Json(replay))); // a spent challenge is "expired", as in Node
        var again = await Json(await Post(server, "/auth/sign-in", new { email = m.Email, password = Password, deviceId = device }));
        Assert.Equal("authenticated", again.GetProperty("outcome").GetString());
        Assert.NotNull(again.GetProperty("accessToken").GetString());
        Assert.Single(sms.Bodies);
    }

    [RepoFact(Need.ScratchDatabase)]
    public async Task A_resend_inside_the_cooldown_is_a_429_with_retry_after_and_an_unknown_challenge_looks_like_a_success()
    {
        var (server, sms) = await StartAsync();
        await using var _s = server;
        var m = await MemberAsync();
        var device = $"device-{Guid.NewGuid():N}";
        var first = await Json(await Post(server, "/auth/sign-in", new { email = m.Email, password = Password, deviceId = device }));

        var tooSoon = await Post(server, "/auth/otp/resend", new { challengeId = first.GetProperty("challengeId").GetString() });
        Assert.Equal((HttpStatusCode)429, tooSoon.StatusCode);
        Assert.NotNull(tooSoon.Headers.RetryAfter);
        Assert.Single(sms.Bodies); // counter-assertion: nothing was sent

        var unknown = await Post(server, "/auth/otp/resend", new { challengeId = Guid.NewGuid() });
        Assert.Equal(HttpStatusCode.Accepted, unknown.StatusCode);
        var body = await Json(unknown);
        Assert.True(body.GetProperty("resent").GetBoolean());
        Assert.Equal(60, body.GetProperty("cooldownSeconds").GetInt32());
        Assert.Single(sms.Bodies);
    }

    [RepoFact(Need.ScratchDatabase)]
    public async Task Five_wrong_codes_spend_a_challenge_so_even_the_right_code_is_refused()
    {
        var (server, sms) = await StartAsync();
        await using var _s = server;
        var m = await MemberAsync();
        var device = $"device-{Guid.NewGuid():N}";
        var first = await Json(await Post(server, "/auth/sign-in", new { email = m.Email, password = Password, deviceId = device }));
        var id = first.GetProperty("challengeId").GetString();
        var code = CodeIn().Match(Assert.Single(sms.Bodies)).Groups[1].Value;
        var wrong = code == "0000" ? "1111" : "0000";

        for (var i = 0; i < 4; i++) Assert.Equal("invalid-otp", TypeOf(await Json(await Post(server, "/auth/verify-otp", new { challengeId = id, code = wrong, deviceId = device }))));
        // The fifth miss spends the challenge and says so; the right code afterwards finds it spent.
        Assert.Equal("otp-attempts-exceeded", TypeOf(await Json(await Post(server, "/auth/verify-otp", new { challengeId = id, code = wrong, deviceId = device }))));
        var after = await Post(server, "/auth/verify-otp", new { challengeId = id, code, deviceId = device });
        Assert.Equal("otp-expired", TypeOf(await Json(after)));
    }
}
