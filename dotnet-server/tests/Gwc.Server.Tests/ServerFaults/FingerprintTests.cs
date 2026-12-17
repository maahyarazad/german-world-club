using Gwc.Server.Platform.Errors;
using Xunit;

namespace Gwc.Server.Tests.ServerFaults;

/// <summary>Feature 012, research R5: the same bug groups together across deploys, and a different one does not.</summary>
public sealed class FingerprintTests
{
    private const string StackAt120 =
        "   at Gwc.Server.Features.Threads.Compose.Handler.Handle(ComposeCommand command, CancellationToken ct) in /srv/app/Features/Threads/Compose/Handler.cs:line 120\n" +
        "   at Gwc.Server.Platform.Cqrs.Behaviors.TransactionBehavior`2.Handle(TRequest request) in /srv/app/Platform/Cqrs/Behaviors/TransactionBehavior.cs:line 40";

    private static string Of(string? stack, string name = "InvalidOperationException", string method = "POST", string? route = "/threads", string? code = null) =>
        Fingerprint.Of(name, code, method, route, stack);

    [Fact]
    public void It_is_a_64_character_lower_case_hex_digest()
    {
        var fingerprint = Of(StackAt120);

        Assert.Matches("^[0-9a-f]{64}$", fingerprint);
    }

    [Fact]
    public void A_line_number_or_a_parameter_list_that_moves_does_not_change_it()
    {
        var edited = StackAt120.Replace("line 120", "line 187", StringComparison.Ordinal).Replace("ComposeCommand command, CancellationToken ct", "ComposeCommand c, CancellationToken token", StringComparison.Ordinal);

        Assert.Equal(Of(StackAt120), Of(edited));
    }

    [Fact]
    public void An_ordinal_in_a_compiler_generated_name_that_moves_does_not_change_it()
    {
        var a = "   at Gwc.Server.Features.X.Handler.<Handle>d__12.MoveNext() in /a/Handler.cs:line 9";
        var b = "   at Gwc.Server.Features.X.Handler.<Handle>d__31.MoveNext() in /a/Handler.cs:line 9";

        Assert.Equal(Of(a), Of(b));
    }

    [Fact]
    public void The_first_frame_of_OUR_code_is_the_one_used_not_a_frame_of_the_framework()
    {
        var withFramework = "   at System.Text.Json.ThrowHelper.Throw()\n" + StackAt120;

        Assert.Equal("Gwc.Server.Features.Threads.Compose.Handler.Handle", Fingerprint.FirstAppFrame(withFramework));
        Assert.Equal(Of(StackAt120), Of(withFramework));
    }

    [Theory]
    [InlineData("name")]
    [InlineData("code")]
    [InlineData("method")]
    [InlineData("route")]
    [InlineData("frame")]
    public void Anything_that_names_a_different_bug_changes_it(string what)
    {
        var baseline = Of(StackAt120);
        var changed = what switch
        {
            "name" => Of(StackAt120, name: "NullReferenceException"),
            "code" => Of(StackAt120, code: "23505"),
            "method" => Of(StackAt120, method: "PUT"),
            "route" => Of(StackAt120, route: "/threads/{id}"),
            _ => Of(StackAt120.Replace("Compose.Handler", "Reply.Handler", StringComparison.Ordinal)),
        };

        Assert.NotEqual(baseline, changed);
    }

    [Fact]
    public void A_missing_stack_still_fingerprints_and_groups_by_what_it_has()
    {
        Assert.Equal(Of(null), Of(""));
        Assert.NotEqual(Of(null), Of(null, route: "/other"));
    }
}
