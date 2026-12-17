namespace Gwc.Server.Tests.Repo;

/// <summary>Where the repository's folders are, found from the test assembly instead of assumed from the working directory.</summary>
internal static class RepoPaths
{
    /// <summary>The <c>dotnet-server</c> directory: the nearest ancestor that holds <c>Gwc.slnx</c>.</summary>
    public static string DotnetServer { get; } = FindUp("Gwc.slnx", isDirectory: false)
        ?? throw new InvalidOperationException("Gwc.slnx was not found above " + AppContext.BaseDirectory);

    public static string Parity => Path.Combine(DotnetServer, "parity");

    /// <summary>The git work tree that contains <c>dotnet-server</c>, or null when this folder was copied out without one.</summary>
    public static string? GitRoot { get; } = FindUp(".git", isDirectory: null, start: DotnetServer);

    private static string? FindUp(string name, bool? isDirectory, string? start = null)
    {
        for (var dir = new DirectoryInfo(start ?? AppContext.BaseDirectory); dir is not null; dir = dir.Parent)
        {
            var candidate = Path.Combine(dir.FullName, name);
            var found = isDirectory switch
            {
                true => Directory.Exists(candidate),
                false => File.Exists(candidate),
                null => Directory.Exists(candidate) || File.Exists(candidate), // a linked work tree has a .git FILE
            };
            if (found) return dir.FullName;
        }
        return null;
    }
}
