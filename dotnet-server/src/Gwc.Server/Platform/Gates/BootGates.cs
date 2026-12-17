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
    /// <summary>
    /// Runs every gate in order: <see cref="PostureGate"/> (an endpoint without a posture, the <c>validateAuthConfig</c> rules, JSON types registered), then
    /// <see cref="Budgets.BudgetGate"/> (the sum of a class's outbound calls is under its deadline, which is under the request timeout; health exempt), then
    /// <see cref="Resilience.DependencyGate"/> (every outbound dependency has a declared outage behaviour). Each throws <see cref="BootRefusedException"/>
    /// naming what is wrong, never a value.
    /// </summary>
    public static void Run(WebApplication app)
    {
        ArgumentNullException.ThrowIfNull(app);
        PostureGate.Verify(app);
        Budgets.BudgetGate.Verify(app.Services.GetRequiredService<Config.GwcOptions>().RequestTimeoutMs);
        Resilience.DependencyGate.Verify(app.Services.GetRequiredService<Resilience.DeclaredDependencies>().Policies);
    }
}
