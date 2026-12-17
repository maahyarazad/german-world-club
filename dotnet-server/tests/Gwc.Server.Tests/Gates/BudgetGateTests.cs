using System.Text.Json;
using Gwc.Server.Platform.Budgets;
using Gwc.Server.Platform.Gates;
using Gwc.Server.Platform.RateLimiting;
using Gwc.Server.Tests.Repo;
using Xunit;

namespace Gwc.Server.Tests.Gates;

/// <summary>FR-033: Σ(outbound budgets) &lt; deadline &lt; REQUEST_TIMEOUT_MS, refused at boot naming the class; the C# tables equal Node's.</summary>
public sealed class BudgetGateTests
{
    private static JsonElement Recorded()
    {
        var path = Path.Combine(RepoPaths.DotnetServer, "contracts-generated", "config-tables.json");
        return JsonDocument.Parse(File.ReadAllText(path)).RootElement;
    }

    private static RouteClass Class(string name, int deadline, params string[] calls) => new() { Name = name, DeadlineMs = deadline, Calls = calls };

    [Fact]
    public void The_shipped_table_boots_with_the_default_request_timeout()
    {
        BudgetGate.Verify(requestTimeoutMs: 30_000);
    }

    [Fact]
    public void A_class_whose_outbound_budgets_add_up_to_its_deadline_or_more_is_refused_and_named()
    {
        var e = Assert.Throws<BootRefusedException>(() => BudgetGate.Verify(30_000, [Class("greedy", 10_250, "sms", "redis")]));

        Assert.Contains("\"greedy\"", e.Message, StringComparison.Ordinal);
        Assert.Contains("10250", e.Message, StringComparison.Ordinal);
    }

    [Fact]
    public void One_millisecond_of_headroom_is_enough()
    {
        BudgetGate.Verify(30_000, [Class("tight", 10_251, "sms", "redis")]);
    }

    [Fact]
    public void A_deadline_at_or_above_the_request_timeout_is_refused()
    {
        Assert.Throws<BootRefusedException>(() => BudgetGate.Verify(30_000, [Class("slow", 30_000, "redis")]));
        Assert.Throws<BootRefusedException>(() => BudgetGate.Verify(27_000, RouteClasses.All));
        BudgetGate.Verify(30_000, [Class("slow", 29_999, "redis")]);
    }

    [Fact]
    public void An_unknown_dependency_is_refused()
    {
        var e = Assert.Throws<BootRefusedException>(() => BudgetGate.Verify(30_000, [Class("odd", 5_000, "telepathy")]));

        Assert.Contains("telepathy", e.Message, StringComparison.Ordinal);
    }

    [Fact]
    public void Health_is_exempt_from_both_inequalities_and_no_other_class_is()
    {
        BudgetGate.Verify(500, [Class("health", 1_000, "redis")]);
        Assert.Throws<BootRefusedException>(() => BudgetGate.Verify(500, [Class("health-ish", 1_000, "redis")]));
    }

    [Fact]
    public void Every_problem_is_reported_at_once()
    {
        var e = Assert.Throws<BootRefusedException>(() => BudgetGate.Verify(30_000, [Class("a", 100, "sms"), Class("b", 40_000, "redis")]));

        Assert.Equal(2, e.Problems.Count);
    }

    [Fact]
    public void The_route_classes_equal_the_recorded_table()
    {
        var recorded = Recorded().GetProperty("routeBudgets");

        Assert.Equal(17, RouteClasses.All.Count);
        Assert.Equal(17, recorded.EnumerateObject().Count());
        foreach (var node in recorded.EnumerateObject())
        {
            var mine = RouteClasses.ByName(node.Name);
            Assert.NotNull(mine);
            Assert.Equal(node.Value.GetProperty("deadlineMs").GetInt32(), mine.DeadlineMs);
            Assert.Equal(node.Value.GetProperty("calls").EnumerateArray().Select(c => c.GetString()), mine.Calls);
        }
    }

    [Fact]
    public void The_outbound_budgets_equal_the_recorded_table()
    {
        var recorded = Recorded().GetProperty("outboundBudgetsMs").EnumerateObject().ToDictionary(p => p.Name, p => p.Value.GetInt32());

        Assert.Equal(11, OutboundBudgets.Ms.Count);
        Assert.Equal(recorded.OrderBy(p => p.Key, StringComparer.Ordinal), OutboundBudgets.Ms.OrderBy(p => p.Key, StringComparer.Ordinal));
    }

    [Fact]
    public void The_tightest_deadline_and_the_statement_timeout_equal_Nodes()
    {
        Assert.Equal(Recorded().GetProperty("tightestDeadlineMs").GetInt32(), RouteClasses.TightestDeadlineMs);
        Assert.Equal(RouteClasses.TightestDeadlineMs - 100, RouteClasses.StatementTimeoutMs);
    }

    [Fact]
    public void The_buckets_equal_the_recorded_table()
    {
        var recorded = Recorded().GetProperty("buckets");

        Assert.Equal(17, Buckets.All.Count);
        Assert.Equal(17, recorded.EnumerateObject().Count());
        foreach (var node in recorded.EnumerateObject())
        {
            var mine = Buckets.ByName(node.Name);
            Assert.NotNull(mine);
            Assert.Equal(node.Value.GetProperty("dimension").GetString(), mine.Dimension.ToString().ToLowerInvariant());
            Assert.Equal(node.Value.GetProperty("max").GetInt32(), mine.Max);
            Assert.Equal(Window(node.Value.GetProperty("timeWindow").GetString()!), mine.Window);
            Assert.Equal(node.Value.GetProperty("skipOnError").GetBoolean() ? StoreErrorPolicy.FailOpen : StoreErrorPolicy.FailClosed, mine.OnStoreError);
        }
    }

    [Fact]
    public void Only_the_three_read_buckets_fail_open()
    {
        Assert.Equal(["admin-api", "member-api", "public-read"], Buckets.All.Where(b => b.OnStoreError == StoreErrorPolicy.FailOpen).Select(b => b.Name).Order(StringComparer.Ordinal));
    }

    [Fact]
    public void The_crawler_allow_list_equals_the_recorded_one()
    {
        Assert.Equal(Recorded().GetProperty("crawlerAllowlist").EnumerateArray().Select(c => c.GetString()), Buckets.CrawlerAllowlist);
    }

    private static TimeSpan Window(string text)
    {
        var parts = text.Split(' ');
        var n = int.Parse(parts[0], System.Globalization.CultureInfo.InvariantCulture);
        return parts[1].TrimEnd('s') switch { "minute" => TimeSpan.FromMinutes(n), "hour" => TimeSpan.FromHours(n), _ => throw new InvalidOperationException(text) };
    }
}
