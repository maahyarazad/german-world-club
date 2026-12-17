using System.Net;
using Gwc.Server.Platform.Budgets;
using Gwc.Server.Platform.Config;
using Gwc.Server.Platform.Http;
using Gwc.Server.Platform.Logging;
using Gwc.Server.Tests.Fixtures;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.HttpOverrides;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging.Abstractions;
using Microsoft.Extensions.Options;
using Xunit;

namespace Gwc.Server.Tests.Kestrel;

/// <summary>
/// T046, and the evidence for spike S8. Node's <c>TRUST_PROXY</c> is a HOP COUNT; the framework's forwarded-headers middleware has a limit and a list of
/// trusted peers, and says nothing of a hop count. Wrong in either direction is dangerous (<c>server/src/config/env.ts</c>): too low and every client
/// is the proxy, so every per-address limit collapses into one bucket; too trusting and a client forges its own address and walks past every limit.
/// <para>
/// The trusted cases run on a real socket (the fixture connects from loopback, which is trusted). An UNTRUSTED peer cannot be produced that way,
/// because every address a test process can connect from is loopback, so that half runs the same configured middleware over a hand-built context.
/// </para>
/// </summary>
public sealed class ForwardedHeadersTests
{
    private static KestrelFixture Server(string? hops, string? cidrs = null, StringWriter? log = null)
    {
        var server = new KestrelFixture().WithTestEndpoints(static app =>
            app.MapGet("/health/seen", static (HttpContext context) =>
            {
                // What a handler (and the rate limiter, and the audit log) would see, after the forwarded-headers step.
                context.Response.Headers["x-seen-ip"] = context.Connection.RemoteIpAddress?.ToString();
                context.Response.Headers["x-seen-scheme"] = context.Request.Scheme;
                context.Response.Headers["x-seen-host"] = context.Request.Host.ToString();
                return Results.Ok();
            }).Declare(Posture.Public(), RouteClasses.Health));
        if (hops is not null) server.WithSetting("TRUST_PROXY", hops);
        if (cidrs is not null) server.WithSetting("TRUSTED_PROXY_CIDRS", cidrs);
        if (log is not null) server.WithServices(s => s.AddSingleton(new LogOutput(log)));
        return server;
    }

    private static async Task<HttpResponseMessage> Seen(KestrelFixture server, params (string Name, string Value)[] headers)
    {
        using var request = new HttpRequestMessage(HttpMethod.Get, "/health/seen");
        foreach (var (name, value) in headers) request.Headers.TryAddWithoutValidation(name, value);
        return await server.Client.SendAsync(request);
    }

    private static string Header(HttpResponseMessage response, string name) => response.Headers.NonValidated[name].ToString();

    [Fact]
    public async Task One_hop_takes_the_address_the_trusted_proxy_appended()
    {
        await using var server = await Server("1").StartAsync();

        using var response = await Seen(server, ("X-Forwarded-For", "203.0.113.9"));

        Assert.Equal("203.0.113.9", Header(response, "x-seen-ip"));
    }

    [Fact]
    public async Task One_hop_ignores_an_address_the_client_prepended_itself()
    {
        await using var server = await Server("1").StartAsync();

        // The client wrote 198.51.100.1; the proxy appended the real address. With one hop only the proxy's own entry is believed.
        using var response = await Seen(server, ("X-Forwarded-For", "198.51.100.1, 203.0.113.9"));

        Assert.Equal("203.0.113.9", Header(response, "x-seen-ip"));
    }

    [Fact]
    public async Task Two_hops_take_the_second_address_from_the_right_when_the_first_proxy_is_trusted_too()
    {
        await using var server = await Server("2", cidrs: "10.0.0.0/8").StartAsync();

        // client -> proxy A (10.0.0.2) -> proxy B (loopback here) -> server
        using var response = await Seen(server, ("X-Forwarded-For", "198.51.100.1, 10.0.0.2"));

        Assert.Equal("198.51.100.1", Header(response, "x-seen-ip"));
    }

