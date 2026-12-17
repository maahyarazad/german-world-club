using Gwc.Server.Platform.Config;
using Xunit;

namespace Gwc.Server.Tests.Config;

/// <summary>quickstart.md §2: production refuses, one variable at a time, naming that variable and never a value.</summary>
public sealed class ConfigRefusalTests
{
    private const string Secret = "s3cr3t-value-that-must-never-be-printed";

    private static GwcOptions Parse(Dictionary<string, string?> values) => GwcOptions.Parse(name => values.GetValueOrDefault(name));

    private static ConfigurationRefusedException Refused(Dictionary<string, string?> values, Func<string, bool>? fileExists = null) =>
        Assert.Throws<ConfigurationRefusedException>(() => ConfigValidator.Validate(Parse(values), fileExists ?? (_ => true)));

    [Fact]
    public void A_complete_production_configuration_is_accepted()
    {
        ConfigValidator.Validate(Parse(ProductionConfig.Complete()), _ => true);
    }

    [Theory]
    [InlineData("CANONICAL_ORIGIN")]
    [InlineData("TRUST_PROXY")]
    [InlineData("KEEP_ALIVE_TIMEOUT_MS")]
    [InlineData("REDIS_URL")]
    [InlineData("JWT_PRIVATE_KEY")]
    [InlineData("JWT_PUBLIC_KEY")]
    [InlineData("EXPO_ACCESS_TOKEN")]
    public void Production_refuses_one_missing_variable_and_names_only_it(string variable)
    {
        var values = ProductionConfig.Complete();
        values.Remove(variable);

        var e = Refused(values);

        Assert.All(e.Problems, p => Assert.Equal(variable, p.Variable));
        Assert.NotEmpty(e.Problems);
    }

    [Theory]
    [InlineData("CANONICAL_ORIGIN")]
    [InlineData("TRUST_PROXY")]
    [InlineData("KEEP_ALIVE_TIMEOUT_MS")]
    [InlineData("JWT_PRIVATE_KEY")]
    public void The_same_omission_is_accepted_outside_production(string variable)
    {
        // Counter-assertion: the refusal above is the PRODUCTION rule, not a rule that refuses these everywhere.
        var values = ProductionConfig.Complete();
        values["ASPNETCORE_ENVIRONMENT"] = "Development";
        values["REDIS_ENABLED"] = "false";
        values.Remove("REDIS_URL");
        values.Remove("EXPO_ACCESS_TOKEN");
        values.Remove(variable);

        ConfigValidator.Validate(Parse(values), _ => true);
    }

    [Fact]
    public void TRUST_PROXY_true_is_refused_in_every_environment()
    {
        foreach (var environment in new[] { "Production", "Development", "Testing" })
        {
            var values = ProductionConfig.Complete();
            values["ASPNETCORE_ENVIRONMENT"] = environment;
            values["TRUST_PROXY"] = "true";

            var e = Assert.Throws<ConfigurationRefusedException>(() => Parse(values));

            Assert.Contains(e.Problems, p => p.Variable == "TRUST_PROXY");
        }
    }

    [Theory]
    [InlineData("not-a-network")]
    [InlineData("10.0.0.0/33")]
    [InlineData("0.0.0.0/0")]
    [InlineData("::/0")]
    [InlineData("64.0.0.0/2")]
    public void A_trusted_proxy_network_that_is_malformed_or_would_trust_the_internet_is_refused(string cidr)
    {
        // TRUST_PROXY=true is refused because a client can then forge its address; a /0 in the list is the same hole under another name.
        var values = ProductionConfig.Complete();
        values["TRUSTED_PROXY_CIDRS"] = $"10.0.0.0/8,{cidr}";

        var e = Refused(values);

        var problem = Assert.Single(e.Problems);
        Assert.Equal("TRUSTED_PROXY_CIDRS", problem.Variable);
        Assert.Contains(cidr, problem.Reason, StringComparison.Ordinal);
    }

    [Theory]
    [InlineData("10.0.0.0/8")]
    [InlineData("192.168.1.0/24, 172.16.0.5/32")]
    [InlineData("fd00::/8, 2001:db8::/32")]
    public void Ordinary_private_and_single_host_proxy_networks_are_accepted(string cidrs)
    {
        var values = ProductionConfig.Complete();
        values["TRUSTED_PROXY_CIDRS"] = cidrs;

        ConfigValidator.Validate(Parse(values), _ => true);
    }

