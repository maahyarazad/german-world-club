using Gwc.Server.Generated;
using Gwc.Server.Generated.Model;
using Gwc.Server.Platform.Budgets;
using Gwc.Server.Platform.Http;
using Gwc.Server.Platform.Persistence;
using Gwc.Server.Platform.Resilience;
using Microsoft.EntityFrameworkCore;

namespace Gwc.Server.Platform.Health;

/// <summary>
/// Liveness and readiness, reported separately (FR-050; port of <c>server/src/ops/health.ts</c>). Liveness checks the process only: a liveness probe that fails on
/// a database blip causes a restart loop that turns a transient dependency problem into an outage. Readiness names each dependency, so a failure needs no log dive.
/// <c>circuits</c> and <c>shedding</c> are reported but do NOT make the instance unready, deliberately: an open circuit means one dependency is unwell and the
/// instance still serves every route that does not touch it, and a process under pressure needs less traffic, not none (an unready instance gets restarted, not relieved).
/// Both routes are exempt from rate limiting (they declare no bucket) and from load shedding.
/// </summary>
public static class HealthEndpoints
{
    public static IEndpointRouteBuilder MapHealth(this IEndpointRouteBuilder routes)
    {
        var group = routes.MapGroup("/health");
        group.MapGet("/live", static () => new LivenessResponse("ok", Environment.ProcessId))
            .Declare(Posture.Public(), RouteClasses.Health)
            .Produces<LivenessResponse>(StatusCodes.Status200OK);
        group.MapGet("/ready", Ready)
            .Declare(Posture.Public(), RouteClasses.Health)
            .Produces<ReadinessResponse>(StatusCodes.Status200OK)
            .Produces<ReadinessResponse>(StatusCodes.Status503ServiceUnavailable);
        return routes;
    }

    private static async Task<IResult> Ready(GwcDbContext db, RedisStore redis, DrainState drain, CircuitStates circuits, IPressureSource pressure, PressureLimits limits, CancellationToken cancellationToken)
    {
        var database = await CheckDatabase(db, cancellationToken);
        var (redisOk, redisError, redisSkipped) = await redis.PingAsync(cancellationToken);
        var migrations = await CheckMigrations(db, cancellationToken);

        var dependencies = new ReadinessDependencies(
            database,
            new DependencyCheck(redisOk, redisError, redisSkipped),
            migrations,
            circuits.Snapshot(),
            LoadSheddingMiddleware.Which(pressure.Sample(), limits) is not null);

        // Ready fails as soon as draining begins, before the drain itself.
        var ready = !drain.IsDraining && database.Ok && redisOk && migrations.Ok;
        var body = new ReadinessResponse(ready ? "ready" : "not-ready", drain.IsDraining, dependencies);
        return Results.Json(body, statusCode: ready ? StatusCodes.Status200OK : StatusCodes.Status503ServiceUnavailable);
    }

    private static async Task<DependencyCheck> CheckDatabase(GwcDbContext db, CancellationToken cancellationToken)
    {
        try
        {
            await db.Database.SqlQuery<int>($"SELECT 1 AS \"Value\"").ToListAsync(cancellationToken);
            return new DependencyCheck(true);
        }
        catch (Exception e) when (e is not OperationCanceledException)
        {
            // The type, never the message: a driver message can carry a host name or a statement.
            return new DependencyCheck(false, e.GetType().Name);
        }
    }

    /// <summary>The migrations Node's runner applies against what <c>schema_migrations</c> records; the .NET server never migrates (the schema is Node's SQL).</summary>
    private static async Task<MigrationCheck> CheckMigrations(GwcDbContext db, CancellationToken cancellationToken)
    {
        try
        {
            var applied = (await db.Database.SqlQuery<string>($"SELECT filename AS \"Value\" FROM schema_migrations").ToListAsync(cancellationToken)).ToHashSet(StringComparer.Ordinal);
            var pending = ExpectedMigrations.Files.Where(f => !applied.Contains(f)).ToList();
            return new MigrationCheck(pending.Count == 0, pending);
        }
        catch (Exception e) when (e is not OperationCanceledException)
        {
            return new MigrationCheck(false, Error: e.GetType().Name);
        }
    }
}
