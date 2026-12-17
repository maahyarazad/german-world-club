namespace Gwc.Server.Platform.Gates;

/// <summary>
/// A boot gate found something that must not reach a client, and the server refuses to start. It carries EVERY problem the gate
/// found, so one restart shows them all, and it names routes and classes, never values (a value may be a key).
/// </summary>
public sealed class BootRefusedException(string gate, IReadOnlyList<string> problems)
    : Exception($"{gate} refused to boot: {string.Join("; ", problems)}")
{
    public string Gate { get; } = gate;
    public IReadOnlyList<string> Problems { get; } = problems;
}

/// <summary>
/// The checks that run after the application is built and before it listens. "Three gates refuse to boot" (CLAUDE.md) is a property
/// of this one list: a route with no posture, a route class whose outbound budgets do not fit its deadline, a dependency with no
/// declared fallback. Each gate throws <see cref="BootRefusedException"/>; <c>Program</c> turns it into a non-zero exit.
/// </summary>
public static class BootGates
{
    /// <summary>Runs every gate in order. The gates are added by the tasks that own them, in this order:
    /// <c>PostureGate</c> (T076), <c>BudgetGate</c> (T071), <c>DependencyGate</c> (T0xx, resilience).</summary>
    public static void Run(WebApplication app)
    {
        ArgumentNullException.ThrowIfNull(app);
        // PostureGate.Verify(app);      T076: an endpoint without a posture, the validateAuthConfig rules, module and flag names, JSON types registered
        // BudgetGate.Verify();          T071: sum of a class's outbound calls < its deadline < RequestTimeoutMs, health exempt
        // DependencyGate.Verify(app);   resilience: every outbound dependency has a declared fallback
    }
}
