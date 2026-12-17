using System.Diagnostics;
using System.Net;
using System.Net.Sockets;
using System.Text;
using Gwc.Server.Tests.Repo;

namespace Gwc.Server.Tests.Fixtures;

/// <summary>
/// A private <c>redis-server</c> on a loopback port, started by the test and killed by the test (by the process this class started, never by
/// name). It exists so Redis can be STOPPED mid-test: the rate-limit and denylist behaviour when the store is down is a requirement
/// (<c>public-read</c>, <c>member-api</c> and <c>admin-api</c> fail open, every other bucket fails closed), and a shared Redis cannot be stopped.
/// Nothing is persisted (<c>--save ""</c>, <c>--appendonly no</c>) and the working directory is a temporary one.
/// </summary>
internal sealed class RedisFixture : IAsyncDisposable
{
    private Process? _process;
    private readonly string _directory = Path.Combine(Path.GetTempPath(), "gwc-redis-" + Guid.NewGuid().ToString("N"));

    public int Port { get; private set; }
    public Uri Url => new($"redis://127.0.0.1:{Port}");
    public bool IsRunning => _process is { HasExited: false };

    public static async Task<RedisFixture> StartAsync()
    {
        Needs.Require(Need.Redis);
        var fixture = new RedisFixture();
        await fixture.StartOnAsync(FreePort());
        return fixture;
    }

    private async Task StartOnAsync(int port)
    {
        Port = port;
        Directory.CreateDirectory(_directory);
        var start = new ProcessStartInfo(Needs.RedisServerPath()!)
        {
            RedirectStandardOutput = true, RedirectStandardError = true, UseShellExecute = false, WorkingDirectory = _directory,
        };
        foreach (var argument in new[] { "--port", port.ToString(System.Globalization.CultureInfo.InvariantCulture), "--bind", "127.0.0.1", "--save", "", "--appendonly", "no", "--daemonize", "no" })
            start.ArgumentList.Add(argument);
        _process = Process.Start(start) ?? throw new InvalidOperationException("redis-server did not start");
        // The output is not read, so a full pipe could stall it: drain both quietly.
        _process.OutputDataReceived += static (_, _) => { };
        _process.ErrorDataReceived += static (_, _) => { };
        _process.BeginOutputReadLine();
        _process.BeginErrorReadLine();

        for (var attempt = 0; attempt < 100; attempt++)
        {
            if (_process.HasExited) throw new InvalidOperationException("redis-server exited while starting");
            try { if (await SendAsync("PING") == "+PONG") return; }
            catch (SocketException) { /* not listening yet */ }
            await Task.Delay(50);
        }
        throw new TimeoutException("redis-server did not answer PING within 5 s");
    }

    /// <summary>Stops the server the way an outage does: the process is gone and the port refuses connections.</summary>
    public async Task StopAsync()
    {
        if (_process is null) return;
        if (!_process.HasExited) { _process.Kill(); await _process.WaitForExitAsync(); }
        _process.Dispose();
        _process = null;
    }

    /// <summary>Starts it again on the SAME port, empty, so a client that reconnects finds it where it was.</summary>
    public Task RestartAsync() => IsRunning ? Task.CompletedTask : StartOnAsync(Port);

    /// <summary>One command, first line of the reply (<c>+OK</c>, <c>:1</c>, <c>$3</c>...). Raw RESP: the fixture needs no client library.</summary>
    public async Task<string> SendAsync(params string[] command)
    {
        using var client = new TcpClient();
        await client.ConnectAsync(IPAddress.Loopback, Port);
        var stream = client.GetStream();
        var request = new StringBuilder().Append('*').Append(command.Length).Append("\r\n");
        foreach (var part in command) request.Append('$').Append(Encoding.UTF8.GetByteCount(part)).Append("\r\n").Append(part).Append("\r\n");
        await stream.WriteAsync(Encoding.UTF8.GetBytes(request.ToString()));
        using var reader = new StreamReader(stream, Encoding.UTF8);
        return await reader.ReadLineAsync() ?? "";
    }

    private static int FreePort()
    {
        var listener = new TcpListener(IPAddress.Loopback, 0);
        listener.Start();
        try { return ((IPEndPoint)listener.LocalEndpoint).Port; }
        finally { listener.Stop(); }
    }

    public async ValueTask DisposeAsync()
    {
        await StopAsync();
        try { Directory.Delete(_directory, recursive: true); } catch (IOException) { /* a temp directory is not worth failing a test */ }
    }
}
