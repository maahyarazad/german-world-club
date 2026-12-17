using Gwc.Server.Generated.Model;
using Gwc.Server.Platform.Budgets;
using Gwc.Server.Platform.Config;
using Gwc.Server.Platform.Errors;
using Gwc.Server.Platform.Http;
using Gwc.Server.Platform.Persistence;
using Gwc.Server.Tests.Envelope;
using Gwc.Server.Tests.Fixtures;
using Gwc.Server.Tests.Repo;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Http;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging.Abstractions;
using Npgsql;
using Xunit;

namespace Gwc.Server.Tests.ServerFaults;

/// <summary>Feature 012: an unexpected fault leaves a row keyed on the request id the member was shown, and the recorder can never make anything worse. Ports <c>server/tests/server-faults/</c>.</summary>
[Collection("scratch database")]
public sealed class RecorderTests(DbFixture fixture)
{
    private const string Email = "anna.schmidt@example.de";
    private const string Token = "rt_8fK2mQ9xLp4vN7wZ3bY6cH1dJ5gT0sRa";

    private static GwcOptions Options(int perMinute = 60) => GwcOptions.Parse(name => new Dictionary<string, string?>
    {
        ["DATABASE_URL"] = "postgres://u:p@h/d_test",
        ["SERVER_FAULTS_PER_MINUTE"] = perMinute.ToString(System.Globalization.CultureInfo.InvariantCulture),
    }.GetValueOrDefault(name));

    private ServerFaultRecorder Recorder(int perMinute = 60, TimeProvider? time = null, NpgsqlDataSource? dataSource = null) =>
        new(new GwcDbContextFactory(dataSource ?? fixture.DataSource), Options(perMinute), time ?? TimeProvider.System, NullLogger<ServerFaultRecorder>.Instance);

    private static string NewRequestId() => Ulid();

    private static string Ulid() => new UlidFactory(TimeProvider.System).Next();

    private static ServerFaultInput Fault(string requestId, string route = "/probe/boom/{id}", string message = "boom", string? stack = null) => new(
        RequestId: requestId, ClientRequestId: "client-abc-123", Method: "GET", Route: route, Status: 500,
        ErrorName: "InvalidOperationException", ErrorCode: null, Message: message, Stack: stack, PrincipalKind: null, PrincipalId: null);

    private async Task<ServerFault?> RowAsync(string requestId)
    {
        await using var db = fixture.NewContext();
        return await db.ServerFaults.AsNoTracking().SingleOrDefaultAsync(f => f.RequestId == requestId);
    }

    [RepoFact(Need.ScratchDatabase)]
    public async Task A_fault_is_stored_keyed_on_the_request_id_with_its_fingerprint_and_instance()
    {
        var recorder = Recorder();
        var id = NewRequestId();

        await recorder.Record(Fault(id, stack: "   at Gwc.Server.Features.X.Handler.Handle() in /a/H.cs:line 3"));

        var row = await RowAsync(id);
        Assert.NotNull(row);
        Assert.Equal("client-abc-123", row.ClientRequestId);
        Assert.Equal("GET", row.Method);
        Assert.Equal("/probe/boom/{id}", row.Route);
        Assert.Equal(500, row.Status);
        Assert.Equal("InvalidOperationException", row.ErrorName);
        Assert.Matches("^[0-9a-f]{64}$", row.Fingerprint);
        Assert.False(string.IsNullOrWhiteSpace(row.InstanceId));
    }

    [RepoFact(Need.ScratchDatabase)]
    public async Task The_free_text_is_scrubbed_and_cut_to_its_cap()
    {
        var recorder = Recorder();
        var id = NewRequestId();

        await recorder.Record(Fault(id, message: $"lookup failed for {Email} with {Token}" + new string('x', 5000),
            stack: $"   at Gwc.Server.A.B() in /x.cs:line 1\n   caused by {Email}"));

        var row = (await RowAsync(id))!;
        Assert.DoesNotContain(Email, row.Message, StringComparison.Ordinal);
        Assert.DoesNotContain(Token, row.Message, StringComparison.Ordinal);
        Assert.DoesNotContain(Email, row.Stack!, StringComparison.Ordinal);
        Assert.Contains("lookup failed for", row.Message, StringComparison.Ordinal);
        Assert.True(row.Message.Length <= 2000);
    }

    [RepoFact(Need.ScratchDatabase)]
    public async Task A_dead_database_changes_nothing_for_the_caller_and_the_task_does_not_fault()
    {
        // Port 1 refuses at once. The caller is handed a task that completes without an exception, which is the whole contract.
        await using var dead = NpgsqlDataSource.Create("Host=127.0.0.1;Port=1;Database=gwc_scratch_dead;Username=x;Password=y;Timeout=1;Pooling=false");
        var recorder = Recorder(dataSource: dead);

        var task = recorder.Record(Fault(NewRequestId()));
        await task;

        Assert.True(task.IsCompletedSuccessfully);
        Assert.Null(await RowAsync("not-there"));
    }

