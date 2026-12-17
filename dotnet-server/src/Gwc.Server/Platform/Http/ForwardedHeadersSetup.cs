using System.Net;
using Gwc.Server.Platform.Config;
using Microsoft.AspNetCore.HttpOverrides;
using IPNetwork = System.Net.IPNetwork;

namespace Gwc.Server.Platform.Http;

/// <summary>
/// Which <c>X-Forwarded-*</c> headers are believed, and from whom (<c>research.md</c> D23, spike S8). Node's <c>TRUST_PROXY</c> is a HOP COUNT; the
/// framework's middleware has a limit and a list of trusted peers, and says nothing of a count, so the mapping is stated here and tested on a socket:
/// <list type="bullet">
/// <item><c>TRUST_PROXY=N</c> is <c>ForwardLimit = N</c>: the rightmost N entries of <c>X-Forwarded-For</c> are read, the rest are the client's own claims and are never believed.</item>
/// <item>The peer must be loopback or inside <c>TRUSTED_PROXY_CIDRS</c>, or NO header is processed and every client looks like the proxy. Node trusts whatever socket connected to it; the stricter rule here costs a line of configuration and removes the case where a process that can reach the port forges its own address.</item>
/// <item>With two or more hops the inner proxies must be trusted networks too, because the framework will not take an address further on the word of a hop it cannot place. Node would believe it. The failure is safe: the answer is the inner proxy's address, never a forged one.</item>
/// <item><c>false</c> or <c>0</c> adds no middleware at all: nothing is believed, and a header that arrives is just a header.</item>
/// </list>
/// <c>AllowedHosts</c> is the canonical host: an empty list "allows all hosts", and every absolute link and redirect the server builds is made from the host.
/// </summary>
public static class ForwardedHeadersSetup
{
    /// <summary>The widest network an operator may name: trusting a whole address family is Node's refused <c>TRUST_PROXY=true</c> under another name.</summary>
    public const int NarrowestIPv4Prefix = 8;
    public const int NarrowestIPv6Prefix = 8; // fd00::/8, the unique-local range, is the IPv6 twin of 10.0.0.0/8 and must be nameable

    public static bool Enabled(GwcOptions options) => options.TrustProxy is > 0;

    public static void Configure(ForwardedHeadersOptions options, GwcOptions gwc)
    {
        ArgumentNullException.ThrowIfNull(options);
        ArgumentNullException.ThrowIfNull(gwc);
        options.ForwardedHeaders = ForwardedHeaders.XForwardedFor | ForwardedHeaders.XForwardedProto | ForwardedHeaders.XForwardedHost;
        options.ForwardLimit = gwc.TrustProxy;
        options.RequireHeaderSymmetry = false;
        options.KnownProxies.Clear();
        options.KnownIPNetworks.Clear();
        foreach (var network in TrustedNetworks(gwc)) options.KnownIPNetworks.Add(network);
        options.AllowedHosts.Clear();
        options.AllowedHosts.Add(gwc.EffectiveCanonicalOrigin.Host);
    }

    /// <summary>Loopback (the proxy on the same machine, which is the supervisor deployment) plus whatever the operator listed.</summary>
    public static IReadOnlyList<IPNetwork> TrustedNetworks(GwcOptions options)
    {
        var networks = new List<IPNetwork> { IPNetwork.Parse("127.0.0.0/8"), IPNetwork.Parse("::1/128") };
        foreach (var cidr in options.TrustedProxyCidrs)
            if (TryParseNetwork(cidr, out var network)) networks.Add(network);
        return networks;
    }

    public static bool TryParseNetwork(string text, out IPNetwork network) => IPNetwork.TryParse(text.Trim(), out network);

    /// <summary>The problem with a configured network, or <c>null</c>: it must parse, and must not be wide enough to trust the internet.</summary>
    public static string? ProblemWith(string text)
    {
        if (!TryParseNetwork(text, out var network)) return $"'{text}' is not a network in CIDR form (for example 10.0.0.0/8)";
        var narrowest = network.BaseAddress.AddressFamily == System.Net.Sockets.AddressFamily.InterNetwork ? NarrowestIPv4Prefix : NarrowestIPv6Prefix;
        return network.PrefixLength < narrowest
            ? $"'{text}' trusts too much of the internet (narrowest allowed: /{narrowest}); name the proxies' own network, not a whole range, or a client can forge its address"
            : null;
    }

