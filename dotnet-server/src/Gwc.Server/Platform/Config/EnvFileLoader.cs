using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.Configuration.Memory;

namespace Gwc.Server.Platform.Config;

/// <summary>
/// Reads the host's <c>.env</c> the way the Node server does: with the parser behind
/// <c>node --env-file-if-exists=.env</c> (<c>util.parseEnv</c>). The file is shared with the Node server while the
/// two coexist, so a value must mean the same thing to both. <c>contracts-generated/vectors/env-file.json</c> records
/// what Node's parser does with 39 awkward inputs, and the tests hold this one to every result.
/// </summary>
public static class EnvFileLoader
{
    /// <summary>
    /// Node's rules, including the ones that look like bugs and are copied on purpose: a <c>#</c> anywhere in an unquoted
    /// value starts a comment, <c>\"</c> is not an escape, an unterminated quote keeps the quote and takes one line, and
    /// <c>\n</c> becomes a newline only inside double quotes. Every carriage return is dropped first.
    /// </summary>
    public static IReadOnlyDictionary<string, string> Parse(string text)
    {
        var result = new Dictionary<string, string>(StringComparer.Ordinal);
        var rest = text.Replace("\r", "", StringComparison.Ordinal).AsSpan();

        while (rest.Length > 0)
        {
            // Blank lines and comment lines.
            if (rest[0] is '\n' or '#') { rest = AfterLine(rest, 0); continue; }

            var stop = rest.IndexOfAny('=', '\n');
            if (stop < 0) break;
            if (rest[stop] == '\n') { rest = rest[(stop + 1)..]; continue; } // a line with no equals sign

            var key = rest[..stop].Trim().ToString();
            rest = rest[(stop + 1)..];
            if (key.StartsWith("export ", StringComparison.Ordinal)) key = key[7..].Trim();
            if (key.Length == 0) { rest = AfterLine(rest, 0); continue; }

            rest = rest.TrimStart(" \t");
            if (rest.Length == 0) { result[key] = ""; break; }

            var quote = rest[0];
            if (quote is '"' or '\'' or '`')
            {
                var close = rest[1..].IndexOf(quote);
                if (close >= 0)
                {
                    var value = rest.Slice(1, close).ToString();
                    // Node expands a backslash-n to a newline inside DOUBLE quotes only; that is how a PEM key fits on one line.
                    result[key] = quote == '"' ? value.Replace("\\n", "\n", StringComparison.Ordinal) : value;
                    rest = AfterLine(rest, close + 2);
                    continue;
                }
                // No closing quote: the whole line, quote included, is the value.
                var eol = rest.IndexOf('\n');
                result[key] = (eol < 0 ? rest : rest[..eol]).ToString();
                rest = eol < 0 ? default : rest[eol..];
                continue;
            }

            var end = rest.IndexOf('\n');
            var line = end < 0 ? rest : rest[..end];
            var hash = line.IndexOf('#');
            if (hash >= 0) line = line[..hash];
            result[key] = line.Trim().ToString();
            rest = end < 0 ? default : rest[end..];
        }
        return result;
    }

    /// <summary>The text after the next newline at or beyond <paramref name="from"/>; empty when there is none.</summary>
    private static ReadOnlySpan<char> AfterLine(ReadOnlySpan<char> rest, int from)
    {
        if (from >= rest.Length) return default;
        var newline = rest[from..].IndexOf('\n');
        return newline < 0 ? default : rest[(from + newline + 1)..];
    }

    /// <summary><c>.env</c> in the content root; an absent file is simply empty, like <c>--env-file-if-exists</c>.</summary>
    public static IReadOnlyDictionary<string, string> ReadFile(string contentRoot)
    {
        var path = Path.Combine(contentRoot, ".env");
        return File.Exists(path) ? Parse(File.ReadAllText(path)) : new Dictionary<string, string>();
    }

    /// <summary>
    /// Adds the file as a configuration source. It goes in BEFORE the environment-variable source, which therefore
    /// wins: the real environment of a supervised process is the deployment's decision, the file is a convenience.
    /// </summary>
    public static IConfigurationBuilder AddEnvFile(this IConfigurationBuilder builder, IReadOnlyDictionary<string, string> values) =>
        builder.Add(Source(values));

    /// <summary>The file as a configuration source, for a builder (<c>WebApplication.CreateBuilder</c>) whose environment-variable source is already in place: insert it at index 0 so it ranks LOWEST.</summary>
    public static IConfigurationSource Source(IReadOnlyDictionary<string, string> values) =>
        new MemoryConfigurationSource { InitialData = values.Select(kv => new KeyValuePair<string, string?>(kv.Key, kv.Value)).ToList() };

    /// <summary>
    /// <c>ASPNETCORE_ENVIRONMENT</c> wins, then <c>NODE_ENV</c> (<c>production</c>, <c>development</c> and <c>test</c> map to
    /// <c>Production</c>, <c>Development</c> and <c>Testing</c>), and with neither set the answer is ASP.NET's own default,
    /// <c>Production</c>. A value that is none of the three is refused, naming the variable: Node refuses an unknown
    /// <c>NODE_ENV</c> too, and "staging" quietly running with development rules is how a rule gets skipped.
    /// </summary>
    public static string ResolveEnvironmentName(Func<string, string?> lookup)
    {
        if (Present(lookup("ASPNETCORE_ENVIRONMENT")) is { } aspnet)
            return aspnet switch
            {
                "Development" or "Testing" or "Production" => aspnet,
                _ => throw Refused("ASPNETCORE_ENVIRONMENT", "must be Development, Testing or Production"),
            };
        if (Present(lookup("NODE_ENV")) is { } node)
            return node switch
            {
                "production" => "Production",
                "development" => "Development",
                "test" => "Testing",
                _ => throw Refused("NODE_ENV", "must be production, development or test"),
            };
        return "Production";
    }

    private static string? Present(string? value) => string.IsNullOrWhiteSpace(value) ? null : value.Trim();

    private static ConfigurationRefusedException Refused(string variable, string reason) =>
        new([new ConfigProblem(variable, reason)]);
}
