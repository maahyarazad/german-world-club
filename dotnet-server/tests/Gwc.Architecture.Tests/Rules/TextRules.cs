using System.Text.RegularExpressions;
using Gwc.Architecture.Tests.Support;

namespace Gwc.Architecture.Tests.Rules;

/// <summary>
/// The rules that are about what the source SAYS. Each takes files and returns violations as <c>path:line: what</c> (empty = clean), so a test
/// can run the very same code over the real tree and over a deliberate violator, which is what stops a rule from passing because it looks at nothing.
/// </summary>
internal static class TextRules
{
    private static readonly TimeSpan Timeout = TimeSpan.FromSeconds(5);

    private static IEnumerable<string> Matches(IEnumerable<SourceFile> files, Regex pattern, Func<SourceFile, string> text, string because)
    {
        foreach (var file in files)
        {
            var haystack = text(file);
            foreach (Match match in pattern.Matches(haystack))
                yield return $"{file.Where(match.Index)}: '{match.Value.Trim()}' {because}";
        }
    }

    private static Regex R(string pattern) => new(pattern, RegexOptions.IgnoreCase | RegexOptions.CultureInvariant, Timeout);
    private static Regex RCase(string pattern) => new(pattern, RegexOptions.CultureInvariant, Timeout);

    // ------------------------------------------------------------------------------------------------------------------------------
    // No SELECT * (CLAUDE.md: queries name their columns explicitly, because nothing else now stops a later column reaching a client)

    private static readonly Regex Wildcard = R(@"\bSELECT\s+(?:DISTINCT\s+)?(?:[A-Za-z_]\w*\.)?\*|\bRETURNING\s+\*");

    /// <summary>Looks inside string literals (that is where SQL is) and skips comments (where the rule is explained).</summary>
    public static IEnumerable<string> SelectStar(IEnumerable<SourceFile> files) =>
        Matches(files, Wildcard, f => f.Uncommented, "names no columns: a column added later would reach a response (CLAUDE.md, feature 007)");

    // ------------------------------------------------------------------------------------------------------------------------------
    // data-access.md section 8

    private static readonly Regex RawSqlApis = RCase(@"\b(?:FromSqlRaw|SqlQueryRaw|ExecuteSqlRaw)\w*\b");

    /// <summary>The interpolated forms (<c>FromSql</c>, <c>SqlQuery</c>, <c>ExecuteSql</c>) parameterise every hole; the Raw forms take a string someone built.</summary>
    public static IEnumerable<string> RawSql(IEnumerable<SourceFile> files) =>
        Matches(files, RawSqlApis, f => f.Code, "builds SQL from a string: use the interpolated FromSql/SqlQuery/ExecuteSql, which parameterise every hole");

    private static readonly Regex NpgsqlDirect = RCase(@"\bNpgsql(?:Command|DataSource|DataSourceBuilder|Connection|Batch)\b");

    /// <summary>Files (or folders, ending in <c>/</c>) allowed to talk to Npgsql directly, each with the reason; everything else goes through <c>GwcDbContext</c>.</summary>
    public static readonly IReadOnlyList<(string Path, string Reason)> NpgsqlAllowed =
    [
        ("Platform/Persistence/", "owns the data source, the connection string and the context factory: the one place a connection is made"),
        ("Platform/Jobs/JobRunner.cs", "a job's advisory lock lives as long as its own dedicated connection, which a request-scoped context cannot give it"),
        ("Features/Rag/", "vector similarity is a pgvector operator EF Core cannot express; it is the one feature that sends raw commands"),
    ];

    public static IEnumerable<string> DirectNpgsql(IEnumerable<SourceFile> files, IReadOnlyList<(string Path, string Reason)> allowed) =>
        Matches(files.Where(f => !allowed.Any(a => a.Path.EndsWith('/') ? f.Path.StartsWith(a.Path, StringComparison.Ordinal) : f.Path == a.Path)),
            NpgsqlDirect, f => f.Code, "talks to Npgsql directly outside the places allowed to (see NpgsqlAllowed): use GwcDbContext");

    private static readonly Regex[] SchemaOwners =
    [
        RCase(@"\.\s*Migrate(?:Async)?\s*\("),
        RCase(@"\bEnsureCreated(?:Async)?\b"),
        RCase(@"\bEnsureDeleted(?:Async)?\b"),
        RCase(@"\bclass\s+\w+\s*:\s*(?:[\w.<>]+\s*,\s*)*(?:[\w.]*\.)?Migration\b"),
        RCase(@"\bnamespace\s+[\w.]*\bMigrations\b"),
        RCase(@"\busing\s+Microsoft\.EntityFrameworkCore\.Migrations\b"),
        RCase(@"\busing\s+Dapper\b"),
    ];

    /// <summary>The schema is Node's SQL migrations and only those: the .NET side never creates, changes or drops one, and never reaches the database around EF Core.</summary>
    public static IEnumerable<string> SchemaOwnership(IEnumerable<SourceFile> files)
    {
        var list = files.ToList();
        foreach (var pattern in SchemaOwners)
            foreach (var violation in Matches(list, pattern, f => f.Code, "the schema belongs to Node's SQL migrations; the .NET server only reads it (data-access.md section 8)"))
                yield return violation;
        foreach (var file in list.Where(f => f.Path.Split('/').Any(s => s.Equals("Migrations", StringComparison.OrdinalIgnoreCase))))
            yield return $"{file.Path}: lives in a Migrations folder: the .NET server has no migrations";
    }

