using System.Text.Json;
using Gwc.Server.Tests.Repo;
using Gwc.Server.Platform.Gates;
using Gwc.Server.Platform.Resilience;
using Polly;
using Polly.CircuitBreaker;
using Xunit;

namespace Gwc.Server.Tests.Resilience;

/// <summary>T039: a fail-closed call has no fallback, an undeclared dependency stops boot, and a 4xx is not a dependency failure (FR-036, FR-037, SC-012).</summary>
public sealed class FailClosedGateTests
{
    private static readonly DependencyPolicy Fast = Dependencies.Payments with { VolumeThreshold = 4, ResetTimeout = TimeSpan.FromSeconds(30), TimeoutMs = 500 };

    [Fact]
    public void RunAsyncHasNoFallbackParameter()
    {
        var run = typeof(FailClosedGate).GetMethod(nameof(FailClosedGate.RunAsync))!;
        Assert.DoesNotContain(run.GetParameters(), p => p.Name!.Contains("fallback", StringComparison.OrdinalIgnoreCase)
            || p.ParameterType.IsGenericType && p.ParameterType.GetGenericTypeDefinition() == typeof(Func<,>) && p.Name != "operation");
        // The counter-assertion: the reflection above would pass for a method with no parameters at all.
        Assert.Contains(run.GetParameters(), p => p.Name == "operation");
    }

    [Fact]
    public void ADependencyWithNoDeclaredUnavailableBehaviourStopsBoot()
    {
        var undeclared = Dependencies.Sms with { Unavailable = (Unavailable)0 };
        var e = Assert.Throws<BootRefusedException>(() => DependencyGate.Verify([Dependencies.Mail, undeclared]));
        Assert.Contains("\"sms\"", e.Message, StringComparison.Ordinal);
        Assert.DoesNotContain("\"mail\"", e.Message, StringComparison.Ordinal);

        DependencyGate.Verify(); // the real table boots
        Assert.All(Dependencies.All, p => Assert.True(Enum.IsDefined(p.Unavailable)));
    }

    [Fact]
    public void TheTableHasTheNineDependenciesOfTheNodeServer() =>
        Assert.Equal(["payments", "sms", "mail", "geocoding", "redis", "mediaImage", "mediaVideo", "pushExpo", "pushFcm"], Dependencies.All.Select(p => p.Name));

    [Fact]
    public void EveryPolicyEqualsTheRecordedNodeTable()
    {
        using var doc = JsonDocument.Parse(File.ReadAllText(Path.Combine(RepoPaths.DotnetServer, "contracts-generated", "config-tables.json")));
        var recorded = doc.RootElement.GetProperty("breakers");
        Assert.Equal(recorded.EnumerateObject().Count(), Dependencies.All.Count);
        foreach (var node in recorded.EnumerateObject())
        {
            var ours = Dependencies.ByName(node.Name) ?? throw new Xunit.Sdk.XunitException($"{node.Name} is recorded but not declared");
            Assert.Equal(node.Value.GetProperty("timeout").GetInt32(), ours.TimeoutMs);
            Assert.Equal(node.Value.GetProperty("errorThresholdPercentage").GetInt32(), ours.ErrorThresholdPercentage);
            Assert.Equal(node.Value.GetProperty("volumeThreshold").GetInt32(), ours.VolumeThreshold);
            Assert.Equal(node.Value.GetProperty("resetTimeout").GetInt32(), (int)ours.ResetTimeout.TotalMilliseconds);
            Assert.Equal(node.Value.GetProperty("retrySafe").GetBoolean(), ours.RetrySafe);
            var expected = node.Value.GetProperty("fallback").GetString()!.Replace("-", "", StringComparison.Ordinal);
            Assert.Equal(expected, ours.Unavailable.ToString(), ignoreCase: true);
        }
    }

    [Fact]
    public async Task BusinessRejectionsDoNotTripTheBreakerButServerErrorsAndTimeoutsDo()
    {
        var pipeline = DependencyPipelines.Build(Fast);

        // Forty declined cards: a busy evening. The breaker stays closed.
        for (var i = 0; i < 40; i++)
            await Assert.ThrowsAsync<DependencyRejectedException>(() => FailClosedGate.RunAsync<int>(pipeline, "payments", _ => throw new DependencyRejectedException("payments", 402, "CARD_DECLINED"), default));
        Assert.Equal(7, await FailClosedGate.RunAsync(pipeline, "payments", _ => ValueTask.FromResult(7), default));

        // Counter-assertion: the same number of 5xx opens it, and the caller sees a 503-shaped exception, not the cause.
        var tripped = DependencyPipelines.Build(Fast);
        for (var i = 0; i < 8; i++)
            await Assert.ThrowsAsync<DependencyUnavailableException>(() => FailClosedGate.RunAsync<int>(tripped, "payments", _ => throw new HttpRequestException("boom", null, System.Net.HttpStatusCode.BadGateway), default));
        var open = await Assert.ThrowsAsync<DependencyUnavailableException>(() => FailClosedGate.RunAsync(tripped, "payments", _ => ValueTask.FromResult(1), default));
        Assert.IsType<BrokenCircuitException>(open.InnerException);
    }

    [Fact]
    public async Task ATimeoutCountsAndTheCallersOwnCancellationDoesNot()
    {
        var pipeline = DependencyPipelines.Build(Fast with { TimeoutMs = 30, VolumeThreshold = 2 });
        for (var i = 0; i < 4; i++)
            await Assert.ThrowsAsync<DependencyUnavailableException>(() => FailClosedGate.RunAsync<int>(pipeline, "payments", async ct => { await Task.Delay(2000, ct); return 1; }, default));
        await Assert.ThrowsAsync<DependencyUnavailableException>(() => FailClosedGate.RunAsync(pipeline, "payments", _ => ValueTask.FromResult(1), default));

        var calm = DependencyPipelines.Build(Fast with { VolumeThreshold = 2 });
        using var cancelled = new CancellationTokenSource(); await cancelled.CancelAsync();
        for (var i = 0; i < 6; i++)
            await Assert.ThrowsAnyAsync<OperationCanceledException>(() => FailClosedGate.RunAsync(calm, "payments", ct => ValueTask.FromCanceled<int>(ct), cancelled.Token));
        Assert.Equal(1, await FailClosedGate.RunAsync(calm, "payments", _ => ValueTask.FromResult(1), default));
    }
}
