using Gwc.Architecture.Tests.Rules;
using Gwc.Architecture.Tests.Support;

namespace Gwc.Architecture.Tests;

internal static class Snippet
{
    /// <summary>A file that exists only in memory: the deliberate violator (or the clean neighbour) a rule's counter-assertion is run over.</summary>
    public static IReadOnlyList<SourceFile> Of(string code, string path = "Features/Demo/Do/Do.Handler.cs") => [new SourceFile(path, code)];
}

/// <summary>Every rule below runs over the real tree (and must find it non-empty, or "clean" means nothing) and over a violator it must catch.</summary>
public sealed class NoSelectStarTests
{
    [Fact]
    public void No_query_selects_a_wildcard()
    {
        Assert.NotEmpty(SourceTree.Server);
        Assert.Empty(TextRules.SelectStar(SourceTree.Server));
    }

    [Theory]
    [InlineData("db.Database.SqlQuery<Row>($\"SELECT * FROM members WHERE id = {id}\")")]
    [InlineData("var s = @\"select\n  *\n from t\";")]
    [InlineData("var s = \"SELECT m.* FROM members m\";")]
    [InlineData("var s = \"SELECT DISTINCT * FROM t\";")]
    [InlineData("var s = \"INSERT INTO t (a) VALUES (1) RETURNING *\";")]
    [InlineData("var s = $\"\"\"\n  SELECT *\n  FROM t\n  \"\"\";")]
    public void A_wildcard_in_a_string_is_found(string code) => Assert.NotEmpty(TextRules.SelectStar(Snippet.Of(code)));

    [Theory]
    [InlineData("var s = \"SELECT count(*) FROM members\";")]
    [InlineData("var s = \"SELECT id, email FROM members\";")]
    [InlineData("// SELECT * is forbidden, see CLAUDE.md\nvar s = 1;")]
    [InlineData("/* RETURNING * */ var s = 1;")]
    [InlineData("var total = a * b; var q = x.Select(p => p);")]
    public void A_neighbour_that_is_not_a_wildcard_is_left_alone(string code) => Assert.Empty(TextRules.SelectStar(Snippet.Of(code)));
}

public sealed class PersistenceRulesTests
{
    [Fact]
    public void The_server_uses_no_raw_sql_api()
    {
        Assert.NotEmpty(SourceTree.Server);
        Assert.Empty(TextRules.RawSql(SourceTree.Server));
    }

    [Theory]
    [InlineData("db.Users.FromSqlRaw(sql)")]
    [InlineData("db.Database.SqlQueryRaw<int>(sql)")]
    [InlineData("await db.Database.ExecuteSqlRawAsync(sql)")]
    public void A_raw_sql_call_is_found(string code) => Assert.NotEmpty(TextRules.RawSql(Snippet.Of(code)));

    [Theory]
    [InlineData("db.Users.FromSql($\"select id from t where x = {x}\")")]
    [InlineData("await db.Database.ExecuteSqlAsync($\"update t set a = {a}\")")]
    [InlineData("// never FromSqlRaw\nvar a = 1;")]
    [InlineData("var s = \"ExecuteSqlRaw\";")]
    public void The_interpolated_forms_and_a_mention_are_left_alone(string code) => Assert.Empty(TextRules.RawSql(Snippet.Of(code)));

    [Fact]
    public void Npgsql_is_used_directly_only_where_a_reason_is_recorded()
    {
        Assert.Empty(TextRules.DirectNpgsql(SourceTree.Server, TextRules.NpgsqlAllowed));
        Assert.All(TextRules.NpgsqlAllowed, a => Assert.False(string.IsNullOrWhiteSpace(a.Reason), a.Path + " has no reason"));
    }

