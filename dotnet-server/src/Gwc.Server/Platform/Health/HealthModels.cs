using System.Text.Json.Serialization;

namespace Gwc.Server.Platform.Health;

public sealed record LivenessResponse(string Status, int Pid);

public sealed record DependencyCheck(
    bool Ok,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] string? Error = null,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] string? Skipped = null);

public sealed record MigrationCheck(
    bool Ok,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] IReadOnlyList<string>? Pending = null,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] string? Error = null);

public sealed record ReadinessDependencies(DependencyCheck Database, DependencyCheck Redis, MigrationCheck Migrations, IReadOnlyDictionary<string, string> Circuits, bool Shedding);

public sealed record ReadinessResponse(string Status, bool Draining, ReadinessDependencies Dependencies);

/// <summary>
/// Set when shutdown begins (<c>beginDraining</c> in Node), BEFORE the drain itself, so readiness fails first and the load balancer stops routing work into a process
/// that has stopped accepting it (FR-046).
/// </summary>
public sealed class DrainState
{
    private volatile bool _draining;
    public bool IsDraining => _draining;
    public void Begin() => _draining = true;
}
