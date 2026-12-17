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
    public async Task InvokeAsync(HttpContext context)
    {
        if (context.GetEndpoint()?.Metadata.GetMetadata<ContentTypeMetadata>()?.ContentType == "binary") { await next(context); return; }
        // Routing has not run yet (this is slot 7), so the binary check above cannot see the endpoint: media delivery declares itself with the path it owns.
        if (context.Request.Path.StartsWithSegments("/media", StringComparison.OrdinalIgnoreCase)) { await next(context); return; }

        var original = context.Response.Body;
        await using var buffer = new MemoryStream();
        context.Response.Body = buffer;
        try
        {
            await next(context);
        }
        finally
        {
            context.Response.Body = original;
        }

        // A response that already started streamed past us (its headers are gone); only a buffered one is judged.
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
