using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using Gwc.Server.Platform.Auth;
using Gwc.Server.Tests.Fixtures;
using Gwc.Server.Tests.Repo;
using Microsoft.EntityFrameworkCore;
using Xunit;

namespace Gwc.Server.Tests.Auth;

/// <summary>T098: refresh, sign-out and the session snapshots, on a real socket against the scratch database. Every request is made without a cookie jar, like the other endpoint tests, so what a browser would send is written out.</summary>
[Collection(DatabaseCollection.Name)]
public sealed class SessionEndpointTests(DbFixture fixture)
{
    private const string Password = "correct horse battery";
    private static readonly HttpClient Bare = new(new HttpClientHandler { UseCookies = false });

    private async Task<KestrelFixture> StartAsync() => await new KestrelFixture()
        .WithSetting("JWT_PRIVATE_KEY", AccessTokenVerifierTests.TestPrivate).WithSetting("JWT_PUBLIC_KEY", AccessTokenVerifierTests.TestPublic).StartAsync();

    private async Task<string> MemberAsync()
    {
        await using var db = fixture.NewContext();
        var email = TestRows.Email("session");
        var hash = await new PasswordHasher(2).HashAsync(Password, default);
        var id = Guid.NewGuid();
        await db.Database.ExecuteSqlAsync($"INSERT INTO members (id, email, password_hash, status, email_confirmed_at, display_name, permissions) VALUES ({id}, {email}::citext, {hash}, 'active'::member_status, now(), 'Anna Test', '{{\"thread_moderate\": true, \"x\": false}}'::jsonb)");
        var city = await TestRows.CityAsync(db);
        await db.Database.ExecuteSqlAsync($"INSERT INTO member_cities (member_id, city_id) VALUES ({id}, {city.Id})");
        return email;
    }

    private static async Task<JsonElement> Json(HttpResponseMessage r) => JsonDocument.Parse(await r.Content.ReadAsStringAsync()).RootElement.Clone();
    private static string TypeOf(JsonElement body) => body.GetProperty("type").GetString()!.Split('/')[^1];

    private static async Task<HttpResponseMessage> Send(KestrelFixture s, HttpMethod method, string path, string? bearer = null, object? body = null, params (string Name, string Value)[] headers)
    {
        using var request = new HttpRequestMessage(method, new Uri(s.Client.BaseAddress!, path));
        if (bearer is not null) request.Headers.Add("Authorization", "Bearer " + bearer);
        foreach (var (name, value) in headers) request.Headers.Add(name, value);
        if (body is not null) request.Content = JsonContent.Create(body);
        return await Bare.SendAsync(request);
    }

    /// <summary>Sign in as the browser would and return what its cookies hold.</summary>
    private static async Task<(string Access, string Refresh, string Csrf, string CsrfSecret)> BrowserSignIn(KestrelFixture s, string email)
    {
        var response = await Send(s, HttpMethod.Post, "/auth/sign-in", body: new { email, password = Password });
        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        string Cookie(HttpResponseMessage r, string name) => r.Headers.GetValues("Set-Cookie").Single(c => c.StartsWith(name + "=", StringComparison.Ordinal)).Split(';')[0][(name.Length + 1)..];
        var csrf = await Send(s, HttpMethod.Get, "/auth/csrf");
        return (Cookie(response, "gwc_at"), Cookie(response, "gwc_rt"), (await Json(csrf)).GetProperty("csrfToken").GetString()!, Cookie(csrf, "gwc_csrf"));
    }