    [Fact]
    public void SMS_DEV_LOG_on_in_production_is_refused_and_off_is_not()
    {
        var on = ProductionConfig.Complete();
        on["SMS_DEV_LOG"] = "true";
        Assert.Equal(["SMS_DEV_LOG"], Refused(on).Problems.Select(p => p.Variable).Distinct());

        var off = ProductionConfig.Complete();
        off["SMS_DEV_LOG"] = "false";
        ConfigValidator.Validate(Parse(off), _ => true);
    }

    [Fact]
    public void REDIS_ENABLED_must_be_true_in_production()
    {
        var values = ProductionConfig.Complete();
        values["REDIS_ENABLED"] = "false";

        Assert.Equal(["REDIS_ENABLED"], Refused(values).Problems.Select(p => p.Variable).Distinct());
        values.Remove("REDIS_ENABLED");
        Assert.Equal(["REDIS_ENABLED"], Refused(values).Problems.Select(p => p.Variable).Distinct());
    }

    [Fact]
    public void REDIS_ENABLED_without_REDIS_URL_is_refused_outside_production_too()
    {
        var values = new Dictionary<string, string?> { ["ASPNETCORE_ENVIRONMENT"] = "Development", ["DATABASE_URL"] = "postgres://u:p@h/d_test", ["REDIS_ENABLED"] = "true" };

        Assert.Equal(["REDIS_URL"], Refused(values).Problems.Select(p => p.Variable).Distinct());
        values["REDIS_URL"] = "redis://127.0.0.1:6379";
        ConfigValidator.Validate(Parse(values), _ => true);
    }

    [Theory]
    [InlineData("30000", "30000", true)]
    [InlineData("30000", "29999", true)]
    [InlineData("30000", "30001", false)]
    public void The_connection_timeout_must_exceed_the_request_timeout(string request, string connection, bool refused)
    {
        var values = ProductionConfig.Complete();
        values["REQUEST_TIMEOUT_MS"] = request;
        values["CONNECTION_TIMEOUT_MS"] = connection;

        if (refused) Assert.Equal(["CONNECTION_TIMEOUT_MS"], Refused(values).Problems.Select(p => p.Variable).Distinct());
        else ConfigValidator.Validate(Parse(values), _ => true);
    }

    [Fact]
    public void FCM_set_in_part_is_refused_whole_is_accepted_and_none_is_accepted()
    {
        var partial = ProductionConfig.Complete();
        partial["FCM_PROJECT_ID"] = "p";
        partial["FCM_CLIENT_EMAIL"] = "e@example.test";
        Assert.Contains(Refused(partial).Problems, p => p.Variable == "FCM_PROJECT_ID");

        var whole = ProductionConfig.Complete();
        whole["FCM_PROJECT_ID"] = "p";
        whole["FCM_CLIENT_EMAIL"] = "e@example.test";
        whole["FCM_PRIVATE_KEY"] = Secret;
        ConfigValidator.Validate(Parse(whole), _ => true);
    }

    [Fact]
    public void An_unreadable_FCM_file_names_the_path_and_the_variable_and_a_readable_one_is_accepted()
    {
        var values = ProductionConfig.Complete();
        values["FCM_SERVICE_ACCOUNT_FILE"] = "/nope/key.json";

        var e = Refused(values, _ => false);

        var problem = Assert.Single(e.Problems);
        Assert.Equal("FCM_SERVICE_ACCOUNT_FILE", problem.Variable);
        Assert.Contains("/nope/key.json", problem.Reason, StringComparison.Ordinal);
        ConfigValidator.Validate(Parse(values), _ => true);
    }

    [Fact]
    public void No_message_prints_a_value()
    {
        var values = ProductionConfig.Complete(databaseUrl: $"postgres://gwc_test:{Secret}@127.0.0.1:1/gwc_test");
        values["JWT_PRIVATE_KEY"] = Secret;
        values["EXPO_ACCESS_TOKEN"] = null;
        values["REDIS_ENABLED"] = "false";
        values["SMS_DEV_LOG"] = "true";
        values["FCM_PRIVATE_KEY"] = Secret;
        values["CONNECTION_TIMEOUT_MS"] = "1";

        var e = Refused(values);

        Assert.True(e.Problems.Count >= 4);
        Assert.DoesNotContain(Secret, e.Message, StringComparison.Ordinal);
        Assert.DoesNotContain("127.0.0.1", e.Message, StringComparison.Ordinal);
    }

    [Fact]
    public void Every_problem_of_one_configuration_is_reported_together()
    {
        var values = ProductionConfig.Complete();
        values.Remove("CANONICAL_ORIGIN");
        values.Remove("JWT_PUBLIC_KEY");

        Assert.Equal(["CANONICAL_ORIGIN", "JWT_PUBLIC_KEY"], Refused(values).Problems.Select(p => p.Variable).Order(StringComparer.Ordinal));
    }
}
