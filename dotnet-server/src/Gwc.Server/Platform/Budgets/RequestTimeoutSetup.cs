using GermanWorldClub.Api.Http;
using GermanWorldClub.Shared.Contracts;
using Gwc.Server.Platform.Config;
using Gwc.Server.Platform.Http;
using Microsoft.AspNetCore.Server.Kestrel.Core;
using Microsoft.Extensions.Logging;

namespace Gwc.Server.Platform.Budgets;

/// <summary>
/// The handler deadline of the matched route class (timeout layer 3; FR-032, FR-034), and Kestrel's own limits. The framework's
/// <c>AddRequestTimeouts</c> was tried first (spike S6) and is not enough alone: it only cancels the request token and answers when the handler
/// notices, and a handler that ignores its token (a CPU loop, a library call that takes none) is never answered on time. This middleware races the
/// handler against the deadline, so the client is answered on time either way, and ALSO cancels <see cref="HttpContext.RequestAborted"/> so a
/// cooperating handler stops its database or HTTP work (a bare race would answer the client and leave the query running).
/// </summary>
public sealed class RequestTimeoutSetup(RequestDelegate next, ILogger<RequestTimeoutSetup> logger, GwcOptions options)
{
    /// <summary>What a route that declares no class is held to (Node's <c>DEFAULT_ROUTE_CLASS</c>).</summary>
    public static RouteClass DefaultClass => RouteClasses.MemberRead;

    public async Task InvokeAsync(HttpContext context)
    {
        var endpoint = context.GetEndpoint();
        // An unmatched path has no class and is answered by the not-found handler at once: nothing to bound.
        if (endpoint is null) { await next(context); return; }

        var routeClass = endpoint.Metadata.GetMetadata<RouteClassMetadata>()?.Class ?? DefaultClass;
        LimitBody(context, routeClass);
        // The health probe must answer even when everything else is configured badly (budget exemption): it keeps a deadline of its own, but it is the tightest.
        var deadline = TimeSpan.FromMilliseconds(routeClass.DeadlineMs);

        var clientToken = context.RequestAborted;
        using var linked = CancellationTokenSource.CreateLinkedTokenSource(clientToken);
        context.RequestAborted = linked.Token;

        var handler = next(context);
        using var timer = new CancellationTokenSource();
        var expiry = Task.Delay(deadline, timer.Token);
        var first = await Task.WhenAny(handler, expiry);
        if (first == handler)
        {
            await timer.CancelAsync();
            await handler; // a fault is the exception handler's, upstream
            return;
        }

        // The deadline passed. A client that hung up is not "a deadline": nothing to answer, nothing to blame on the server.
        await linked.CancelAsync();
        // Back to the real token before anything is written: downstream status handling reads RequestAborted, and our own cancelled one would make it answer 499 (client closed).
        context.RequestAborted = clientToken;
        if (clientToken.IsCancellationRequested) { await Settle(handler); return; }

        logger.LogWarning("DEADLINE_EXCEEDED route class {RouteClass} deadline {DeadlineMs} ms", routeClass.Name, routeClass.DeadlineMs);
        if (!context.Response.HasStarted)
        {
            context.Response.Clear();
            context.Response.StatusCode = Problems.RequestDeadlineExceeded.Status;
            await Problems.RequestDeadlineExceeded.ToResult($"Handler deadline of {routeClass.DeadlineMs}ms exceeded for route class \"{routeClass.Name}\"").ExecuteAsync(context);
        }
        // The answer is final now: whatever the handler writes later fails against a completed response instead of corrupting the next request on this connection.
        try
        {
            if (context.Items[Http.EtagMiddleware.SealKey] is Func<Task> seal) await seal();
            else await context.Response.CompleteAsync();
        }
        catch (Exception e) when (e is InvalidOperationException or IOException or OperationCanceledException) { /* the client is gone */ }
        await Settle(handler);
    }

    /// <summary>Waits for the abandoned handler so its context is not recycled under it; its own failure is expected and is not a second answer.</summary>
    private async Task Settle(Task handler)
    {
        try { await handler; }
        catch (Exception e) when (e is OperationCanceledException or InvalidOperationException or IOException or ObjectDisposedException) { /* it noticed the cancellation, or tried to write after the answer */ }
        catch (Exception e) { logger.LogWarning(e, "DEADLINE_HANDLER_FAULT after the deadline answer"); }
    }

    /// <summary>Fastify's <c>bodyLimit</c> is 1 MiB for everything but an upload; an upload may carry the media limit plus the multipart framing.</summary>
    private void LimitBody(HttpContext context, RouteClass routeClass)
    {
        var feature = context.Features.Get<Microsoft.AspNetCore.Http.Features.IHttpMaxRequestBodySizeFeature>();
        // A route that states its own limit (RequestSizeLimit) keeps it: the class default is only for routes that said nothing.
        if (feature is null || feature.IsReadOnly || context.GetEndpoint()?.Metadata.GetMetadata<Microsoft.AspNetCore.Http.Metadata.IRequestSizeLimitMetadata>() is not null) return;
        feature.MaxRequestBodySize = string.Equals(routeClass.Name, RouteClasses.MediaUpload.Name, StringComparison.Ordinal)
            ? options.MediaMaxBytes + MultipartOverheadBytes
            : DefaultBodyLimitBytes;
    }

    public const long DefaultBodyLimitBytes = 1_048_576;
    public const long MultipartOverheadBytes = 1_048_576;

    /// <summary>Kestrel's limits from the environment: the keep-alive that must outlast the proxy's idle timeout, and the connection limits of Node's <c>app.ts</c>.</summary>
    public static void ConfigureKestrel(KestrelServerOptions kestrel, GwcOptions options)
    {
        ArgumentNullException.ThrowIfNull(kestrel);
        ArgumentNullException.ThrowIfNull(options);
        kestrel.AddServerHeader = false;
        kestrel.Limits.MaxRequestBodySize = DefaultBodyLimitBytes;
        if (options.EffectiveKeepAliveTimeoutMs is { } keepAlive) kestrel.Limits.KeepAliveTimeout = TimeSpan.FromMilliseconds(keepAlive);
        // Node's connectionTimeout (35 s) outlasts requestTimeout (30 s) so the socket closes AFTER the request-level answer; Kestrel's header timeout is the same idea.
        kestrel.Limits.RequestHeadersTimeout = TimeSpan.FromMilliseconds(options.RequestTimeoutMs);
        // 240 B/s after a 5 s grace is Kestrel's default, stated here so a 25 MB phone upload at ~5 Mbps is a documented pass and not an accident (SC-007).
        kestrel.Limits.MinRequestBodyDataRate = new MinDataRate(240, TimeSpan.FromSeconds(5));
    }
}
