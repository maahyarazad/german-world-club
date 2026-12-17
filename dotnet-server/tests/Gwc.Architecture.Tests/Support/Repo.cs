namespace Gwc.Architecture.Tests.Support;

/// <summary>Where the checked-in source is, found by walking up from the test binary to <c>Gwc.slnx</c>, so the tests run from any working directory.</summary>
internal static class Repo
{
    public static string Root { get; } = Locate();

    public static string Src => Path.Combine(Root, "src", "Gwc.Server");

    private static string Locate()
    {
        for (var dir = new DirectoryInfo(AppContext.BaseDirectory); dir is not null; dir = dir.Parent)
            if (File.Exists(Path.Combine(dir.FullName, "Gwc.slnx"))) return dir.FullName;
        throw new InvalidOperationException("Gwc.slnx was not found above " + AppContext.BaseDirectory + ": the architecture tests read the source tree and cannot run from a copy of the binaries alone.");
    }
}
