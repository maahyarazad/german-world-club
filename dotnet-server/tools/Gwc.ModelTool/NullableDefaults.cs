using System.Data.Common;
using System.Globalization;
using System.Text.RegularExpressions;
using Microsoft.EntityFrameworkCore.Scaffolding;
using Microsoft.EntityFrameworkCore.Scaffolding.Metadata;

namespace Gwc.ModelTool;

/// <summary>
/// A NOT NULL column whose default is a constant that is not the CLR default (<c>visible boolean DEFAULT true</c>,
/// <c>per_person_limit integer DEFAULT 1</c>) is scaffolded as a plain <c>bool</c> / <c>int</c>. EF then treats the DEFAULT value
/// as "unset" and writes everything else, so a new entity that never mentions the property is stored as <c>false</c> / <c>0</c>,
/// where Node's INSERT, which omits the column, stores the default. Eight of the ten such columns are on/off flags
/// (<c>push_devices.enabled</c>, <c>stores.active</c>, <c>admin_users.is_active</c>, ...), so forgetting one would silently
/// switch something off.
/// <para>
/// The rule here is the one the enum columns already follow: make the property nullable, so "unset" can be said. Null on a new
/// entity omits the column and the database default applies; an explicit <c>false</c> is a real value and is written. The column
/// stays NOT NULL, so a read never returns null. A default that EQUALS the CLR default (<c>false</c>, <c>0</c>) is left alone:
/// there is nothing to confuse. A reference type needs no change either: its CLR default is null, which already means "unset".
/// </para>
/// <para>
/// It is a decorator on <see cref="IDatabaseModelFactory"/> because the scaffolder builds its own database model internally;
/// wrapping the factory is the only seam, and it makes the scaffolder's output and this tool's own model agree by construction.
/// </para>
/// </summary>
internal sealed partial class NullableDefaultsDatabaseModelFactory(IDatabaseModelFactory inner) : IDatabaseModelFactory
{
    private static readonly HashSet<string> NumericAndBool = new(StringComparer.OrdinalIgnoreCase)
    {
        "boolean", "smallint", "integer", "bigint", "int2", "int4", "int8", "real", "double precision", "float4", "float8", "numeric",
    };

    // true | false | a number, optionally quoted, optionally cast, optionally parenthesised: `true`, `1`, `'301'::smallint`, `(301)::smallint`.
    [GeneratedRegex(@"^\(*\s*'?(?<v>true|false|-?\d+(?:\.\d+)?)'?\s*\)*(?:::[a-z0-9 ]+)?\)*\z", RegexOptions.IgnoreCase | RegexOptions.CultureInvariant)]
    private static partial Regex ConstantDefault();

    /// <summary>Every column made nullable, as <c>table.column</c>, in the order met. Filled by both calls the tool makes; a set, so twice is once.</summary>
    public SortedSet<string> Adjusted { get; } = new(StringComparer.Ordinal);

    public DatabaseModel Create(string connectionString, DatabaseModelFactoryOptions options) => Adjust(inner.Create(connectionString, options));

    public DatabaseModel Create(DbConnection connection, DatabaseModelFactoryOptions options) => Adjust(inner.Create(connection, options));

    private DatabaseModel Adjust(DatabaseModel model)
    {
        foreach (var table in model.Tables)
        {
            foreach (var column in table.Columns)
            {
                if (column.IsNullable || column.ComputedColumnSql is not null || column.DefaultValueSql is null) continue;
                if (!NumericAndBool.Contains(column.StoreType ?? "")) continue;
                if (ConstantDefault().Match(column.DefaultValueSql) is not { Success: true } match) continue;
                if (EqualsClrDefault(match.Groups["v"].Value)) continue;

                // A key's value is its identity: "unset" is not something a key can mean.
                if (table.PrimaryKey?.Columns.Contains(column) == true)
                    throw new InvalidOperationException($"{table.Name}.{column.Name} is part of the primary key and has the constant default {column.DefaultValueSql}; decide by hand what an unset key means.");

                column.IsNullable = true;
                Adjusted.Add($"{table.Name}.{column.Name}");
            }
        }
        return model;
    }

    private static bool EqualsClrDefault(string literal) =>
        literal.Equals("false", StringComparison.OrdinalIgnoreCase)
        || (!literal.Equals("true", StringComparison.OrdinalIgnoreCase) && decimal.Parse(literal, CultureInfo.InvariantCulture) == 0m);
}
