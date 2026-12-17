using Npgsql;

namespace Gwc.ModelTool;

internal sealed record EnumType(string PgName, IReadOnlyList<string> Labels);

/// <summary>One enum-typed column. <see cref="DefaultSql"/> is the expression PostgreSQL stores, for example <c>'active'::member_status</c>.</summary>
internal sealed record EnumColumn(string Table, string Column, string EnumPgName, bool NotNull, string? DefaultSql);

internal sealed record PrimaryKey(string Table, string Constraint, IReadOnlyList<string> Columns);

/// <summary>
/// What the scaffolder cannot see, read straight from the PostgreSQL catalogue. Everything is read with the
/// <c>public</c> schema in mind: Node's migrations create nothing elsewhere, and pg-boss keeps its own tables (and
/// its own enum) in a schema this model deliberately does not cover.
/// </summary>
internal sealed class Catalogue
{
    public required IReadOnlyList<EnumType> Enums { get; init; }
    public required IReadOnlyList<EnumColumn> EnumColumns { get; init; }
    public required IReadOnlyList<PrimaryKey> PrimaryKeys { get; init; }
    public required IReadOnlyList<string> Tables { get; init; }

    public static async Task<Catalogue> ReadAsync(string connectionString, CancellationToken ct)
    {
        await using var source = NpgsqlDataSource.Create(connectionString);
        await using var connection = await source.OpenConnectionAsync(ct);

        var tables = new List<string>();
        await foreach (var row in Rows(connection, """
            select c.relname from pg_class c join pg_namespace n on n.oid = c.relnamespace
            where n.nspname = 'public' and c.relkind in ('r', 'p') order by c.relname
            """, ct))
            tables.Add(row.GetString(0));

        var labels = new SortedDictionary<string, List<string>>(StringComparer.Ordinal);
        await foreach (var row in Rows(connection, """
            select t.typname, e.enumlabel from pg_enum e
            join pg_type t on t.oid = e.enumtypid
            join pg_namespace n on n.oid = t.typnamespace and n.nspname = 'public'
            order by t.typname, e.enumsortorder
            """, ct))
        {
            var name = row.GetString(0);
            if (!labels.TryGetValue(name, out var list)) labels[name] = list = [];
            list.Add(row.GetString(1));
        }

        // An enum ARRAY column would be skipped by the scaffolder exactly like a plain enum one, and nothing here
        // knows how to bring it back. Refusing is better than a model that quietly lacks a column.
        await foreach (var row in Rows(connection, """
            select c.relname || '.' || a.attname from pg_attribute a
            join pg_class c on c.oid = a.attrelid
            join pg_namespace cn on cn.oid = c.relnamespace and cn.nspname = 'public'
            join pg_type t on t.oid = a.atttypid and t.typcategory = 'A'
            join pg_type el on el.oid = t.typelem and el.typtype = 'e'
            where c.relkind in ('r', 'p') and a.attnum > 0 and not a.attisdropped
            """, ct))
            throw new InvalidOperationException($"{row.GetString(0)} is an array of a PostgreSQL enum, which this tool does not map. Teach the tool before adding one.");

        var columns = new List<EnumColumn>();
        await foreach (var row in Rows(connection, """
            select c.relname, a.attname, t.typname, n.nspname, a.attnotnull, pg_get_expr(d.adbin, d.adrelid)
            from pg_attribute a
            join pg_class c on c.oid = a.attrelid
            join pg_namespace cn on cn.oid = c.relnamespace and cn.nspname = 'public'
            join pg_type t on t.oid = a.atttypid and t.typtype = 'e'
            join pg_namespace n on n.oid = t.typnamespace
            left join pg_attrdef d on d.adrelid = a.attrelid and d.adnum = a.attnum
            where c.relkind in ('r', 'p') and a.attnum > 0 and not a.attisdropped
            order by c.relname, a.attnum
            """, ct))
        {
            var typeSchema = row.GetString(3);
            if (typeSchema != "public")
                throw new InvalidOperationException($"{row.GetString(0)}.{row.GetString(1)} uses the enum {typeSchema}.{row.GetString(2)}, outside the public schema; this tool maps public enums only.");
            columns.Add(new EnumColumn(row.GetString(0), row.GetString(1), row.GetString(2), row.GetBoolean(4), row.IsDBNull(5) ? null : row.GetString(5)));
        }

        var keys = new List<PrimaryKey>();
        await foreach (var row in Rows(connection, """
            select c.relname, con.conname, array_agg(a.attname order by k.ord)
            from pg_constraint con
            join pg_class c on c.oid = con.conrelid
            join pg_namespace n on n.oid = c.relnamespace and n.nspname = 'public'
            cross join lateral unnest(con.conkey) with ordinality as k(attnum, ord)
            join pg_attribute a on a.attrelid = con.conrelid and a.attnum = k.attnum
            where con.contype = 'p'
            group by c.relname, con.conname
            order by c.relname
            """, ct))
            keys.Add(new PrimaryKey(row.GetString(0), row.GetString(1), row.GetFieldValue<string[]>(2)));

        return new Catalogue
        {
            Tables = tables,
            Enums = labels.Select(kv => new EnumType(kv.Key, kv.Value)).ToList(),
            EnumColumns = columns,
            PrimaryKeys = keys,
        };
    }

    private static async IAsyncEnumerable<NpgsqlDataReader> Rows(NpgsqlConnection connection, string sql, [System.Runtime.CompilerServices.EnumeratorCancellation] CancellationToken ct)
    {
        await using var command = new NpgsqlCommand(sql, connection);
        await using var reader = await command.ExecuteReaderAsync(ct);
        while (await reader.ReadAsync(ct)) yield return reader;
    }
}
