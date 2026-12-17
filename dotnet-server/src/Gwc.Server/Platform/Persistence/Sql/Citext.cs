using Npgsql;
using NpgsqlTypes;

namespace Gwc.Server.Platform.Persistence.Sql;

/// <summary>
/// A raw-SQL parameter compared with one of the 16 <c>citext</c> columns. A plain string is sent as <c>text</c>, and
/// <c>citext = text</c> compares AS text: case-SENSITIVE, and it found 0 rows where LINQ (which types the parameter from
/// the column) found 1. So every interpolated statement that touches a <c>citext</c> column passes its value through
/// <see cref="Of"/> or casts it with <c>::citext</c>. The columns are listed in <c>contracts/data-access.md</c> §7.
/// </summary>
public static class Citext
{
    public static NpgsqlParameter Of(string? value) => new()
    {
        NpgsqlDbType = NpgsqlDbType.Citext,
        Value = (object?)value ?? DBNull.Value,
    };
}
