using Gwc.Server.Platform.Persistence;
using Gwc.Server.Tests.Fixtures;
using Gwc.Server.Tests.Repo;
using Microsoft.EntityFrameworkCore;
using Xunit;

namespace Gwc.Server.Tests.Persistence;

/// <summary>The quota primitive (<c>server/src/db/counters.ts</c>): exact under concurrency, because it is a row lock and not the rate limiter.</summary>
[Collection(DatabaseCollection.Name)]
public sealed class CounterTests(DbFixture fixture)
{
    private const string Scope = "test.quota";

    [RepoFact(Need.ScratchDatabase)]
    public async Task A_reservation_counts_up_and_the_one_that_crosses_the_ceiling_is_refused_with_the_numbers()
    {
        var subject = DbFixture.Unique("s");
        await using var db = fixture.NewContext();
        await using var tx = await db.Database.BeginTransactionAsync();

        var first = await Counters.ReserveAsync(db, Scope, subject, 7, defaultLimit: 10, default);
        Assert.Equal(new CounterState(7, 10, 3), first);

        var refused = await Assert.ThrowsAsync<QuotaExceededException>(() => Counters.ReserveAsync(db, Scope, subject, 4, defaultLimit: 10, default));
        Assert.Equal((4L, 7L, 10L, 3L), (refused.Requested, refused.Used, refused.Limit, refused.Remaining));
        // Counter-assertion: the refusal left the counter alone, and an amount that fits is still accepted.
        Assert.Equal(new CounterState(7, 10, 3), await Counters.ReadAsync(db, Scope, subject, default));
        Assert.Equal(new CounterState(10, 10, 0), await Counters.ReserveAsync(db, Scope, subject, 3, defaultLimit: 10, default));
    }

    [RepoFact(Need.ScratchDatabase)]
    public async Task An_unbounded_counter_has_no_limit_and_no_remaining()
    {
        await using var db = fixture.NewContext();
        await using var tx = await db.Database.BeginTransactionAsync();
        Assert.Equal(new CounterState(5, null, null), await Counters.ReserveAsync(db, Scope, DbFixture.Unique("s"), 5, defaultLimit: null, default));
    }

    [RepoFact(Need.ScratchDatabase)]
    public async Task Ten_requests_racing_for_the_last_slots_get_exactly_the_slots_there_are()
    {
        var subject = DbFixture.Unique("race");
        var succeeded = 0;
        var refused = 0;

        await Task.WhenAll(Enumerable.Range(0, 20).Select(async _ =>
        {
            await using var db = fixture.NewContext();
            await using var tx = await db.Database.BeginTransactionAsync();
            try
            {
                await Counters.ReserveAsync(db, Scope, subject, 1, defaultLimit: 10, default);
                await tx.CommitAsync();
                Interlocked.Increment(ref succeeded);
            }
            catch (QuotaExceededException)
            {
                await tx.RollbackAsync();
                Interlocked.Increment(ref refused);
            }
        }));

        Assert.Equal(10, succeeded);
        Assert.Equal(10, refused);
        await using var check = fixture.NewContext();
        Assert.Equal(10, (await Counters.ReadAsync(check, Scope, subject, default)).Used);
    }

    [RepoFact(Need.ScratchDatabase)]
    public async Task A_release_gives_back_but_never_below_zero()
    {
        var subject = DbFixture.Unique("s");
        await using var db = fixture.NewContext();
        await using var tx = await db.Database.BeginTransactionAsync();
        await Counters.ReserveAsync(db, Scope, subject, 4, defaultLimit: 10, default);

        Assert.Equal(new CounterState(1, 10, 9), await Counters.ReleaseAsync(db, Scope, subject, 3, default));
        Assert.Equal(new CounterState(0, 10, 10), await Counters.ReleaseAsync(db, Scope, subject, 99, default));
        // A counter that was never created: nothing to give back, and no row appears.
        Assert.Equal(new CounterState(0, null, null), await Counters.ReleaseAsync(db, Scope, DbFixture.Unique("absent"), 1, default));
    }

    /// <summary>
    /// Node's comment on <c>configure</c> claims the opposite and is wrong about the schema it runs on: the database refuses a
    /// ceiling below the usage (<c>counters_within_limit</c>). This pins what the database does, so a future change to the
    /// migration shows up here instead of as a silent behaviour change.
    /// </summary>
    [RepoFact(Need.ScratchDatabase)]
    public async Task A_ceiling_below_what_is_used_is_refused_by_the_database()
    {
        var subject = DbFixture.Unique("s");
        await using (var db = fixture.NewContext())
        {
            await using var tx = await db.Database.BeginTransactionAsync();
            await Counters.ReserveAsync(db, Scope, subject, 8, defaultLimit: 10, default);
            await tx.CommitAsync();
        }

        await using (var db = fixture.NewContext())
        {
            await using var tx = await db.Database.BeginTransactionAsync();
            var inner = await Assert.ThrowsAsync<Npgsql.PostgresException>(() => Counters.ConfigureAsync(db, Scope, subject, limit: 5, windowStart: null, windowEnds: null, default));
            Assert.Equal(("23514", "counters_within_limit"), (inner.SqlState, inner.ConstraintName));
        }

        // Counter-assertions: lowering to exactly the usage, or raising, is fine, so it is the "below" that is refused.
        await using var ok = fixture.NewContext();
        await using var okTx = await ok.Database.BeginTransactionAsync();
        Assert.Equal(new CounterState(8, 8, 0), await Counters.ConfigureAsync(ok, Scope, subject, 8, null, null, default));
        Assert.Equal(new CounterState(8, 20, 12), await Counters.ConfigureAsync(ok, Scope, subject, 20, null, null, default));
    }

    [RepoFact(Need.ScratchDatabase)]
    public async Task A_reservation_outside_a_transaction_is_an_error_because_its_lock_would_last_one_statement()
    {
        await using var db = fixture.NewContext();
        var subject = DbFixture.Unique("s");

        await Assert.ThrowsAsync<InvalidOperationException>(() => Counters.ReserveAsync(db, Scope, subject, 1, 10, default));
        await Assert.ThrowsAsync<InvalidOperationException>(() => Counters.ReleaseAsync(db, Scope, subject, 1, default));
        await Assert.ThrowsAsync<InvalidOperationException>(() => Counters.ConfigureAsync(db, Scope, subject, 1, null, null, default));
        // Counter-assertion: the unlocked read, which is for display only, is allowed anywhere, and nothing was created above.
        Assert.Equal(new CounterState(0, null, null), await Counters.ReadAsync(db, Scope, subject, default));
    }

    [RepoFact(Need.ScratchDatabase)]
    public async Task A_negative_amount_is_refused()
    {
        await using var db = fixture.NewContext();
        await using var tx = await db.Database.BeginTransactionAsync();
        await Assert.ThrowsAnyAsync<ArgumentOutOfRangeException>(() => Counters.ReserveAsync(db, Scope, DbFixture.Unique("s"), -1, 10, default));
    }
}