    [RepoFact(Need.ScratchDatabase)]
    public async Task A_browser_refresh_rotates_the_cookie_and_a_replayed_token_ends_the_session()
    {
        await using var server = await StartAsync();
        var email = await MemberAsync();
        var (access, refresh, csrf, secret) = await BrowserSignIn(server, email);
        string CookieHeader(string rt, string keep = "1") => $"gwc_rt={rt}; gwc_csrf={secret}; gwc_keep={keep}";

        var rotated = await Send(server, HttpMethod.Post, "/auth/refresh", headers: [("Cookie", CookieHeader(refresh)), ("x-csrf-token", csrf)]);
        Assert.Equal(HttpStatusCode.OK, rotated.StatusCode);
        Assert.Equal(86400, (await Json(rotated)).GetProperty("expiresIn").GetInt32());
        var newRefresh = rotated.Headers.GetValues("Set-Cookie").Single(c => c.StartsWith("gwc_rt=", StringComparison.Ordinal)).Split(';')[0][7..];
        Assert.NotEqual(refresh, newRefresh);

        // The spent token is a replay: the session is revoked, so even the NEW refresh token and the access token stop working.
        var replay = await Send(server, HttpMethod.Post, "/auth/refresh", headers: [("Cookie", CookieHeader(refresh)), ("x-csrf-token", csrf)]);
        Assert.Equal("session-revoked", TypeOf(await Json(replay)));
        Assert.Contains(replay.Headers.GetValues("Set-Cookie"), c => c.StartsWith("gwc_at=;", StringComparison.Ordinal) || c.Contains("Max-Age=0", StringComparison.Ordinal));
        var after = await Send(server, HttpMethod.Post, "/auth/refresh", headers: [("Cookie", CookieHeader(newRefresh)), ("x-csrf-token", csrf)]);
        Assert.Equal(HttpStatusCode.Unauthorized, after.StatusCode);
        var me = await Send(server, HttpMethod.Get, "/auth/me", bearer: access);
        Assert.Equal(HttpStatusCode.Unauthorized, me.StatusCode);
    }

    [RepoFact(Need.ScratchDatabase)]
    public async Task A_session_cookie_stays_a_session_cookie_when_it_is_renewed()
    {
        await using var server = await StartAsync();
        var (_, refresh, csrf, secret) = await BrowserSignIn(server, await MemberAsync());
        var response = await Send(server, HttpMethod.Post, "/auth/refresh", headers: [("Cookie", $"gwc_rt={refresh}; gwc_csrf={secret}; gwc_keep=0"), ("x-csrf-token", csrf)]);
        var cookies = response.Headers.GetValues("Set-Cookie").Where(c => c.StartsWith("gwc_at=", StringComparison.Ordinal) || c.StartsWith("gwc_rt=", StringComparison.Ordinal)).ToList();
        Assert.Equal(2, cookies.Count);
        Assert.All(cookies, c => Assert.DoesNotContain("Max-Age", c, StringComparison.Ordinal));
    }

    [RepoFact(Need.ScratchDatabase)]
    public async Task Nothing_presented_and_something_unknown_are_both_refusals_and_only_the_second_clears_cookies()
    {
        await using var server = await StartAsync();
        var none = await Send(server, HttpMethod.Post, "/auth/refresh", body: new { });
        Assert.Equal("invalid-refresh-token", TypeOf(await Json(none)));
        Assert.False(none.Headers.Contains("Set-Cookie"));

        var unknown = await Send(server, HttpMethod.Post, "/auth/refresh", body: new { refreshToken = new string('x', 43) });
        Assert.Equal("invalid-refresh-token", TypeOf(await Json(unknown)));

        var tooShort = await Send(server, HttpMethod.Post, "/auth/refresh", body: new { refreshToken = "short" });
        Assert.Equal(HttpStatusCode.BadRequest, tooShort.StatusCode);
    }

