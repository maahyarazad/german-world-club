using System.Net;
using System.Net.Sockets;
using Gwc.Server;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Routing;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Hosting;
using Microsoft.Extensions.Logging;

namespace Gwc.Server.Tests.Fixtures;

/// <summary>
/// The real server (<see cref="ServerHost.Build"/>) on a real socket: Kestrel on an ephemeral loopback port. Mandatory for the deadline,
/// forwarded-header, upload, HEAD and case-sensitivity tests, because <c>TestServer</c> has no Kestrel in it and hides exactly what those
/// check (Node's own history: <c>app.inject</c> hid a bug that aborted every POST with a body).
/// <para>
/// <see cref="WithTestEndpoints"/> maps a test's own endpoints AFTER the real ones and BEFORE the boot gates, so they must carry the same
/// <c>Declare(...)</c> as any route (a real route class and a real bucket) and are held to the same rules. They live in files under
/// <c>tests/</c>, which the route manifest never reads.
/// </para>
/// </summary>
internal sealed class KestrelFixture : IAsyncDisposable
{
    private readonly Dictionary<string, string?> _settings = new(StringComparer.Ordinal);
    private Action<IEndpointRouteBuilder>? _endpoints;
    private Action<IServiceCollection>? _services;
    private WebApplication? _app;

    public HttpClient Client { get; private set; } = null!;
    public Uri BaseAddress { get; private set; } = null!;
    public IServiceProvider Services => (_app ?? throw new InvalidOperationException("Start the fixture first.")).Services;

    /// <summary>A configuration value for this server only; it outranks the environment, like a command-line argument.</summary>
    public KestrelFixture WithSetting(string name, string? value) { _settings[name] = value; return this; }

    public KestrelFixture WithTestEndpoints(Action<IEndpointRouteBuilder> map) { _endpoints += map; return this; }

    public KestrelFixture WithServices(Action<IServiceCollection> register) { _services += register; return this; }

    public async Task<KestrelFixture> StartAsync()
    {
        // A server that needs no database still needs a well-formed DATABASE_URL to parse: an unreachable one on a test-named database, never a real one.
        if (Environment.GetEnvironmentVariable("DATABASE_URL") is not { Length: > 0 })
            _settings.TryAdd("DATABASE_URL", "postgres://gwc_test:gwc_test@127.0.0.1:1/gwc_test");
        _settings.TryAdd("ASPNETCORE_ENVIRONMENT", "Testing");

        // The port is chosen first, so the server's canonical origin can name it: a request to the fixture's own address is canonical, and a test that
        // wants a variant sends another Host header. (Port 0 would leave the origin unknowable until after the server had started.)
        var port = FreePort();
        _settings.TryAdd("CANONICAL_ORIGIN", $"http://127.0.0.1:{port}");

        _app = ServerHost.Build(
            ["--urls", $"http://127.0.0.1:{port}"],
            configure: builder =>
            {
                builder.Configuration.AddInMemoryCollection(_settings);
                builder.Logging.ClearProviders();
                _services?.Invoke(builder.Services);
            },
            mapTestEndpoints: app => _endpoints?.Invoke(app));
        await _app.StartAsync();

        BaseAddress = new Uri(_app.Urls.First());
        // An explicit handler: no redirect is followed behind a test's back, and no cookie jar keeps state between cases.
        Client = new HttpClient(new SocketsHttpHandler { AllowAutoRedirect = false }) { BaseAddress = BaseAddress };
        return this;
    }

    /// <summary>An unused loopback port. Another process could take it before the server does; the window is a few milliseconds.</summary>
    private static int FreePort()
    {
        var probe = new TcpListener(IPAddress.Loopback, 0);
        probe.Start();
        try { return ((IPEndPoint)probe.LocalEndpoint).Port; }
        finally { probe.Stop(); }
    }

    public async ValueTask DisposeAsync()
    {
        Client?.Dispose();
        if (_app is not null) { await _app.StopAsync(); await _app.DisposeAsync(); }
    }
}
