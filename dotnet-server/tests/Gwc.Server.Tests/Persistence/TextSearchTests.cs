using System.Text.Json;
using Gwc.Server.Platform.Persistence;
using Gwc.Server.Tests.Repo;
using Xunit;

namespace Gwc.Server.Tests.Persistence;

/// <summary>Replays what <c>server/src/db/text-search.ts</c> answered for awkward inputs (recorded by <c>npm run export</c>), so the port is compared with Node and not with the author's idea of Node.</summary>
public sealed class TextSearchTests
{
    private sealed record Case(string? Query, string[] Terms, string Escaped);

    private static List<Case> Recorded()
    {
        var path = Path.Combine(RepoPaths.DotnetServer, "contracts-generated", "vectors", "search-terms.json");
        using var doc = JsonDocument.Parse(File.ReadAllText(path));
        return doc.RootElement.GetProperty("cases").EnumerateArray().Select(c => new Case(
            c.GetProperty("input").GetProperty("q").GetString(),
            c.GetProperty("terms").EnumerateArray().Select(t => t.GetString()!).ToArray(),
            c.GetProperty("escaped").GetString()!)).ToList();
    }

    public static TheoryData<int> Indexes()
    {
        var data = new TheoryData<int>();
        for (var i = 0; i < Recorded().Count; i++) data.Add(i);
        return data;
    }

    [Fact]
    public void The_vectors_are_not_an_empty_file()
    {
        // Counter-assertion: with no cases the theory below would pass by running nothing.
        Assert.True(Recorded().Count >= 25);
        Assert.Contains(Recorded(), c => c.Terms.Length > 1);
    }

    [Theory, MemberData(nameof(Indexes))]
    public void Splits_into_the_words_Node_splits_into(int index)
    {
        var c = Recorded()[index];
        Assert.Equal(c.Terms, TextSearch.Terms(c.Query));
    }

    [Theory, MemberData(nameof(Indexes))]
    public void Escapes_for_LIKE_as_Node_does(int index)
    {
        var c = Recorded()[index];
        if (c.Query is { Length: > 0 }) Assert.Equal(c.Escaped, TextSearch.EscapeLike(c.Query));
    }

    [Fact]
    public void The_cap_is_the_contracts_cap()
    {
        Assert.Equal(6, Gwc.Server.Generated.SearchConstants.MaxTerms);
        Assert.Equal(6, TextSearch.Terms("a b c d e f g h").Count);
    }
}
