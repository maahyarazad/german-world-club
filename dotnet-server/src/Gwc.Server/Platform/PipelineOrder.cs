namespace Gwc.Server.Platform;

/// <summary>
/// The middleware sequence, as data (<c>research.md</c> D6, reconciled in T041 against what the Node server answers first). <see cref="Pipeline.Build"/>
/// applies a prefix-free subset of it, in this order, and <see cref="Problems"/> says what is wrong when it does not. The sequence is data so that
/// a test and the boot gate can read it; the order itself is the order of the lines in <c>Pipeline.cs</c>.
/// </summary>
public static class PipelineOrder
{
    /// <summary>Every slot, including the ones whose middleware a later task adds.</summary>
    public static readonly IReadOnlyList<string> Sequence =
    [
        "ForwardedHeaders",
        "RequestId",
        "RequestLogging",
        "ExceptionHandler",
        "SecurityHeaders",
        "Compression",
        "ETag",
        "LoadShedding",
        "Cors",
        "Csrf",
        "CanonicalOrigin",
        "LegacyRedirects",
        "HeadAsGet",
        "Routing",
        "CaseExactRoutes",
        "RequestTimeouts",
        "RateLimiter",
        "Authentication",
        "Authorization",
        "Endpoints",
    ];

    /// <summary>What is wrong with an applied list: a name that is not a slot, a repeat, or one out of order. Empty when it is a sub-sequence.</summary>
    public static IReadOnlyList<string> Problems(IReadOnlyList<string> applied)
    {
        ArgumentNullException.ThrowIfNull(applied);
        var problems = new List<string>();
        var seen = new HashSet<string>();
        var last = -1;
        foreach (var name in applied)
        {
            var index = Sequence.ToList().IndexOf(name);
            if (index < 0) { problems.Add($"{name} is not a slot in the pipeline order"); continue; }
            if (!seen.Add(name)) { problems.Add($"{name} is applied twice"); continue; }
            if (index < last) problems.Add($"{name} is applied after {Sequence[last]}, but the order puts it before");
            else last = index;
        }
        return problems;
    }
}
