using System.Globalization;
using System.Linq.Expressions;
using System.Reflection;
using Gwc.Server.Platform.Persistence;
using Gwc.Server.Platform.Persistence.Sql;
using Gwc.Server.Tests.Fixtures;
using Gwc.Server.Tests.Repo;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Metadata;
using Microsoft.EntityFrameworkCore.Storage;
using Npgsql;
using NpgsqlTypes;
using Xunit;

namespace Gwc.Server.Tests.Persistence;

/// <summary>
/// <c>citext</c> compares case-insensitively, but only if the parameter is a <c>citext</c> too. A plain string is sent as
/// <c>text</c> and <c>citext = text</c> compares AS text: case-sensitive, and 0 rows where LINQ finds 1 (<c>data-access.md</c> §7).
/// For each of the 16 columns: a row is stored in lower case and looked up in upper case, by LINQ and by raw SQL through
/// <see cref="Citext"/>; the counter-assertion is the same raw lookup without it, which must find nothing.
/// Rows are made with triggers off (foreign keys included) inside a transaction that is never committed.
/// </summary>
[Collection(DatabaseCollection.Name)]
public sealed class CitextLookupTests(DbFixture fixture)
{
    public static readonly string[] Columns =
    [
        "admin_users.email", "events.slug", "mail_outbox.to_address", "marketplace_job_details.city", "marketplace_property_details.city",
        "marketplace_property_details.postal_code", "marketplace_vehicle_details.make", "marketplace_vehicle_details.model",
        "members.email", "members.handle", "offer_categories.slug", "organisation_users.email", "organisations.slug", "seo_metadata.slug",
        "thread_post_mentions.handle_as_written", "vehicle_features.key",
    ];

    public static TheoryData<string> ColumnNames()
    {
        var data = new TheoryData<string>();
        foreach (var c in Columns) data.Add(c);
        return data;
    }

    [RepoFact(Need.ScratchDatabase)]
    public async Task The_list_above_is_every_citext_column_in_the_catalogue()
    {
        await using var db = fixture.NewContext();
        var catalogue = await db.Database.SqlQuery<string>($"""
            SELECT table_name || '.' || column_name AS "Value" FROM information_schema.columns
            WHERE table_schema = 'public' AND udt_name = 'citext' ORDER BY 1
            """).ToListAsync();

        Assert.Equal(16, catalogue.Count);
        Assert.Equal(Columns.OrderBy(c => c, StringComparer.Ordinal), catalogue);
    }

    [RepoTheory(Need.ScratchDatabase), MemberData(nameof(ColumnNames))]
    public async Task A_differently_cased_value_is_found_by_LINQ_and_by_raw_SQL_that_types_the_parameter(string name)
    {
        var (table, column) = (name.Split('.')[0], name.Split('.')[1]);
        await using var session = await fixture.AsReplicaAsync();
        await session.BeginRollbackScopeAsync();
        var stored = StoredValue(column);
        var typed = stored.ToUpperInvariant();
        Assert.NotEqual(stored, typed);
        await InsertRowAsync(session, table, column, stored);

        Assert.Equal(1, await CountByLinqAsync(session.Context, table, column, typed));
        Assert.Equal(1, await CountRawAsync(session, table, column, Citext.Of(typed)));
        // Counter-assertion: the same raw lookup with a plain text parameter finds NOTHING. This is the trap Citext.Of closes.
        Assert.Equal(0, await CountRawAsync(session, table, column, new NpgsqlParameter { NpgsqlDbType = NpgsqlDbType.Text, Value = typed }));
    }

    /// <summary>
    /// A column whose CHECK allows only some text, so a type-based dummy is refused. Each entry names the check it satisfies; a
    /// table that needs one more fails here with the database's own message naming the constraint.
    /// </summary>
    private static readonly Dictionary<string, string> Overrides = new()
    {
        ["marketplace_property_details.deal"] = "'rent'", // marketplace_property_details_deal_check: rent or sale
    };

    private static string StoredValue(string column) =>
        (column.Contains("email") || column == "to_address" ? "probe" + Guid.NewGuid().ToString("N")[..8] + "@test.invalid" : "probe" + Guid.NewGuid().ToString("N")[..8]);

    private static async Task<int> CountRawAsync(ReplicaSession session, string table, string column, NpgsqlParameter value)
    {
        value.ParameterName = "v";
        await using var command = new NpgsqlCommand($"SELECT count(*) FROM \"{table}\" WHERE \"{column}\" = @v", session.Connection,
            (NpgsqlTransaction)session.Context.Database.CurrentTransaction!.GetDbTransaction());
        command.Parameters.Add(value);
        return Convert.ToInt32(await command.ExecuteScalarAsync(), CultureInfo.InvariantCulture);
    }

