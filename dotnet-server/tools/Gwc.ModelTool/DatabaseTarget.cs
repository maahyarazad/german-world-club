using System.Globalization;
using Npgsql;

namespace Gwc.ModelTool;

/// <summary>The one database the tool may read, and the refusal that keeps it away from any other.</summary>
internal sealed record DatabaseTarget(string ConnectionString, string Database)
{
    /// <summary>A database whose name has neither word is never read, whatever else about it looks harmless.</summary>
    private static readonly string[] AllowedWords = ["test", "scratch"];

    public static DatabaseTarget FromEnvironment()
    {
        var url = Environment.GetEnvironmentVariable("DATABASE_URL");
        if (string.IsNullOrWhiteSpace(url))
            throw new RefusedException("DATABASE_URL is not set. Point it at a scratch database that Node's migrations have been applied to.");
        return Parse(url);
    }

    internal static DatabaseTarget Parse(string url)
    {
        // A malformed URL is described without echoing it: it carries the password.
        if (!Uri.TryCreate(url, UriKind.Absolute, out var uri) || uri.Scheme is not ("postgres" or "postgresql"))
            throw new RefusedException("DATABASE_URL is not a postgres:// or postgresql:// URL.");

        var database = Uri.UnescapeDataString(uri.AbsolutePath.TrimStart('/'));
        if (database.Length == 0) throw new RefusedException("DATABASE_URL names no database.");

        if (!AllowedWords.Any(w => database.Contains(w, StringComparison.OrdinalIgnoreCase)))
            throw new RefusedException(
                $"refusing to read database '{database}': the model tool only reads a database whose name contains 'test' or 'scratch'. " +
                "It reads the schema only, but a database that is not named as disposable is not one this tool should ever be pointed at.");

        var userInfo = uri.UserInfo.Split(':', 2);
        var builder = new NpgsqlConnectionStringBuilder
        {
            Host = uri.Host,
            Port = uri.IsDefaultPort || uri.Port < 0 ? 5432 : uri.Port,
            Database = database,
            Username = userInfo[0].Length == 0 ? null : Uri.UnescapeDataString(userInfo[0]),
            Password = userInfo.Length > 1 ? Uri.UnescapeDataString(userInfo[1]) : null,
            Pooling = false,
            ApplicationName = "gwc-model-tool",
            CommandTimeout = 30,
        };
        return new DatabaseTarget(builder.ConnectionString, database);
    }

    public override string ToString() => $"database '{Database}'";

    internal static string Describe(int count, string noun) => string.Create(CultureInfo.InvariantCulture, $"{count} {noun}{(count == 1 ? "" : "s")}");
}

/// <summary>A deliberate stop (exit code 2), as opposed to a crash.</summary>
internal sealed class RefusedException(string message) : Exception(message);
