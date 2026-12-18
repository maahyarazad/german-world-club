using System.Net;
using System.Text.Json;
using Gwc.Server.Generated;
using Gwc.Server.Platform.Auth;
using Gwc.Server.Platform.Budgets;
using Gwc.Server.Platform.Http;
using Gwc.Server.Platform.Persistence;
using Gwc.Server.Tests.Fixtures;
using Gwc.Server.Tests.Repo;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Http;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Xunit;

namespace Gwc.Server.Tests.Auth;

/// <summary>
/// T082: the account-state gates and the audience / module checks, on a real socket against the scratch database, one assertion per refusal type the clients branch on. The
/// token is minted with the public TEST key; the state is real rows, because every gate reads live state and none a claim.
/// </summary>
[Collection(DatabaseCollection.Name)]
public sealed class PrincipalGateTests(DbFixture fixture)
{
    private async Task<KestrelFixture> StartAsync() => await new KestrelFixture()
        .WithSetting("JWT_PRIVATE_KEY", AccessTokenVerifierTests.TestPrivate).WithSetting("JWT_PUBLIC_KEY", AccessTokenVerifierTests.TestPublic)
        .WithTestEndpoints(static app =>
        {
            app.MapGet("/test/member", static () => Results.Ok()).Declare(Posture.Member(), RouteClasses.MemberRead);
            app.MapGet("/test/onboarding", static () => Results.Ok()).Declare(Posture.Member(Lifts.Onboarding), RouteClasses.MemberRead);
            app.MapGet("/test/profiling", static () => Results.Ok()).Declare(Posture.Member(Lifts.Profiling), RouteClasses.MemberRead);
            app.MapGet("/test/city", static () => Results.Ok()).Declare(Posture.Member(Lifts.City), RouteClasses.MemberRead);
            app.MapGet("/test/moderate", static () => Results.Ok()).Declare(Posture.Member(requires: MemberPermission.ThreadModerate), RouteClasses.MemberRead);
            app.MapGet("/test/staff-members", static () => Results.Ok()).Declare(Posture.Staff(PermissionModule.Members, PermissionFlag.Read), RouteClasses.MemberRead);
            app.MapGet("/test/any-staff", static () => Results.Ok()).Declare(Posture.AnyStaff(), RouteClasses.MemberRead);
        }).StartAsync();

    private static readonly AccessTokenKeys Keys = new(AccessTokenVerifierTests.TestPrivate, AccessTokenVerifierTests.TestPublic);

    private async Task<(Guid Id, string Token, Guid Session)> MemberAsync(string status = "active", bool confirmed = true, bool city = true, string? application = null, bool profiled = false, string? permissions = null)
    {
        await using var db = fixture.NewContext();
        var id = Guid.NewGuid();
        var email = TestRows.Email("gate");
        await db.Database.ExecuteSqlAsync($"INSERT INTO members (id, email, status, email_confirmed_at, permissions) VALUES ({id}, {email}::citext, {status}::member_status, {(confirmed ? TimeProvider.System.GetUtcNow().UtcDateTime : (DateTime?)null)}, COALESCE({permissions}::jsonb, '{{}}'::jsonb))");
        if (city) { var c = await TestRows.CityAsync(db); await db.Database.ExecuteSqlAsync($"INSERT INTO member_cities (member_id, city_id) VALUES ({id}, {c.Id})"); }
        if (application is not null) await db.Database.ExecuteSqlAsync($"INSERT INTO membership_applications (member_id, state, denial_reason, submitted_at, reviewed_at) VALUES ({id}, {application}::approval_state, {(application == "denied" ? "test" : null)}, now(), {(application == "pending" ? null : (DateTime?)TimeProvider.System.GetUtcNow().UtcDateTime)})");
        if (profiled) await db.Database.ExecuteSqlAsync($"INSERT INTO member_profiling (member_id, branch, completed_at) VALUES ({id}, 'germany', now())");
        var (token, sid) = await SignInAsync(id, "member", "member");
        return (id, token, sid);
    }

    private async Task<(string Token, Guid Session)> SignInAsync(Guid id, string kind, string audience)
    {
        await using var db = fixture.NewContext();
        await using var tx = await db.Database.BeginTransactionAsync();
        var clock = TimeProvider.System;
        var started = await new SessionService(clock).StartAsync(db, id, kind, null, "test", null, "web", Guid.NewGuid().ToString(), null, default);
        await tx.CommitAsync();
        return (new AccessTokenMinter(Keys, clock, new UlidFactory(clock)).Mint(id, started.SessionId, audience).Token, started.SessionId);
    }

