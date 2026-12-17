using System.Globalization;
using System.Text;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Metadata;

namespace Gwc.ModelTool;

internal sealed record GeneratedFile(string Path, string Content);

internal sealed record GenerationSummary(int Files, int Entities, int Enums, int EnumColumns, int RestoredKeys, int NullableDefaults, int WriteWhatTheyHold);

/// <summary>
/// The scaffolder's output plus what it cannot do: it skips every enum column and drops every key that includes one.
/// This adds both back, from the catalogue, and refuses (rather than guesses) whenever the catalogue holds something
/// the generator has not been taught.
/// </summary>
internal static class ModelGenerator
{
    public static async Task<(IReadOnlyList<GeneratedFile> Files, GenerationSummary Summary)> GenerateAsync(DatabaseTarget database, CancellationToken ct)
    {
        var catalogue = await Catalogue.ReadAsync(database.ConnectionString, ct);
        var scaffold = ScaffoldRunner.Run(database.ConnectionString);

        // Every entity type in the scaffolding model is a shared-type one (the classes are only written afterwards), so
        // "has a class" is not a property of the type. The one without a class is the join entity of a skip
        // navigation: the scaffolder maps that table as a many-to-many and writes no class for it.
        var joinEntities = scaffold.Model.GetEntityTypes().SelectMany(e => e.GetSkipNavigations()).Select(n => n.JoinEntityType).ToHashSet();
        var entities = scaffold.Model.GetEntityTypes().Where(e => !joinEntities.Contains(e)).ToDictionary(e => e.GetTableName() ?? "", e => e, StringComparer.Ordinal);
        EnsureEveryTableIsMapped(catalogue, scaffold.Model, entities);

        EnsureNoSilentDefaults(scaffold.Model);
        var entityNames = entities.Values.Select(e => e.Name).ToHashSet(StringComparer.Ordinal);
        var enumNames = NameEnums(catalogue, entityNames);

        var files = new List<GeneratedFile>(scaffold.Files)
        {
            RenderEnums(catalogue, enumNames),
            RenderColumns(catalogue, entities, enumNames, out var restoredKeys),
            RenderColumnDefaults(entities, scaffold.NullableDefaults, out var writeWhatTheyHold),
        };
        files.Sort((a, b) => StringComparer.Ordinal.Compare(a.Path, b.Path));
        EnsureNoDuplicatePaths(files);
        EnsureNoMedium(files);

        var summary = new GenerationSummary(files.Count, entities.Count, catalogue.Enums.Count, catalogue.EnumColumns.Count, restoredKeys, scaffold.NullableDefaults.Count, writeWhatTheyHold);
        return (files.Select(f => f with { Path = Program.ModelDirectory + f.Path }).ToList(), summary);
    }

    // ------------------------------------------------------------------ guards

    /// <summary>
    /// Every table must have an entity type, or a column was lost without anybody being told. The join table the
    /// scaffolder maps as a skip navigation has an entity type too (a shared-type one), so it counts as mapped.
    /// </summary>
    private static void EnsureEveryTableIsMapped(Catalogue catalogue, IModel model, Dictionary<string, IEntityType> entities)
    {
        var mapped = model.GetEntityTypes().Select(e => e.GetTableName()).Where(t => t is not null).ToHashSet(StringComparer.Ordinal);
        var missing = catalogue.Tables.Where(t => !mapped.Contains(t)).ToList();
        if (missing.Count > 0)
            throw new InvalidOperationException($"the scaffolder produced no entity for: {string.Join(", ", missing)}.");

        var extra = entities.Keys.Where(t => !catalogue.Tables.Contains(t)).ToList();
        if (extra.Count > 0)
            throw new InvalidOperationException($"the scaffolder mapped tables the catalogue does not list: {string.Join(", ", extra)}.");
    }

    /// <summary>
    /// The check behind <see cref="NullableDefaultsDatabaseModelFactory"/>: after it has run, no property may still be a plain value
    /// type with a constant default other than the CLR default. One that is (a type the factory does not look at: a date, a
    /// <c>char</c>) would be written as "unset" or silently replaced, and nobody would be told.
    /// </summary>
    private static void EnsureNoSilentDefaults(IModel model)
    {
        var left = new List<string>();
        foreach (var entity in model.GetEntityTypes())
            foreach (var property in entity.GetProperties())
            {
                var type = property.ClrType;
                if (!type.IsValueType || Nullable.GetUnderlyingType(type) is not null || property.GetDefaultValue() is not { } value) continue;
                if (!value.Equals(Activator.CreateInstance(type))) left.Add($"{entity.GetTableName()}.{property.GetColumnName()} ({type.Name}, default {value})");
            }
        if (left.Count > 0)
            throw new InvalidOperationException($"a non-nullable value column has a constant default the generator does not handle: {string.Join(", ", left)}. EF would treat the default as \"unset\" and write every other value.");
    }

