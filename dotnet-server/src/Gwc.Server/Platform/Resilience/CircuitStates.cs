using System.Collections.Concurrent;

namespace Gwc.Server.Platform.Resilience;

/// <summary>
/// The state of each dependency's breaker, for readiness (<c>circuits</c> in <c>/health/ready</c>: an operator reading it sees an unwell dependency without a log
/// dive). Written by the callbacks <see cref="DependencyPipelines"/> hooks into each breaker. A dependency never called is "closed", as in Node.
/// </summary>
public sealed class CircuitStates
{
    private readonly ConcurrentDictionary<string, string> _states = new(StringComparer.Ordinal);

    public void Set(string dependency, string state) => _states[dependency] = state;

    public IReadOnlyDictionary<string, string> Snapshot(IEnumerable<string>? declared = null)
    {
        var result = new SortedDictionary<string, string>(StringComparer.Ordinal);
        foreach (var name in declared ?? Dependencies.All.Select(static p => p.Name)) result[name] = "closed";
        foreach (var (name, state) in _states) result[name] = state;
        return result;
    }

    public bool AnyOpen => _states.Values.Any(static s => s == "open");
}
