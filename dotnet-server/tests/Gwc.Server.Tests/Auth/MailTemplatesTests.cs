using System.Text.Json;
using Gwc.Server.Platform.Integrations;
using Gwc.Server.Tests.Repo;
using Xunit;

namespace Gwc.Server.Tests.Auth;

/// <summary>T096: every template renders to exactly what Node renders, byte for byte, text and HTML, with the footer year pinned to the recorded one.</summary>
public sealed class MailTemplatesTests
{
    private static JsonElement Golden() => JsonDocument.Parse(File.ReadAllText(Path.Combine(RepoPaths.DotnetServer, "contracts-generated", "vectors", "mail.json"))).RootElement.Clone();

    public static TheoryData<string> Names() { var d = new TheoryData<string>(); foreach (var c in Golden().GetProperty("cases").EnumerateArray()) d.Add(c.GetProperty("name").GetString()!); return d; }

    [Theory, MemberData(nameof(Names))]
    public void A_template_renders_exactly_as_Node_does(string name)
    {
        var g = Golden();
        var c = g.GetProperty("cases").EnumerateArray().Single(x => x.GetProperty("name").GetString() == name);
        var got = MailTemplates.Render(c.GetProperty("template").GetString()!, c.GetProperty("variables"), g.GetProperty("origin").GetString()!, g.GetProperty("year").GetInt32());
        var want = c.GetProperty("rendered");
        Assert.Equal(want.GetProperty("subject").GetString(), got.Subject);
        Assert.Equal(want.GetProperty("text").GetString(), got.Text);
        Assert.Equal(want.GetProperty("html").GetString(), got.Html);
    }

    [Fact]
    public void An_unknown_template_and_an_empty_origin_refuse_to_render_and_free_text_is_escaped()
    {
        var g = Golden();
        var empty = JsonDocument.Parse("{}").RootElement;
        Assert.Equal(g.GetProperty("unknownTemplateError").GetString(), Assert.Throws<InvalidOperationException>(() => MailTemplates.Render("nope", empty, "https://club.example", 2030)).Message);
        Assert.Equal(g.GetProperty("emptyOriginError").GetString(), Assert.Throws<InvalidOperationException>(() => MailTemplates.Render("onboarding.approved", empty, "", 2030)).Message);
        var denied = MailTemplates.Render("onboarding.denied", JsonDocument.Parse("""{"reason":"<script>alert(1)</script>"}""").RootElement, "https://club.example", 2030);
        Assert.DoesNotContain("<script>", denied.Html, StringComparison.Ordinal);
        Assert.Contains("&lt;script&gt;", denied.Html, StringComparison.Ordinal);
        Assert.Contains("<script>", denied.Text, StringComparison.Ordinal); // the text part is plain text: escaping belongs to the HTML only
    }

    [Fact]
    public void Cases_cover_both_languages_every_block_kind_and_the_hostile_inputs()
    {
        var g = Golden();
        Assert.True(g.GetProperty("cases").GetArrayLength() >= 10);
        var all = string.Concat(g.GetProperty("cases").EnumerateArray().Select(static c => c.GetProperty("rendered").GetProperty("html").GetString()));
        foreach (var marker in new[] { "class=\"btn\"", "text-accent", "notice", "divider", "lang=\"de\"", "lang=\"en\"", "cid:gwc-logo" }) Assert.Contains(marker, all, StringComparison.Ordinal);
    }
}
