using Microsoft.EntityFrameworkCore;
using Gwc.Server.Platform.Persistence.Sql;

namespace Gwc.Server.Platform.Persistence;

/// <summary>A counter after a read, a reservation or a release. <c>Limit</c> and <c>Remaining</c> are null when the counter is unbounded.</summary>
public sealed record CounterState(long Used, long? Limit, long? Remaining);

/// <summary>Raised when a reservation would cross the ceiling. Carries the numbers; the endpoint turns it into a 422 (a quota, not a rate limit).</summary>
public sealed class QuotaExceededException(string scope, string subject, long requested, long used, long limit)
    : Exception($"Quota \"{scope}\" exceeded for {subject}: {used} + {requested} > {limit}")
{
    public string Scope { get; } = scope;
    public string Subject { get; } = subject;
    public long Requested { get; } = requested;
    public long Used { get; } = used;
    public long Limit { get; } = limit;
    public long Remaining { get; } = Math.Max(0, limit - used);
}

/// <summary>Named scopes, so a typo is a compile error and not a silent new counter.</summary>
public static class CounterScopes
{
    public const string StoredBytes = "media.stored_bytes";

    /// <summary>
    /// How many listings one member may have live at once (008 FR-021). A business quota, not a rate limit: retrying changes
    /// nothing until the member withdraws something, which is why exceeding it is 422 and not 429.
    /// </summary>
    public const string MarketplaceListings = "marketplace.listings";
}

/// <summary>
/// The transactional counter primitive (<c>server/src/db/counters.ts</c>, FR-043). Every business quota (stored bytes, listings,
/// invitations, event capacity) is built on this and on nothing else, never on the rate limiter: a quota must be exact
/// under concurrency, survive a Redis flush and be auditable, and the rate limiter is none of those.
/// <para>
/// The whole mechanism is a row lock taken BEFORE <c>used</c> is read, inside the caller's transaction, which serialises
/// concurrent reservations of one subject so two requests cannot both read 9-of-10 and both proceed. So every call here must
/// run in the transaction that also does the reserved work, or the reservation commits and the work does not. That is
/// checked: a call outside a transaction throws rather than lock a row for the length of its own statement.
/// </para>
/// </summary>
public static class Counters
{
    /// <summary>Reads without locking. For display only: by the time the caller acts the value may have moved, so anything that gates on the number must <see cref="ReserveAsync"/>.</summary>
    public static async Task<CounterState> ReadAsync(GwcDbContext db, string scope, string subject, CancellationToken cancellationToken)
    {
        var rows = await db.Database
            .SqlQuery<Row>($"""SELECT used AS "Used", limit_value AS "LimitValue" FROM counters WHERE scope = {scope} AND subject = {subject}""")
            .ToListAsync(cancellationToken);
        return rows.Count == 0 ? new CounterState(0, null, null) : State(rows[0]);
    }

    /// <summary>
    /// Sets a counter's ceiling and window, creating the row if needed. A ceiling below what is already USED is refused by the
    /// database (<c>23514</c>, <c>counters_within_limit</c>: "a counter must not sit above its own ceiling"), exactly as Node's
    /// <c>configure</c> is refused. Node's comment on that function says the opposite ("lowering a limit below what is already
    /// used is allowed"); migration <c>010_counters.sql</c> does not allow it, and the database is what both servers run
    /// against, so the database is what this follows. Release usage first, or the caller handles the refusal.
    /// </summary>
    public static async Task<CounterState> ConfigureAsync(GwcDbContext db, string scope, string subject, long? limit,
        DateTimeOffset? windowStart, DateTimeOffset? windowEnds, CancellationToken cancellationToken)
    {
        InTransaction.Require(db.Database, "A counter change");
        var rows = await db.Database.SqlQuery<Row>($"""
            INSERT INTO counters (scope, subject, used, limit_value, window_start, window_ends)
            VALUES ({scope}, {subject}, 0, {limit}, {windowStart}, {windowEnds})
            ON CONFLICT (scope, subject) DO UPDATE
              SET limit_value = EXCLUDED.limit_value,
                  window_start = EXCLUDED.window_start,
                  window_ends = EXCLUDED.window_ends,
                  updated_at = now()
            RETURNING used AS "Used", limit_value AS "LimitValue"
            """).ToListAsync(cancellationToken);
        return State(rows[0]);
    }

    /// <summary>
    /// Reserves <paramref name="amount"/> against a bounded counter under a row lock. <paramref name="defaultLimit"/> applies
    /// when the row does not exist yet, so a caller need not seed every subject before first use; null means unbounded.
    /// Returns the state AFTER the reservation.
    /// </summary>
    /// <exception cref="QuotaExceededException">The reservation would cross the ceiling.</exception>
    public static async Task<CounterState> ReserveAsync(GwcDbContext db, string scope, string subject, long amount, long? defaultLimit, CancellationToken cancellationToken)
    {
        ArgumentOutOfRangeException.ThrowIfNegative(amount);
        InTransaction.Require(db.Database, "A counter reservation");

        // Create-if-absent AND lock, in one statement. DO UPDATE with a no-op write rather than DO NOTHING: DO NOTHING returns
        // no row on conflict, which would leave the common path (the row already exists) unlocked.
        var current = (await db.Database.SqlQuery<Row>($"""
            INSERT INTO counters (scope, subject, used, limit_value)
            VALUES ({scope}, {subject}, 0, {defaultLimit})
            ON CONFLICT (scope, subject) DO UPDATE SET updated_at = counters.updated_at
            RETURNING used AS "Used", limit_value AS "LimitValue"
            """).ToListAsync(cancellationToken))[0];

        if (current.LimitValue is { } limit && current.Used + amount > limit)
            throw new QuotaExceededException(scope, subject, amount, current.Used, limit);

        var after = (await db.Database.SqlQuery<Row>($"""
            UPDATE counters SET used = used + {amount}, updated_at = now()
            WHERE scope = {scope} AND subject = {subject}
            RETURNING used AS "Used", limit_value AS "LimitValue"
            """).ToListAsync(cancellationToken))[0];
        return State(after);
    }

    /// <summary>
    /// Gives <paramref name="amount"/> back, clamped at zero rather than allowed to go negative. A double release is a bug, but
    /// one that must not leave a counter that hands out free capacity forever, and the CHECK would turn a bookkeeping slip
    /// into a failed user action.
    /// </summary>
    public static async Task<CounterState> ReleaseAsync(GwcDbContext db, string scope, string subject, long amount, CancellationToken cancellationToken)
    {
        InTransaction.Require(db.Database, "A counter release");
        var rows = await db.Database.SqlQuery<Row>($"""
            UPDATE counters SET used = GREATEST(0, used - {amount}), updated_at = now()
            WHERE scope = {scope} AND subject = {subject}
            RETURNING used AS "Used", limit_value AS "LimitValue"
            """).ToListAsync(cancellationToken);
        return rows.Count == 0 ? new CounterState(0, null, null) : State(rows[0]);
    }

    private static CounterState State(Row row) =>
        new(row.Used, row.LimitValue, row.LimitValue is { } limit ? Math.Max(0, limit - row.Used) : null);

    /// <summary>The shape of a <c>RETURNING</c>; the columns are aliased to these names because <c>SqlQuery</c> maps by name.</summary>
    private sealed record Row(long Used, long? LimitValue);
}
