using Xunit;

namespace Gwc.Server.Tests.Repo;

/// <summary>
/// Makes `dotnet test` itself enforce the repository rules (spec SC-009 and FR-021; constitution 5.0.0 Principle I,
/// the generated constants equal @gwc/contracts). Each test has a counter-assertion, because a check that cannot fail
/// proves nothing.
/// </summary>
public sealed class TouchBoundaryTests
{
    private static string Script(string name) => Path.Combine(RepoPaths.DotnetServer, "tools", name);

    [RepoFact(Need.Git | Need.RecordedBase)]
    public async Task The_branch_changes_only_what_it_is_allowed_to()
    {
        Needs.Require(Need.Git | Need.RecordedBase);
        var result = await Shell.RunAsync("bash", [Script("check-touch-boundary.sh")], RepoPaths.GitRoot!, new Dictionary<string, string?> { ["CI"] = Needs.IsCi ? "1" : null });
        Assert.True(result.ExitCode == 0, result.ToString());
        Assert.DoesNotContain("SKIPPED", result.Output);
    }

    [RepoFact(Need.None)]
    public async Task The_boundary_script_can_fail()
    {
        // Counter-assertion: the script's own suite builds throwaway repositories in which a forbidden path IS touched
        // and requires the script to refuse each one. If the script were changed to always pass, that suite goes red.
        var result = await Shell.RunAsync("bash", [Script("check-touch-boundary.test.sh")], RepoPaths.DotnetServer);
        Assert.True(result.ExitCode == 0, result.ToString());
        Assert.Contains("all ", result.Output);
        Assert.Contains("cases hold", result.Output);
    }
}

public sealed class ExportFreshnessTests
{
    private static readonly string[] ManagedFolders = ["contracts-generated", Path.Combine("src", "Gwc.Server", "Generated")];

    [RepoFact(Need.NodeModules)]
    public async Task Generated_files_equal_what_the_generators_produce_now()
    {
        Needs.Require(Need.NodeModules);
        var result = await Shell.RunAsync("npm", ["run", "--silent", "export:check"], RepoPaths.Parity);
        Assert.True(result.ExitCode == 0, "A generated file is stale: run `npm run export` in dotnet-server/parity.\n" + result);
    }

    [RepoFact(Need.NodeModules)]
    public async Task A_stale_generated_file_is_caught()
    {
        Needs.Require(Need.NodeModules);
        var copy = Directory.CreateTempSubdirectory("gwc-export-copy-").FullName;
        try
        {
            foreach (var folder in ManagedFolders) CopyDirectory(Path.Combine(RepoPaths.DotnetServer, folder), Path.Combine(copy, folder));

            // The copy starts fresh (otherwise the assertion below would pass for the wrong reason)...
            var fresh = await Shell.RunAsync("node", [Path.Combine("export", "run-all.ts"), "--check", "--root", copy], RepoPaths.Parity);
            Assert.True(fresh.ExitCode == 0, "the untouched copy should be fresh:\n" + fresh);

            // ...and one changed byte in one constant makes it fail, naming the file.
            var target = Path.Combine(copy, "src", "Gwc.Server", "Generated", "Constants.g.cs");
            File.WriteAllText(target, File.ReadAllText(target).Replace("86400", "86401", StringComparison.Ordinal));
            var stale = await Shell.RunAsync("node", [Path.Combine("export", "run-all.ts"), "--check", "--root", copy], RepoPaths.Parity);
            Assert.NotEqual(0, stale.ExitCode);
            Assert.Contains("Constants.g.cs", stale.Output);
        }
        finally
        {
            Directory.Delete(copy, recursive: true);
        }
    }

    private static void CopyDirectory(string from, string to)
    {
        foreach (var file in Directory.EnumerateFiles(from, "*", SearchOption.AllDirectories))
        {
            var target = Path.Combine(to, Path.GetRelativePath(from, file));
            Directory.CreateDirectory(Path.GetDirectoryName(target)!);
            File.Copy(file, target);
        }
    }
}

public sealed class ModelFreshnessTests
{
    private static readonly string ToolProject = Path.Combine(RepoPaths.DotnetServer, "tools", "Gwc.ModelTool", "Gwc.ModelTool.csproj");

    private static Task<ShellResult> Check(string root) =>
        Shell.RunAsync("dotnet", ["run", "--project", ToolProject, "--no-launch-profile", "--", "check", "--root", root], RepoPaths.DotnetServer);

