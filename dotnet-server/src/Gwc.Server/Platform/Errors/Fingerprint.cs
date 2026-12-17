using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;

namespace Gwc.Server.Platform.Errors;

/// <summary>
/// Which fault is this? (feature 012, research R5.) The same bug must group together across deploys, so nothing that shifts on an unrelated
/// edit goes in: no line numbers, no message (messages embed ids, and the scrub makes them lossy). What remains is the error's identity,
/// where the request was going, and the first frame of OUR code. Port of <c>fingerprint.ts</c>; the stack format is a .NET one, so a
/// fingerprint is stable within this server and is not expected to equal a Node server's for the same bug.
/// </summary>
public static partial class Fingerprint
{
    // "   at Gwc.Server.Features.Threads.Compose.Handler.Handle(Request r, CancellationToken ct) in /x/Handler.cs:line 120"
    [GeneratedRegex(@"^\s*at (Gwc\.Server\.[^(\s]+)", RegexOptions.CultureInvariant)]
    private static partial Regex AppFrame();

    // Compiler-generated names carry an ordinal that moves when an unrelated lambda is added above: <Handle>d__12, <>c__DisplayClass3_0.
    [GeneratedRegex(@"__[0-9]+(_[0-9]+)*", RegexOptions.CultureInvariant)]
    private static partial Regex Ordinal();

    /// <summary>The first stack frame inside <c>Gwc.Server</c>, as a stable method name: no parameters, no file, no line.</summary>
    public static string FirstAppFrame(string? stack)
    {
        if (string.IsNullOrEmpty(stack)) return "";
        foreach (var line in stack.Split('\n'))
        {
            var m = AppFrame().Match(line);
            if (m.Success) return Ordinal().Replace(m.Groups[1].Value, "__");
        }
        return "";
    }

    public static string Of(string errorName, string? errorCode, string method, string? route, string? stack)
    {
        var parts = string.Join('|', errorName, errorCode ?? "", method, route ?? "", FirstAppFrame(stack));
        return Convert.ToHexStringLower(SHA256.HashData(Encoding.UTF8.GetBytes(parts)));
    }
}
