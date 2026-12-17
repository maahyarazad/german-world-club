using Xunit;

namespace Gwc.Server.Tests.Repo;

/// <summary>What a repository check needs from the machine it runs on.</summary>
[Flags]
public enum Need
{
    None = 0,
    /// <summary>A git work tree around <c>dotnet-server</c>.</summary>
    Git = 1,
    /// <summary><c>tools/boundary-base.txt</c> names a commit.</summary>
    RecordedBase = 2,
    /// <summary><c>parity/node_modules</c> exists (<c>npm ci</c> was run).</summary>
    NodeModules = 4,
    /// <summary><c>DATABASE_URL</c> is set and names a database called test or scratch.</summary>
    ScratchDatabase = 8,
    /// <summary>A <c>redis-server</c> executable on the PATH (or named by <c>REDIS_SERVER_PATH</c>): the fixture starts its own, on a loopback port, and never touches another.</summary>
    Redis = 16,
}

internal static class Needs
{
    /// <summary>On a build server a missing prerequisite is a red build, never a green skip.</summary>
    public static bool IsCi { get; } = Environment.GetEnvironmentVariable("CI") is { Length: > 0 } ci && ci is not ("0" or "false");

    public static string? WhyNot(Need needs)
    {
        if (needs.HasFlag(Need.Git) && RepoPaths.GitRoot is null)
            return "there is no git work tree around dotnet-server (it was copied out of the repository)";
        if (needs.HasFlag(Need.RecordedBase) && !HasRecordedBase())
            return "tools/boundary-base.txt records no commit";
        if (needs.HasFlag(Need.NodeModules) && !Directory.Exists(Path.Combine(RepoPaths.Parity, "node_modules")))
            return "parity/node_modules is missing; run `npm ci` in dotnet-server/parity";
        if (needs.HasFlag(Need.ScratchDatabase) && !HasScratchDatabase())
            return "DATABASE_URL is not set to a database whose name contains 'test' or 'scratch'";
        if (needs.HasFlag(Need.Redis) && RedisServerPath() is null)
            return "no redis-server executable was found on the PATH (set REDIS_SERVER_PATH to use another)";
        return null;
    }

    /// <summary>The <c>redis-server</c> to start, or null. The fixtures start their OWN instance; an already-running Redis is never used.</summary>
    public static string? RedisServerPath()
    {
        if (Environment.GetEnvironmentVariable("REDIS_SERVER_PATH") is { Length: > 0 } named) return File.Exists(named) ? named : null;
        foreach (var directory in (Environment.GetEnvironmentVariable("PATH") ?? "").Split(Path.PathSeparator, StringSplitOptions.RemoveEmptyEntries))
        {
            var candidate = Path.Combine(directory, OperatingSystem.IsWindows() ? "redis-server.exe" : "redis-server");
            if (File.Exists(candidate)) return candidate;
        }
        return null;
    }

    /// <summary>Called first in a test body: a no-op when the needs are met, and the failure that CI sees when they are not.</summary>
    public static void Require(Need needs)
    {
        if (WhyNot(needs) is { } why) Assert.Fail("This check cannot run here: " + why + ". CI must provide it.");
    }

    private static bool HasRecordedBase()
    {
        var file = Path.Combine(RepoPaths.DotnetServer, "tools", "boundary-base.txt");
        return File.Exists(file) && File.ReadLines(file).Any(l => l.Trim() is { Length: > 0 } t && !t.StartsWith('#'));
    }

    private static bool HasScratchDatabase()
    {
        var url = Environment.GetEnvironmentVariable("DATABASE_URL");
        if (string.IsNullOrWhiteSpace(url) || !Uri.TryCreate(url, UriKind.Absolute, out var uri)) return false;
        var name = uri.AbsolutePath.TrimStart('/');
        return name.Contains("test", StringComparison.OrdinalIgnoreCase) || name.Contains("scratch", StringComparison.OrdinalIgnoreCase);
    }
}

/// <summary>
/// A <see cref="FactAttribute"/> that is skipped, with its reason in the test output, when the machine lacks something
/// the check needs, and that RUNS (and then fails) when <c>CI</c> is set. xunit 2 cannot skip from inside a test, and
/// every requirement here is a fact about the environment that does not change between discovery and execution.
/// </summary>
[AttributeUsage(AttributeTargets.Method)]
public sealed class RepoFactAttribute : FactAttribute
{
    public RepoFactAttribute(Need needs)
    {
        if (!Needs.IsCi && Needs.WhyNot(needs) is { } why) Skip = "SKIPPED, NOT PASSED: " + why + ".";
    }
}

/// <summary>The theory form of <see cref="RepoFactAttribute"/>: skipped, loudly, when the machine lacks something; run (and so failed) under CI.</summary>
[AttributeUsage(AttributeTargets.Method)]
public sealed class RepoTheoryAttribute : TheoryAttribute
{
    public RepoTheoryAttribute(Need needs)
    {
        if (!Needs.IsCi && Needs.WhyNot(needs) is { } why) Skip = "SKIPPED, NOT PASSED: " + why + ".";
    }
}
