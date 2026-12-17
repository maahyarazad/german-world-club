using Gwc.Server.Platform.Gates;

namespace Gwc.Server.Platform.Budgets;

/// <summary>
/// For every route class, <c>Σ(outbound budgets it may incur) &lt; its handler deadline &lt; REQUEST_TIMEOUT_MS</c> (FR-033). Violating it
/// inverts the failure: the caller gives up first, retries, and the retry lands while the original is still running, which is how a slow
/// dependency becomes an outage. Checked at boot, by the process, not by review. <c>health</c> is exempt from the two inequalities: a probe
/// must answer even when the rest of the server is configured badly, and it declares no calls.
/// </summary>
public static class BudgetGate
{
    public static IReadOnlyList<string> Problems(int requestTimeoutMs, IEnumerable<RouteClass>? classes = null, IReadOnlyDictionary<string, int>? outbound = null)
    {
        outbound ??= OutboundBudgets.Ms;
        var problems = new List<string>();
        foreach (var c in classes ?? RouteClasses.All)
        {
            var unknown = false;
            foreach (var call in c.Calls)
            {
                if (outbound.ContainsKey(call)) continue;
                problems.Add($"route class \"{c.Name}\" calls unknown dependency \"{call}\"");
                unknown = true;
            }
            if (string.Equals(c.Name, RouteClasses.Health.Name, StringComparison.Ordinal) || unknown) continue;

            var sum = c.Calls.Sum(call => outbound[call]);
            if (sum >= c.DeadlineMs)
                problems.Add($"route class \"{c.Name}\": outbound budgets add up to {sum} ms, which is not under its deadline of {c.DeadlineMs} ms (calls: {(c.Calls.Count == 0 ? "none" : string.Join(", ", c.Calls))}); the caller would give up before the server does");
            if (c.DeadlineMs >= requestTimeoutMs)
                problems.Add($"route class \"{c.Name}\": deadline {c.DeadlineMs} ms is not under REQUEST_TIMEOUT_MS ({requestTimeoutMs} ms)");
        }
        return problems;
    }

    /// <exception cref="BootRefusedException">Naming every class that breaks the rule.</exception>
    public static void Verify(int requestTimeoutMs, IEnumerable<RouteClass>? classes = null, IReadOnlyDictionary<string, int>? outbound = null)
    {
        var problems = Problems(requestTimeoutMs, classes, outbound);
        if (problems.Count > 0) throw new BootRefusedException("BudgetGate", problems);
    }
}
