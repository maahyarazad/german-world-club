using System.IO.Compression;
using Microsoft.AspNetCore.ResponseCompression;

namespace Gwc.Server.Platform.Http;

/// <summary>
/// <c>@fastify/compress</c> with <c>encodings: ['br', 'gzip', 'deflate']</c>. The framework ships Brotli and gzip; <c>deflate</c> (the zlib format HTTP means by it) is
/// a provider of our own. The order of the providers is the order of preference when a client accepts several at the same weight, and is Node's.
/// Known difference, recorded in <c>spike-results.md</c>: <c>@fastify/compress</c> leaves a body under 1024 bytes alone and the framework has no such threshold, so a tiny
/// body is compressed here; it changes no status and no payload, and the golden-header comparison does not send <c>Accept-Encoding</c>.
/// </summary>
public static class ResponseCompressionSetup
{
    public static IServiceCollection AddGwcCompression(this IServiceCollection services)
    {
        services.AddResponseCompression(options =>
        {
            // Over HTTP too: TLS ends at the proxy, and the proxy forwards plain HTTP to this process.
            options.EnableForHttps = true;
            options.Providers.Add<BrotliCompressionProvider>();
            options.Providers.Add<GzipCompressionProvider>();
            options.Providers.Add<DeflateCompressionProvider>();
            options.MimeTypes = [.. ResponseCompressionDefaults.MimeTypes, "application/problem+json", "application/xml", "image/svg+xml"];
        });
        return services;
    }
}

/// <summary>The <c>deflate</c> content-coding: zlib-wrapped DEFLATE (RFC 9110), which is what <c>ZLibStream</c> writes.</summary>
public sealed class DeflateCompressionProvider : ICompressionProvider
{
    public string EncodingName => "deflate";
    public bool SupportsFlush => true;
    public Stream CreateStream(Stream outputStream) => new ZLibStream(outputStream, CompressionLevel.Fastest, leaveOpen: true);
}
