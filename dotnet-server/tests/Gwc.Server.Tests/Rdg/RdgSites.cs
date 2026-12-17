using System.Buffers.Binary;
using System.Text;
using System.Text.RegularExpressions;
using Gwc.Server.Tests.Repo;

namespace Gwc.Server.Tests.Rdg;

/// <summary>
/// Reads what the Request Delegate Generator compiled. Each interceptor it emits carries
/// <c>[InterceptsLocation(1, base64)]</c>, and the data is a 16-byte hash, the character offset of the intercepted call's name
/// (little-endian int32) and the file name in UTF-8. So "was this endpoint compiled by RDG" is "is there an interception at the
/// offset of its Map call", which is exact, and does not depend on a runtime marker the framework does not provide.
/// </summary>
internal static partial class RdgSites
{
    public readonly record struct Site(string File, int Offset);

    [GeneratedRegex(@"InterceptsLocationAttribute\(1, ""(?<data>[A-Za-z0-9+/=]+)""\)")]
    private static partial Regex Interception();

    // A call written with a leading dot: `group.MapGet(`, `app.MapMethods(`, `.Map(`. A declaration `static void Map(` is not one.
    [GeneratedRegex(@"\.(?<name>Map(?:Get|Post|Put|Patch|Delete|Methods)?)\(")]
    private static partial Regex MapCall();

    public static HashSet<Site> Intercepted(string generatedFile)
    {
        var sites = new HashSet<Site>();
        foreach (Match m in Interception().Matches(File.ReadAllText(generatedFile)))
        {
            var bytes = Convert.FromBase64String(m.Groups["data"].Value);
            var offset = BinaryPrimitives.ReadInt32LittleEndian(bytes.AsSpan(16, 4));
            sites.Add(new Site(Encoding.UTF8.GetString(bytes, 20, bytes.Length - 20), offset));
        }
        return sites;
    }

    /// <summary>Every <c>.Map*(</c> call in the source text, as the offset of the method name, which is where the generator anchors.</summary>
    public static List<Site> CallSites(string fileName, string source) =>
        [.. MapCall().Matches(source).Select(m => new Site(fileName, m.Groups["name"].Index))];

    /// <summary>The calls with no interception: each is a route RDG did NOT compile and the runtime reflection path would serve.</summary>
    public static List<string> NotIntercepted(string path, HashSet<Site> intercepted)
    {
        var source = File.ReadAllText(path);
        var name = Path.GetFileName(path);
        return [.. CallSites(name, source).Where(s => !intercepted.Contains(s)).Select(s => $"{name}:{LineOf(source, s.Offset)}")];
    }

    public static int LineOf(string source, int offset) => source.AsSpan(0, offset).Count('\n') + 1;

    /// <summary>The generator's output for a project, given its folder relative to <c>dotnet-server/</c> (<c>src/Gwc.Server</c>, <c>tests/Gwc.Server.Tests</c>).</summary>
    public static string GeneratedFileOf(string projectFolder)
    {
        var root = Path.Combine(RepoPaths.DotnetServer, projectFolder, "obj", "generated");
        var found = Directory.Exists(root)
            ? Directory.EnumerateFiles(root, "GeneratedRouteBuilderExtensions.g.cs", SearchOption.AllDirectories).FirstOrDefault()
            : null;
        return found ?? throw new FileNotFoundException($"The generator's output is not under {root}; EmitCompilerGeneratedFiles must be on for {projectFolder} and the project must have at least one Map call.");
    }
}