    private static void EnsureNoDuplicatePaths(List<GeneratedFile> files)
    {
        var dup = files.GroupBy(f => f.Path, StringComparer.OrdinalIgnoreCase).FirstOrDefault(g => g.Count() > 1);
        if (dup is not null) throw new InvalidOperationException($"two generated files share the name {dup.Key} (ignoring case); a case-insensitive file system would lose one.");
    }

    private static void EnsureNoMedium(List<GeneratedFile> files)
    {
        var bad = files.FirstOrDefault(f => f.Content.Contains("Medium", StringComparison.Ordinal) && !f.Path.StartsWith("Enums", StringComparison.Ordinal));
        if (bad is not null)
            throw new InvalidOperationException($"{bad.Path} contains 'Medium': the media-aware pluralizer is not in effect.");
    }

    // ------------------------------------------------------------------ enums

    /// <summary>
    /// PostgreSQL type name to CLR name. The name is the Pascal-cased type name, and a name an entity class already
    /// has gets <c>Enum</c> appended: <c>asset_variant</c> and the table <c>asset_variants</c> both want
    /// <c>AssetVariant</c>. The rule is mechanical so that a future collision needs no human decision.
    /// </summary>
    private static Dictionary<string, string> NameEnums(Catalogue catalogue, HashSet<string> entityNames)
    {
        var names = new Dictionary<string, string>(StringComparer.Ordinal);
        foreach (var e in catalogue.Enums)
        {
            var clr = Naming.Pascal(e.PgName);
            if (entityNames.Contains(clr) || clr == ScaffoldRunner.ContextName) clr += "Enum";
            if (entityNames.Contains(clr)) throw new InvalidOperationException($"enum {e.PgName} cannot be named: {clr} is an entity class too.");
            names[e.PgName] = clr;
        }
        var dup = names.GroupBy(kv => kv.Value, StringComparer.Ordinal).FirstOrDefault(g => g.Count() > 1);
        if (dup is not null) throw new InvalidOperationException($"enums {string.Join(" and ", dup.Select(kv => kv.Key))} both become {dup.Key}.");
        return names;
    }

    private static GeneratedFile RenderEnums(Catalogue catalogue, Dictionary<string, string> names)
    {
        var sb = new StringBuilder(Header.Text);
        sb.Append("using Microsoft.EntityFrameworkCore;\n");
        sb.Append("using Npgsql;\n");
        sb.Append("using Npgsql.EntityFrameworkCore.PostgreSQL.Infrastructure;\n");
        sb.Append("using NpgsqlTypes;\n\n");
        sb.Append("namespace ").Append(ScaffoldRunner.ModelNamespace).Append(";\n");

        foreach (var e in catalogue.Enums)
        {
            sb.Append("\n/// <summary>PostgreSQL enum <c>").Append(e.PgName).Append("</c>. The first member is the CLR default, so see <see cref=\"GeneratedEnumColumns\"/> for how a column with a database default is typed.</summary>\n");
            sb.Append("public enum ").Append(names[e.PgName]).Append('\n').Append("{\n");
            var members = new HashSet<string>(StringComparer.Ordinal);
            foreach (var label in e.Labels)
            {
                var member = Naming.Pascal(label);
                if (!members.Add(member)) throw new InvalidOperationException($"enum {e.PgName}: two labels become {member}.");
                sb.Append("    [PgName(").Append(Naming.Literal(label)).Append(")] ").Append(member).Append(",\n");
            }
            sb.Append("}\n");
        }

        // Registered twice because Npgsql keeps two registries: the data source decides how a value is written to
        // the wire, the EF options decide how a parameter and a column of that CLR type are typed.
        AppendMapper(sb, "NpgsqlDataSourceBuilder", "builder", catalogue, names);
        AppendMapper(sb, "NpgsqlDbContextOptionsBuilder", "options", catalogue, names);
        return new GeneratedFile("Enums.g.cs", sb.ToString());
    }

