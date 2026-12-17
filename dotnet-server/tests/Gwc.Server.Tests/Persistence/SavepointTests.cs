using Gwc.Server.Generated.Model;
using Gwc.Server.Tests.Fixtures;
using Gwc.Server.Tests.Repo;
using Microsoft.EntityFrameworkCore;
using Npgsql;
using Xunit;

namespace Gwc.Server.Tests.Persistence;

/// <summary>
/// Why <c>TransactionBehavior</c> switches <c>AutoSavepointsEnabled</c> off (<c>data-access.md</c> §6), against the REAL
/// <c>thread_post_media_guard</c>, which compares the post row's <c>xmin</c> with <c>txid_current()</c>. Since EF Core 5 a
/// <c>SaveChanges</c> inside a user transaction runs in a savepoint; a row written in a subtransaction has the subtransaction's
/// id as its <c>xmin</c>, which is not the transaction's. These rows are committed (a trigger-free session would switch the
/// guard off and test nothing), so each case builds its own.
/// </summary>
[Collection(DatabaseCollection.Name)]
public sealed class SavepointTests(DbFixture fixture)
{
    private const string Refusal = "media can only be attached in the transaction that creates the post";

    private async Task<((Member, City) Author, Asset Asset)> ArrangeAsync()
    {
        await using var db = fixture.NewContext();
        var author = await TestRows.MemberInACityAsync(db);
        var asset = TestRows.NewAsset(author.Member.Id);
        db.Assets.Add(asset);
        await db.SaveChangesAsync();
        return (author, asset);
    }

    private static async Task<DbUpdateException> RefusalOf(Func<Task> action)
    {
        var failure = await Assert.ThrowsAsync<DbUpdateException>(action);
        var inner = Assert.IsType<PostgresException>(failure.InnerException);
        Assert.Equal("P0001", inner.SqlState);
        Assert.Contains(Refusal, inner.MessageText);
        return failure;
    }

    [RepoFact(Need.ScratchDatabase)]
    public async Task A_post_then_its_media_in_two_saves_inside_a_transaction_is_refused_with_the_EF_defaults()
    {
        var (author, asset) = await ArrangeAsync();
        await using var db = fixture.NewContext();
        await using var tx = await db.Database.BeginTransactionAsync();
        var post = TestRows.NewPost(author);
        db.ThreadPosts.Add(post);
        await db.SaveChangesAsync();
        db.ThreadPostMedia.Add(new ThreadPostMedia { PostId = post.Id, AssetId = asset.Id, Position = 0 });

        await RefusalOf(() => db.SaveChangesAsync());
    }

    [RepoFact(Need.ScratchDatabase)]
    public async Task The_same_two_saves_pass_once_automatic_savepoints_are_off()
    {
        var (author, asset) = await ArrangeAsync();
        await using var db = fixture.NewContext();
        await using var tx = await db.Database.BeginTransactionAsync();
        db.Database.AutoSavepointsEnabled = false;
        var post = TestRows.NewPost(author);
        db.ThreadPosts.Add(post);
        await db.SaveChangesAsync();
        db.ThreadPostMedia.Add(new ThreadPostMedia { PostId = post.Id, AssetId = asset.Id, Position = 0 });
        await db.SaveChangesAsync();
        await tx.CommitAsync();

        await using var check = fixture.NewContext();
        Assert.Equal(1, await check.ThreadPostMedia.CountAsync(m => m.PostId == post.Id));
    }

    [RepoFact(Need.ScratchDatabase)]
    public async Task One_save_inside_a_transaction_is_refused_too_with_the_defaults()
    {
        var (author, asset) = await ArrangeAsync();
        await using var db = fixture.NewContext();
        await using var tx = await db.Database.BeginTransactionAsync();
        var post = TestRows.NewPost(author);
        db.ThreadPosts.Add(post);
        db.ThreadPostMedia.Add(new ThreadPostMedia { PostId = post.Id, AssetId = asset.Id, Position = 0 });

        await RefusalOf(() => db.SaveChangesAsync());
    }

    [RepoFact(Need.ScratchDatabase)]
    public async Task One_save_with_no_transaction_of_ours_passes()
    {
        var (author, asset) = await ArrangeAsync();
        await using var db = fixture.NewContext();
        var post = TestRows.NewPost(author);
        db.ThreadPosts.Add(post);
        db.ThreadPostMedia.Add(new ThreadPostMedia { PostId = post.Id, AssetId = asset.Id, Position = 0 });

        await db.SaveChangesAsync();

        await using var check = fixture.NewContext();
        Assert.Equal(1, await check.ThreadPostMedia.CountAsync(m => m.PostId == post.Id));
    }

    [RepoFact(Need.ScratchDatabase)]
    public async Task Media_cannot_be_attached_to_a_post_from_an_earlier_transaction_whatever_the_flag()
    {
        // The guard is about WHICH transaction wrote the post, not about savepoints: this is the case the flag cannot fix.
        var (author, asset) = await ArrangeAsync();
        await using var db = fixture.NewContext();
        var post = TestRows.NewPost(author);
        db.ThreadPosts.Add(post);
        await db.SaveChangesAsync();

        await using var later = fixture.NewContext();
        await using var tx = await later.Database.BeginTransactionAsync();
        later.Database.AutoSavepointsEnabled = false;
        later.ThreadPostMedia.Add(new ThreadPostMedia { PostId = post.Id, AssetId = asset.Id, Position = 0 });
        await RefusalOf(() => later.SaveChangesAsync());
    }
}