    private async Task<Guid> StaffAsync(bool superadmin = false, bool active = true, string? grantModule = null)
    {
        await using var db = fixture.NewContext();
        var id = Guid.NewGuid();
        await db.Database.ExecuteSqlAsync($"INSERT INTO admin_users (id, email, password_hash, display_name, is_admin, is_superadmin, is_active) VALUES ({id}, {TestRows.Email("staff")}::citext, 'x', 'Staff', {superadmin}, {superadmin}, {active})");
        if (grantModule is not null) await db.Database.ExecuteSqlAsync($"INSERT INTO admin_permissions (admin_user_id, module, can_read) VALUES ({id}, {grantModule}::admin_module, true)");
        return id;
    }

    private static async Task<(HttpStatusCode Status, string? Type)> GetAsync(KestrelFixture s, string path, string? token)
    {
        using var request = new HttpRequestMessage(HttpMethod.Get, path);
        if (token is not null) request.Headers.Add("Authorization", "Bearer " + token);
        using var response = await s.Client.SendAsync(request);
        var body = await response.Content.ReadAsStringAsync();
        string? type = null;
        if (response.Content.Headers.ContentType?.MediaType?.Contains("json", StringComparison.Ordinal) == true && body.Length > 0)
            type = JsonDocument.Parse(body).RootElement.GetProperty("type").GetString()?.Split('/')[^1];
        return (response.StatusCode, type);
    }

    [RepoFact(Need.ScratchDatabase)]
    public async Task No_token_a_bad_token_and_a_good_one_are_told_apart()
    {
        await using var s = await StartAsync();
        var m = await MemberAsync();
        Assert.Equal((HttpStatusCode.Unauthorized, "unauthenticated"), await GetAsync(s, "/test/member", null));
        Assert.Equal((HttpStatusCode.Unauthorized, "unauthenticated"), await GetAsync(s, "/test/member", m.Token[..^4] + "AAAA"));
        Assert.Equal((HttpStatusCode.OK, null), await GetAsync(s, "/test/member", m.Token));
    }

    [RepoTheory(Need.ScratchDatabase)]
    [InlineData("locked", HttpStatusCode.Forbidden, "account-locked")]
    [InlineData("inactive", HttpStatusCode.Forbidden, "account-inactive")]
    [InlineData("ended", HttpStatusCode.Forbidden, "membership-ended")]
    public async Task A_member_status_is_refused_on_the_next_request_with_its_own_type(string status, HttpStatusCode code, string type)
    {
        await using var s = await StartAsync();
        var m = await MemberAsync();
        Assert.Equal(HttpStatusCode.OK, (await GetAsync(s, "/test/member", m.Token)).Status); // counter-assertion: it worked a moment ago
        await using (var db = fixture.NewContext()) await db.Database.ExecuteSqlAsync($"UPDATE members SET status = {status}::member_status WHERE id = {m.Id}");
        Assert.Equal((code, type), await GetAsync(s, "/test/member", m.Token));
    }

    [RepoFact(Need.ScratchDatabase)]
    public async Task The_onboarding_gates_come_in_order_and_each_lift_opens_only_its_own()
    {
        await using var s = await StartAsync();
        var unconfirmed = await MemberAsync(confirmed: false);
        Assert.Equal("profile-incomplete", (await GetAsync(s, "/test/member", unconfirmed.Token)).Type);
        Assert.Equal(HttpStatusCode.OK, (await GetAsync(s, "/test/onboarding", unconfirmed.Token)).Status);

        var denied = await MemberAsync(application: "denied", confirmed: false);
        Assert.Equal("application-denied", (await GetAsync(s, "/test/member", denied.Token)).Type); // before the email check

        var pending = await MemberAsync(application: "pending");
        Assert.Equal("approval-pending", (await GetAsync(s, "/test/member", pending.Token)).Type);
        Assert.Equal("approval-pending", (await GetAsync(s, "/test/profiling", pending.Token)).Type);
        Assert.Equal(HttpStatusCode.OK, (await GetAsync(s, "/test/onboarding", pending.Token)).Status);

        var approved = await MemberAsync(application: "approved");
        Assert.Equal("profiling-incomplete", (await GetAsync(s, "/test/member", approved.Token)).Type);
        Assert.Equal(HttpStatusCode.OK, (await GetAsync(s, "/test/profiling", approved.Token)).Status);

        var done = await MemberAsync(application: "approved", profiled: true);
        Assert.Equal(HttpStatusCode.OK, (await GetAsync(s, "/test/member", done.Token)).Status);
    }

    [RepoFact(Need.ScratchDatabase)]
    public async Task A_member_with_no_city_is_asked_for_one_except_on_the_route_that_lifts_the_gate()
    {
        await using var s = await StartAsync();
        var m = await MemberAsync(city: false);
        Assert.Equal((HttpStatusCode.Forbidden, "city-required"), await GetAsync(s, "/test/member", m.Token));
        Assert.Equal(HttpStatusCode.OK, (await GetAsync(s, "/test/city", m.Token)).Status);
    }

