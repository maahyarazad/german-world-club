using System.Text.RegularExpressions;
using Gwc.Server.Generated.Model;
using Gwc.Server.Platform.Persistence;
using Gwc.Server.Tests.Fixtures;
using Gwc.Server.Tests.Repo;
using Microsoft.EntityFrameworkCore;
using Xunit;

namespace Gwc.Server.Tests.Persistence;

/// <summary>
/// The edit-conflict <c>version</c>: a row's <c>updated_at</c> to the microsecond, formatted by PostgreSQL through
/// <see cref="RowVersion"/> and never by .NET. Node's expression (<c>server/src/db/version.ts</c>) is run beside it, as SQL.
/// </summary>
[Collection(DatabaseCollection.Name)]
public sealed partial class RowVersionTests(DbFixture fixture)
{
    [GeneratedRegex(@"^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{6}Z\z")]
    private static partial Regex Shape();

    private static async Task<string> NodesVersionAsync(GwcDbContext db, Guid memberId) =>
        await db.Database.SqlQuery<string>($"""
            SELECT to_char(updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "Value" FROM members WHERE id = {memberId}
            """).SingleAsync();

    [RepoFact(Need.ScratchDatabase)]
    public async Task The_version_is_exactly_what_Nodes_own_expression_gives()
    {
        await using var db = fixture.NewContext();
        var member = await TestRows.MemberAsync(db);

        var ours = await db.Members.Where(m => m.Id == member.Id).Select(m => RowVersion.Of(m.UpdatedAt)).SingleAsync();

        Assert.Equal(await NodesVersionAsync(db, member.Id), ours);
        Assert.Matches(Shape(), ours);
    }

    [RepoFact(Need.ScratchDatabase)]
    public async Task Every_digit_is_kept_including_trailing_zeros_and_a_whole_second()
    {
        await using var db = fixture.NewContext();
        // offer_categories has no trigger that restamps updated_at, so the value written here is the value read back.
        var category = new OfferCategory { Slug = DbFixture.Unique("cat"), NameDe = "x", NameEn = "x" };
        db.OfferCategories.Add(category);
        await db.SaveChangesAsync();

        var cases = new (DateTime Instant, string Expected)[]
        {
            (new DateTime(2026, 12, 17, 9, 30, 0, 123, DateTimeKind.Utc).AddTicks(4560), "2026-12-17T09:30:00.123456Z"),
            (new DateTime(2026, 12, 17, 9, 30, 0, 123, DateTimeKind.Utc), "2026-12-17T09:30:00.123000Z"),
            (new DateTime(2026, 12, 17, 9, 30, 0, DateTimeKind.Utc), "2026-12-17T09:30:00.000000Z"),
            (new DateTime(2026, 12, 17, 23, 59, 59, DateTimeKind.Utc).AddTicks(9999990), "2026-12-17T23:59:59.999999Z"),
        };
        foreach (var (instant, expected) in cases)
        {
            await db.OfferCategories.Where(c => c.Id == category.Id).ExecuteUpdateAsync(s => s.SetProperty(c => c.UpdatedAt, instant));
            var version = await db.OfferCategories.Where(c => c.Id == category.Id).Select(c => RowVersion.Of(c.UpdatedAt)).SingleAsync();
            Assert.Equal(expected, version);
        }
    }

    [RepoFact(Need.ScratchDatabase)]
    public async Task The_session_time_zone_does_not_change_the_version()
    {
        await using var db = fixture.NewContext();
        var member = await TestRows.MemberAsync(db);
        var inTheDefaultZone = await db.Members.Where(m => m.Id == member.Id).Select(m => RowVersion.Of(m.UpdatedAt)).SingleAsync();

        await using var dubai = await fixture.AsReplicaAsync();
        await dubai.Context.Database.ExecuteSqlAsync($"SET TIME ZONE 'Asia/Dubai'");
        var inDubai = await dubai.Context.Members.Where(m => m.Id == member.Id).Select(m => RowVersion.Of(m.UpdatedAt)).SingleAsync();

        Assert.Equal(inTheDefaultZone, inDubai);
        // Counter-assertion: the zone really was different, so equality is not two sessions in the same zone.
        var zone = await dubai.Context.Database.SqlQuery<string>($"SELECT current_setting('TimeZone') AS \"Value\"").SingleAsync();
        Assert.Equal("Asia/Dubai", zone);
    }

    [RepoFact(Need.ScratchDatabase)]
    public async Task The_version_changes_on_every_update_and_a_stale_one_is_refused()
    {
        await using var db = fixture.NewContext();
        var member = await TestRows.MemberAsync(db);
        Task<string> Current() => db.Members.Where(m => m.Id == member.Id).Select(m => RowVersion.Of(m.UpdatedAt)).SingleAsync();

        var v1 = await Current();
        // The members trigger stamps updated_at on every UPDATE. Each ExecuteUpdate is its own transaction, so each gets its own now().
        await db.Members.Where(m => m.Id == member.Id).ExecuteUpdateAsync(s => s.SetProperty(m => m.DisplayName, "first"));
        var v2 = await Current();
        await db.Members.Where(m => m.Id == member.Id).ExecuteUpdateAsync(s => s.SetProperty(m => m.DisplayName, "second"));
        var v3 = await Current();
        Assert.Equal(3, new[] { v1, v2, v3 }.Distinct().Count());

        // A stale edit: the version the client read (v1) no longer matches, so the conditional UPDATE changes nothing.
        var stale = await db.Members.Where(m => m.Id == member.Id && RowVersion.Of(m.UpdatedAt) == v1)
            .ExecuteUpdateAsync(s => s.SetProperty(m => m.DisplayName, "lost update"));
        Assert.Equal(0, stale);
        // Counter-assertion: with the current version the same statement changes the row, so the refusal came from the version.
        var fresh = await db.Members.Where(m => m.Id == member.Id && RowVersion.Of(m.UpdatedAt) == v3)
            .ExecuteUpdateAsync(s => s.SetProperty(m => m.DisplayName, "kept"));
        Assert.Equal(1, fresh);
        Assert.Equal("kept", await db.Members.Where(m => m.Id == member.Id).Select(m => m.DisplayName).SingleAsync());
    }

    [Fact]
    public void Outside_a_query_it_is_a_loud_error_and_not_a_made_up_string()
    {
        Assert.Throws<NotSupportedException>(() => RowVersion.Of(new DateTime(2026, 12, 17, 0, 0, 0, DateTimeKind.Utc)));
    }
}
