using DispatchR;
using DispatchR.Abstractions.Send;
using FluentValidation;
using GermanWorldClub.Shared.Contracts;
using Gwc.Server.Platform.Cqrs;
using Gwc.Server.Platform.Cqrs.Behaviors;
using Gwc.Server.Platform.Persistence;
using Gwc.Server.Tests.Fixtures;
using Gwc.Server.Tests.Repo;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging;
using Xunit;

namespace Gwc.Server.Tests.Cqrs;

/// <summary>
/// The CQRS layer against the real behaviours and a real transaction. These assert what spike S2 proved about DispatchR, on the
/// platform's own pipeline (<c>spike-results.md</c> S2): one scoped context, one transaction, the order, and "persisted before told".
/// </summary>
[Collection("scratch database")]
public sealed class CqrsPipelineTests(DbFixture fixture)
{
    private ServiceProvider Build(CapturedLogs? logs = null)
    {
        var services = new ServiceCollection();
        services.AddLogging(b => { b.SetMinimumLevel(LogLevel.Debug); if (logs is not null) b.AddProvider(logs); });
        services.AddSingleton(TimeProvider.System);
        services.AddSingleton(fixture);
        services.AddScoped<Probe>();
        services.AddDbContext<GwcDbContext>(o => PersistenceModule.Configure(o, fixture.DataSource));
        services.AddScoped<IValidator<ValidatedCommand>, ValidatedCommandValidator>();
        services.AddCqrs(options =>
        {
            options.Assemblies.Add(typeof(CqrsPipelineTests).Assembly);
            options.IncludeHandlers =
            [
                typeof(RecordRowHandler), typeof(ReadRowHandler), typeof(NestRowHandler), typeof(ValidatedCommandHandler),
                typeof(RowRecordedObserver), typeof(RowRecordedFailing),
            ];
        });
        return services.BuildServiceProvider(new ServiceProviderOptions { ValidateScopes = true, ValidateOnBuild = true });
    }

    private static string NewPath(string prefix = "/cqrs") => $"{prefix}-{Guid.NewGuid():N}";

    private async Task<bool> ExistsAsync(string path)
    {
        await using var db = fixture.NewContext();
        return await db.LegacyRedirects.AnyAsync(r => r.LegacyPath == path);
    }

    private async Task CleanAsync(params string[] paths)
    {
        await using var db = fixture.NewContext();
        await db.LegacyRedirects.Where(r => paths.Contains(r.LegacyPath)).ExecuteDeleteAsync();
    }

    [RepoFact(Need.ScratchDatabase)]
    public async Task A_command_runs_inside_one_transaction_with_tracking_on_and_savepoints_off_and_a_query_does_not()
    {
        var path = NewPath();
        await using var provider = Build();
        try
        {
            await using var scope = provider.CreateAsyncScope();
            var probe = scope.ServiceProvider.GetRequiredService<Probe>();
            var mediator = scope.ServiceProvider.GetRequiredService<IMediator>();

            var written = await mediator.Send(new RecordRow(path), CancellationToken.None);
            Assert.True(written.IsSuccess);
            Assert.True(probe.InTransaction);
            Assert.Equal(QueryTrackingBehavior.TrackAll, probe.Tracking);
            Assert.False(probe.Savepoints);
            Assert.Same(scope.ServiceProvider.GetRequiredService<GwcDbContext>(), probe.HandlerContext);
            Assert.True(await ExistsAsync(path));

            // Counter-assertion: a query, in its own scope, sees the committed row and none of the command's transaction settings.
            await using var queryScope = provider.CreateAsyncScope();
            var queryProbe = queryScope.ServiceProvider.GetRequiredService<Probe>();
            var found = await queryScope.ServiceProvider.GetRequiredService<IMediator>().Send(new ReadRow(path), CancellationToken.None);
            Assert.Equal("/target", found.Value);
            Assert.False(queryProbe.InTransaction);
            Assert.Equal(QueryTrackingBehavior.NoTracking, queryProbe.Tracking);
        }
        finally { await CleanAsync(path); }
    }