    [RepoFact(Need.ScratchDatabase)]
    public async Task A_member_permission_flag_is_read_live_and_only_exactly_true_counts()
    {
        await using var s = await StartAsync();
        var without = await MemberAsync();
        var withFlag = await MemberAsync(permissions: """{"thread_moderate": true}""");
        var falsy = await MemberAsync(permissions: """{"thread_moderate": "true"}""");
        Assert.Equal("permission-required", (await GetAsync(s, "/test/moderate", without.Token)).Type);
        Assert.Equal("permission-required", (await GetAsync(s, "/test/moderate", falsy.Token)).Type);
        Assert.Equal(HttpStatusCode.OK, (await GetAsync(s, "/test/moderate", withFlag.Token)).Status);
    }

    [RepoFact(Need.ScratchDatabase)]
    public async Task A_revoked_session_is_refused_at_once_by_the_row_and_by_the_denylist()
    {
        await using var s = await StartAsync();
        var m = await MemberAsync();
        Assert.Equal(HttpStatusCode.OK, (await GetAsync(s, "/test/member", m.Token)).Status);
        await using (var db = fixture.NewContext()) await db.Database.ExecuteSqlAsync($"UPDATE sessions SET revoked_at = now(), revoked_reason = 'logout' WHERE id = {m.Session}");
        Assert.Equal((HttpStatusCode.Unauthorized, "session-revoked"), await GetAsync(s, "/test/member", m.Token));

        var d = await MemberAsync();
        await s.Services.GetRequiredService<RedisStore>().DenyAsync(d.Session.ToString(), default);
        Assert.Equal("session-revoked", (await GetAsync(s, "/test/member", d.Token)).Type);
    }

    [RepoFact(Need.ScratchDatabase)]
    public async Task A_member_token_on_a_staff_route_is_a_403_that_is_audited_and_never_a_401()
    {
        await using var s = await StartAsync();
        var m = await MemberAsync();
        await using var db = fixture.NewContext();
        Task<int> Count() => db.Database.SqlQuery<int>($"SELECT count(*)::int AS \"Value\" FROM audit_log WHERE action = 'permission_denied' AND required_permission = 'audience:admin' AND outcome = 'denied'").SingleAsync();
        var before = await Count();
        Assert.Equal((HttpStatusCode.Forbidden, "insufficient-permission"), await GetAsync(s, "/test/staff-members", m.Token));
        // Node records it with no actor (the principal is only set after verification succeeds), so this does too.
        Assert.Equal(before + 1, await Count());
    }

    [RepoFact(Need.ScratchDatabase)]
    public async Task Staff_need_the_module_flag_a_superadmin_bypasses_and_an_inactive_account_is_refused_first()
    {
        await using var s = await StartAsync();
        var none = await StaffAsync(); var granted = await StaffAsync(grantModule: "members"); var other = await StaffAsync(grantModule: "events");
        var super = await StaffAsync(superadmin: true); var inactive = await StaffAsync(superadmin: true, active: false);

        async Task<(HttpStatusCode, string?)> As(Guid id, string path) => await GetAsync(s, path, (await SignInAsync(id, "admin", "admin")).Token);
        Assert.Equal((HttpStatusCode.Forbidden, "insufficient-permission"), await As(none, "/test/staff-members"));
        Assert.Equal((HttpStatusCode.Forbidden, "insufficient-permission"), await As(other, "/test/staff-members"));
        Assert.Equal((HttpStatusCode.OK, null), await As(granted, "/test/staff-members"));
        Assert.Equal((HttpStatusCode.OK, null), await As(super, "/test/staff-members"));
        Assert.Equal((HttpStatusCode.OK, null), await As(none, "/test/any-staff")); // knowing what you may do is not a privilege
        Assert.Equal((HttpStatusCode.Forbidden, "account-inactive"), await As(inactive, "/test/staff-members"));
    }

    [RepoFact(Need.ScratchDatabase)]
    public async Task A_grant_revoked_takes_effect_on_the_next_request_once_the_cache_is_invalidated()
    {
        await using var s = await StartAsync();
        var id = await StaffAsync(grantModule: "members");
        var token = (await SignInAsync(id, "admin", "admin")).Token;
        Assert.Equal(HttpStatusCode.OK, (await GetAsync(s, "/test/staff-members", token)).Status);
        await using (var db = fixture.NewContext()) await db.Database.ExecuteSqlAsync($"DELETE FROM admin_permissions WHERE admin_user_id = {id}");
        Assert.Equal(HttpStatusCode.OK, (await GetAsync(s, "/test/staff-members", token)).Status); // the cache still holds it, which is why a writer MUST invalidate
        s.Services.GetRequiredService<Gwc.Server.Platform.Authz.PermissionResolver>().Invalidate(id);
        Assert.Equal("insufficient-permission", (await GetAsync(s, "/test/staff-members", token)).Type);
    }
}
