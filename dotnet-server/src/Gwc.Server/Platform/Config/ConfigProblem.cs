namespace Gwc.Server.Platform.Config;

/// <summary>One thing wrong with the configuration. It names the variable and the rule, and never the value: a value may be a key.</summary>
public sealed record ConfigProblem(string Variable, string Reason)
{
    public override string ToString() => $"{Variable}: {Reason}";
}

/// <summary>Thrown at boot. The process exits non-zero with every problem listed, so a fix does not take one restart per variable.</summary>
public sealed class ConfigurationRefusedException(IReadOnlyList<ConfigProblem> problems)
    : Exception("The configuration is refused: " + string.Join("; ", problems))
{
    public IReadOnlyList<ConfigProblem> Problems { get; } = problems;
}
