using System.Text.Json;
using Gwc.Server.Platform.Http;
using Gwc.Server.Tests.Repo;
using Xunit;

namespace Gwc.Server.Tests.Http;

/// <summary>
/// The pure redirect rules against vectors recorded by RUNNING Node's <c>canonicalise</c>, <c>normaliseHost</c> and <c>normalisePath</c>
/// (<c>contracts-generated/vectors/</c>). Each input that differs is reported with the input that exposes it.
/// </summary>
public sealed class CanonicalUrlTests
{
    private static JsonElement Vectors(string file) =>
        JsonDocument.Parse(File.ReadAllText(Path.Combine(RepoPaths.DotnetServer, "contracts-generated", "vectors", file))).RootElement.Clone();

    public static TheoryData<int> CanonicalIndexes() => Indexes("canonical-origin.json", "canonicalise");
    public static TheoryData<int> HostIndexes() => Indexes("canonical-origin.json", "normaliseHost");
    public static TheoryData<int> LegacyIndexes() => Indexes("legacy-path.json", "normalisePath");

    private static TheoryData<int> Indexes(string file, string list)
    {
        var data = new TheoryData<int>();
        for (var i = 0; i < Vectors(file).GetProperty(list).GetArrayLength(); i++) data.Add(i);
        return data;
    }

    private static string? Text(JsonElement e) => e.ValueKind == JsonValueKind.Null ? null : e.GetString();

    [Theory]
    [MemberData(nameof(CanonicalIndexes))]
    public void Canonicalise_answers_what_Nodes_canonicalise_answered(int index)
    {
        var c = Vectors("canonical-origin.json").GetProperty("canonicalise")[index];
        var input = c.GetProperty("input");

        var actual = CanonicalUrl.Canonicalise(input.GetProperty("url").GetString()!, Text(input.GetProperty("host")), Text(input.GetProperty("protocol")), new Uri(input.GetProperty("origin").GetString()!));

        Assert.Equal(Text(c.GetProperty("output")), actual);
    }

    [Theory]
    [MemberData(nameof(HostIndexes))]
    public void NormaliseHost_answers_what_Node_answered(int index)
    {
        var c = Vectors("canonical-origin.json").GetProperty("normaliseHost")[index];
        var input = c.GetProperty("input");

        Assert.Equal(Text(c.GetProperty("output")), CanonicalUrl.NormaliseHost(input.GetProperty("host").GetString(), input.GetProperty("protocol").GetString()));
    }

    [Theory]
    [MemberData(nameof(LegacyIndexes))]
    public void Legacy_paths_are_normalised_as_Node_normalised_them(int index)
    {
        var c = Vectors("legacy-path.json").GetProperty("normalisePath")[index];

        Assert.Equal(c.GetProperty("output").GetString(), LegacyPaths.Normalise(c.GetProperty("input").GetProperty("url").GetString()!));
    }

    [Fact]
    public void The_recordings_are_large_enough_to_mean_something_and_include_both_outcomes()
    {
        var cases = Vectors("canonical-origin.json").GetProperty("canonicalise").EnumerateArray().ToArray();

        Assert.True(cases.Length >= 40);
        // A port that always redirected, or never did, would pass a recording with only one outcome.
        Assert.Contains(cases, c => c.GetProperty("output").ValueKind == JsonValueKind.Null);
        Assert.Contains(cases, c => c.GetProperty("output").ValueKind == JsonValueKind.String);
        Assert.Empty(Vectors("canonical-origin.json").GetProperty("meaningfulParams").EnumerateArray());
    }

    [Fact]
    public void The_rules_that_decide_indexing_are_what_the_design_says()
    {
        var origin = new Uri("https://www.example.org");

        Assert.Null(CanonicalUrl.Canonicalise("/en", "www.example.org", "https", origin));
        Assert.Equal("https://www.example.org/en", CanonicalUrl.Canonicalise("/EN/", "www.example.org", "https", origin));
        Assert.Equal("https://www.example.org/about", CanonicalUrl.Canonicalise("/about?utm_source=x", "www.example.org", "https", origin));
        Assert.Equal("https://www.example.org/about", CanonicalUrl.Canonicalise("/about", "example.org", "https", origin));
        Assert.Equal("https://www.example.org/about", CanonicalUrl.Canonicalise("/about", "www.example.org", "http", origin));
        // The bytes of a media path and a crawl directive are never folded.
        Assert.Null(CanonicalUrl.Canonicalise("/media/Abc/Original.JPG", "www.example.org", "https", origin));
        Assert.Null(CanonicalUrl.Canonicalise("/Robots.txt", "www.example.org", "https", origin));
    }
}
