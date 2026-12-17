namespace Gwc.Server.Platform.Budgets;

/// <summary>
/// Per-dependency outbound budgets in milliseconds: timeout layer 3 of <c>contracts/resilience.md</c>. A copy of Node's
/// <c>OUTBOUND</c> (<c>server/src/config/budgets.ts</c>); <c>BudgetGateTests</c> compares it to the recorded
/// <c>contracts-generated/config-tables.json</c>, so a drift is a failing test and not a quiet difference.
/// </summary>
public static class OutboundBudgets
{
    public static IReadOnlyDictionary<string, int> Ms { get; } = new Dictionary<string, int>(StringComparer.Ordinal)
    {
        ["payments"] = 8_000,
        // SMSGlobal has been seen taking ~4.2 s to accept a message; 5 s left no room, and a send past it was refused while the SMS still went out.
        ["sms"] = 10_000,
        ["mail"] = 10_000,
        ["geocoding"] = 3_000,
        ["redis"] = 250,
        ["mediaImage"] = 6_000,
        // Transcoding is a queued job, so it is deliberately absent from every route class's Calls.
        ["mediaVideoJob"] = 300_000,
        // An embedding call plus a generation call, both made by PostgreSQL through pgai. The rule does not care which process opens the socket.
        ["ragEmbed"] = 5_000,
        ["ragGenerate"] = 20_000,
        // Push providers are called only by the push jobs, never inside a request; listed so their breakers have a declared timeout.
        ["pushExpo"] = 10_000,
        ["pushFcm"] = 10_000,
    };
}
