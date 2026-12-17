using System.Text;
using Gwc.ModelTool;

internal static class Program
{
    /// <summary>Relative to the dotnet-server directory.</summary>
    public const string ModelDirectory = "src/Gwc.Server/Generated/Model/";

    private const string Usage = """
        usage: Gwc.ModelTool <refresh|check> [--root <dotnet-server directory>]

          refresh  scaffolds the EF model from the database named by DATABASE_URL and writes src/Gwc.Server/Generated/Model/
          check    regenerates in memory and compares byte for byte with what is committed (exit 1 when they differ)

        DATABASE_URL must name a database that contains 'test' or 'scratch'. Only the schema is read.
        """;

    public static async Task<int> Main(string[] args)
    {
        try
        {
            if (args.Length == 0 || args[0] is not ("refresh" or "check")) { await Console.Error.WriteLineAsync(Usage); return 64; }
            var root = ResolveRoot(args);
            var (files, summary) = await ModelGenerator.GenerateAsync(DatabaseTarget.FromEnvironment(), CancellationToken.None);
            return args[0] == "refresh" ? Refresh(root, files, summary) : Check(root, files, summary);
        }
        catch (RefusedException e)
        {
            await Console.Error.WriteLineAsync("refused: " + e.Message);
            return 2;
        }
        catch (Exception e) when (e is InvalidOperationException or IOException or Npgsql.NpgsqlException)
        {
            // The message is ours or the driver's, and neither carries the connection string.
            await Console.Error.WriteLineAsync("model tool failed: " + e.Message);
            return 1;
        }
    }

    private static string ResolveRoot(string[] args)
    {
        var i = Array.IndexOf(args, "--root");
        if (i >= 0)
        {
            if (i + 1 >= args.Length) throw new RefusedException("--root needs a directory.");
            return Path.GetFullPath(args[i + 1]);
        }
        foreach (var start in new[] { Directory.GetCurrentDirectory(), AppContext.BaseDirectory })
            for (var dir = new DirectoryInfo(start); dir is not null; dir = dir.Parent)
                if (File.Exists(Path.Combine(dir.FullName, "Gwc.slnx"))) return dir.FullName;
        throw new RefusedException("no Gwc.slnx found above the current directory; pass --root.");
    }

    private static int Refresh(string root, IReadOnlyList<GeneratedFile> files, GenerationSummary summary)
    {
        var wanted = files.ToDictionary(f => f.Path, f => f.Content, StringComparer.Ordinal);
        var directory = Path.Combine(root, ModelDirectory);
        Directory.CreateDirectory(directory);

        var removed = 0;
        foreach (var existing in Directory.EnumerateFiles(directory, "*", SearchOption.AllDirectories))
        {
            var relative = ModelDirectory + Path.GetRelativePath(directory, existing).Replace('\\', '/');
            if (wanted.ContainsKey(relative)) continue;
            File.Delete(existing);
            removed++;
            Console.WriteLine("removed stale " + relative);
        }

        var changed = 0;
        foreach (var (path, content) in wanted)
        {
            var target = Path.Combine(root, path);
            var bytes = new UTF8Encoding(false).GetBytes(content);
            if (File.Exists(target) && File.ReadAllBytes(target).AsSpan().SequenceEqual(bytes)) continue;
            File.WriteAllBytes(target, bytes);
            changed++;
        }
        Console.WriteLine($"refresh: {ModelGenerator.Describe(summary)}; {changed} written, {removed} removed");
        return 0;
    }

    private static int Check(string root, IReadOnlyList<GeneratedFile> files, GenerationSummary summary)
    {
        var problems = new List<string>();
        var wanted = files.ToDictionary(f => f.Path, f => f.Content, StringComparer.Ordinal);
        foreach (var (path, content) in wanted.OrderBy(kv => kv.Key, StringComparer.Ordinal))
        {
            var target = Path.Combine(root, path);
            if (!File.Exists(target)) { problems.Add($"missing:  {path} is generated but is not in the tree (run `refresh`)"); continue; }
            if (!File.ReadAllBytes(target).AsSpan().SequenceEqual(new UTF8Encoding(false).GetBytes(content)))
                problems.Add($"stale:    {path} differs from what the database now produces (run `refresh`)");
        }
        var directory = Path.Combine(root, ModelDirectory);
        if (Directory.Exists(directory))
            foreach (var existing in Directory.EnumerateFiles(directory, "*", SearchOption.AllDirectories).Order(StringComparer.Ordinal))
            {
                var relative = ModelDirectory + Path.GetRelativePath(directory, existing).Replace('\\', '/');
                if (!wanted.ContainsKey(relative)) problems.Add($"extra:    {relative} is in the tree but the tool does not produce it");
            }

        if (problems.Count > 0)
        {
            Console.Error.WriteLine($"model check FAILED: {problems.Count} problem(s)");
            foreach (var p in problems) Console.Error.WriteLine("  " + p);
            return 1;
        }
        Console.WriteLine($"model check ok: {ModelGenerator.Describe(summary)}; the tree is byte-identical");
        return 0;
    }
}
