using Gwc.Server.Platform.Http;

namespace Gwc.Server.Platform.RateLimiting;

/// <summary>
/// Stage 1 (research D5): after routing and BEFORE authentication, so an unauthenticated flood is refused for the price of one Redis call. It
/// counts every <c>ip</c>-dimension bucket the matched endpoint declares; the other dimensions need a principal or a parsed body and belong to
/// <see cref="AccountStageFilter"/>. A request with no matched endpoint, or one that declares no <c>ip</c> bucket, is not counted (the
/// counter-assertion of <c>BucketTests</c>). The crawler allow-list skips every bucket.
/// </summary>
public sealed class IpStageLimiter(RequestDelegate next, RateLimitEngine engine)
{
    public async Task InvokeAsync(HttpContext context)
    {
        var buckets = context.GetEndpoint()?.Metadata.GetMetadata<BucketsMetadata>()?.Buckets;
        if (buckets is null || buckets.Count == 0 || CrawlerAllowList.Allows(context.Request.Headers.UserAgent.ToString()))
        {
            await next(context);
            return;
        }

        foreach (var bucket in buckets)
        {
            if (bucket.Dimension != BucketDimension.Ip) continue;
            var (outcome, decision) = await engine.AcquireAsync(bucket, RateLimitKeys.Ip(bucket, context), context.RequestAborted);
            switch (outcome)
            {
                case RateLimitEngine.Outcome.Limited: await RateLimitResponses.RejectAsync(context, decision); return;
                case RateLimitEngine.Outcome.StoreDownRefuse: await RateLimitResponses.RefuseAsync(context); return;
                default: if (decision.Limit > 0) RateLimitResponses.Record(context, decision); break;
            }
        }
        await next(context);
    }
}
