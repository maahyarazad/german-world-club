using Npgsql;

namespace Gwc.Server.Platform.Config;

/// <summary>
/// <c>DATABASE_URL</c> to an Npgsql connection string, with the settings the Node pool has
/// (<c>server/src/db/pool.ts</c>): <c>application_name</c>, a pool of 10 (4 under test), a 5 second connect timeout,
/// 30 seconds of idle lifetime and <c>statement_timeout</c> just inside the tightest handler deadline. No value ever
/// appears in an error message, because the URL carries the password.
/// </summary>
public static class DatabaseUrl
{
    public const string ApplicationName = "gwc-dotnet";

    /// <summary>
    /// The database kills a runaway query slightly before the handler's own deadline fires. Otherwise the request is
    /// answered while the query keeps running and holds its connection. Node: <c>Math.max(250, tightest - 100)</c>.
    /// </summary>
    public static int StatementTimeoutMs(int tightestDeadlineMs) => Math.Max(250, tightestDeadlineMs - 100);

    public static NpgsqlConnectionStringBuilder Convert(string url, int tightestDeadlineMs, bool isTest = false)
    {
        var parts = Split(url);

        var builder = new NpgsqlConnectionStringBuilder
        {
            ApplicationName = ApplicationName,
            MaxPoolSize = isTest ? 4 : 10,
            Timeout = 5,
            ConnectionIdleLifetime = 30,
            Options = $"-c statement_timeout={StatementTimeoutMs(tightestDeadlineMs)}",
        };

        // A unix-socket URL has no host part and names the directory in ?host=, as libpq does.
        if (parts.Host.Length > 0) builder.Host = parts.Host;
        else if (!parts.Query.ContainsKey("host")) throw Refused("names no host");
        if (parts.Port is { } port) builder.Port = port;
        if (parts.Database.Length == 0) throw Refused("names no database");
        builder.Database = parts.Database;
        if (parts.User.Length > 0) builder.Username = parts.User;
        if (parts.Password is not null) builder.Password = parts.Password;

        foreach (var (name, value) in parts.Query)
        {
            switch (name)
            {
                case "host": builder.Host = value; break;
                case "sslmode": builder.SslMode = SslModeFor(value); break;
                // Anything else is refused by NAME: ignoring a parameter the operator thought was in effect is worse.
                default: throw Refused($"has the query parameter '{name}', which this server does not understand (understood: host, sslmode)");
            }
        }
        return builder;
    }

    private sealed record Parts(string User, string? Password, string Host, int? Port, string Database, Dictionary<string, string> Query);

    /// <summary>
    /// <c>scheme://[user[:password]@][host][:port]/database[?query]</c>, split by hand. <see cref="Uri"/> cannot be used:
    /// it rejects a URL with no host, which is how a unix-socket connection is written, and it is lenient in the wrong
    /// places for a string that carries a password. The LAST <c>@</c> ends the user information, so a password may contain one.
    /// </summary>
    private static Parts Split(string url)
    {
        string rest;
        if (url.StartsWith("postgres://", StringComparison.Ordinal)) rest = url["postgres://".Length..];
        else if (url.StartsWith("postgresql://", StringComparison.Ordinal)) rest = url["postgresql://".Length..];
        else throw Refused("must be a postgres:// or postgresql:// URL");

        var queryStart = rest.IndexOf('?', StringComparison.Ordinal);
        var queryText = queryStart < 0 ? "" : rest[(queryStart + 1)..];
        if (queryStart >= 0) rest = rest[..queryStart];

        var slash = rest.IndexOf('/', StringComparison.Ordinal);
        if (slash < 0) throw Refused("names no database");
        var authority = rest[..slash];
        var database = Unescape(rest[(slash + 1)..]);
        if (database.Contains('/', StringComparison.Ordinal)) throw Refused("names a database with a slash in it");

        var at = authority.LastIndexOf('@');
        var userInfo = at < 0 ? "" : authority[..at];
        var hostPort = at < 0 ? authority : authority[(at + 1)..];

        string user = "";
        string? password = null;
        if (userInfo.Length > 0)
        {
            var colon = userInfo.IndexOf(':', StringComparison.Ordinal);
            user = Unescape(colon < 0 ? userInfo : userInfo[..colon]);
            if (colon >= 0) password = Unescape(userInfo[(colon + 1)..]);
        }

        string host = hostPort;
        int? port = null;
        var portColon = hostPort.StartsWith('[') ? hostPort.IndexOf("]:", StringComparison.Ordinal) + 1 : hostPort.LastIndexOf(':');
        if (hostPort.StartsWith('[') && !hostPort.Contains(']', StringComparison.Ordinal)) throw Refused("has an unterminated IPv6 host");
        if (portColon > 0 && (hostPort.StartsWith('[') || portColon < hostPort.Length))
        {
            host = hostPort[..portColon];
            if (!int.TryParse(hostPort[(portColon + 1)..], System.Globalization.NumberStyles.None, System.Globalization.CultureInfo.InvariantCulture, out var p) || p is < 1 or > 65535)
                throw Refused("has a port that is not a number from 1 to 65535");
            port = p;
        }
        host = host.Trim('[', ']');

        return new Parts(user, password, Unescape(host), port, database, ParseQuery(queryText));
    }

    /// <summary>Percent-decoding. A <c>%</c> that is not followed by two hex digits stays as it is, so a password with a stray one still works.</summary>
    private static string Unescape(string text) => Uri.UnescapeDataString(text);

    private static SslMode SslModeFor(string value) => value switch
    {
        "disable" => SslMode.Disable,
        "allow" or "prefer" => SslMode.Prefer,
        "require" => SslMode.Require,
        "verify-ca" => SslMode.VerifyCA,
        "verify-full" => SslMode.VerifyFull,
        _ => throw Refused("has an sslmode that is not one of disable, allow, prefer, require, verify-ca, verify-full"),
    };

    private static Dictionary<string, string> ParseQuery(string query)
    {
        var result = new Dictionary<string, string>(StringComparer.Ordinal);
        foreach (var pair in query.Split('&', StringSplitOptions.RemoveEmptyEntries))
        {
            var kv = pair.Split('=', 2);
            result[Unescape(kv[0])] = kv.Length > 1 ? Unescape(kv[1]) : "";
        }
        return result;
    }

    private static ConfigurationRefusedException Refused(string reason) => new([new ConfigProblem("DATABASE_URL", reason)]);
}