    [RepoFact(Need.ScratchDatabase)]
    public async Task The_pipeline_is_logging_then_validation_then_transaction_then_the_handler()
    {
        await using var provider = Build();
        await using var scope = provider.CreateAsyncScope();

        object? link = scope.ServiceProvider.GetRequiredService<IRequestHandler<RecordRow, ValueTask<Result<string>>>>();
        var chain = new List<string>();
        while (link is not null)
        {
            chain.Add(link.GetType().Name.Split('`')[0]);
            link = link.GetType().GetProperty("NextPipeline")?.GetValue(link);
        }

        Assert.Equal(["LoggingBehavior", "ValidationBehavior", "TransactionBehavior", "RecordRowHandler"], chain);
    }

    [RepoFact(Need.ScratchDatabase)]
    public async Task A_refusal_rolls_back_a_fault_rolls_back_and_a_refusal_that_keeps_its_changes_commits()
    {
        var refused = NewPath("/refused"); var faulted = NewPath("/fault"); var kept = NewPath("/kept"); var fine = NewPath("/fine");
        await using var provider = Build();
        try
        {
            await using var scope = provider.CreateAsyncScope();
            var mediator = scope.ServiceProvider.GetRequiredService<IMediator>();

            var refusal = await mediator.Send(new RecordRow(refused, How.Refuse), CancellationToken.None);
            Assert.True(refusal.IsFailure);
            Assert.Equal(Problems.Conflict.Type, refusal.Problem!.Type);
            Assert.False(await ExistsAsync(refused));

            await Assert.ThrowsAsync<InvalidOperationException>(async () => await mediator.Send(new RecordRow(faulted, How.Fault), CancellationToken.None));
            Assert.False(await ExistsAsync(faulted));

            var keeping = await mediator.Send(new RecordRow(kept, How.RefuseKeeping), CancellationToken.None);
            Assert.True(keeping.IsFailure);
            Assert.True(await ExistsAsync(kept), "KeepingChanges commits the write and still answers the refusal");

            // Counter-assertion: a success commits, so the three absences above are the rollback and not a broken write.
            await mediator.Send(new RecordRow(fine), CancellationToken.None);
            Assert.True(await ExistsAsync(fine));
        }
        finally { await CleanAsync(refused, faulted, kept, fine); }
    }

    [RepoFact(Need.ScratchDatabase)]
    public async Task A_notification_is_published_after_the_commit_and_sees_the_row_from_another_connection()
    {
        var path = NewPath();
        await using var provider = Build();
        try
        {
            await using var scope = provider.CreateAsyncScope();
            var probe = scope.ServiceProvider.GetRequiredService<Probe>();

            await scope.ServiceProvider.GetRequiredService<IMediator>().Send(new RecordRow(path, Notify: true), CancellationToken.None);

            Assert.Equal(["handler", "notified(visible=True)"], probe.Events);
        }
        finally { await CleanAsync(path); }
    }

    [RepoFact(Need.ScratchDatabase)]
    public async Task A_refusal_or_a_fault_publishes_nothing()
    {
        var refused = NewPath("/refused"); var faulted = NewPath("/fault");
        await using var provider = Build();
        try
        {
            await using var scope = provider.CreateAsyncScope();
            var probe = scope.ServiceProvider.GetRequiredService<Probe>();
            var mediator = scope.ServiceProvider.GetRequiredService<IMediator>();

            await mediator.Send(new RecordRow(refused, How.Refuse, Notify: true), CancellationToken.None);
            await Assert.ThrowsAsync<InvalidOperationException>(async () => await mediator.Send(new RecordRow(faulted, How.Fault, Notify: true), CancellationToken.None));

            Assert.DoesNotContain(probe.Events, e => e.StartsWith("notified", StringComparison.Ordinal));
        }
        finally { await CleanAsync(refused, faulted); }
    }

    [RepoFact(Need.ScratchDatabase)]
    public async Task A_notification_that_fails_does_not_undo_or_fail_the_command_and_is_logged()
    {
        var path = NewPath("/boom");
        var logs = new CapturedLogs();
        await using var provider = Build(logs);
        try
        {
            await using var scope = provider.CreateAsyncScope();

            var result = await scope.ServiceProvider.GetRequiredService<IMediator>().Send(new RecordRow(path, Notify: true), CancellationToken.None);

            Assert.True(result.IsSuccess, "the sender is told the message was accepted");
            Assert.True(await ExistsAsync(path), "and it stays persisted");
            Assert.Contains(logs.Lines, l => l.Level == LogLevel.Warning && l.Message.Contains("CQRS_NOTIFICATION_FAILED RowRecorded", StringComparison.Ordinal));
        }
        finally { await CleanAsync(path); }
    }

