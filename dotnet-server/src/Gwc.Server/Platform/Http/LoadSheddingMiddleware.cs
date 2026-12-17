using GermanWorldClub.Api.Http;
using GermanWorldClub.Shared.Contracts;
using Microsoft.Extensions.Logging;

namespace Gwc.Server.Platform.Http;

/// <summary>What the server is under right now. A seam so a test can induce pressure; production reads the runtime (<see cref="RuntimePressure"/>).</summary>
public interface IPressureSource
{
    PressureSample Sample();
}

public readonly record struct PressureSample(long PendingWorkItems, long WorkingSetBytes, long GcHeapBytes);

public sealed class RuntimePressure : IPressureSource
{
    public PressureSample Sample() => new(ThreadPool.PendingWorkItemCount, Environment.WorkingSet, GC.GetTotalMemory(forceFullCollection: false));
}

/// <summary>The thresholds. Node's: 1.5 GiB resident, 1 GiB heap, and an event loop more than a second behind.</summary>
public sealed record PressureLimits(long MaxPendingWorkItems, long MaxWorkingSetBytes, long MaxGcHeapBytes)
{
    /// <summary>
    /// Node's <c>maxEventLoopDelay</c> of 1 s has no direct twin: .NET has no single event loop. The thread pool's queue is the same symptom (work is
    /// waiting for a thread that is not coming). The queue length is a HYPOTHESIS until it has been measured under <c>bench</c> load (spike S15, recorded
    /// in <c>spike-results.md</c>); it is deliberately generous so that a healthy burst is never shed.
    /// </summary>
    public static PressureLimits Default { get; } = new(MaxPendingWorkItems: 2_000, MaxWorkingSetBytes: 1_610_612_736, MaxGcHeapBytes: 1_073_741_824);
}

/// <summary>
/// Inbound load shedding (FR-045; port of <c>plugins/08-under-pressure.ts</c>): when the process is already behind, accepting more work makes every
/// request slower and finishes none sooner. Refusing quickly, with <c>Retry-After: 10</c>, leaves the queue shorter than it found it. The health
/// routes are exempt and the reason is not convenience: shedding a probe makes an orchestrator read a struggling instance as a dead one and kill it,
/// turning a recoverable slowdown into a restart.
/// </summary>
public sealed class LoadSheddingMiddleware(RequestDelegate next, IPressureSource pressure, PressureLimits limits, ILogger<LoadSheddingMiddleware> logger)
{
    public async Task InvokeAsync(HttpContext context)
    {
        if (IsExempt(context.Request.Path) || Which(pressure.Sample(), limits) is not { } type)
        {
            await next(context);
            return;
        }

        logger.LogWarning("LOAD_SHED {Pressure} on {Path}", type, context.Request.Path.Value);
        context.Response.StatusCode = Problems.ServiceUnavailable.Status;
        context.Response.Headers.RetryAfter = "10";
        await Problems.ServiceUnavailable.ToResult("The server is briefly overloaded. Please retry shortly.").ExecuteAsync(context);
    }

    internal static bool IsExempt(PathString path) =>
        path.Equals("/health/live", StringComparison.Ordinal) || path.Equals("/health/ready", StringComparison.Ordinal);

    /// <summary>The first limit crossed, by name, or null when there is no pressure. Also what readiness reports as <c>shedding</c>.</summary>
    public static string? Which(PressureSample sample, PressureLimits limits)
    {
        if (sample.PendingWorkItems > limits.MaxPendingWorkItems) return "threadPoolQueue";
        if (sample.WorkingSetBytes > limits.MaxWorkingSetBytes) return "rssBytes";
        if (sample.GcHeapBytes > limits.MaxGcHeapBytes) return "heapUsedBytes";
        return null;
    }
}