    /// <summary>A LINQ equality on the column of whichever entity maps the table, built from the model so all 16 share one test.</summary>
    private static Task<int> CountByLinqAsync(GwcDbContext db, string table, string column, string value)
    {
        var entity = db.Model.GetEntityTypes().Single(e => e.GetTableName() == table);
        var property = entity.GetProperties().Single(p => p.GetColumnName(StoreObjectIdentifier.Table(table)) == column);
        var set = typeof(DbContext).GetMethod(nameof(DbContext.Set), Type.EmptyTypes)!.MakeGenericMethod(entity.ClrType).Invoke(db, null)!;

        // The value is read from a field of a captured object so EF sends it as a PARAMETER, the way a handler's variable is,
        // and not as a literal (which PostgreSQL would resolve to citext on its own and prove nothing).
        var holder = new Holder(value);
        var x = Expression.Parameter(entity.ClrType, "x");
        var equal = Expression.Equal(
            Expression.Call(typeof(EF), nameof(EF.Property), [typeof(string)], x, Expression.Constant(property.Name)),
            Expression.Field(Expression.Constant(holder), nameof(Holder.Value)));
        var where = typeof(Queryable).GetMethods().Single(m => m.Name == nameof(Queryable.Where) && m.GetParameters()[1].ParameterType.GetGenericArguments()[0].GetGenericArguments().Length == 2)
            .MakeGenericMethod(entity.ClrType).Invoke(null, [set, Expression.Lambda(equal, x)])!;
        var count = typeof(Queryable).GetMethods().Single(m => m.Name == nameof(Queryable.Count) && m.GetParameters().Length == 1).MakeGenericMethod(entity.ClrType);
        return Task.FromResult((int)count.Invoke(null, [where])!);
    }

    private sealed class Holder(string value)
    {
        public readonly string Value = value;
    }

    /// <summary>
    /// One row with only what the table requires, read from the catalogue: every NOT NULL column without a default gets a
    /// value of its type, and the column under test gets <paramref name="stored"/>.
    /// </summary>
    private static async Task InsertRowAsync(ReplicaSession session, string table, string target, string stored)
    {
        var tx = (NpgsqlTransaction)session.Context.Database.CurrentTransaction!.GetDbTransaction();
        var columns = new List<(string Name, string Udt, int? Length)>();
        await using (var read = new NpgsqlCommand("""
            SELECT column_name, udt_name, character_maximum_length FROM information_schema.columns
            WHERE table_schema = 'public' AND table_name = @t AND (column_name = @c OR (is_nullable = 'NO' AND column_default IS NULL AND is_generated = 'NEVER' AND is_identity = 'NO'))
            ORDER BY ordinal_position
            """, session.Connection, tx))
        {
            read.Parameters.AddWithValue("t", table);
            read.Parameters.AddWithValue("c", target);
            await using var reader = await read.ExecuteReaderAsync();
            while (await reader.ReadAsync()) columns.Add((reader.GetString(0), reader.GetString(1), reader.IsDBNull(2) ? null : reader.GetInt32(2)));
        }

        var values = new List<string>();
        foreach (var (name, udt, length) in columns)
        {
            if (name == target) { values.Add("@stored"); continue; }
            values.Add(Overrides.TryGetValue($"{table}.{name}", out var literal) ? literal : await DummyAsync(session, tx, udt, length));
        }
        await using var insert = new NpgsqlCommand(
            $"INSERT INTO \"{table}\" ({string.Join(", ", columns.Select(c => $"\"{c.Name}\""))}) VALUES ({string.Join(", ", values)})", session.Connection, tx);
        insert.Parameters.AddWithValue("stored", NpgsqlDbType.Text, stored);
        await insert.ExecuteNonQueryAsync();
    }

    private static async Task<string> DummyAsync(ReplicaSession session, NpgsqlTransaction tx, string udt, int? length)
    {
        switch (udt)
        {
            case "uuid": return "gen_random_uuid()";
            case "text" or "varchar" or "citext": return "'" + "dummy" + Guid.NewGuid().ToString("N")[..8] + "'";
            case "bpchar": return "'" + "AB"[..Math.Min(2, length ?? 2)] + "'";
            case "int2" or "int4" or "int8" or "numeric" or "float4" or "float8": return "1";
            case "bool": return "false";
            case "date": return "current_date";
            case "timestamptz" or "timestamp": return "now()";
            case "jsonb" or "json": return "'{}'";
            case "bytea": return "'\\x01'::bytea";
        }
        // An enum: its first label.
        await using var label = new NpgsqlCommand("SELECT e.enumlabel FROM pg_enum e JOIN pg_type t ON t.oid = e.enumtypid WHERE t.typname = @u ORDER BY e.enumsortorder LIMIT 1", session.Connection, tx);
        label.Parameters.AddWithValue("u", udt);
        return await label.ExecuteScalarAsync() is string first ? $"'{first}'::\"{udt}\"" : throw new InvalidOperationException($"No dummy value for column type '{udt}': teach CitextLookupTests about it.");
    }
}