    [Theory]
    [InlineData("Features/Members/List/List.Handler.cs", "var c = new NpgsqlCommand(sql, connection);")]
    [InlineData("Features/Members/List/List.Handler.cs", "NpgsqlDataSource source;")]
    [InlineData("Platform/Audit/AuditWriter.cs", "using var c = new NpgsqlConnection(cs);")]
    [InlineData("Platform/Jobs/Other.cs", "var b = new NpgsqlBatch();")]
    public void Npgsql_outside_the_allowed_places_is_found(string path, string code) =>
        Assert.NotEmpty(TextRules.DirectNpgsql(Snippet.Of(code, path), TextRules.NpgsqlAllowed));

    [Theory]
    [InlineData("Platform/Persistence/PersistenceModule.cs", "NpgsqlDataSource.Create(cs);")]
    [InlineData("Platform/Jobs/JobRunner.cs", "var c = new NpgsqlCommand(sql, connection);")]
    [InlineData("Features/Rag/Search/Search.Handler.cs", "var c = new NpgsqlCommand(sql, connection);")]
    [InlineData("Features/Members/List/List.Handler.cs", "// uses NpgsqlCommand? no\nvar x = 1;")]
    public void Npgsql_in_an_allowed_place_or_in_a_comment_is_left_alone(string path, string code) =>
        Assert.Empty(TextRules.DirectNpgsql(Snippet.Of(code, path), TextRules.NpgsqlAllowed));

    [Fact]
    public void Nothing_in_the_server_the_tools_or_the_tests_creates_or_changes_a_schema()
    {
        Assert.NotEmpty(SourceTree.Everywhere);
        Assert.Empty(TextRules.SchemaOwnership(SourceTree.Everywhere));
    }

    [Theory]
    [InlineData("await db.Database.MigrateAsync();")]
    [InlineData("db.Database.Migrate();")]
    [InlineData("await db.Database.EnsureCreatedAsync();")]
    [InlineData("db.Database.EnsureDeleted();")]
    [InlineData("public partial class Initial : Migration { }")]
    [InlineData("public class Initial : Microsoft.EntityFrameworkCore.Migrations.Migration { }")]
    [InlineData("namespace Gwc.Server.Migrations;")]
    [InlineData("using Microsoft.EntityFrameworkCore.Migrations;")]
    [InlineData("using Dapper;")]
    public void A_schema_change_or_a_second_data_access_library_is_found(string code) => Assert.NotEmpty(TextRules.SchemaOwnership(Snippet.Of(code)));

    [Fact]
    public void A_Migrations_folder_is_found_by_its_path() =>
        Assert.NotEmpty(TextRules.SchemaOwnership(Snippet.Of("class A;", "src/Gwc.Server/Migrations/Init.cs")));

    [Theory]
    [InlineData("// no Migrate() here, no EnsureCreated, no Dapper\nclass A;")]
    [InlineData("var s = \"the Migrations folder is Node's\";")]
    [InlineData("var n = typeof(MigrationHistory);")]
    public void Prose_about_them_is_left_alone(string code) => Assert.Empty(TextRules.SchemaOwnership(Snippet.Of(code)));
}

public sealed class NoDispatchRPackageTests
{
    private const string Bare = "<Project><ItemGroup><PackageReference Include=\"DispatchR\" Version=\"1.0.0\" /></ItemGroup></Project>";

    [Fact]
    public void No_project_or_props_document_names_the_bare_DispatchR_package()
    {
        var documents = PackageRules.Documents().ToList();

        Assert.True(documents.Count >= 4, "the scan found almost no project files, so a clean result would mean nothing");
        Assert.Empty(documents.SelectMany(d => PackageRules.PackageId(d.Path, d.Xml, "DispatchR")));
    }

    [Fact]
    public void The_packages_the_plan_chose_are_there_so_the_rule_is_not_satisfied_by_having_no_DispatchR_at_all()
    {
        var all = string.Join("\n", PackageRules.Documents().Select(d => d.Xml));

        Assert.Contains("Include=\"DispatchR.Mediator\"", all, StringComparison.Ordinal);
    }

    [Theory]
    [InlineData(Bare)]
    [InlineData("<Project><ItemGroup><PackageVersion Include=\"dispatchr\" Version=\"1.0.0\" /></ItemGroup></Project>")]
    [InlineData("<Project><ItemGroup><PackageReference Update=\"DispatchR\" /></ItemGroup></Project>")]
    public void The_bare_id_is_found_in_any_spelling(string xml) => Assert.NotEmpty(PackageRules.PackageId("x.csproj", xml, "DispatchR"));

