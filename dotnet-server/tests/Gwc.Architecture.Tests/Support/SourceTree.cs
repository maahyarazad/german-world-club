namespace Gwc.Architecture.Tests.Support;

/// <summary>One checked-in source file, read once: its path under <c>src/Gwc.Server</c> (forward slashes), its text with comments blanked and its code with literals blanked too.</summary>
internal sealed record SourceFile(string Path, string Text)
{
    public string Uncommented => _uncommented ??= CSharpText.WithoutComments(Text);
    public string Code => _code ??= CSharpText.CodeOnly(Text);
    private string? _uncommented;
    private string? _code;

    public string Where(int offset) => $"{Path}:{CSharpText.LineOf(Text, offset)}";
}

internal static class SourceTree
{
    /// <summary>
    /// Every <c>.cs</c> file of the server project, except generated code (<c>Generated/</c>, owned by the model tool and compared with
    /// the database by its own check) and build output.
    /// </summary>
    public static IReadOnlyList<SourceFile> Server { get; } = Read(Repo.Src, excludeGenerated: true);

    /// <summary>
    /// The server, the tools and the server's own tests, with paths relative to the repository root of dotnet-server: for the rules that
    /// say "anywhere" (no migrations, no Dapper) rather than "in the server". The architecture tests themselves are left out: they have to
    /// name what they forbid.
    /// </summary>
    public static IReadOnlyList<SourceFile> Everywhere { get; } =
    [
        .. Read(Repo.Src, excludeGenerated: false).Select(f => f with { Path = "src/Gwc.Server/" + f.Path }),
        .. Read(Path.Combine(Repo.Root, "tools"), excludeGenerated: false).Select(f => f with { Path = "tools/" + f.Path }),
        .. Read(Path.Combine(Repo.Root, "tests", "Gwc.Server.Tests"), excludeGenerated: false).Select(f => f with { Path = "tests/Gwc.Server.Tests/" + f.Path }),
    ];

    public static IReadOnlyList<SourceFile> Read(string directory, bool excludeGenerated)
    {
        var files = new List<SourceFile>();
        foreach (var full in Directory.EnumerateFiles(directory, "*.cs", SearchOption.AllDirectories))
        {
            var relative = System.IO.Path.GetRelativePath(directory, full).Replace('\\', '/');
            if (relative.Split('/').Any(segment => segment is "obj" or "bin")) continue;
            if (excludeGenerated && relative.StartsWith("Generated/", StringComparison.Ordinal)) continue;
            files.Add(new SourceFile(relative, File.ReadAllText(full)));
        }
        return files.OrderBy(f => f.Path, StringComparer.Ordinal).ToList();
    }
}
