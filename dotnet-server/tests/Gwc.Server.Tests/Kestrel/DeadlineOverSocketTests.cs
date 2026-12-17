using System.Diagnostics;
using System.Net;
using Gwc.Server.Platform.Budgets;
using Gwc.Server.Platform.Http;
using Gwc.Server.Tests.Fixtures;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Http;
using Xunit;

namespace Gwc.Server.Tests.Kestrel;

/// <summary>
/// T045: handler deadlines on a REAL socket. Node's own history is the reason: <c>app.inject</c> hid a bug that aborted every POST with a body, because the
/// stream's <c>close</c> fired before the handler ran and the whole suite passed against a server that could not log anyone in.
/// </summary>
public sealed class DeadlineOverSocketTests
{
    private static KestrelFixture Server() => new KestrelFixture().WithTestEndpoints(static app =>
    {
        // Ignores its token entirely: nothing here would ever notice a deadline.
        app.MapGet("/test/stubborn", static async () => { await Task.Delay(TimeSpan.FromSeconds(8)); return Results.Ok(); }).Declare(Posture.Public(), RouteClasses.MemberRead);
        app.MapPost("/test/upload", static async (HttpRequest request, CancellationToken ct) =>
        {
            var total = 0L; var buffer = new byte[81920]; int read;
            while ((read = await request.Body.ReadAsync(buffer, ct)) > 0) total += read;
            return Results.Text(total.ToString(System.Globalization.CultureInfo.InvariantCulture));
        }).WithMetadata(new Microsoft.AspNetCore.Mvc.RequestSizeLimitAttribute(30_000_000)).Declare(Posture.Public(), RouteClasses.MediaUpload);
        app.MapPost("/test/echo-length", static async (HttpRequest request) => { using var r = new StreamReader(request.Body); return Results.Text((await r.ReadToEndAsync()).Length.ToString(System.Globalization.CultureInfo.InvariantCulture)); })
            .Declare(Posture.Public(), RouteClasses.MemberRead);
    });

    [Fact]
    public async Task A_handler_that_ignores_its_token_is_answered_503_on_time()
    {
        await using var server = await Server().StartAsync();
        var clock = Stopwatch.StartNew();
        using var response = await server.Client.GetAsync("/test/stubborn");
        clock.Stop();

        Assert.Equal(HttpStatusCode.ServiceUnavailable, response.StatusCode);
        Assert.Contains("request-deadline-exceeded", await response.Content.ReadAsStringAsync(), StringComparison.Ordinal);
        Assert.InRange(clock.ElapsedMilliseconds, RouteClasses.MemberRead.DeadlineMs - 100, RouteClasses.MemberRead.DeadlineMs + 1500);
    }

    [Fact]
    public async Task A_post_with_a_body_is_not_aborted_by_its_own_stream_ending()
    {
        await using var server = await Server().StartAsync();
        using var response = await server.Client.PostAsync("/test/echo-length", new StringContent("{\"a\":1}"));
        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
    }

    [Fact]
    public async Task A_phone_sized_upload_completes_inside_the_media_upload_deadline()
    {
        // SC-007: 25 MB at ~5 Mbps is 40 s of wire, which no test should spend; the loopback body proves the size is accepted and the deadline is not "8 s" any more.
        Assert.True(RouteClasses.MediaUpload.DeadlineMs >= 25_000);
        await using var server = await Server().StartAsync();
        using var response = await server.Client.PostAsync("/test/upload", new ByteArrayContent(new byte[25 * 1024 * 1024]));
        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
    }

    [Fact]
    public async Task A_client_that_hangs_up_is_not_a_deadline_and_the_server_keeps_answering()
    {
        await using var server = await Server().StartAsync();
        using var abort = new CancellationTokenSource(300);
        await Assert.ThrowsAnyAsync<OperationCanceledException>(() => server.Client.GetAsync("/test/stubborn", abort.Token));

        using var next = await server.Client.PostAsync("/test/echo-length", new StringContent("x"));
        Assert.Equal(HttpStatusCode.OK, next.StatusCode);
    }
}