    [Theory]
    [InlineData("<Project><ItemGroup><PackageReference Include=\"DispatchR.Mediator\" /></ItemGroup></Project>")]
    [InlineData("<Project><ItemGroup><PackageVersion Include=\"DispatchR.Mediator.Abstractions\" Version=\"2.3.1\" /></ItemGroup></Project>")]
    [InlineData("<Project><!-- PackageReference Include=\"DispatchR\" --></Project>")]
    public void The_chosen_packages_and_a_comment_are_left_alone(string xml) => Assert.Empty(PackageRules.PackageId("x.csproj", xml, "DispatchR"));
}

public sealed class LiteralMapCallsTests
{
    [Fact]
    public void Every_route_in_the_server_is_a_literal_declared_Map_call()
    {
        Assert.NotEmpty(SourceTree.Server);
        Assert.Empty(TextRules.MapCalls(SourceTree.Server));
    }

    [Theory]
    [InlineData("g.MapGet(\"/x\", Handle).Declare(Posture.Public(), c, b);")]
    [InlineData("g.MapPost(\"/x\", SignInEndpoint.Handle)\n  .Declare(Posture.Public(), c);")]
    [InlineData("g.MapPut(\"/x\", static (int id) => Results.Ok(id)).Declare(Posture.Public(), c);")]
    [InlineData("g.MapDelete(\"/x\", static async (IMediator m, CancellationToken ct) => await m.Send(new C(), ct)).Declare(Posture.Public(), c);")]
    [InlineData("g.MapPatch(\"/x\", static x => x).Declare(Posture.Public(), c);")]
    [InlineData("var group = app.MapGroup(\"/auth\"); app.MapOpenApi();")]
    [InlineData("// g.MapGet(\"/x\", (int a) => a);\nvar a = 1;")]
    [InlineData("var s = \"g.MapGet(x, y)\";")]
    public void A_declared_route_with_a_method_group_or_a_static_lambda_is_left_alone(string code) => Assert.Empty(TextRules.MapCalls(Snippet.Of(code)));

    [Theory]
    [InlineData("g.MapGet(\"/x\", (HttpContext c) => Results.Ok()).Declare(Posture.Public(), r);", "static lambda")]
    [InlineData("g.MapGet(\"/x\", async () => Results.Ok()).Declare(Posture.Public(), r);", "static lambda")]
    [InlineData("g.MapGet(\"/x\", x => x).Declare(Posture.Public(), r);", "static lambda")]
    [InlineData("g.MapGet(\"/x\", Handle);", "Declare")]
    [InlineData("g.MapGet(\"/x\", Handle).Produces<A>().Declare(Posture.Public(), r);", "Declare")]
    [InlineData("g.MapPost(\"/x\", Handle)\n  .WithName(\"x\");", "Declare")]
    [InlineData("g.MapMethods(\"/x\", [\"GET\"], Handle).Declare(Posture.Public(), r);", "MapMethods")]
    [InlineData("app.Map(\"/x\", Handle).Declare(Posture.Public(), r);", "Map(")]
    [InlineData("app.MapFallbackToFile(\"index.html\");", "MapFallbackToFile")]
    [InlineData("app.MapFallback(Handle);", "MapFallback")]
    [InlineData("g.MapGet(\"/x\");", "no handler")]
    public void A_route_that_breaks_the_rule_is_found_and_says_which(string code, string expected)
    {
        var violations = TextRules.MapCalls(Snippet.Of(code)).ToList();

        Assert.Single(violations);
        Assert.Contains(expected, violations[0], StringComparison.Ordinal);
    }

    [Fact]
    public void A_violation_names_its_line()
    {
        var violations = TextRules.MapCalls(Snippet.Of("var a = 1;\n\ng.MapGet(\"/x\", Handle);", "Features/D/U/U.Endpoint.cs")).ToList();

        Assert.StartsWith("Features/D/U/U.Endpoint.cs:3:", violations.Single(), StringComparison.Ordinal);
    }
}