    // ------------------------------------------------------------------------------------------------------------------------------
    // Minimal APIs only (FR-003)

    private static readonly Regex MvcNames = RCase(@"\b(?:AddControllersWithViews|AddControllers|AddMvc|MapControllerRoute|MapControllers|AddRazorPages|MapRazorPages|ControllerBase|IActionResult|ActionResult|ApiController)\b");

    public static IEnumerable<string> Mvc(IEnumerable<SourceFile> files) =>
        Matches(files, MvcNames, f => f.Code, "is MVC: the server is Minimal APIs only (FR-003), so RDG sees every route");

    // ------------------------------------------------------------------------------------------------------------------------------
    // The problem catalogue is one file

    // The catalogue itself writes `Problem X = new($"{Base}/...", ...)`, target-typed, so `new Problem(` alone would miss the same thing
    // written anywhere else; `with { Type = ... }` would mint a type URI no client has ever seen and no catalogue test has compared.
    private static readonly Regex ProblemLiterals = RCase(
        @"german-world-club\.com/problems|\bnew\s+Problem\s*\(|\bProblem\s*\??\s+\w+\s*=\s*new\s*\(|\bwith\s*\{[^}]*\bType\s*=");

    /// <summary>A problem is named <c>Problems.&lt;Name&gt;</c> (optionally <c>with { ... }</c>); its type URI and constructor exist only in <paramref name="catalogue"/>.</summary>
    public static IEnumerable<string> ProblemLiteralsOutside(IEnumerable<SourceFile> files, string catalogue) =>
        Matches(files.Where(f => f.Path != catalogue), ProblemLiterals, f => f.Uncommented, $"builds a problem by hand: name it as Problems.<Name> (only {catalogue} declares them)");

    // ------------------------------------------------------------------------------------------------------------------------------
    // Literal Map calls, each declared

    private static readonly Regex MapCall = RCase(@"\.\s*(MapGet|MapPost|MapPut|MapPatch|MapDelete|MapMethods|MapFallbackToFile|MapFallbackToPage|MapFallback|Map)\s*\(");
    private static readonly Regex MethodGroup = RCase(@"^@?[A-Za-z_]\w*(?:\s*\.\s*@?[A-Za-z_]\w*)*$");
    private static readonly Regex StaticLambda = RCase(@"^static\s+(?:async\s+)?(?:\(|[A-Za-z_@]\w*\s*=>|delegate\b)");
    private static readonly Regex DeclareNext = RCase(@"^\s*\.\s*Declare\s*\(");

    /// <summary>
    /// Every route is a literal <c>MapGet/Post/Put/Patch/Delete</c> whose handler is a method group or a static lambda (so the Request Delegate
    /// Generator compiles it and no state is captured) and which is followed directly by <c>.Declare(</c>, the only way to give it a posture.
    /// <c>MapMethods</c>, <c>Map</c> and fallbacks are refused: HEAD is the middleware's, and an SPA fallback is a route nobody declared.
    /// </summary>
    public static IEnumerable<string> MapCalls(IEnumerable<SourceFile> files)
    {
        foreach (var file in files)
        {
            var code = file.Code;
            foreach (Match call in MapCall.Matches(code))
            {
                var verb = call.Groups[1].Value;
                var where = file.Where(call.Index);
                if (verb is "MapMethods" or "Map" or "MapFallback" or "MapFallbackToFile" or "MapFallbackToPage")
                {
                    yield return $"{where}: {verb}(...) is not allowed: only literal MapGet, MapPost, MapPut, MapPatch and MapDelete (HEAD comes from the HeadAsGet middleware; there is no fallback route)";
                    continue;
                }

                var open = call.Index + call.Length - 1;
                var close = MatchingParenthesis(code, open);
                if (close < 0) { yield return $"{where}: {verb}( is never closed"; continue; }

                var arguments = SplitTopLevel(code[(open + 1)..close]);
                if (arguments.Count < 2) { yield return $"{where}: {verb} has no handler argument"; continue; }
                var handler = arguments[1].Trim();
                if (!MethodGroup.IsMatch(handler) && !StaticLambda.IsMatch(handler))
                    yield return $"{where}: the handler of {verb} is '{Shorten(handler)}': it must be a method group or a static lambda, so RDG generates it and nothing is captured";

                if (!DeclareNext.IsMatch(code[(close + 1)..Math.Min(code.Length, close + 1 + 40)]))
                    yield return $"{where}: {verb}(...) is not followed by .Declare(...): an endpoint declares its posture, route class and buckets or the server does not boot";
            }
        }
    }

    private static string Shorten(string s) => s.Length <= 40 ? s : s[..40] + "...";

    private static int MatchingParenthesis(string code, int open)
    {
        var depth = 0;
        for (var i = open; i < code.Length; i++)
        {
            if (code[i] == '(') depth++;
            else if (code[i] == ')' && --depth == 0) return i;
        }
        return -1;
    }

    /// <summary>Splits on commas that are not inside (), [] or {}; literals are already blanked, so none of those can hide in a string.</summary>
    private static List<string> SplitTopLevel(string arguments)
    {
        var parts = new List<string>();
        var depth = 0;
        var start = 0;
        for (var i = 0; i < arguments.Length; i++)
        {
            switch (arguments[i])
            {
                case '(' or '[' or '{': depth++; break;
                case ')' or ']' or '}': depth--; break;
                case ',' when depth == 0: parts.Add(arguments[start..i]); start = i + 1; break;
            }
        }
        parts.Add(arguments[start..]);
        return parts;
    }
}