    [Fact]
    public async Task Two_hops_stop_at_an_inner_proxy_that_is_not_a_trusted_network_and_never_believe_an_unverified_address()
    {
        // The recorded difference from Node: Node counts hops and believes the second address whatever it is; here the first proxy must also be
        // a trusted network or the address it vouches for is not taken. Fail-safe: the answer is the proxy's address, never a forged one.
        await using var server = await Server("2").StartAsync();

        using var response = await Seen(server, ("X-Forwarded-For", "198.51.100.1, 10.0.0.2"));

        Assert.Equal("10.0.0.2", Header(response, "x-seen-ip"));
    }

    [Theory]
    [InlineData(null)]
    [InlineData("false")]
    [InlineData("0")]
    public async Task Without_a_trusted_hop_count_no_forwarded_header_is_believed(string? setting)
    {
        await using var server = await Server(setting).StartAsync();

        using var response = await Seen(server, ("X-Forwarded-For", "203.0.113.9"), ("X-Forwarded-Proto", "https"), ("X-Forwarded-Host", "evil.example"));

        Assert.Equal("127.0.0.1", Header(response, "x-seen-ip"));
        Assert.Equal("http", Header(response, "x-seen-scheme"));
        Assert.NotEqual("evil.example", Header(response, "x-seen-host"));
    }

    [Fact]
    public async Task The_scheme_is_believed_and_the_host_only_when_it_is_the_canonical_one()
    {
        await using var server = await Server("1").StartAsync();
        var canonical = server.BaseAddress.Authority;

        using var good = await Seen(server, ("X-Forwarded-Proto", "https"), ("X-Forwarded-Host", canonical));
        using var forged = await Seen(server, ("X-Forwarded-Proto", "https"), ("X-Forwarded-Host", "evil.example"));

        Assert.Equal("https", Header(good, "x-seen-scheme"));
        Assert.Equal(canonical, Header(good, "x-seen-host"));
        // AllowedHosts is the canonical host: a forged one would otherwise reach every absolute link and redirect the server builds (D23).
        Assert.NotEqual("evil.example", Header(forged, "x-seen-host"));
    }

    [Theory]
    [InlineData("not-an-address")]
    [InlineData("")]
    [InlineData("203.0.113.9, , ,")]
    [InlineData("999.1.1.1")]
    public async Task A_malformed_forwarded_address_never_becomes_an_error_page(string value)
    {
        await using var server = await Server("1").StartAsync();

        using var response = await Seen(server, ("X-Forwarded-For", value));

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
    }

    [Fact]
    public async Task The_effective_values_are_logged_once_at_boot()
    {
        var log = new StringWriter();
        await using var server = await Server("2", "10.0.0.0/8, 192.168.0.0/16", log).StartAsync();

        var lines = log.ToString().Split('\n').Where(static l => l.Contains("FORWARDED_HEADERS", StringComparison.Ordinal)).ToArray();

        var line = Assert.Single(lines);
        Assert.Contains("\"Hops\":2", line, StringComparison.Ordinal);
        Assert.Contains("10.0.0.0/8", line, StringComparison.Ordinal);
        Assert.Contains("192.168.0.0/16", line, StringComparison.Ordinal);
    }

    [Fact]
    public async Task With_nothing_trusted_the_boot_log_says_so_and_a_forwarder_is_not_warned_about()
    {
        var log = new StringWriter();
        await using var server = await Server(null, log: log).StartAsync();
        using var response = await Seen(server, ("X-Forwarded-For", "203.0.113.9"));

        var text = log.ToString();
        Assert.Contains("FORWARDED_HEADERS_OFF", text, StringComparison.Ordinal);
        Assert.DoesNotContain("FORWARDED_HEADERS_UNTRUSTED_PEER", text, StringComparison.Ordinal);
    }

    // ------------------------------------------------------------------ the untrusted peer, at middleware level

    private static GwcOptions Options(int hops, params string[] cidrs) =>
        GwcOptions.Parse(name => name switch
        {
            "DATABASE_URL" => "postgres://gwc_test:gwc_test@127.0.0.1:1/gwc_test",
            "CANONICAL_ORIGIN" => "https://club.example",
            "TRUST_PROXY" => hops.ToString(System.Globalization.CultureInfo.InvariantCulture),
            "TRUSTED_PROXY_CIDRS" => string.Join(',', cidrs),
            _ => null,
        });

