using System.Reflection;
using System.Text.Json;
using GermanWorldClub.Shared.Contracts;
using Gwc.Server.Tests.Repo;
using Xunit;

namespace Gwc.Server.Tests.Errors;

/// <summary>
/// The hand-written C# catalogue against the one Node serves (<c>packages/contracts/src/errors.ts</c>, recorded in
/// <c>contracts-generated/problems.json</c>). A problem added on one side fails the build until the other has it.
/// </summary>
public sealed class ProblemCatalogueTests
{
    private sealed record Recorded(string Key, string Type, string Title, int Status);

    private static List<Recorded> Node()
    {
        using var doc = JsonDocument.Parse(File.ReadAllText(Path.Combine(RepoPaths.DotnetServer, "contracts-generated", "problems.json")));
        return doc.RootElement.EnumerateArray().Select(e => new Recorded(
            e.GetProperty("key").GetString()!, e.GetProperty("type").GetString()!, e.GetProperty("title").GetString()!, e.GetProperty("status").GetInt32())).ToList();
    }

    /// <summary>What differs, as sentences. Empty means the two catalogues are the same set of (type, title, status).</summary>
    private static List<string> Differences(IReadOnlyCollection<Recorded> node, IReadOnlyCollection<Problem> dotnet)
    {
        var differences = new List<string>();
        var ours = dotnet.ToDictionary(p => p.Type, StringComparer.Ordinal);
        foreach (var n in node)
        {
            if (!ours.TryGetValue(n.Type, out var p)) differences.Add($"Node has {n.Type}; the C# catalogue does not");
            else if (p.Title != n.Title || p.Status != n.Status) differences.Add($"{n.Type}: Node says '{n.Title}' {n.Status}, C# says '{p.Title}' {p.Status}");
        }
        var theirs = node.Select(n => n.Type).ToHashSet(StringComparer.Ordinal);
        differences.AddRange(dotnet.Where(p => !theirs.Contains(p.Type)).Select(p => $"C# has {p.Type}; Node does not"));
        return differences;
    }

    [Fact]
    public void Every_entry_equals_one_entry_on_the_other_side()
    {
        var node = Node();
        Assert.True(node.Count >= 70, "the recorded catalogue should hold the 73 problems; an empty file would make this test vacuous");
        Assert.Empty(Differences(node, Problems.All));
        Assert.Equal(node.Count, Problems.All.Count);
    }

    [Fact]
    public void The_comparison_notices_a_missing_entry_and_a_changed_title()
    {
        // Counter-assertion: the same comparer, run on a copy with one entry removed and one title changed, must fail.
        var withoutOne = Problems.All.Skip(1).ToList();
        Assert.Single(Differences(Node(), withoutOne));

        var changed = Problems.All.ToList();
        changed[3] = changed[3] with { Title = changed[3].Title + "!" };
        Assert.Single(Differences(Node(), changed));
    }

    [Fact]
    public void No_two_entries_share_a_type_and_every_type_is_under_the_club_domain()
    {
        Assert.Equal(Problems.All.Count, Problems.All.Select(p => p.Type).Distinct(StringComparer.Ordinal).Count());
        Assert.All(Problems.All, p => Assert.StartsWith("https://german-world-club.com/problems/", p.Type, StringComparison.Ordinal));
    }

    [Fact]
    public void All_lists_every_public_static_Problem_field()
    {
        // The "keep All last" rule: a field declared below it would initialise after the reflection ran and be missing.
        var fields = typeof(Problems).GetFields(BindingFlags.Public | BindingFlags.Static).Count(f => f.FieldType == typeof(Problem));
        Assert.Equal(fields, Problems.All.Count);
        Assert.Equal(73, fields);
    }
}
