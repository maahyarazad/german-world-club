using System.Security.Cryptography;
using Gwc.Server.Platform.Http;
using Microsoft.Net.Http.Headers;

namespace Gwc.Server.Platform.Http;

/// <summary>
/// <c>@fastify/etag</c>, as registered by <c>app.ts</c> (<c>app.register(etag)</c>, no options): when a response has a body and no <c>ETag</c> of its own,
/// one is made from the body, and a request whose <c>If-None-Match</c> equals it (weak or strong form) is answered <c>304</c> with no body. The default
/// algorithm is SHA-1, base64, and a STRONG tag (<c>"..."</c>, no <c>W/</c>): the task text said weak, the plugin's source says otherwise, and the plugin wins
/// (recorded in <c>spike-results.md</c>). It sits INSIDE compression, as in Node (etag registered before compress), so the tag is of the uncompressed bytes.
/// Only a buffered body gets one: a route that streams (<c>ContentTypeMetadata("binary")</c>, the media delivery) is never buffered, as Fastify's check is
/// for a string or a Buffer payload.
/// </summary>
public sealed class EtagMiddleware(RequestDelegate next)
{
    /// <summary>
    /// <c>HttpContext.Items</c> key of a <c>Func&lt;Task&gt;</c> that sends what has been buffered so far and seals the response. The deadline middleware calls it: this one holds a
    /// body back until the handler returns, and a handler that ignores its deadline never would, so without it the on-time 503 would wait for the very handler it is answering over.
    /// </summary>
    public const string SealKey = "gwc.response-seal";

    public async Task InvokeAsync(HttpContext context)
    {
        if (context.GetEndpoint()?.Metadata.GetMetadata<ContentTypeMetadata>()?.ContentType == "binary") { await next(context); return; }
        // Routing has not run yet (this is slot 7), so the binary check above cannot see the endpoint: media delivery declares itself with the path it owns.
        if (context.Request.Path.StartsWithSegments("/media", StringComparison.OrdinalIgnoreCase)) { await next(context); return; }

        var original = context.Response.Body;
        await using var buffer = new MemoryStream();
        context.Response.Body = buffer;
        var flushed = false;

        async Task FlushAsync()
        {
            if (flushed) return;
            flushed = true;
            context.Response.Body = original;
            await WriteAsync(context, buffer, original);
        }

        context.Items[SealKey] = new Func<Task>(async () =>
        {
            await FlushAsync();
            await context.Response.CompleteAsync();
            // Anything the abandoned handler writes from now on goes nowhere, instead of into the next request on this connection.
            context.Response.Body = Stream.Null;
        });

        try { await next(context); }
        finally { if (!flushed) context.Response.Body = original; }
        await FlushAsync();
    }

    private static async Task WriteAsync(HttpContext context, MemoryStream buffer, Stream original)
    {
        if (buffer.Length == 0) return;

        var etag = context.Response.Headers[HeaderNames.ETag].ToString();
        if (etag.Length == 0)
        {
            etag = $"\"{Convert.ToBase64String(SHA1.HashData(buffer.GetBuffer().AsSpan(0, (int)buffer.Length)))}\"";
            context.Response.Headers[HeaderNames.ETag] = etag;
        }

        var ifNoneMatch = context.Request.Headers[HeaderNames.IfNoneMatch].ToString();
        if (ifNoneMatch.Length > 0 && (ifNoneMatch == etag || ifNoneMatch == "W/" + etag || "W/" + ifNoneMatch == etag))
        {
            context.Response.StatusCode = StatusCodes.Status304NotModified;
            context.Response.ContentLength = null;
            return;
        }

        context.Response.ContentLength = buffer.Length;
        // A HEAD was answered as a GET (HeadAsGet): its headers, length and tag are the GET's, and its body is never sent.
        if (HttpMethods.IsHead(context.Request.Method)) return;
        buffer.Position = 0;
        await buffer.CopyToAsync(original, context.RequestAborted);
    }
}
