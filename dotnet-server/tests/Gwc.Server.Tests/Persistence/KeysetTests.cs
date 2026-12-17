using Gwc.Server.Generated.Model;
using Gwc.Server.Platform.Persistence;
using Gwc.Server.Tests.Fixtures;
using Gwc.Server.Tests.Repo;
using Microsoft.EntityFrameworkCore;
using Xunit;

namespace Gwc.Server.Tests.Persistence;

/// <summary>Keyset paging written as a row-value comparison, the form Node writes in five places (<c>data-access.md</c> §4).</summary>
[Collection(DatabaseCollection.Name)]
public sealed class KeysetTests(DbFixture fixture)
{
    [RepoFact(Need.ScratchDatabase)]
    public async Task The_comparison_translates_to_a_row_value_not_an_OR_expansion()
    {
        await using var db = fixture.NewContext();
        var at = new DateTime(2026, 12, 17, 9, 0, 0, DateTimeKind.Utc);
        var id = Guid.Empty;

        var sql = db.OfferCategories.Where(c => EF.Functions.LessThan(ValueTuple.Create(c.CreatedAt, c.Id), ValueTuple.Create(at, id))).ToQueryString();

        Assert.Matches(@"\(\w+\.created_at, \w+\.id\) < \(", sql);
        Assert.DoesNotContain(" OR ", sql);
    }

    [RepoFact(Need.ScratchDatabase)]
    public async Task Paging_by_the_row_value_visits_every_row_once_including_rows_that_share_a_timestamp()
    {
        await using var session = await fixture.AsReplicaAsync();
        await session.BeginRollbackScopeAsync();
        var db = session.Context;
        var t0 = new DateTime(2026, 1, 1, 12, 0, 0, DateTimeKind.Utc);
        // Seven rows; the middle three share one instant, so only the id breaks the tie. Ids are fixed so the order is known.
        var rows = new (int Minute, string Id)[]
        {
            (0, "00000000-0000-0000-0000-000000000001"), (1, "00000000-0000-0000-0000-000000000002"),
            (2, "00000000-0000-0000-0000-000000000003"), (2, "00000000-0000-0000-0000-000000000004"), (2, "00000000-0000-0000-0000-000000000005"),
            (3, "00000000-0000-0000-0000-000000000006"), (4, "00000000-0000-0000-0000-000000000007"),
        };
        foreach (var (minute, id) in rows)
            db.OfferCategories.Add(new OfferCategory { Id = Guid.Parse(id), Slug = DbFixture.Unique("k"), NameDe = "x", NameEn = "x", CreatedAt = t0.AddMinutes(minute) });
        await db.SaveChangesAsync();
        var mine = rows.Select(r => Guid.Parse(r.Id)).ToArray();

        // Newest first, pages of three, the way a feed is read: each page starts after the last row of the one before.
        var seen = new List<Guid>();
        (DateTime At, Guid Id)? cursor = null;
        for (var page = 0; page < 10; page++)
        {
            var query = db.OfferCategories.Where(c => mine.Contains(c.Id));
            if (cursor is { } after)
                query = query.Where(c => EF.Functions.LessThan(ValueTuple.Create(c.CreatedAt, c.Id), ValueTuple.Create(after.At, after.Id)));
            var batch = await query.OrderByDescending(c => c.CreatedAt).ThenByDescending(c => c.Id).Take(3).Select(c => new { c.Id, c.CreatedAt }).ToListAsync();
            if (batch.Count == 0) break;
            seen.AddRange(batch.Select(b => b.Id));
            cursor = (batch[^1].CreatedAt, batch[^1].Id);
        }

        Assert.Equal(mine.Reverse(), seen);
        // Counter-assertion: paging on the timestamp alone would drop the tied rows at a page boundary. Three rows share an
        // instant and the page size is three, so "created_at < last" skips two of them, which is the bug the id prevents.
        var naive = new List<Guid>();
        DateTime? naiveCursor = null;
        for (var page = 0; page < 10; page++)
        {
            var query = db.OfferCategories.Where(c => mine.Contains(c.Id));
            if (naiveCursor is { } at) query = query.Where(c => c.CreatedAt < at);
            var batch = await query.OrderByDescending(c => c.CreatedAt).ThenByDescending(c => c.Id).Take(3).Select(c => new { c.Id, c.CreatedAt }).ToListAsync();
            if (batch.Count == 0) break;
            naive.AddRange(batch.Select(b => b.Id));
            naiveCursor = batch[^1].CreatedAt;
        }
        Assert.True(naive.Count < mine.Length, "timestamp-only paging was expected to lose rows here; if it does not, the tie in this data is not a tie");
    }

    [Fact]
    public void A_cursor_round_trips_and_a_bad_one_reads_as_none()
    {
        var at = new DateTime(2026, 12, 17, 9, 30, 0, 123, DateTimeKind.Utc).AddTicks(4560);
        var id = Guid.Parse("00000000-0000-0000-0000-000000000009");

        var cursor = Paging.Encode(Paging.FormatInstant(at), id.ToString());
        var parts = Paging.Decode(cursor, 2)!;

        Assert.Equal(at, Paging.ParseInstant(parts[0]));
        Assert.Equal(id, Guid.Parse(parts[1]));
        Assert.DoesNotContain('=', cursor);
        Assert.DoesNotContain('+', cursor);
        Assert.DoesNotContain('/', cursor);
        // A malformed cursor is the client's mistake: "from the start", never an exception.
        Assert.Null(Paging.Decode("not base64 !!", 2));
        Assert.Null(Paging.Decode(Paging.Encode("only-one-part"), 2));
        Assert.Null(Paging.Decode(null, 2));
        Assert.Null(Paging.Decode("", 2));
        Assert.Null(Paging.ParseInstant("2026-12-17"));
        Assert.Null(Paging.ParseInstant(null));
    }
}
