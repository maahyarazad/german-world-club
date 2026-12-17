using System.Text.RegularExpressions;
using Gwc.Server.Platform;
using Gwc.Server.Tests.Repo;
using Microsoft.AspNetCore.Builder;
using Xunit;

namespace Gwc.Server.Tests.Envelope;

/// <summary>
/// T041: the middleware sequence is the one RECORDED from the Node server (research.md D6), and what <c>Pipeline.Build</c> applies is that
/// sequence with the not-yet-built slots left out. The first draft of the order was wrong in five places; each assertion below names the
/// observable behaviour that decides it.
/// </summary>
public sealed partial class PipelineOrderTests
{
    [Fact]
    public void What_the_pipeline_applies_is_a_subsequence_of_the_recorded_order()
    {
        var applied = Pipeline.Build(SlimApp.Build());

        Assert.Empty(PipelineOrder.Problems(applied));
        // Counter-assertion: the pipeline is not empty, so the line above is not vacuous.
        Assert.Contains("Routing", applied);
        Assert.Contains("SecurityHeaders", applied);
    }

    [Fact]
    public void A_trusted_hop_puts_forwarded_headers_first_and_none_leaves_it_out()
    {
        var trusting = Pipeline.Build(SlimApp.Build(trustProxy: "1"));
        var alone = Pipeline.Build(SlimApp.Build(trustProxy: "false"));

        // Before everything that reads the scheme, host or client address (and before HSTS): the first thing the pipeline does.
        Assert.Equal("ForwardedHeaders", trusting[0]);
        Assert.Empty(PipelineOrder.Problems(trusting));
        // "false" adds no middleware at all, which is the point of the setting.
        Assert.DoesNotContain("ForwardedHeaders", alone);
        Assert.Empty(PipelineOrder.Problems(alone));
    }

    [Fact]
    public void The_order_has_twenty_distinct_slots()
    {
        Assert.Equal(20, PipelineOrder.Sequence.Count);
        Assert.Equal(PipelineOrder.Sequence.Count, PipelineOrder.Sequence.Distinct().Count());
    }

    [Theory]
    [InlineData("ExceptionHandler", "SecurityHeaders", "a response the exception handler writes still carries the security headers")]
    [InlineData("SecurityHeaders", "LoadShedding", "a shed request is a response and carries the security headers")]
    [InlineData("Compression", "CanonicalOrigin", "a redirect is a response, and its body is compressed like any other")]
    [InlineData("LoadShedding", "Cors", "Node's under-pressure hook is registered before CORS: a shed preflight is a 503")]
    [InlineData("LoadShedding", "CanonicalOrigin", "a shed request is never redirected")]
    [InlineData("Cors", "CanonicalOrigin", "OPTIONS on a non-canonical host is a 204 preflight answer, not a redirect")]
    [InlineData("Cors", "Csrf", "the CORS headers are on the CSRF 403")]
    [InlineData("Csrf", "LegacyRedirects", "POST /old-page with a stale cookie and no token is a 403, not a 301")]
    [InlineData("Csrf", "CanonicalOrigin", "the CSRF check does not read the route, so it answers before any redirect")]
    [InlineData("CanonicalOrigin", "LegacyRedirects", "on a non-canonical host the canonical redirect answers first")]
    [InlineData("LegacyRedirects", "Routing", "a legacy row redirects even where a live route of the same shape exists")]
    [InlineData("HeadAsGet", "Routing", "the method is rewritten before the route is chosen")]
    [InlineData("Routing", "CaseExactRoutes", "the matched pattern's literals are what the path is compared with")]
    [InlineData("Routing", "RequestTimeouts", "the policy of the route class applies")]
    [InlineData("Routing", "RateLimiter", "the limiter reads the route's buckets, so a redirect has no ratelimit-* headers")]
    [InlineData("RateLimiter", "Authentication", "an unauthenticated flood is refused before a session lookup is spent on it")]
    [InlineData("Authentication", "Authorization", "authorization reads the principal")]
    [InlineData("Authorization", "Endpoints", "the handler runs last")]
    public void One_slot_comes_before_another(string earlier, string later, string because)
    {
        var order = PipelineOrder.Sequence.ToList();

        Assert.True(order.IndexOf(earlier) >= 0 && order.IndexOf(later) >= 0, "both slots exist");
        Assert.True(order.IndexOf(earlier) < order.IndexOf(later), because);
    }

    [Fact]
    public void A_slot_that_is_unknown_repeated_or_out_of_order_is_named()
    {
        Assert.Contains("Magic is not a slot", string.Join('\n', PipelineOrder.Problems(["RequestId", "Magic"])));
        Assert.Contains("RequestId is applied twice", string.Join('\n', PipelineOrder.Problems(["RequestId", "RequestId"])));
        // The first draft of D6 put legacy redirects before load shedding and CORS; that must read as a fault.
        var wrong = PipelineOrder.Problems(["LegacyRedirects", "LoadShedding"]);
        Assert.Contains("LoadShedding is applied after LegacyRedirects", string.Join('\n', wrong));
        Assert.Empty(PipelineOrder.Problems(["RequestId", "Routing", "Endpoints"]));
    }

    [GeneratedRegex(@"^\d+\s+(?<name>[A-Za-z]+)", RegexOptions.Multiline)]
    private static partial Regex NumberedSlot();

    [RepoFact(Need.Git)]
    public void The_decision_record_lists_the_same_slots_in_the_same_order()
    {
        // research.md is the reasoning and Pipeline.cs the code: if one is edited without the other, this is where it shows.
        var text = File.ReadAllText(Path.Combine(RepoPaths.GitRoot!, "specs", "052-dotnet-server", "research.md"));
        var start = text.IndexOf("### D6", StringComparison.Ordinal);
        var block = text[text.IndexOf("```", start, StringComparison.Ordinal)..];
        block = block[..block.IndexOf("```", 3, StringComparison.Ordinal)];

        var documented = NumberedSlot().Matches(block).Select(m => m.Groups["name"].Value).ToArray();

        Assert.Equal(PipelineOrder.Sequence, documented);
    }
}
