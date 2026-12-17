using Gwc.Architecture.Tests.Support;

namespace Gwc.Architecture.Tests;

/// <summary>The scanner every text rule stands on is itself tested: a lexer that misreads a literal makes a rule fire on a comment or miss a real violation.</summary>
public sealed class CSharpTextTests
{
    [Fact]
    public void A_comment_is_blanked_and_the_code_around_it_is_not()
    {
        var text = "var a = 1; // FromSqlRaw here\nvar b = 2; /* SELECT * */ var c = 3;";

        var result = CSharpText.WithoutComments(text);

        Assert.DoesNotContain("FromSqlRaw", result, StringComparison.Ordinal);
        Assert.DoesNotContain("SELECT", result, StringComparison.Ordinal);
        Assert.Contains("var a = 1;", result, StringComparison.Ordinal);
        Assert.Contains("var c = 3;", result, StringComparison.Ordinal);
        Assert.Equal(text.Length, result.Length);
        Assert.Equal(text.Count(ch => ch == '\n'), result.Count(ch => ch == '\n'));
    }

    [Fact]
    public void A_comment_marker_inside_a_string_is_not_a_comment()
    {
        var text = "var url = \"http://x/*y*/\"; var s = \"SELECT *\"; // gone";

        var result = CSharpText.WithoutComments(text);

        Assert.Contains("http://x/*y*/", result, StringComparison.Ordinal);
        Assert.Contains("SELECT *", result, StringComparison.Ordinal);
        Assert.DoesNotContain("gone", result, StringComparison.Ordinal);
    }

    [Theory]
    [InlineData("var s = \"SELECT * FROM t\";")]
    [InlineData("var s = @\"SELECT * FROM t\";")]
    [InlineData("var s = $\"SELECT * FROM {x}\";")]
    [InlineData("var s = $@\"SELECT * FROM {x}\";")]
    [InlineData("var s = @$\"SELECT * FROM {x}\";")]
    [InlineData("var s = \"\"\"\n  SELECT * FROM t\n  \"\"\";")]
    [InlineData("var s = $\"\"\"\n  SELECT * FROM {x}\n  \"\"\";")]
    [InlineData("var s = $$\"\"\"\n  SELECT * FROM {{x}} {y}\n  \"\"\";")]
    [InlineData("var s = \"a \\\" SELECT * b\";")]
    [InlineData("var s = @\"a \"\" SELECT * b\";")]
    public void Every_string_form_keeps_its_content_for_a_scan_of_literals_and_loses_it_for_a_scan_of_code(string text)
    {
        Assert.Contains("SELECT *", CSharpText.WithoutComments(text), StringComparison.Ordinal);
        Assert.DoesNotContain("SELECT", CSharpText.CodeOnly(text), StringComparison.Ordinal);
        Assert.Equal(text.Length, CSharpText.CodeOnly(text).Length);
    }

    [Fact]
    public void Code_after_a_string_is_still_code_so_the_lexer_does_not_swallow_the_file()
    {
        var forms = new[]
        {
            "var a = \"x\"; Marker();", "var a = @\"x\"; Marker();", "var a = $\"x{y}\"; Marker();", "var a = \"\"\"x\"\"\"; Marker();",
            "var a = $\"{(b ? \"p\" : \"q\")}\"; Marker();", "var a = $\"{{literal}}\"; Marker();", "var a = '\"'; Marker();", "var a = '\\''; Marker();", "var a = \"\"; Marker();",
            "var a = $\"\"\"x {y} z\"\"\"; Marker();", "var a = \"a\\\\\"; Marker();",
        };
        foreach (var form in forms)
            Assert.Contains("Marker();", CSharpText.CodeOnly(form), StringComparison.Ordinal);
    }

    [Fact]
    public void A_hole_in_an_interpolated_string_may_hold_a_string_with_a_brace_in_it()
    {
        var text = "var a = $\"x {Format(\"}\")} SELECT *\"; Marker();";

        Assert.Contains("Marker();", CSharpText.CodeOnly(text), StringComparison.Ordinal);
        Assert.DoesNotContain("SELECT", CSharpText.CodeOnly(text), StringComparison.Ordinal);
    }

    [Fact]
    public void An_apostrophe_in_a_comment_does_not_open_a_character_literal()
    {
        var text = "// don't\nvar a = \"SELECT *\"; Marker();";

        var result = CSharpText.CodeOnly(text);

        Assert.Contains("Marker();", result, StringComparison.Ordinal);
        Assert.DoesNotContain("don", result, StringComparison.Ordinal);
    }

    [Fact]
    public void Line_numbers_survive_blanking()
    {
        var text = "a\n/* x\ny */\nb";

        Assert.Equal(4, CSharpText.LineOf(CSharpText.CodeOnly(text), CSharpText.CodeOnly(text).IndexOf('b', StringComparison.Ordinal)));
    }

    [Fact]
    public void The_real_tree_lexes_to_the_same_length_and_lines_it_started_with()
    {
        Assert.NotEmpty(SourceTree.Server);
        foreach (var file in SourceTree.Server)
        {
            Assert.Equal(file.Text.Length, file.Code.Length);
            Assert.Equal(file.Text.Count(c => c == '\n'), file.Code.Count(c => c == '\n'));
        }
    }
}