    [RepoFact(Need.ScratchDatabase)]
    public async Task Beyond_the_per_minute_cap_faults_are_counted_and_the_count_is_written_additively()
    {
        var clock = new ManualClock(new DateTimeOffset(2026, 12, 17, 10, 0, 5, TimeSpan.Zero));
        var recorder = Recorder(perMinute: 3, time: clock);
        var ids = Enumerable.Range(0, 5).Select(_ => NewRequestId()).ToArray();

        foreach (var id in ids) await recorder.Record(Fault(id));
        await recorder.DrainAsync();

        var stored = 0;
        foreach (var id in ids) if (await RowAsync(id) is not null) stored++;
        Assert.Equal(3, stored);

        var before = await SuppressedAsync(clock.GetUtcNow());
        await recorder.FlushSuppressionsAsync();
        Assert.Equal(before + 2, await SuppressedAsync(clock.GetUtcNow()));

        // A second flush with nothing pending adds nothing: the count is taken, not copied.
        await recorder.FlushSuppressionsAsync();
        Assert.Equal(before + 2, await SuppressedAsync(clock.GetUtcNow()));
    }

    [RepoFact(Need.ScratchDatabase)]
    public async Task A_new_minute_starts_a_new_budget_and_writes_the_old_minutes_count()
    {
        var clock = new ManualClock(new DateTimeOffset(2026, 12, 17, 11, 0, 5, TimeSpan.Zero));
        var recorder = Recorder(perMinute: 1, time: clock);
        var first = NewRequestId();
        var second = NewRequestId();
        var third = NewRequestId();
        var minuteOne = clock.GetUtcNow();

        await recorder.Record(Fault(first));
        await recorder.Record(Fault(second));
        await recorder.DrainAsync();
        var before = await SuppressedAsync(minuteOne);

        clock.Advance(TimeSpan.FromMinutes(1));
        await recorder.Record(Fault(third));
        await recorder.DrainAsync();

        Assert.NotNull(await RowAsync(first));
        Assert.Null(await RowAsync(second));
        Assert.NotNull(await RowAsync(third));
        Assert.Equal(before + 1, await SuppressedAsync(minuteOne));
    }

    private async Task<int> SuppressedAsync(DateTimeOffset at)
    {
        var minute = new DateTime(at.Year, at.Month, at.Day, at.Hour, at.Minute, 0, DateTimeKind.Utc);
        await using var db = fixture.NewContext();
        return await db.ServerFaultSuppressions.AsNoTracking().Where(s => s.Minute == minute).SumAsync(s => s.Suppressed);
    }

    // ------------------------------------------------------------------ through the real server

    private KestrelFixture Server() => new KestrelFixture()
        .WithSetting("DATABASE_URL", Environment.GetEnvironmentVariable("DATABASE_URL"))
        .WithServices(static s => s.AddTestJson())
        .WithTestEndpoints(static app =>
        {
            app.MapGet("/test/boom/{id}", static (string id) => Throw(id)).Declare(Posture.Public(), RouteClasses.PublicPage);
            app.MapGet("/test/refused/{status:int}", static (int status) => Results.StatusCode(status)).Declare(Posture.Public(), RouteClasses.PublicPage);
        });

    private static IResult Throw(string id) => throw new InvalidOperationException($"boom {id} for {Email}");

    [RepoFact(Need.ScratchDatabase)]
    public async Task An_unexpected_fault_on_the_real_server_is_recorded_under_the_id_the_caller_was_shown()
    {
        await using var server = await Server().StartAsync();
        using var request = new HttpRequestMessage(HttpMethod.Get, "/test/boom/42?secret=" + Token);
        request.Headers.TryAddWithoutValidation("x-request-id", "client-abc-123");

        using var response = await server.Client.SendAsync(request);
        var shown = response.Headers.GetValues("x-request-id").Single();
        await server.Services.GetRequiredService<ServerFaultRecorder>().DrainAsync();

        var row = await RowAsync(shown);
        Assert.NotNull(row);
        Assert.Equal("client-abc-123", row.ClientRequestId);
        // The pattern, never the URL: no path value and no query string.
        Assert.Equal("/test/boom/{id}", row.Route);
        Assert.DoesNotContain(Token, $"{row.Route}{row.Message}{row.Stack}", StringComparison.Ordinal);
        Assert.DoesNotContain(Email, row.Message, StringComparison.Ordinal);
    }

    [RepoFact(Need.ScratchDatabase)]
    public async Task Refusals_and_deliberate_answers_leave_no_record()
    {
        // Counter-assertion for the test above: a recorder that stored every error response would pass it too.
        await using var server = await Server().StartAsync();
        var ids = new List<string>();
        foreach (var path in new[] { "/no/such/route", "/test/refused/403", "/test/refused/404", "/test/refused/429", "/test/refused/503" })
        {
            using var response = await server.Client.GetAsync(path);
            ids.Add(response.Headers.GetValues("x-request-id").Single());
        }
        await server.Services.GetRequiredService<ServerFaultRecorder>().DrainAsync();

        foreach (var id in ids) Assert.Null(await RowAsync(id));
    }
}