    public static Func<IPAddress, bool> Trusted(GwcOptions options)
    {
        var networks = TrustedNetworks(options).ToArray();
        return peer =>
        {
            var address = peer.IsIPv4MappedToIPv6 ? peer.MapToIPv4() : peer;
            return networks.Any(n => n.Contains(address));
        };
    }

    public static bool IsTrustedPeer(GwcOptions options, IPAddress peer) => Trusted(options)(peer);

    public static string Describe(GwcOptions options) => string.Join(", ", TrustedNetworks(options).Select(static n => $"{n.BaseAddress}/{n.PrefixLength}"));

    public static IServiceCollection AddGwcForwardedHeaders(this IServiceCollection services, GwcOptions options)
    {
        if (Enabled(options)) services.Configure<ForwardedHeadersOptions>(o => Configure(o, options));
        return services;
    }

    /// <summary>Adds the guard, then the framework's middleware, in the slot before anything reads scheme, host or client address. Adds nothing when no hop is trusted.</summary>
    public static bool Use(WebApplication app)
    {
        ArgumentNullException.ThrowIfNull(app);
        var options = app.Services.GetRequiredService<GwcOptions>();
        var logger = app.Services.GetRequiredService<ILogger<ForwardedPeerGuard>>();
        if (!Enabled(options))
        {
            ForwardedLog.Off(logger);
            return false;
        }
        var guard = new ForwardedPeerGuard(Trusted(options), logger);
        // The guard looks BEFORE the framework rewrites the peer address: afterwards the peer it would judge is the forwarded client.
        app.Use((context, next) => guard.InvokeAsync(context, () => next(context)));
        app.UseForwardedHeaders();
        ForwardedLog.On(logger, options.TrustProxy!.Value, Describe(options), options.EffectiveCanonicalOrigin.Host);
        return true;
    }
}

/// <summary>Says once, loudly, that a peer sent forwarding headers and is not trusted: the framework ignores them silently, which turns every per-address limit into one shared bucket (R6).</summary>
public sealed class ForwardedPeerGuard(Func<IPAddress, bool> isTrusted, ILogger<ForwardedPeerGuard> logger)
{
    private int _warned;

    public Task InvokeAsync(HttpContext context, Func<Task> next)
    {
        var headers = context.Request.Headers;
        var forwarded = headers.ContainsKey("X-Forwarded-For") || headers.ContainsKey("X-Forwarded-Proto") || headers.ContainsKey("X-Forwarded-Host");
        if (forwarded && context.Connection.RemoteIpAddress is { } peer && !isTrusted(peer) && Interlocked.Exchange(ref _warned, 1) == 0)
            ForwardedLog.UntrustedPeer(logger, peer.ToString());
        return next();
    }
}

internal static partial class ForwardedLog
{
    [LoggerMessage(EventId = 1100, Level = LogLevel.Information, Message = "FORWARDED_HEADERS_ON Hops={Hops} TrustedNetworks={Networks} AllowedHost={Host}")]
    public static partial void On(ILogger logger, int hops, string networks, string host);

    [LoggerMessage(EventId = 1101, Level = LogLevel.Information, Message = "FORWARDED_HEADERS_OFF no proxy is trusted: X-Forwarded-* headers are ignored and the connection's own address is the client's")]
    public static partial void Off(ILogger logger);

    [LoggerMessage(EventId = 1102, Level = LogLevel.Warning, Message = "FORWARDED_HEADERS_UNTRUSTED_PEER {Peer} sent X-Forwarded-* headers but is not a trusted proxy, so they are ignored and every client looks like this peer (one rate-limit bucket for all). If it is the proxy, add its network to TRUSTED_PROXY_CIDRS. Logged once per process.")]
    public static partial void UntrustedPeer(ILogger logger, string peer);
}
