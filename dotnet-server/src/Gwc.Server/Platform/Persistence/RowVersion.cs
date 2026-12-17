using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Query.SqlExpressions;

namespace Gwc.Server.Platform.Persistence;

/// <summary>
/// A row's edit-conflict version: its <c>updated_at</c> to the MICROSECOND, <c>2026-12-17T09:30:00.123456Z</c>
/// (<c>server/src/db/version.ts</c>). PostgreSQL formats it and .NET never does: a <see cref="DateTime"/> has 100 ns ticks
/// and the client compares strings, so both sides must cut at the same digit, and Node's JavaScript <c>Date</c> keeps only
/// milliseconds. The database stamps <c>updated_at</c> on every UPDATE by trigger, so no code path can forget to move it.
/// Use inside a query: <c>Select(a =&gt; new { Version = RowVersion.Of(a.UpdatedAt) })</c>.
/// </summary>
public static class RowVersion
{
    /// <summary>It is a function the database evaluates; there is no in-memory form, and a call outside a query is a bug.</summary>
    public static string Of(DateTime updatedAt) =>
        throw new NotSupportedException($"{nameof(RowVersion)}.{nameof(Of)} is translated to SQL and can only be used inside an EF query.");

    /// <summary>
    /// Maps <see cref="Of"/> to <c>to_char(timezone('UTC', x), 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')</c>, which is
    /// <c>to_char(x AT TIME ZONE 'UTC', ...)</c>, the expression Node writes, with the operator in function form. Both
    /// literals are SQL fragments because a constant needs a type mapping and a translation delegate cannot ask for one.
    /// </summary>
    internal static void MapTo(ModelBuilder modelBuilder) =>
        modelBuilder.HasDbFunction(typeof(RowVersion).GetMethod(nameof(Of), [typeof(DateTime)])!)
            .HasTranslation(arguments => new SqlFunctionExpression(
                "to_char",
                [
                    new SqlFunctionExpression(
                        "timezone",
                        [new SqlFragmentExpression("'UTC'"), arguments[0]],
                        nullable: true,
                        argumentsPropagateNullability: [false, true],
                        typeof(DateTime),
                        // The intermediate is a timestamp that never leaves SQL; it only needs SOME mapping so the tree is complete,
                        // and the argument's own (the column's) is the natural one.
                        arguments[0].TypeMapping),
                    new SqlFragmentExpression("'YYYY-MM-DD\"T\"HH24:MI:SS.US\"Z\"'"),
                ],
                nullable: true,
                argumentsPropagateNullability: [true, false],
                typeof(string),
                typeMapping: null));
}
