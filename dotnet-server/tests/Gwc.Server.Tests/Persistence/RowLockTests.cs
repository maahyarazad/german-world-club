using Gwc.Server.Generated.Model;
using Gwc.Server.Platform.Persistence;
using Gwc.Server.Platform.Persistence.Sql;
using Gwc.Server.Tests.Fixtures;
using Gwc.Server.Tests.Repo;
using Microsoft.EntityFrameworkCore;
using Npgsql;
using Xunit;

namespace Gwc.Server.Tests.Persistence;

/// <summary>What EF cannot say, and the helpers that say it (<c>data-access.md</c> §7), each seen from a SECOND connection.</summary>
[Collection(DatabaseCollection.Name)]
public sealed class RowLockTests(DbFixture fixture)
{
    private async Task<string?> OtherConnectionAsync(string sql, params NpgsqlParameter[] parameters)
    {
        await using var other = await fixture.DataSource.OpenConnectionAsync();
        await using var command = new NpgsqlCommand(sql, other);
        foreach (var p in parameters) command.Parameters.Add(p);
        return (await command.ExecuteScalarAsync())?.ToString();
    }

    [RepoFact(Need.ScratchDatabase)]
    public async Task A_row_lock_held_on_one_connection_refuses_NOWAIT_and_hides_the_row_from_SKIP_LOCKED_on_another()
    {
        await using var db = fixture.NewContext();
        var member = await TestRows.MemberAsync(db);
        var id = member.Id;

        await using (var tx = await db.Database.BeginTransactionAsync())
        {
            var locked = await db.Database.SqlQuery<Guid>($"SELECT id AS \"Value\" FROM members WHERE id = {id} FOR UPDATE").ToListAsync();
            Assert.Single(locked);

            var refused = await Assert.ThrowsAsync<PostgresException>(() => OtherConnectionAsync("SELECT id FROM members WHERE id = @id FOR UPDATE NOWAIT", new NpgsqlParameter("id", id)));
            Assert.Equal("55P03", refused.SqlState);
            Assert.Null(await OtherConnectionAsync("SELECT id FROM members WHERE id = @id FOR UPDATE SKIP LOCKED", new NpgsqlParameter("id", id)));
            await tx.RollbackAsync();
        }

        // Counter-assertion: once the lock is gone both succeed, so what refused them was the lock.
        Assert.Equal(id.ToString(), await OtherConnectionAsync("SELECT id FROM members WHERE id = @id FOR UPDATE NOWAIT", new NpgsqlParameter("id", id)));
    }

    [RepoFact(Need.ScratchDatabase)]
    public async Task An_advisory_lock_is_held_until_the_transaction_ends_and_refuses_a_second_taker()
    {
        var name = DbFixture.Unique("lock");
        await using var db = fixture.NewContext();

        await using (var tx = await db.Database.BeginTransactionAsync())
        {
            await db.Database.ByHashTextExtendedAsync(name, default);
            await using var other = await fixture.DataSource.OpenConnectionAsync();
            await using var otherTx = await other.BeginTransactionAsync();
            await using var attempt = new NpgsqlCommand("SELECT pg_try_advisory_xact_lock(hashtextextended(@n, 0))", other, otherTx);
            attempt.Parameters.AddWithValue("n", name);
            Assert.False((bool)(await attempt.ExecuteScalarAsync())!);
            await tx.CommitAsync();
            // Counter-assertion: released at commit, so the same attempt now succeeds.
            Assert.True((bool)(await attempt.ExecuteScalarAsync())!);
        }
    }

    [RepoFact(Need.ScratchDatabase)]
    public async Task The_hashtext_form_takes_the_key_Node_takes()
    {
        // The two servers run side by side, so a lock only excludes the other process if both derive the SAME key.
        var name = "gwc.admin_users.roles";
        await using var db = fixture.NewContext();
        await using var tx = await db.Database.BeginTransactionAsync();
        await db.Database.ByHashTextAsync(name, default);

        await using var other = await fixture.DataSource.OpenConnectionAsync();
        await using var otherTx = await other.BeginTransactionAsync();
        // Node's statement, written the way Node writes it.
        await using var attempt = new NpgsqlCommand("SELECT pg_try_advisory_xact_lock(hashtext('gwc.admin_users.roles'))", other, otherTx);
        Assert.False((bool)(await attempt.ExecuteScalarAsync())!);
    }

    [RepoFact(Need.ScratchDatabase)]
    public async Task A_SET_LOCAL_setting_is_visible_inside_the_transaction_and_gone_after_it()
    {
        await using var db = fixture.NewContext();
        string? Read() => db.Database.SqlQuery<string?>($"SELECT current_setting('gwc.suppress_offer_push', true) AS \"Value\"").Single();

        await using (var tx = await db.Database.BeginTransactionAsync())
        {
            await db.Database.SetLocalAsync("gwc.suppress_offer_push", "on", default);
            Assert.Equal("on", Read());
            await tx.CommitAsync();
        }
        Assert.True(string.IsNullOrEmpty(Read()), "a local setting must end with its transaction");
    }

    [RepoFact(Need.ScratchDatabase)]
    public async Task A_transaction_scoped_helper_outside_a_transaction_is_an_error_and_never_a_silent_no_op()
    {
        await using var db = fixture.NewContext();

        await Assert.ThrowsAsync<InvalidOperationException>(() => db.Database.ByHashTextAsync("x", default));
        await Assert.ThrowsAsync<InvalidOperationException>(() => db.Database.ByHashTextExtendedAsync("x", default));
        await Assert.ThrowsAsync<InvalidOperationException>(() => db.Database.SetLocalAsync("gwc.x", "y", default));
    }

    [RepoFact(Need.ScratchDatabase)]
    public async Task A_setting_name_that_is_not_a_name_is_refused_before_it_reaches_the_database()
    {
        await using var db = fixture.NewContext();
        await using var tx = await db.Database.BeginTransactionAsync();

        await Assert.ThrowsAsync<ArgumentException>(() => db.Database.SetLocalAsync("gwc.x; DROP TABLE members", "y", default));
        await Assert.ThrowsAsync<ArgumentException>(() => db.Database.SetLocalAsync("", "y", default));
        // Counter-assertion: a built-in setting (no dot) and a custom one (one dot) are both names.
        await db.Database.SetLocalAsync("statement_timeout", "5s", default);
        await db.Database.SetLocalAsync("gwc.ok", "1", default);
    }
}
