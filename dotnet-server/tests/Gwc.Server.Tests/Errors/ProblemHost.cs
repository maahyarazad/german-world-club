using GermanWorldClub.Api.Http;
using Gwc.Server.Platform.Http.Json;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Http;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Hosting;
using Microsoft.Extensions.Logging;

namespace Gwc.Server.Tests.Errors;

/// <summary>
/// A real Kestrel on a loopback port with the production JSON wiring. The charset and the resolver are properties of the real
/// pipeline, which a <c>DefaultHttpContext</c> hides, so each test starts its own.
/// </summary>
internal sealed class ProblemHost : IAsyncDisposable
{
    private readonly WebApplication _app;
    public HttpClient Client { get; }
    public bool PageWriterCalled { get; private set; }

    private ProblemHost(WebApplication app)
    {
        _app = app;
        // An explicit handler: no redirect is followed behind a test's back, and no cookie jar keeps state between cases.
        Client = new HttpClient(new SocketsHttpHandler { AllowAutoRedirect = false }) { BaseAddress = new Uri(app.Urls.First()) };
    }

    private sealed record FixedRequestId(string Id) : IRequestIdFeature;

    private sealed class PageWriter(ProblemHost? host) : IErrorPageWriter
    {
        public Task WriteAsync(HttpContext context, int status, string title, string? requestId)
        {
            if (host is not null) host.PageWriterCalled = true;
            context.Response.ContentType = "text/html; charset=utf-8";
            return context.Response.WriteAsync($"<html>{status} {title}</html>");
        }
    }

    /// <param name="respond">What the single catch-all endpoint returns.</param>
    /// <param name="configureJson">Defaults to the production wiring; a test of the WRONG wiring passes its own.</param>
    public static async Task<ProblemHost> StartAsync(Func<HttpContext, IResult> respond, bool pageWriter = false, Action<IServiceCollection>? configureJson = null)
    {
        var builder = WebApplication.CreateSlimBuilder();
        builder.WebHost.UseUrls("http://127.0.0.1:0");
        builder.Logging.ClearProviders();
        if (configureJson is null) builder.Services.AddGwcJson(); else configureJson(builder.Services);
        ProblemHost? holder = null;
        if (pageWriter) builder.Services.AddSingleton<IErrorPageWriter>(_ => new PageWriter(holder));

        var app = builder.Build();
        app.Use(async (context, next) =>
        {
            context.Features.Set<IRequestIdFeature>(new FixedRequestId(RequestId));
            await next();
        });
        app.Map("/{**path}", (HttpContext context) => respond(context));
        await app.StartAsync();
        holder = new ProblemHost(app);
        return holder;
    }

    public const string RequestId = "01TESTREQUESTID00000000000";

    public async ValueTask DisposeAsync()
    {
        Client.Dispose();
        await _app.StopAsync();
        await _app.DisposeAsync();
    }
}