public sealed class NoMvcTests
{
    [Fact]
    public void Nothing_in_the_server_is_MVC()
    {
        Assert.NotEmpty(SourceTree.Server);
        Assert.Empty(TextRules.Mvc(SourceTree.Server));
    }

    [Theory]
    [InlineData("builder.Services.AddControllers();")]
    [InlineData("app.MapControllers();")]
    [InlineData("public class A : ControllerBase { }")]
    [InlineData("public IActionResult Get() => Ok();")]
    [InlineData("builder.Services.AddRazorPages();")]
    [InlineData("[ApiController] class A;")]
    public void An_MVC_construct_is_found(string code) => Assert.NotEmpty(TextRules.Mvc(Snippet.Of(code)));

    [Theory]
    [InlineData("using Microsoft.AspNetCore.Mvc;\nclass A([FromServices] IFoo f);")]
    [InlineData("// we do not call AddControllers\nclass A;")]
    [InlineData("var s = \"IActionResult\";")]
    public void The_binding_attributes_namespace_and_prose_are_left_alone(string code) => Assert.Empty(TextRules.Mvc(Snippet.Of(code)));
}

public sealed class NoProblemLiteralsTests
{
    private const string Catalogue = "Platform/Errors/Problems.cs";

    [Fact]
    public void The_catalogue_is_the_only_file_that_builds_a_problem()
    {
        Assert.Empty(TextRules.ProblemLiteralsOutside(SourceTree.Server, Catalogue));
    }

    [Fact]
    public void The_catalogue_does_build_them_so_the_rule_is_not_satisfied_by_a_catalogue_that_does_not_exist()
    {
        var catalogue = SourceTree.Server.Single(f => f.Path == Catalogue);

        Assert.Contains("Problem ValidationFailed = new(", catalogue.Uncommented, StringComparison.Ordinal);
        Assert.Contains("german-world-club.com/problems", catalogue.Uncommented, StringComparison.Ordinal);
    }

    [Theory]
    [InlineData("return new Problem(\"x\", \"y\", 400);")]
    [InlineData("var t = \"https://german-world-club.com/problems/not-found\";")]
    [InlineData("static readonly Problem P = new  Problem(a, b, 401);")]
    [InlineData("Problem p = new(\"a\", \"b\", 400);")]
    [InlineData("private static readonly Problem? P = new($\"{x}/y\", \"t\", 400);")]
    [InlineData("return Problems.NotFound with { Type = \"https://example.test/other\" };")]
    [InlineData("return Problems.NotFound with { Title = \"x\", Type = other };")]
    public void A_hand_built_problem_is_found(string code) => Assert.NotEmpty(TextRules.ProblemLiteralsOutside(Snippet.Of(code), Catalogue));

    [Theory]
    [InlineData("return Problems.NotFound;")]
    [InlineData("return Problems.NotFound with { Title = \"Gone\", Status = 410 };")]
    [InlineData("// new Problem( is how the catalogue does it\nvar a = 1;")]
    [InlineData("ProblemResponse r = new(Problems.NotFound, \"d\", \"id\");")]
    [InlineData("List<int> l = new();")]
    [InlineData("var x = Problems.Gone with { Status = 404 };")]
    public void Naming_a_catalogue_entry_is_left_alone(string code) => Assert.Empty(TextRules.ProblemLiteralsOutside(Snippet.Of(code), Catalogue));

    [Fact]
    public void The_catalogue_file_itself_is_exempt_and_only_it()
    {
        const string code = "new Problem(\"a\", \"b\", 400)";

        Assert.Empty(TextRules.ProblemLiteralsOutside(Snippet.Of(code, Catalogue), Catalogue));
        Assert.NotEmpty(TextRules.ProblemLiteralsOutside(Snippet.Of(code, "Platform/Errors/ProblemResponses.cs"), Catalogue));
    }
}
