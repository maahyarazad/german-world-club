using Microsoft.Extensions.DependencyInjection;
using Polly;
using Polly.CircuitBreaker;
using Polly.Timeout;

namespace Gwc.Server.Platform.Resilience;

/// <summary>
/// One Polly v8 pipeline per dependency, registered as a KEYED service (<c>[FromKeyedServices("sms")]</c>). The timeout is the outbound
/// budget; the breaker's thresholds are the Node policy's (<c>errorThresholdPercentage</c> to <c>FailureRatio</c>, <c>volumeThreshold</c> to
/// <c>MinimumThroughput</c>, <c>resetTimeout</c> to <c>BreakDuration</c>). The breaker is the OUTER strategy, so a timeout counts as a failure.
/// </summary>
public static class DependencyPipelines
{
    /// <summary>opossum's default rolling window, which is what Node's breakers used.</summary>
    public static readonly TimeSpan SamplingDuration = TimeSpan.FromSeconds(10);

    public static IServiceCollection AddDependencyPipelines(this IServiceCollection services, IEnumerable<DependencyPolicy>? policies = null, TimeProvider? time = null)
    {
        services.AddSingleton<CircuitStates>();
        foreach (var policy in policies ?? Dependencies.All)
            services.AddKeyedSingleton<ResiliencePipeline>(policy.Name, (provider, _) => Build(policy, time ?? provider.GetService<TimeProvider>(), provider.GetRequiredService<CircuitStates>()));
        services.AddSingleton(new DeclaredDependencies([.. (policies ?? Dependencies.All)]));
        return services;
    }

    public static ResiliencePipeline Build(DependencyPolicy policy, TimeProvider? time = null, CircuitStates? states = null)
    {
        ArgumentNullException.ThrowIfNull(policy);
        var builder = new ResiliencePipelineBuilder { TimeProvider = time ?? TimeProvider.System };
        return builder
            .AddCircuitBreaker(new CircuitBreakerStrategyOptions
            {
                FailureRatio = policy.ErrorThresholdPercentage / 100d,
                MinimumThroughput = policy.VolumeThreshold,
                SamplingDuration = SamplingDuration,
                BreakDuration = policy.ResetTimeout,
                ShouldHandle = static args => ValueTask.FromResult(args.Outcome.Exception is { } e && DependencyFailure.CountsAgainstBreaker(e)),
                OnOpened = _ => { states?.Set(policy.Name, "open"); return default; },
                OnHalfOpened = _ => { states?.Set(policy.Name, "halfOpen"); return default; },
                OnClosed = _ => { states?.Set(policy.Name, "closed"); return default; },
            })
            .AddTimeout(new TimeoutStrategyOptions { Timeout = TimeSpan.FromMilliseconds(policy.TimeoutMs) })
            .Build();
    }
}

/// <summary>The policies the process declared, read by <c>DependencyGate</c> at boot.</summary>
public sealed record DeclaredDependencies(IReadOnlyList<DependencyPolicy> Policies);
