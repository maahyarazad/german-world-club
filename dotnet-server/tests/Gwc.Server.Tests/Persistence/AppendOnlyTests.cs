using Gwc.Server.Tests.Fixtures;
using Gwc.Server.Tests.Repo;
using Microsoft.EntityFrameworkCore;
using Npgsql;
using Xunit;

namespace Gwc.Server.Tests.Persistence;

/// <summary>EF adds no protection to an append-only table and removes none: the trigger answers, whatever writes.</summary>
[Collection(DatabaseCollection.Name)]
public sealed class AppendOnlyTests(DbFixture fixture)
{
    [RepoFact(Need.ScratchDatabase)]
    public async Task An_EF_update_of_a_posts_body_is_refused_by_the_trigger_through_both_write_paths()
    {
        await using var db = fixture.NewContext();
        var author = await TestRows.MemberInACityAsync(db);
        var post = TestRows.NewPost(author, "original");
        db.ThreadPosts.Add(post);
        await db.SaveChangesAsync();

        // Path 1: a set-based ExecuteUpdate.
        var set = await Assert.ThrowsAsync<PostgresException>(() => db.ThreadPosts.Where(p => p.Id == post.Id).ExecuteUpdateAsync(s => s.SetProperty(p => p.Body, "edited")));
        Assert.Equal("P0001", set.SqlState);
        Assert.Contains("not edited after publication", set.MessageText);

        // Path 2: change tracking and SaveChanges.
        post.Body = "edited";
        var tracked = await Assert.ThrowsAsync<DbUpdateException>(() => db.SaveChangesAsync());
        Assert.Equal("P0001", Assert.IsType<PostgresException>(tracked.InnerException).SqlState);

        // Counter-assertion: the body is unchanged, and an update the trigger allows goes through the same path, so the
        // refusals above were about the body and not about this table refusing every write.
        await using var check = fixture.NewContext();
        Assert.Equal("original", await check.ThreadPosts.Where(p => p.Id == post.Id).Select(p => p.Body).SingleAsync());
        Assert.Equal(1, await check.ThreadPosts.Where(p => p.Id == post.Id).ExecuteUpdateAsync(s => s.SetProperty(p => p.StateReason, "allowed")));
    }
}
