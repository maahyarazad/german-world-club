using System.Diagnostics;
using Gwc.Server.Generated.Model;
using Microsoft.EntityFrameworkCore;

namespace Gwc.Server.Platform.Persistence;

/// <summary>
/// Pays the one-off cost of EF Core before the first request does. Measured on a debug build: 0.7 s to build the model and
/// 0.6 s for the first query, which no member should wait for. A hosted service's <c>StartAsync</c> finishes before Kestrel
/// is asked to listen, and <see cref="Completed"/> is there for <c>/health/ready</c> to read as well.
/// </summary>
public sealed class ModelWarmUp(IServiceScopeFactory scopes, ILogger<ModelWarmUp> log) : IHostedService
{
    /// <summary>True once the model is built and the first query has been ATTEMPTED, whether or not it reached the database.</summary>
    public bool Completed { get; private set; }

    /// <summary>False when the database could not be reached at boot. That is reported, not fatal: readiness reports it too.</summary>
    public bool FirstQuerySucceeded { get; private set; }

    public async Task StartAsync(CancellationToken cancellationToken)
    {
        await using var scope = scopes.CreateAsyncScope();
        var db = scope.ServiceProvider.GetRequiredService<GwcDbContext>();

        var clock = Stopwatch.StartNew();
        _ = db.Model; // builds the model: no database needed
        var modelMs = clock.ElapsedMilliseconds;

        clock.Restart();
        try
        {
            // A LINQ query on a tiny table, not SELECT 1: what is expensive is compiling the first query, not the round trip.
            _ = await db.Cities.OrderBy(c => c.Id).Select(c => c.Id).Take(1).ToListAsync(cancellationToken);
            FirstQuerySucceeded = true;
            log.LogInformation("EF Core warmed up: model {ModelMs} ms, first query {QueryMs} ms", modelMs, clock.ElapsedMilliseconds);
        }
        catch (Exception e) when (e is not OperationCanceledException)
        {
            // The exception type only: its message can carry the host and database names.
            log.LogWarning("EF Core model built in {ModelMs} ms but the first query failed ({Reason}); the database is not reachable yet", modelMs, e.GetType().Name);
        }
        Completed = true;
    }

    public Task StopAsync(CancellationToken cancellationToken) => Task.CompletedTask;
}
