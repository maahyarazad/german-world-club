namespace Gwc.Server.Platform.Budgets;

/// <summary>
/// The deadline class of a route (<c>data-model.md</c> B2): how long a handler may run, and which outbound dependencies it may call
/// INLINE. The 17 classes are the static members of <see cref="RouteClasses"/>; a route says which one it is with
/// <c>Declare(posture, RouteClasses.MemberRead, ...)</c>. The budget rule <c>Σ(Calls) &lt; DeadlineMs &lt; REQUEST_TIMEOUT_MS</c> is checked
/// at boot by <see cref="BudgetGate"/>.
/// </summary>
public sealed record RouteClass
{
    public required string Name { get; init; }

    /// <summary>The handler deadline. Zero only for a class built by hand in a test that never reaches the gate.</summary>
    public int DeadlineMs { get; init; }

    /// <summary>The outbound dependencies (keys of <see cref="OutboundBudgets"/>) a request of this class may call inline.</summary>
    public IReadOnlyList<string> Calls { get; init; } = [];
}
