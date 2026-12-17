using System.Diagnostics.Metrics;
using Gwc.Server.Platform.Config;
using Gwc.Server.Platform.Persistence;
using Microsoft.EntityFrameworkCore;

namespace Gwc.Server.Platform.Errors;

/// <summary>An unexpected fault, as the shape the recorder accepts: never the request, never the exception object (feature 012, FR-004).</summary>
public sealed record ServerFaultInput(
    string RequestId,
    string? ClientRequestId,
    string Method,
    string? Route,
    int Status,
    string ErrorName,
    string? ErrorCode,
    string Message,
    string? Stack,
    string? PrincipalKind,
    string? PrincipalId);

/// <summary>Counters for what the recorder did, so "how many faults were lost" is a number and not a guess.</summary>
internal static class ServerFaultMetrics
{
    public static readonly Meter Meter = new("Gwc.Server");
    public static readonly Counter<long> Stored = Meter.CreateCounter<long>("gwc.server_faults.stored");
    public static readonly Counter<long> Suppressed = Meter.CreateCounter<long>("gwc.server_faults.suppressed");
    public static readonly Counter<long> Failed = Meter.CreateCounter<long>("gwc.server_faults.failed");
}

/// <summary>
/// The one writer of <c>server_faults</c> (feature 012, research R2 to R4), called by the exception handler for every request it answers with
/// the generic INTERNAL problem and never awaited there: the response is decided before recording starts and cannot wait on it. Everything it
/// does is about staying out of the way:
/// <list type="bullet">
/// <item><b>An allow-listed shape</b>, so bodies, headers, cookies and query strings cannot reach a row by accident; the two free-text fields
/// are scrubbed (<see cref="FaultScrubber"/>). Only the exception's own message and stack are used: a driver's extra fields (Npgsql's
/// <c>Detail</c>, which echoes values) are never copied.</item>
/// <item><b>Bounded.</b> At most <c>SERVER_FAULTS_PER_MINUTE</c> rows a minute and at most <see cref="MaxInFlight"/> inserts at once, because
/// the pool is small and a fault storm that took a connection per failing request would starve the requests that still work. Past either cap a
/// fault is counted, and the count is written once a minute.</item>
/// <item><b>It never throws and never rejects.</b> When the database is the cause the insert waits out its timeout and fails; the in-flight cap
/// turns everything behind it into an in-memory increment.</item>
/// </list>
/// </summary>
public sealed class ServerFaultRecorder(IDbContextFactory<GwcDbContext> contexts, GwcOptions options, TimeProvider time, ILogger<ServerFaultRecorder> logger)
{
    /// <summary>Two connections of the pool's ten: a fault storm never takes more than a fifth.</summary>
    public const int MaxInFlight = 2;
    private const int StatementTimeoutMs = 1000;
    private const int MessageMax = 2000;
    private const int StackMax = 8000;
    private const int NameMax = 100;
    private const int RouteMax = 300;
    private const long MinuteMs = 60_000;

    private readonly Lock _gate = new();
    private readonly string _instanceId = $"{Environment.MachineName}:{Environment.ProcessId}"[..Math.Min(200, $"{Environment.MachineName}:{Environment.ProcessId}".Length)];
    private readonly HashSet<Task> _pending = [];
    private long _windowMinute = time.GetUtcNow().ToUnixTimeMilliseconds() / MinuteMs;
    private int _storedThisMinute;
    private int _suppressedThisMinute;
    private int _inFlight;
    private long _warnedMinute = -1;

    /// <summary>Starts recording and returns a task that completes when it has settled. The caller does not await it; it never faults.</summary>
    public Task Record(ServerFaultInput fault)
    {
        ArgumentNullException.ThrowIfNull(fault);
        try
        {
            Task? flush = null;
            lock (_gate)
            {
                flush = RollWindow();
                if (_storedThisMinute >= options.ServerFaultsPerMinute || _inFlight >= MaxInFlight)
                {
                    _suppressedThisMinute++;
                    ServerFaultMetrics.Suppressed.Add(1);
                    return flush ?? Task.CompletedTask;
                }
                _storedThisMinute++;
                _inFlight++;
            }

            var errorName = Clip(string.IsNullOrEmpty(fault.ErrorName) ? "Error" : fault.ErrorName, NameMax)!;
            var errorCode = Clip(fault.ErrorCode, NameMax);
            var route = Clip(fault.Route, RouteMax);
            var row = fault with
            {
                Route = route,
                ErrorName = errorName,
                ErrorCode = errorCode,
                Message = FaultScrubber.Scrub(fault.Message, MessageMax),
                // Scrubbed to its cap. The fingerprint is computed below from the RAW stack: the scrub can only remove detail it ignores anyway.
                Stack = fault.Stack is null ? null : FaultScrubber.Scrub(fault.Stack, StackMax),
            };
            var fingerprint = Fingerprint.Of(errorName, errorCode, fault.Method, route, fault.Stack);
            return Track(InsertAsync(row, fingerprint));
        }
        catch (Exception e)
        {
            // Building the row failed (a pathological exception). Still never throw, and give back the slot that was taken.
            lock (_gate) { if (_inFlight > 0) _inFlight--; }
            ServerFaultMetrics.Failed.Add(1);
            logger.LogWarning(e, "SERVER_FAULT_NOT_RECORDED the fault could not be turned into a row");
            return Task.CompletedTask;
        }
    }

