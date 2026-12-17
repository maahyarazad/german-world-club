using Gwc.Server.Platform.Gates;

namespace Gwc.Server.Platform.Resilience;

/// <summary>
/// At boot, every outbound dependency declares what happens while it is down (FR-037). Called by <c>BootGates.Run</c>, so an undeclared outage
/// behaviour prevents the process from starting rather than surfacing during an outage.
/// </summary>
public static class DependencyGate
{
    public static IReadOnlyList<string> Problems(IEnumerable<DependencyPolicy> policies)
    {
        ArgumentNullException.ThrowIfNull(policies);
        var problems = new List<string>();
        foreach (var p in policies)
        {
            if (!Enum.IsDefined(p.Unavailable)) problems.Add($"dependency \"{p.Name}\" declares no fallback behaviour");
            if (p.TimeoutMs <= 0) problems.Add($"dependency \"{p.Name}\" has an invalid timeout");
            if (p.ResetTimeout <= TimeSpan.Zero) problems.Add($"dependency \"{p.Name}\" has an invalid resetTimeout");
            if (string.IsNullOrWhiteSpace(p.Why)) problems.Add($"dependency \"{p.Name}\" does not say why: the table must stay reviewable");
        }
        return problems;
    }

    /// <exception cref="BootRefusedException">Naming every dependency that breaks the rule.</exception>
    public static void Verify(IEnumerable<DependencyPolicy>? policies = null)
    {
        var problems = Problems(policies ?? Dependencies.All);
        if (problems.Count > 0) throw new BootRefusedException("DependencyGate", problems);
    }
}