    private static async Task<(HttpContext Context, List<string> Warnings)> Through(GwcOptions options, string peer, string? forwardedFor, ForwardedPeerGuard? guard = null)
    {
        var warnings = new List<string>();
        guard ??= new ForwardedPeerGuard(_ => true, new RecordingLogger(warnings));
        var configured = new ForwardedHeadersOptions();
        ForwardedHeadersSetup.Configure(configured, options);
        var forwarded = new ForwardedHeadersMiddleware(_ => Task.CompletedTask, NullLoggerFactory.Instance, Microsoft.Extensions.Options.Options.Create(configured));

        var context = new DefaultHttpContext();
        context.Connection.RemoteIpAddress = IPAddress.Parse(peer);
        if (forwardedFor is not null) context.Request.Headers["X-Forwarded-For"] = forwardedFor;
        await guard.InvokeAsync(context, () => forwarded.Invoke(context));
        return (context, warnings);
    }

    [Fact]
    public async Task A_peer_that_is_not_trusted_cannot_move_the_client_address_and_is_warned_about_once()
    {
        var options = Options(1);
        var guard = new ForwardedPeerGuard(peer => ForwardedHeadersSetup.IsTrustedPeer(options, peer), new RecordingLogger(out var warnings));

        var (first, _) = await Through(options, "203.0.113.50", "198.51.100.7", guard);
        var (second, _) = await Through(options, "203.0.113.50", "198.51.100.8", guard);

        Assert.Equal("203.0.113.50", first.Connection.RemoteIpAddress?.ToString());
        Assert.Equal("203.0.113.50", second.Connection.RemoteIpAddress?.ToString());
        var warning = Assert.Single(warnings);
        Assert.Contains("FORWARDED_HEADERS_UNTRUSTED_PEER", warning, StringComparison.Ordinal);
        // The remedy is in the message, because the person reading it at 3 a.m. has only the log.
        Assert.Contains("TRUSTED_PROXY_CIDRS", warning, StringComparison.Ordinal);
    }

    [Fact]
    public async Task A_peer_inside_a_trusted_network_is_believed_and_not_warned_about()
    {
        var options = Options(1, "10.0.0.0/8");
        var guard = new ForwardedPeerGuard(peer => ForwardedHeadersSetup.IsTrustedPeer(options, peer), new RecordingLogger(out var warnings));

        var (context, _) = await Through(options, "10.1.2.3", "198.51.100.7", guard);

        Assert.Equal("198.51.100.7", context.Connection.RemoteIpAddress?.ToString());
        Assert.Empty(warnings);
    }

    [Theory]
    [InlineData("127.0.0.1", true)]
    [InlineData("::1", true)]
    [InlineData("::ffff:127.0.0.1", true)]
    [InlineData("10.1.2.3", true)]
    [InlineData("11.0.0.1", false)]
    [InlineData("203.0.113.1", false)]
    public void Loopback_and_the_listed_networks_are_the_only_trusted_peers(string peer, bool trusted) =>
        Assert.Equal(trusted, ForwardedHeadersSetup.IsTrustedPeer(Options(1, "10.0.0.0/8"), IPAddress.Parse(peer)));

    [Fact]
    public async Task A_header_without_a_forwarder_is_not_a_warning_so_a_direct_request_is_quiet()
    {
        var warnings = new List<string>();
        var guard = new ForwardedPeerGuard(_ => false, new RecordingLogger(warnings));
        var context = new DefaultHttpContext();
        context.Connection.RemoteIpAddress = IPAddress.Parse("203.0.113.50");

        await guard.InvokeAsync(context, () => Task.CompletedTask);

        Assert.Empty(warnings);
    }

    private sealed class RecordingLogger : Microsoft.Extensions.Logging.ILogger<ForwardedPeerGuard>
    {
        private readonly List<string> _lines;
        public RecordingLogger(List<string> lines) => _lines = lines;
        public RecordingLogger(out List<string> lines) => _lines = lines = [];
        public IDisposable? BeginScope<TState>(TState state) where TState : notnull => null;
        public bool IsEnabled(Microsoft.Extensions.Logging.LogLevel logLevel) => true;
        public void Log<TState>(Microsoft.Extensions.Logging.LogLevel logLevel, Microsoft.Extensions.Logging.EventId eventId, TState state, Exception? exception, Func<TState, Exception?, string> formatter)
        {
            if (logLevel >= Microsoft.Extensions.Logging.LogLevel.Warning) _lines.Add(formatter(state, exception));
        }
    }
}