    /// <summary>Writes the pending suppression count now (the prune job's tick).</summary>
    public Task FlushSuppressionsAsync()
    {
        Task? rolled;
        (DateTime Minute, int Count) taken;
        lock (_gate)
        {
            rolled = RollWindow();
            taken = TakeSuppressed();
        }
        return Task.WhenAll(rolled ?? Task.CompletedTask, FlushAsync(taken));
    }

    /// <summary>Completes once every insert started so far has settled. Tests and shutdown.</summary>
    public async Task DrainAsync()
    {
        while (true)
        {
            Task[] snapshot;
            lock (_gate) snapshot = [.. _pending];
            if (snapshot.Length == 0) return;
            // Neither InsertAsync nor FlushAsync lets an exception out, so this cannot throw; it waits.
            await Task.WhenAll(snapshot);
        }
    }

    private async Task InsertAsync(ServerFaultInput row, string fingerprint)
    {
        try
        {
            await using var db = await contexts.CreateDbContextAsync();
            await using var transaction = await db.Database.BeginTransactionAsync();
            // SET LOCAL cannot take a bind parameter; the interpolation has no holes, so this is one constant statement.
            await db.Database.ExecuteSqlAsync($"SET LOCAL statement_timeout = 1000");
            await db.Database.ExecuteSqlAsync(
                $"""
                INSERT INTO server_faults
                  (request_id, client_request_id, method, route, status, error_name, error_code,
                   message, stack, principal_kind, principal_id, fingerprint, instance_id)
                VALUES
                  ({row.RequestId}, {row.ClientRequestId}, {row.Method}, {row.Route}, {(short)row.Status}, {row.ErrorName}, {row.ErrorCode},
                   {row.Message}, {row.Stack}, {row.PrincipalKind}, {row.PrincipalId}, {fingerprint}, {_instanceId})
                """);
            await transaction.CommitAsync();
            ServerFaultMetrics.Stored.Add(1);
        }
        catch (Exception e)
        {
            ServerFaultMetrics.Failed.Add(1);
            bool warn;
            lock (_gate)
            {
                // Warn once per failure burst, not once per fault: a dead database would otherwise double every fault's log volume at the worst time.
                warn = _warnedMinute != _windowMinute;
                _warnedMinute = _windowMinute;
            }
            if (warn) logger.LogWarning(e, "SERVER_FAULT_NOT_RECORDED request {RequestId}", row.RequestId);
        }
        finally
        {
            lock (_gate) _inFlight--;
        }
    }

    private async Task FlushAsync((DateTime Minute, int Count) taken)
    {
        if (taken.Count == 0) return;
        try
        {
            await using var db = await contexts.CreateDbContextAsync();
            // Additive on conflict: the (minute, instance) key is the deterministic reference, so a retried flush adds to the minute instead of duplicating it.
            await db.Database.ExecuteSqlAsync(
                $"""
                INSERT INTO server_fault_suppressions (minute, instance_id, suppressed)
                VALUES ({taken.Minute}, {_instanceId}, {taken.Count})
                ON CONFLICT (minute, instance_id)
                DO UPDATE SET suppressed = server_fault_suppressions.suppressed + EXCLUDED.suppressed
                """);
        }
        catch (Exception e)
        {
            ServerFaultMetrics.Failed.Add(1);
            logger.LogWarning(e, "SERVER_FAULT_SUPPRESSION_NOT_RECORDED {Suppressed} faults were counted but the count could not be written", taken.Count);
        }
    }

    /// <summary>Called under the lock. Returns the flush of the minute that just ended, if it had anything to write.</summary>
    private Task? RollWindow()
    {
        var minute = time.GetUtcNow().ToUnixTimeMilliseconds() / MinuteMs;
        if (minute == _windowMinute) return null;
        var flush = FlushUntracked(TakeSuppressed());
        _windowMinute = minute;
        _storedThisMinute = 0;
        return flush;
    }

    private Task? FlushUntracked((DateTime Minute, int Count) taken) => taken.Count == 0 ? null : Track(FlushAsync(taken));

    private (DateTime Minute, int Count) TakeSuppressed()
    {
        var count = _suppressedThisMinute;
        _suppressedThisMinute = 0;
        return (DateTimeOffset.FromUnixTimeMilliseconds(_windowMinute * MinuteMs).UtcDateTime, count);
    }

    private Task Track(Task work)
    {
        // Added BEFORE the continuation is attached, so a task that is already finished is still removed, and never left behind.
        lock (_gate) _pending.Add(work);
        _ = work.ContinueWith(static (t, state) => { var self = (ServerFaultRecorder)state!; lock (self._gate) self._pending.Remove(t); }, this, TaskScheduler.Default);
        return work;
    }

    private static string? Clip(string? value, int max) => value is null ? null : value.Length > max ? value[..max] : value;
}