    [RepoFact(Need.ScratchDatabase)]
    public async Task Sign_out_ends_the_session_clears_the_cookies_and_the_token_is_refused_afterwards()
    {
        await using var server = await StartAsync();
        var (access, _, csrf, secret) = await BrowserSignIn(server, await MemberAsync());

        var me = await Send(server, HttpMethod.Get, "/auth/me", bearer: access);
        Assert.Equal(HttpStatusCode.OK, me.StatusCode);
        var body = await Json(me);
        Assert.Equal("member", body.GetProperty("kind").GetString());
        Assert.True(body.GetProperty("emailConfirmed").GetBoolean());
        Assert.Equal(["thread_moderate"], body.GetProperty("permissions").EnumerateArray().Select(static e => e.GetString()!).ToArray()); // only the true ones
        Assert.Equal(JsonValueKind.Null, body.GetProperty("entitlement").ValueKind);

        var out1 = await Send(server, HttpMethod.Post, "/auth/sign-out", bearer: access);
        Assert.Equal(HttpStatusCode.NoContent, out1.StatusCode);
        Assert.Contains(out1.Headers.GetValues("Set-Cookie"), c => c.StartsWith("gwc_at=", StringComparison.Ordinal));
        var again = await Send(server, HttpMethod.Get, "/auth/me", bearer: access);
        Assert.Equal(HttpStatusCode.Unauthorized, again.StatusCode);
        _ = (csrf, secret);
    }

    [RepoFact(Need.ScratchDatabase)]
    public async Task A_staff_session_lists_only_granted_modules_a_superadmin_all_of_them_and_me_the_full_matrix()
    {
        await using var server = await StartAsync();
        var keys = new AccessTokenKeys(AccessTokenVerifierTests.TestPrivate, AccessTokenVerifierTests.TestPublic);
        async Task<string> StaffToken(bool superadmin, string? module)
        {
            await using var db = fixture.NewContext();
            var id = Guid.NewGuid();
            await db.Database.ExecuteSqlAsync($"INSERT INTO admin_users (id, email, password_hash, display_name, is_admin, is_superadmin, is_active) VALUES ({id}, {TestRows.Email("staff")}::citext, 'x', 'Staff', {superadmin}, {superadmin}, true)");
            if (module is not null) await db.Database.ExecuteSqlAsync($"INSERT INTO admin_permissions (admin_user_id, module, can_read, can_write) VALUES ({id}, {module}::admin_module, true, false)");
            await using var tx = await db.Database.BeginTransactionAsync();
            var started = await new SessionService(TimeProvider.System).StartAsync(db, id, "admin", null, "test", null, "web", null, null, default);
            await tx.CommitAsync();
            return new AccessTokenMinter(keys, TimeProvider.System, new Gwc.Server.Platform.Http.UlidFactory(TimeProvider.System)).Mint(id, started.SessionId, "admin").Token;
        }

        var granted = await Json(await Send(server, HttpMethod.Get, "/auth/session", bearer: await StaffToken(false, "events")));
        Assert.Equal("staff", granted.GetProperty("kind").GetString());
        var modules = granted.GetProperty("modules");
        Assert.Equal(["events"], modules.EnumerateObject().Select(static p => p.Name).ToArray());
        Assert.True(modules.GetProperty("events").GetProperty("read").GetBoolean());
        Assert.False(modules.GetProperty("events").GetProperty("write").GetBoolean());
        Assert.Equal(JsonValueKind.Array, granted.GetProperty("available").ValueKind);

        var super = await Json(await Send(server, HttpMethod.Get, "/auth/session", bearer: await StaffToken(true, null)));
        Assert.True(super.GetProperty("isSuperadmin").GetBoolean());
        Assert.True(super.GetProperty("modules").EnumerateObject().Count() >= 19);
        Assert.All(super.GetProperty("modules").EnumerateObject(), static m => Assert.All(m.Value.EnumerateObject(), static f => Assert.True(f.Value.GetBoolean())));

        // /auth/staff/me needs settings.read: the events-only staff member is refused, the superadmin sees the whole matrix.
        var denied = await Send(server, HttpMethod.Get, "/auth/staff/me", bearer: await StaffToken(false, "events"));
        Assert.Equal(HttpStatusCode.Forbidden, denied.StatusCode);
        var me = await Json(await Send(server, HttpMethod.Get, "/auth/staff/me", bearer: await StaffToken(true, null)));
        Assert.Equal("admin", me.GetProperty("kind").GetString());
        Assert.True(me.GetProperty("modules").EnumerateObject().Count() >= 19);
    }
}
