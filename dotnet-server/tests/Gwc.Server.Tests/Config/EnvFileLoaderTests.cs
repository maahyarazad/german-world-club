using System.Text.Json;
using Gwc.Server.Platform.Config;
using Gwc.Server.Tests.Repo;
using Xunit;

namespace Gwc.Server.Tests.Config;

public sealed class EnvFileLoaderTests
{
    private sealed record Case(string Name, string Text, Dictionary<string, string> Expected);

    private static List<Case> Recorded()
    {
        var path = Path.Combine(RepoPaths.DotnetServer, "contracts-generated", "vectors", "env-file.json");
        using var doc = JsonDocument.Parse(File.ReadAllText(path));
        return doc.RootElement.GetProperty("cases").EnumerateArray().Select(c => new Case(
            c.GetProperty("name").GetString()!,
            c.GetProperty("input").GetProperty("text").GetString()!,
            c.GetProperty("output").EnumerateObject().ToDictionary(p => p.Name, p => p.Value.GetString()!))).ToList();
    }

    public static TheoryData<string> CaseNames()
    {
        var data = new TheoryData<string>();
        foreach (var c in Recorded()) data.Add(c.Name);
        return data;
    }

    [Fact]
    public void The_vectors_are_not_an_empty_file()
    {
        // Counter-assertion: with no cases the theory below would pass by running nothing.
        Assert.True(Recorded().Count >= 15);
    }

    [Theory, MemberData(nameof(CaseNames))]
    public void Reads_the_text_exactly_as_Nodes_own_parser_does(string name)
    {
        var c = Recorded().Single(x => x.Name == name);
        var actual = EnvFileLoader.Parse(c.Text);
        Assert.Equal(c.Expected.OrderBy(kv => kv.Key, StringComparer.Ordinal), actual.OrderBy(kv => kv.Key, StringComparer.Ordinal));
    }

    // The quirks below are what a "tidier" parser would change, and each would corrupt a real file.
    [Theory]
    [InlineData("A=value#c\n", "A", "value")]                      // a hash needs no space before it
    [InlineData("A=\"say \\\"hi\\\"\"\n", "A", "say \\")]          // there is no escaped quote
    [InlineData("A='x\\ny'\n", "A", "x\\ny")]                      // backslash-n expands in double quotes only
    [InlineData("A=\"x\\ny\"\n", "A", "x\ny")]
    public void Keeps_the_quirks_that_a_tidier_parser_would_remove(string text, string key, string expected) =>
        Assert.Equal(expected, EnvFileLoader.Parse(text)[key]);
}

public sealed class EnvironmentNameTests
{
    private static string Resolve(params (string Key, string Value)[] vars) =>
        EnvFileLoader.ResolveEnvironmentName(k => vars.FirstOrDefault(v => v.Key == k).Value);

    [Fact] public void With_neither_variable_it_is_Production_like_ASP_NET_itself() => Assert.Equal("Production", Resolve());

    [Theory]
    [InlineData("production", "Production")]
    [InlineData("development", "Development")]
    [InlineData("test", "Testing")]
    public void NODE_ENV_is_the_fallback(string node, string expected) => Assert.Equal(expected, Resolve(("NODE_ENV", node)));

    [Fact] public void ASPNETCORE_ENVIRONMENT_wins_over_NODE_ENV() => Assert.Equal("Development", Resolve(("ASPNETCORE_ENVIRONMENT", "Development"), ("NODE_ENV", "production")));

    [Fact] public void A_blank_ASPNETCORE_ENVIRONMENT_does_not_hide_NODE_ENV() => Assert.Equal("Testing", Resolve(("ASPNETCORE_ENVIRONMENT", "  "), ("NODE_ENV", "test")));

    [Theory]
    [InlineData("ASPNETCORE_ENVIRONMENT", "Staging")]
    [InlineData("ASPNETCORE_ENVIRONMENT", "development")] // wrong case is a different, unknown name
    [InlineData("NODE_ENV", "staging")]
    [InlineData("NODE_ENV", "Production")]
    public void An_unknown_name_is_refused_by_variable_not_guessed(string variable, string value)
    {
        var e = Assert.Throws<ConfigurationRefusedException>(() => Resolve((variable, value)));
        Assert.Equal(variable, Assert.Single(e.Problems).Variable);
        Assert.DoesNotContain(value, e.Message);
    }
}