    [RepoFact(Need.ScratchDatabase)]
    public async Task The_generated_model_equals_what_the_scratch_database_produces()
    {
        Needs.Require(Need.ScratchDatabase);
        var result = await Check(RepoPaths.DotnetServer);
        Assert.True(result.ExitCode == 0, "The EF model is stale: apply Node's migrations to the scratch database and run `dotnet run --project tools/Gwc.ModelTool -- refresh`.\n" + result);
    }

    [RepoFact(Need.ScratchDatabase)]
    public async Task A_stale_model_file_is_caught()
    {
        Needs.Require(Need.ScratchDatabase);
        var copy = Directory.CreateTempSubdirectory("gwc-model-copy-").FullName;
        try
        {
            var source = Path.Combine(RepoPaths.DotnetServer, "src", "Gwc.Server", "Generated", "Model");
            var target = Path.Combine(copy, "src", "Gwc.Server", "Generated", "Model");
            Directory.CreateDirectory(target);
            foreach (var file in Directory.EnumerateFiles(source)) File.Copy(file, Path.Combine(target, Path.GetFileName(file)));

            var fresh = await Check(copy);
            Assert.True(fresh.ExitCode == 0, "the untouched copy should be fresh:\n" + fresh);

            var member = Path.Combine(target, "Member.g.cs");
            File.WriteAllText(member, File.ReadAllText(member) + "// tampered\n");
            var stale = await Check(copy);
            Assert.Equal(1, stale.ExitCode);
            Assert.Contains("Member.g.cs", stale.Output);
        }
        finally
        {
            Directory.Delete(copy, recursive: true);
        }
    }
}

public sealed class GitIgnoreTests
{
    // Every one of these must be ignored by dotnet-server's OWN .gitignore: the folder is meant to stand on its own, and
    // a secret that is ignored only because the repository root says so is one move away from being committed.
    public static readonly TheoryData<string> Secrets = new()
    {
        "dotnet-server/.env",
        "dotnet-server/.env.production",
        "dotnet-server/src/Gwc.Server/key.pem",
        "dotnet-server/german-world-club-x.json",
        "dotnet-server/x-firebase-adminsdk-y.json",
        "dotnet-server/.seed-credentials.md",
        "dotnet-server/file_storage/original/abc",
    };

    // Counter-assertion: the file must not be so greedy that it hides what has to be committed.
    public static readonly TheoryData<string> Committed = new()
    {
        "dotnet-server/.env.example",
        "dotnet-server/Directory.Build.props",
        "dotnet-server/src/Gwc.Server/Program.cs",
        "dotnet-server/deploy/.gitkeep",
        "dotnet-server/contracts-generated/problems.json",
    };

    [RepoFact(Need.Git)]
    public void The_ignore_file_exists_where_it_is_claimed() =>
        Assert.True(File.Exists(Path.Combine(RepoPaths.DotnetServer, ".gitignore")));

    [Theory, MemberData(nameof(Secrets))]
    public async Task A_secret_is_ignored_by_dotnet_servers_own_file(string path)
    {
        if (RepoPaths.GitRoot is null) { Needs.Require(Need.Git); return; }
        var result = await Shell.RunAsync("git", ["check-ignore", "-v", "--no-index", path], RepoPaths.GitRoot);
        Assert.True(result.ExitCode == 0, $"{path} is NOT ignored.\n{result}");
        // Output is "<source>:<line>:<pattern><TAB><path>". `-v` also prints a NEGATED pattern that matched last, and
        // then the path is not ignored whatever the exit code says, so read the pattern.
        var fields = result.Output.Replace('\\', '/').Split('\t')[0].Split(':', 3);
        Assert.Equal("dotnet-server/.gitignore", fields[0]);
        Assert.False(fields[2].StartsWith('!'), $"{path} is un-ignored by {fields[2]}.");
    }

    [Theory, MemberData(nameof(Committed))]
    public async Task A_file_that_belongs_in_git_is_not_ignored(string path)
    {
        if (RepoPaths.GitRoot is null) { Needs.Require(Need.Git); return; }
        // No -v here: without it git reports only paths that really are ignored, and a negated pattern is not one.
        var result = await Shell.RunAsync("git", ["check-ignore", "--no-index", path], RepoPaths.GitRoot);
        Assert.True(result.ExitCode == 1, $"{path} is ignored but must be committed.\n{result}");
    }
}
