using System.Text.Json;
using Gwc.Server.Platform.Validation;
using Gwc.Server.Tests.Repo;
using Xunit;

namespace Gwc.Server.Tests.Validation;

/// <summary>T111: the mobile rule against what libphonenumber-js decided for each vector (<c>contracts-generated/vectors/mobile.json</c>). A vector that differs is listed in spike S13, never loosened to pass.</summary>
public sealed class MobileVectorTests
{
    private static JsonElement Vectors() => JsonDocument.Parse(File.ReadAllText(Path.Combine(RepoPaths.DotnetServer, "contracts-generated", "vectors", "mobile.json"))).RootElement.Clone();

    /// <summary>Vectors where the two libraries' metadata disagree, by input. Each is explained in spike-results.md S13. Empty means the libraries agree on every recorded case.</summary>
    private static readonly HashSet<string> KnownMetadataDifferences = [];

    [Fact]
    public void Every_recorded_check_gives_the_answer_the_web_form_gets()
    {
        var failures = new List<string>();
        foreach (var v in Vectors().GetProperty("checkMobile").EnumerateArray())
        {
            var country = v.GetProperty("input").GetProperty("country").GetString()!;
            var typed = v.GetProperty("input").GetProperty("typed").GetString()!;
            var key = $"{country}|{typed}";
            var want = v.GetProperty("output");
            var got = MobileNumber.Check(country, typed);
            var ok = want.GetProperty("ok").GetBoolean() == got.Ok
                && (!got.Ok || (want.GetProperty("e164").GetString() == got.E164 && want.GetProperty("corrected").GetBoolean() == got.Corrected))
                && (got.Ok || want.GetProperty("reason").GetString() == got.ReasonWire);
            if (!ok && !KnownMetadataDifferences.Contains(key)) failures.Add($"{key}: node {want.GetRawText()}, .NET {{ok:{got.Ok}, e164:{got.E164}, corrected:{got.Corrected}, reason:{got.ReasonWire}}}");
        }
        Assert.True(failures.Count == 0, string.Join("\n", failures));
    }

    [Fact]
    public void Every_recorded_E164_decision_matches()
    {
        var failures = new List<string>();
        foreach (var v in Vectors().GetProperty("isValidMobileE164").EnumerateArray())
        {
            var e164 = v.GetProperty("input").GetProperty("e164").GetString()!;
            var want = v.GetProperty("output").GetBoolean();
            if (MobileNumber.IsValidMobileE164(e164) != want && !KnownMetadataDifferences.Contains(e164)) failures.Add($"{e164}: node {want}");
        }
        Assert.True(failures.Count == 0, string.Join("\n", failures));
    }

    [Fact]
    public void The_exact_case_that_motivated_the_rule_is_refused_and_a_landline_is_not_a_mobile()
    {
        Assert.False(MobileNumber.IsValidMobileE164("+49971585831595")); // right shape, not a number
        Assert.False(MobileNumber.IsValidMobileE164("4915112345678")); // no "+"
        Assert.True(MobileNumber.IsValidMobileE164("+4915112345678"));
        Assert.False(MobileNumber.IsValidMobileE164("+493012345678")); // a Berlin landline
    }
}