    [RepoFact(Need.ScratchDatabase)]
    public async Task A_command_sent_from_a_handler_joins_the_outer_transaction_so_the_outer_refusal_undoes_it()
    {
        var outer = NewPath("/outer"); var inner = NewPath("/inner"); var kept = NewPath("/kept-inner");
        await using var provider = Build();
        try
        {
            await using var scope = provider.CreateAsyncScope();
            var mediator = scope.ServiceProvider.GetRequiredService<IMediator>();

            await mediator.Send(new NestRow(outer, inner, How.Refuse), CancellationToken.None);
            Assert.False(await ExistsAsync(inner), "the inner command committed nothing of its own");

            // Counter-assertion: with an outer success the inner row is there.
            await mediator.Send(new NestRow(outer, kept), CancellationToken.None);
            Assert.True(await ExistsAsync(kept));
        }
        finally { await CleanAsync(outer, inner, kept); }
    }

    [RepoFact(Need.ScratchDatabase)]
    public async Task A_failing_validator_answers_validation_failed_with_wire_paths_and_never_runs_the_handler()
    {
        await using var provider = Build();
        await using var scope = provider.CreateAsyncScope();
        var probe = scope.ServiceProvider.GetRequiredService<Probe>();
        var mediator = scope.ServiceProvider.GetRequiredService<IMediator>();

        var refused = await mediator.Send(new ValidatedCommand(null, new Inner(null)), CancellationToken.None);

        var body = Assert.IsType<ValidationProblemResponse>(refused.Problem);
        Assert.Equal(Problems.ValidationFailed.Type, body.Type);
        Assert.Equal(["confirm/fromCityId", "name"], body.Errors.Select(e => e.Path).Order(StringComparer.Ordinal).ToArray());
        Assert.All(body.Errors, e => Assert.Equal("Required", e.Message));
        Assert.Equal(0, probe.ValidatedRuns);

        // Counter-assertion: valid input runs the handler once.
        var accepted = await mediator.Send(new ValidatedCommand("x", new Inner("berlin")), CancellationToken.None);
        Assert.True(accepted.IsSuccess);
        Assert.Equal(1, probe.ValidatedRuns);
    }

    [RepoFact(Need.ScratchDatabase)]
    public async Task The_log_names_the_request_and_the_outcome_and_never_what_the_request_carried()
    {
        var path = NewPath("/logged");
        var logs = new CapturedLogs();
        await using var provider = Build(logs);
        try
        {
            await using var scope = provider.CreateAsyncScope();
            var mediator = scope.ServiceProvider.GetRequiredService<IMediator>();

            await mediator.Send(new RecordRow(path, Secret: "hunter2-correct-horse"), CancellationToken.None);
            await mediator.Send(new RecordRow(NewPath("/refused"), How.Refuse), CancellationToken.None);
            await Assert.ThrowsAsync<InvalidOperationException>(async () => await mediator.Send(new RecordRow(NewPath("/fault"), How.Fault), CancellationToken.None));

            var text = string.Join("\n", logs.Lines.Select(l => l.Message));
            Assert.Contains("CQRS_REQUEST RecordRow ok in", text, StringComparison.Ordinal);
            Assert.Contains($"CQRS_REQUEST RecordRow {Problems.Conflict.Type} in", text, StringComparison.Ordinal);
            Assert.Contains("CQRS_REQUEST RecordRow fault in", text, StringComparison.Ordinal);
            Assert.DoesNotContain("hunter2", text, StringComparison.Ordinal);
            Assert.DoesNotContain(path, text, StringComparison.Ordinal);
        }
        finally { await CleanAsync(path); }
    }

    [Theory]
    [InlineData("Name", "name")]
    [InlineData("Confirm.FromCityId", "confirm/fromCityId")]
    [InlineData("Items[0].Name", "items/0/name")]
    [InlineData("Grid[1][2]", "grid/1/2")]
    [InlineData("", "")]
    public void FluentValidation_property_names_become_the_paths_clients_already_read(string property, string wire) =>
        Assert.Equal(wire, ValidationPath.From(property));
}