    private static void AppendMapper(StringBuilder sb, string type, string parameter, Catalogue catalogue, Dictionary<string, string> names)
    {
        if (sb.ToString().Contains("public static class EnumMapping", StringComparison.Ordinal) == false)
            sb.Append("\n/// <summary>Registers every PostgreSQL enum above on a data source and on the EF options; both are required.</summary>\npublic static class EnumMapping\n{\n");
        else
            sb.Length -= 2; // the closing "}\n" of the class, reopened below
        sb.Append("    public static ").Append(type).Append(" MapEnums(this ").Append(type).Append(' ').Append(parameter).Append(")\n    {\n");
        foreach (var e in catalogue.Enums)
            sb.Append("        ").Append(parameter).Append(".MapEnum<").Append(names[e.PgName]).Append(">(").Append(Naming.Literal(e.PgName)).Append(");\n");
        sb.Append("        return ").Append(parameter).Append(";\n    }\n}\n");
    }

    // ------------------------------------------------------------------ enum columns and restored keys

    private static GeneratedFile RenderColumns(Catalogue catalogue, Dictionary<string, IEntityType> entities, Dictionary<string, string> enumNames, out int restoredKeys)
    {
        var enumColumns = catalogue.EnumColumns.GroupBy(c => c.Table, StringComparer.Ordinal).ToDictionary(g => g.Key, g => g.ToList(), StringComparer.Ordinal);
        var keyed = catalogue.PrimaryKeys.Where(k => enumColumns.TryGetValue(k.Table, out var cols) && k.Columns.Any(c => cols.Any(x => x.Column == c))).ToList();
        restoredKeys = keyed.Count;

        var classes = new StringBuilder();
        var config = new StringBuilder();
        config.Append("\n/// <summary>\n/// Column names, types and defaults for the enum properties above, and the primary keys the scaffolder dropped\n/// because they include an enum column. Called from the hand-written half of the context.\n/// </summary>\npublic static class GeneratedEnumColumns\n{\n");
        config.Append("    public static ModelBuilder ConfigureEnumColumns(this ModelBuilder modelBuilder)\n    {\n");

        foreach (var table in enumColumns.Keys.Concat(keyed.Select(k => k.Table)).Distinct(StringComparer.Ordinal).OrderBy(t => entities[t].Name, StringComparer.Ordinal))
        {
            var entity = entities[table];
            var cls = entity.Name;
            var props = new Dictionary<string, string>(StringComparer.Ordinal); // column -> property name
            var taken = entity.GetProperties().Select(p => p.Name).Concat(entity.GetNavigations().Select(n => n.Name)).Append(cls).ToHashSet(StringComparer.Ordinal);
            foreach (var p in entity.GetProperties()) props[p.GetColumnName()] = p.Name;

            classes.Append("\npublic partial class ").Append(cls).Append("\n{\n");
            config.Append("        modelBuilder.Entity<").Append(cls).Append(">(entity =>\n        {\n");

            var key = keyed.FirstOrDefault(k => k.Table == table);
            var lines = new List<string>();
            foreach (var column in enumColumns.GetValueOrDefault(table) ?? [])
            {
                var name = Naming.Pascal(column.Column);
                if (!taken.Add(name)) throw new InvalidOperationException($"{table}.{column.Column}: the property name {name} is already taken on {cls}.");
                props[column.Column] = name;

                var hasDefault = column.DefaultSql is not null;
                if (!column.NotNull && hasDefault)
                    throw new InvalidOperationException($"{table}.{column.Column} is nullable and has a default: a null property could mean \"write NULL\" or \"use the default\", and EF cannot tell them apart.");
                if (key is not null && key.Columns.Contains(column.Column) && (hasDefault || !column.NotNull))
                    throw new InvalidOperationException($"{table}.{column.Column} is part of the primary key and has a default or is nullable.");

                // A NOT NULL column with a default is nullable in C#: null means "let the database choose". With the
                // property non-nullable and a default configured, EF treats the CLR default (the enum's FIRST member)
                // as "not set", so explicitly writing that member would silently store the database default instead.
                var nullable = !column.NotNull || hasDefault;
                var type = enumNames[column.EnumPgName] + (nullable ? "?" : "");
                classes.Append("    /// <summary>Column <c>").Append(column.Column).Append("</c>, PostgreSQL enum <c>").Append(column.EnumPgName).Append("</c>");
                if (hasDefault) classes.Append(". NOT NULL with default <c>").Append(XmlText(column.DefaultSql!)).Append("</c>: <c>null</c> on insert lets the database choose.");
                else if (!column.NotNull) classes.Append(", nullable.");
                else classes.Append(", NOT NULL.");
                classes.Append("</summary>\n");
                classes.Append("    public ").Append(type).Append(' ').Append(name).Append(" { get; set; }\n");

                var sb = new StringBuilder("            entity.Property(e => e.").Append(name).Append(")\n                .HasColumnName(").Append(Naming.Literal(column.Column)).Append(")\n                .HasColumnType(").Append(Naming.Literal(column.EnumPgName)).Append(')');
                if (hasDefault) sb.Append("\n                .HasDefaultValueSql(").Append(Naming.Literal(column.DefaultSql!)).Append(')');
                sb.Append(";\n");
                lines.Add(sb.ToString());
            }

            if (key is not null)
            {
                var names = key.Columns.Select(c => props.TryGetValue(c, out var n) ? n : throw new InvalidOperationException($"{table}: primary key column {c} has no property.")).ToList();
                var expression = names.Count == 1 ? "e." + names[0] : "new { " + string.Join(", ", names.Select(n => "e." + n)) + " }";
                config.Append("            entity.HasKey(e => ").Append(expression).Append(").HasName(").Append(Naming.Literal(key.Constraint)).Append(");\n");
            }
            foreach (var l in lines) config.Append(l);

            classes.Append("}\n");
            config.Append("        });\n\n");
        }

        config.Append("        return modelBuilder;\n    }\n}\n");

        var header = new StringBuilder(Header.Text);
        header.Append("using Microsoft.EntityFrameworkCore;\n\nnamespace ").Append(ScaffoldRunner.ModelNamespace).Append(";\n");
        return new GeneratedFile("EnumColumns.g.cs", header.Append(classes).Append(config).ToString());
    }

