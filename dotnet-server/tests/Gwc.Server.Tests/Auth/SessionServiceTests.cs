using Gwc.Server.Platform.Auth;
using Gwc.Server.Tests.Fixtures;
using Gwc.Server.Tests.Repo;
using Microsoft.EntityFrameworkCore;
using Xunit;

namespace Gwc.Server.Tests.Auth;

[Collection(DatabaseCollection.Name)]
public sealed class SessionServiceTests(DbFixture fixture)
{
    private async Task<T> InTx<T>(Func<Gwc.Server.Platform.Persistence.GwcDbContext, Task<T>> work)
    {
        await using var db = fixture.NewContext();
        await using var tx = await db.Database.BeginTransactionAsync();
        var result = await work(db);
        await tx.CommitAsync();
        return result;
    }

    private static SessionService Svc(ManualClock c) => new(c);
    private static ManualClock Clock() => new(TimeProvider.System.GetUtcNow());

    [RepoFact(Need.ScratchDatabase)]
    public async Task A_second_sign_in_on_one_device_supersedes_the_first_but_a_second_device_does_not()
    {
        var clock = Clock(); var svc = Svc(clock);
        Guid member; await using (var db = fixture.NewContext()) member = (await TestRows.MemberAsync(db)).Id;

        var web1 = await InTx(db => svc.StartAsync(db, member, "member", null, "UA", "203.0.113.5", "web", "browser-a", "Chrome", default));
        var phone = await InTx(db => svc.StartAsync(db, member, "member", "phone-1", "UA", "203.0.113.5", "mobile", null, "iPhone", default));
        var web2 = await InTx(db => svc.StartAsync(db, member, "member", null, "UA", "203.0.113.5", "web", "browser-a", "Chrome", default));

        Assert.Equal([web1.SessionId], web2.SupersededSessionIds);
        Assert.Empty(phone.SupersededSessionIds);
        await using var read = fixture.NewContext();
        Assert.NotNull((await svc.LoadAsync(read, web1.SessionId, default))!.RevokedAt);
        Assert.Null((await svc.LoadAsync(read, phone.SessionId, default))!.RevokedAt);
        Assert.Null((await svc.LoadAsync(read, web2.SessionId, default))!.RevokedAt);
    }

    [RepoFact(Need.ScratchDatabase)]
    public async Task A_refresh_token_rotates_once_and_a_replay_ends_the_whole_lineage()
    {
        var clock = Clock(); var svc = Svc(clock);
        Guid member; await using (var db = fixture.NewContext()) member = (await TestRows.MemberAsync(db)).Id;
        var s = await InTx(db => svc.StartAsync(db, member, "member", null, null, null, "web", "b", null, default));

        var first = await InTx(db => svc.RotateAsync(db, s.RefreshToken, "web", default));
        Assert.Equal(RefreshOutcome.Rotated, first.Outcome);
        Assert.NotEqual(s.RefreshToken, first.RefreshToken);

        var replay = await InTx(db => svc.RotateAsync(db, s.RefreshToken, "web", default));
        Assert.Equal(RefreshOutcome.Replayed, replay.Outcome);

        // The successor was in the same lineage, so it is gone too, and the session is revoked.
        Assert.Equal(RefreshOutcome.Unknown, (await InTx(db => svc.RotateAsync(db, first.RefreshToken!, "web", default))).Outcome);
        await using var read = fixture.NewContext();
        Assert.NotNull((await svc.LoadAsync(read, s.SessionId, default))!.RevokedAt);
        Assert.Equal(RefreshOutcome.Unknown, (await InTx(db => svc.RotateAsync(db, "never-issued", "web", default))).Outcome);
    }

    [RepoFact(Need.ScratchDatabase)]
    public async Task A_refresh_token_expires_after_its_face_lifetime_and_a_revoke_is_idempotent()
    {
        var clock = Clock(); var svc = Svc(clock);
        Guid member; await using (var db = fixture.NewContext()) member = (await TestRows.MemberAsync(db)).Id;
        var s = await InTx(db => svc.StartAsync(db, member, "member", "phone-x", null, null, "mobile", null, null, default));

        clock.Advance(TimeSpan.FromDays(89));
        Assert.Equal(RefreshOutcome.Rotated, (await InTx(db => svc.RotateAsync(db, s.RefreshToken, "mobile", default))).Outcome);

        var web = await InTx(db => svc.StartAsync(db, member, "member", null, null, null, "web", "b2", null, default));
        clock.Advance(TimeSpan.FromDays(31));
        Assert.Equal(RefreshOutcome.Expired, (await InTx(db => svc.RotateAsync(db, web.RefreshToken, "web", default))).Outcome);

        await InTx(async db => { await svc.RevokeAsync(db, web.SessionId, "logout", true, default); return 0; });
        await InTx(async db => { await svc.RevokeAsync(db, web.SessionId, "logout", true, default); return 0; });
        Assert.Equal(RefreshOutcome.Unknown, (await InTx(db => svc.RotateAsync(db, web.RefreshToken, "web", default))).Outcome);
    }

    [RepoFact(Need.ScratchDatabase)]
    public async Task Revoking_every_session_of_an_account_returns_their_ids()
    {
        var clock = Clock(); var svc = Svc(clock);
        Guid member; await using (var db = fixture.NewContext()) member = (await TestRows.MemberAsync(db)).Id;
        var a = await InTx(db => svc.StartAsync(db, member, "member", null, null, null, "web", "b3", null, default));
        var b = await InTx(db => svc.StartAsync(db, member, "member", "p3", null, null, "mobile", null, null, default));
        var ids = await InTx(db => svc.RevokeAllAsync(db, member, "member", "password_reset", default));
        Assert.Equal(new[] { a.SessionId, b.SessionId }.Order(), ids.Order());
        Assert.Empty(await InTx(db => svc.RevokeAllAsync(db, member, "member", "password_reset", default)));
    }
}
