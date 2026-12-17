using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Mvc.Testing;
using Microsoft.Extensions.Logging;

namespace Gwc.Server.Tests.Fixtures;

/// <summary>
/// The in-memory host (<c>WebApplicationFactory</c>) for pipeline tests that need no socket. It runs the real <c>Program</c>, so it
/// is the production composition and not a copy. Anything about Kestrel itself (timeouts, forwarded headers, body streaming, HEAD, case) is
/// <see cref="KestrelFixture"/>'s, because <c>TestServer</c> has no Kestrel in it.
/// </summary>
internal sealed class AppFactory : WebApplicationFactory<Program>
{
    private readonly Dictionary<string, string?> _settings = new(StringComparer.Ordinal);

    public AppFactory WithSetting(string name, string? value) { _settings[name] = value; return this; }

    protected override void ConfigureWebHost(IWebHostBuilder builder)
    {
        if (Environment.GetEnvironmentVariable("DATABASE_URL") is not { Length: > 0 })
            _settings.TryAdd("DATABASE_URL", "postgres://gwc_test:gwc_test@127.0.0.1:1/gwc_test");
        _settings.TryAdd("ASPNETCORE_ENVIRONMENT", "Testing");
        foreach (var (name, value) in _settings) builder.UseSetting(name, value);
        builder.ConfigureLogging(logging => logging.ClearProviders());
    }
}
