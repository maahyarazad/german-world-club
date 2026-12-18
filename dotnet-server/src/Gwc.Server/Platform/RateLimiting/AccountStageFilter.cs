using Gwc.Server.Platform.Http;

namespace Gwc.Server.Platform.RateLimiting;

/// <summary>
/// Stage 2: an endpoint filter for the <c>account</c>, <c>phone</c>, <c>challenge</c> and <c>session</c> buckets, which run after authentication and
/// binding because only then do the principal and the typed body exist (Fastify's <c>hookFor</c>: evaluated earlier, an account bucket silently
/// falls back to the address and stops being an account limit at all). Every bucket is an explicit acquire, so two buckets on one route BOTH count:
/// there is no once-per-request marker to clear, which is what <c>rateLimitIndependent</c> existed to work around.
/// </summary>
public sealed class AccountStageFilter : IEndpointFilter
{
    public async ValueTask<object?> InvokeAsync(EndpointFilterInvocationContext context, EndpointFilterDelegate next)
    {
        var http = context.HttpContext;
        var buckets = http.GetEndpoint()?.Metadata.GetMetadata<BucketsMetadata>()?.Buckets;
        if (buckets is null || CrawlerAllowList.Allows(http.Request.Headers.UserAgent.ToString())) return await next(context);

        var subject = context.Arguments.OfType<IRateLimitSubject>().FirstOrDefault();
        if (subject is not null && http.Items[RateLimitKeys.PhoneItem] is null && await subject.ResolvePhoneKeyAsync(http.RequestServices, http.RequestAborted) is { } phoneKey)
            http.Items[RateLimitKeys.PhoneItem] = phoneKey;
        var engine = http.RequestServices.GetRequiredService<RateLimitEngine>();
        foreach (var bucket in buckets)
        {
            if (bucket.Dimension == BucketDimension.Ip) continue;
            var (outcome, decision) = await engine.AcquireAsync(bucket, RateLimitKeys.For(bucket, http, subject), http.RequestAborted);
            switch (outcome)
            {
                case RateLimitEngine.Outcome.Limited:
                    await RateLimitResponses.RejectAsync(http, decision);
                    return Results.Empty;
                case RateLimitEngine.Outcome.StoreDownRefuse:
                    await RateLimitResponses.RefuseAsync(http);
                    return Results.Empty;
                default:
                    if (decision.Limit > 0) RateLimitResponses.Record(http, decision);
                    break;
            }
        }
        return await next(context);
    }
}

public static class RateLimitModule
{
    /// <summary>The limiter the process uses: Redis when enabled, the in-memory twin otherwise.</summary>
    public static IServiceCollection AddRateLimiting(this IServiceCollection services, Config.GwcOptions options)
    {
        ArgumentNullException.ThrowIfNull(options);
        // TryAdd: a test host may have registered its own limiter (a dead store) before this runs.
        if (options.RedisEnabled) Microsoft.Extensions.DependencyInjection.Extensions.ServiceCollectionDescriptorExtensions.TryAddSingleton<IFixedWindowLimiter, RedisFixedWindowLimiter>(services);
        else Microsoft.Extensions.DependencyInjection.Extensions.ServiceCollectionDescriptorExtensions.TryAddSingleton<IFixedWindowLimiter>(services,p => new InMemoryFixedWindowLimiter(p.GetRequiredService<TimeProvider>()));
        services.AddSingleton<RateLimitEngine>();
        return services;
    }
}
