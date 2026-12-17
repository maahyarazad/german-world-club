using System.Text.Json;
using Gwc.Server.Generated;
using Gwc.Server.Platform.Http;
using Gwc.Server.Tests.Repo;
using Xunit;

namespace Gwc.Server.Tests.Http;

/// <summary>T053: the crawl-posture answer equals the TypeScript <c>postureFor</c> for every recorded (audience, url) pair.</summary>
public sealed class SurfacePostureTests
{
    private static JsonElement Recorded()
    {
        var path = Path.Combine(RepoPaths.DotnetServer, "contracts-generated", "surfaces.json");
        return JsonDocument.Parse(File.ReadAllText(path)).RootElement.Clone();
    }

    private static Audience? AudienceOf(JsonElement value) => value.ValueKind == JsonValueKind.Null
        ? null
        : Enum.GetValues<Audience>().Single(a => a.ToWire() == value.GetString());

    public static TheoryData<int> Indexes()
    {
        var data = new TheoryData<int>();
        for (var i = 0; i < Recorded().GetProperty("cases").GetArrayLength(); i++) data.Add(i);
        return data;
    }

    [Theory]
    [MemberData(nameof(Indexes))]
    public void It_answers_what_Nodes_postureFor_answered(int index)
    {
        var c = Recorded().GetProperty("cases")[index];

        var posture = SurfacePosture.For(AudienceOf(c.GetProperty("audience")), c.GetProperty("url").GetString()!);

        Assert.Equal(c.GetProperty("name").GetString(), posture.Name);
        Assert.Equal(c.GetProperty("public").GetBoolean(), posture.Public);
        Assert.Equal(c.GetProperty("indexed").GetBoolean(), posture.Indexed);
        Assert.Equal(c.GetProperty("shell").GetBoolean(), posture.Shell);
    }

    [Fact]
    public void The_recording_is_large_enough_to_mean_something()
    {
        // Counter-assertion for the theory: an empty recording would pass it without testing anything.
        Assert.True(Recorded().GetProperty("cases").GetArrayLength() >= 240);
    }

    [Fact]
    public void The_table_is_Nodes_table()
    {
        var node = Recorded().GetProperty("surfaces").EnumerateArray()
            .Select(s => (s.GetProperty("name").GetString()!, string.Join(',', s.GetProperty("prefixes").EnumerateArray().Select(p => p.GetString())), s.GetProperty("public").GetBoolean(), s.GetProperty("indexed").GetBoolean()))
            .ToArray();
        var ours = Surfaces.All.Select(s => (s.Name, string.Join(',', s.Prefixes), s.Public, s.Indexed)).ToArray();

        Assert.Equal(node, ours);
    }

    [Theory]
    [InlineData("/en", true)]
    [InlineData("/en/", true)]
    [InlineData("/", true)]
    [InlineData("/marktplatz", true)]
    [InlineData("/marketplace", false)]
    [InlineData("/marketplace/listings", false)]
    [InlineData("/admin", false)]
    [InlineData("/ADMIN", false)]
    [InlineData("/About", true)]
    [InlineData("/ABOUT/team?x=1", true)]
    public void The_pages_whose_posture_matters_most_are_what_the_design_says(string path, bool indexed)
    {
        Assert.Equal(indexed, SurfacePosture.For(Audience.Public, path).Indexed);
    }

    [Fact]
    public void English_is_indexed_and_is_its_own_surface()
    {
        // Canonicalising /en onto / would delist the English page, so it must resolve to its own surface.
        Assert.Equal("landing-en", SurfacePosture.For(Audience.Public, "/en").Name);
    }

    [Fact]
    public void A_table_without_the_en_row_marks_the_English_page_noindex()
    {
        // Counter-assertion (T053): the row is what keeps /en indexed. Without it '/' matches only the root and /en falls to the gated default.
        var without = Surfaces.All.Where(s => s.Name != "landing-en").ToArray();

        var posture = SurfacePosture.For(Audience.Public, "/en", without);

        Assert.False(posture.Indexed);
        Assert.Equal("unknown", posture.Name);
        Assert.True(SurfacePosture.For(Audience.Public, "/en").Indexed);
    }

    [Fact]
    public void An_unmatched_path_is_never_indexed_whatever_the_audience()
    {
        foreach (Audience? audience in new Audience?[] { null, Audience.Public, Audience.Member, Audience.Staff, Audience.Merchant, Audience.Partner })
        {
            var posture = SurfacePosture.For(audience, "/no/such/place");

            Assert.False(posture.Indexed);
            // "public" is the route's own word where it has one; with no route, or a non-public one, the path is gated.
            Assert.Equal(audience == Audience.Public, posture.Public);
        }
    }

    [Fact]
    public void A_member_or_staff_route_is_never_public_or_indexed_even_under_an_indexed_prefix()
    {
        // /events is public and indexed; a member route that SHARES an indexed prefix must not inherit it.
        Assert.True(SurfacePosture.For(Audience.Public, "/events").Indexed);
        Assert.False(SurfacePosture.For(Audience.Member, "/events").Indexed);
        Assert.False(SurfacePosture.For(Audience.Member, "/events").Public);
        Assert.False(SurfacePosture.For(Audience.Staff, "/events").Indexed);
    }

    [Fact]
    public void The_longest_prefix_wins_and_a_prefix_is_a_path_segment_not_a_string_prefix()
    {
        var table = new Surface[]
        {
            new("short", ["/a"], true, true, false, ""),
            new("long", ["/a/b"], true, false, false, ""),
        };

        Assert.Equal("long", SurfacePosture.For(Audience.Public, "/a/b/c", table).Name);
        Assert.Equal("short", SurfacePosture.For(Audience.Public, "/a/x", table).Name);
        // "/ab" is not under "/a".
        Assert.Equal("unknown", SurfacePosture.For(Audience.Public, "/ab", table).Name);
    }

    [Fact]
    public void Case_folding_follows_JavaScript_for_the_one_character_where_dotnet_differs()
    {
        // JavaScript lowers U+0130 to "i" plus a combining dot, which is not the letter i, so /İmprint is NOT the public /imprint surface.
        Assert.Equal("unknown", SurfacePosture.For(Audience.Public, "/İmprint").Name);
        Assert.Equal("institutional", SurfacePosture.For(Audience.Public, "/IMPRINT").Name);
        // The Kelvin sign folds to a plain k in both, so this IS the console.
        Assert.Equal("console", SurfacePosture.For(Audience.Public, "/Konsole").Name);
    }
}