    /// <summary>
    /// A NULLABLE column with a default. EF reads a null property as "unset" and, with a default configured, omits the column, so
    /// the database default is stored and an explicit NULL can never be. That is wrong whenever NULL means something other than
    /// the default: <c>offers.per_person_limit</c> defaults to 1 and NULL means "no limit" (<c>redeem.ts</c> tests
    /// <c>!== null</c>), so an offer created with no limit would silently become "once per person". These properties are told to
    /// <c>ValueGeneratedNever</c>: EF writes what the entity holds, NULL included. The cost, a property nobody set is NULL and not
    /// the default, is the smaller one: the slice that inserts says what it means.
    /// </summary>
    private static GeneratedFile RenderColumnDefaults(Dictionary<string, IEntityType> entities, IReadOnlyCollection<string> madeNullable, out int count)
    {
        var lines = new List<string>();
        foreach (var entity in entities.Values.OrderBy(e => e.Name, StringComparer.Ordinal))
            foreach (var property in entity.GetProperties().OrderBy(p => p.Name, StringComparer.Ordinal))
            {
                // A column the NullableDefaults decorator made nullable is NOT NULL in the database: its null means "use the
                // default", the opposite of what this file does, so it must never be listed here.
                if (madeNullable.Contains($"{entity.GetTableName()}.{property.GetColumnName()}")) continue;
                if (property.IsNullable && !property.IsPrimaryKey() && (property.GetDefaultValue() is not null || property.GetDefaultValueSql() is not null))
                    lines.Add($"        modelBuilder.Entity<{entity.Name}>().Property(e => e.{property.Name}).ValueGeneratedNever(); // {entity.GetTableName()}.{property.GetColumnName()}\n");
            }
        count = lines.Count;

        var text = new StringBuilder(Header.Text);
        text.Append("using Microsoft.EntityFrameworkCore;\n\nnamespace ").Append(ScaffoldRunner.ModelNamespace).Append(";\n\n");
        text.Append("/// <summary>\n/// Nullable columns that also have a database default. EF would omit a null property and store the default, which makes an\n");
        text.Append("/// explicit NULL impossible to write; these properties are written as they are held. See <c>tools/Gwc.ModelTool</c>.\n/// </summary>\n");
        text.Append("public static class GeneratedColumnDefaults\n{\n    public static ModelBuilder ConfigureColumnDefaults(this ModelBuilder modelBuilder)\n    {\n");
        foreach (var l in lines) text.Append(l);
        text.Append("        return modelBuilder;\n    }\n}\n");
        return new GeneratedFile("ColumnDefaults.g.cs", text.ToString());
    }

    /// <summary>Only the three characters that matter in element text; <c>SecurityElement.Escape</c> also rewrites quotes, which makes a SQL literal unreadable.</summary>
    private static string XmlText(string text) => text.Replace("&", "&amp;", StringComparison.Ordinal).Replace("<", "&lt;", StringComparison.Ordinal).Replace(">", "&gt;", StringComparison.Ordinal);

    internal static string Describe(GenerationSummary s) =>
        string.Create(CultureInfo.InvariantCulture, $"{s.Files} files, {s.Entities} entity classes, {s.Enums} enums on {s.EnumColumns} columns, {s.RestoredKeys} primary keys restored, {s.NullableDefaults} constant defaults made nullable, {s.WriteWhatTheyHold} nullable defaults write what they hold");
}
