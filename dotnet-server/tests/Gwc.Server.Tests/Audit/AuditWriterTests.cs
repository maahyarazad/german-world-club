using System.Text.Json;
using System.Text.Json.Nodes;
using Gwc.Server.Generated.Model;
using Gwc.Server.Platform.Audit;
using Gwc.Server.Platform.Persistence;
using Gwc.Server.Tests.Fixtures;
using Gwc.Server.Tests.Repo;
using Microsoft.EntityFrameworkCore;
using Npgsql;
using Xunit;

namespace Gwc.Server.Tests.Audit;

/// <summary>The allow-list against Node's, from the recorded vectors; no database needed.</summary>
public sealed class AuditDetailTests
{
    private sealed record Case(string Name, JsonNode? Detail, JsonNode? Expected);

    private static JsonElement Recorded()
    {
        var path = Path.Combine(RepoPaths.DotnetServer, "contracts-generated", "vectors", "audit-detail.json");
        return JsonDocument.Parse(File.ReadAllText(path)).RootElement.Clone();
    }

    private static List<Case> Cases() => [.. Recorded().GetProperty("cases").EnumerateArray().Select(c => new Case(
        c.GetProperty("name").GetString()!,
        JsonNode.Parse(c.GetProperty("input").GetProperty("detail").GetRawText()),
        JsonNode.Parse(c.GetProperty("output").GetRawText())))];

    public static TheoryData<int> Indexes()
    {
        var data = new TheoryData<int>();
        for (var i = 0; i < Cases().Count; i++) data.Add(i);
        return data;
    }

    [Fact]
    public void The_allow_list_is_exactly_the_one_Node_has()
    {
        var node = Recorded().GetProperty("safeKeys").EnumerateArray().Select(k => k.GetString()!).Order(StringComparer.Ordinal).ToArray();

        Assert.True(node.Length >= 28, "an empty recorded list would make this vacuous");
        Assert.Equal(node, AuditDetail.SafeKeys.Order(StringComparer.Ordinal).ToArray());
    }

    [Fact]
    public void The_comparison_notices_a_key_added_on_either_side()
    {
        // Counter-assertion: the same comparison on a copy with one key removed, and one with a key added, is not equal.
        var node = Recorded().GetProperty("safeKeys").EnumerateArray().Select(k => k.GetString()!).Order(StringComparer.Ordinal).ToArray();
        var ours = AuditDetail.SafeKeys.ToList();

        Assert.NotEqual(node, ours.Skip(1).Order(StringComparer.Ordinal).ToArray());
        Assert.NotEqual(node, ours.Append("extra").Order(StringComparer.Ordinal).ToArray());
    }

    [Theory, MemberData(nameof(Indexes))]
    public void Sanitize_answers_what_Node_answered(int index)
    {
        var c = Cases()[index];
        // Only an object can be a detail; Node's other inputs (null, text, number, boolean, array) are all "no detail".
        var input = c.Detail is JsonObject o ? o.ToDictionary(kv => kv.Key, kv => kv.Value) : null;

        var written = AuditDetail.Sanitize(input);

        if (c.Expected is null) Assert.Null(written);
        else Assert.True(JsonNode.DeepEquals(c.Expected, JsonNode.Parse(written!)), $"{c.Name}: expected {c.Expected.ToJsonString()} but wrote {written}");
    }

    [Fact]
    public void Sanitize_leaves_the_callers_values_alone()
    {
        var change = new JsonObject { ["role"] = "staff" };
        var detail = new Dictionary<string, JsonNode?> { ["adminChange"] = change, ["code"] = "123456" };

        _ = AuditDetail.Sanitize(detail);
        _ = AuditDetail.Sanitize(detail); // a JsonNode with a parent cannot be added to another object: it must have been cloned

        Assert.Null(change.Parent);
    }
}

[Collection("scratch database")]
public sealed class AuditWriterTests(DbFixture fixture)
{
    private AuditWriter Log() => new(new GwcDbContextFactory(fixture.DataSource));

    private static string NewAction() => "test.audit." + Guid.NewGuid().ToString("N");

    private async Task<(string Outcome, AccountKind? Kind, string? Detail, string? RequestId, Guid? Actor, string? Permission, string? TargetType, Guid? Target)?> RowAsync(string action)
    {
        await using var db = fixture.NewContext();
        var row = await db.AuditLogs.Where(a => a.Action == action).Select(a => new { a.Outcome, a.ActorKind, a.Detail, a.RequestId, a.ActorId, a.RequiredPermission, a.TargetType, a.TargetId }).SingleOrDefaultAsync();
        return row is null ? null : (row.Outcome, row.ActorKind, row.Detail, row.RequestId, row.ActorId, row.RequiredPermission, row.TargetType, row.TargetId);
    }

    [RepoFact(Need.ScratchDatabase)]
    public async Task An_entry_is_written_with_every_field_the_enum_and_only_the_safe_detail()
    {
        var action = NewAction();
        var actor = Guid.NewGuid();
        var target = Guid.NewGuid();

        await Log().AuditAsync(new AuditEvent
        {
            Action = action,
            Outcome = AuditOutcome.Denied,
            RequestId = "01TESTREQUEST",
            ActorId = actor,
            ActorKind = AccountKind.Admin,
            TargetType = "member",
            TargetId = target,
            RequiredPermission = "members.write",
            Detail = new Dictionary<string, JsonNode?> { ["reason"] = "no grant", ["code"] = "123456", ["count"] = 3 },
        });

        var row = await RowAsync(action);
        Assert.NotNull(row);
        Assert.Equal("denied", row.Value.Outcome);
        Assert.Equal(AccountKind.Admin, row.Value.Kind);
        Assert.Equal((actor, target, "member", "members.write", "01TESTREQUEST"), (row.Value.Actor!.Value, row.Value.Target!.Value, row.Value.TargetType, row.Value.Permission, row.Value.RequestId));
        var detail = JsonNode.Parse(row.Value.Detail!)!.AsObject();
        Assert.Equal(["count", "reason"], detail.Select(p => p.Key).Order(StringComparer.Ordinal).ToArray());
        Assert.DoesNotContain("123456", row.Value.Detail, StringComparison.Ordinal);
    }

    [RepoFact(Need.ScratchDatabase)]
    public async Task A_minimal_entry_defaults_to_allowed_with_no_actor_and_no_detail()
    {
        var action = NewAction();

        await Log().AuditAsync(new AuditEvent { Action = action, Detail = new Dictionary<string, JsonNode?> { ["token"] = "secret", ["email"] = "a@b.c" } });

        var row = await RowAsync(action);
        Assert.Equal("allowed", row!.Value.Outcome);
        Assert.Null(row.Value.Kind);
        Assert.Null(row.Value.Actor);
        Assert.Null(row.Value.Detail); // every key was unsafe, so there is no detail at all, as in Node
    }

    [RepoFact(Need.ScratchDatabase)]
    public async Task The_pool_writer_persists_even_when_the_request_transaction_rolls_back()
    {
        var action = NewAction();
        await using var db = fixture.NewContext();
        await using (var transaction = await db.Database.BeginTransactionAsync())
        {
            await Log().AuditAsync(new AuditEvent { Action = action, Outcome = AuditOutcome.Denied });
            await transaction.RollbackAsync();
        }

        Assert.NotNull(await RowAsync(action));
    }

    [RepoFact(Need.ScratchDatabase)]
    public async Task AuditInTransaction_exists_exactly_when_the_change_does()
    {
        var committed = NewAction();
        var rolledBack = NewAction();
        await using var db = fixture.NewContext();

        await using (var transaction = await db.Database.BeginTransactionAsync())
        {
            await AuditWriter.AuditInTransaction(db, new AuditEvent { Action = committed });
            await transaction.CommitAsync();
        }
        await using (var transaction = await db.Database.BeginTransactionAsync())
        {
            await AuditWriter.AuditInTransaction(db, new AuditEvent { Action = rolledBack });
            await transaction.RollbackAsync();
        }

        Assert.NotNull(await RowAsync(committed));
        Assert.Null(await RowAsync(rolledBack));
    }

    [RepoFact(Need.ScratchDatabase)]
    public async Task AuditInTransaction_refuses_to_run_with_no_transaction_open()
    {
        await using var db = fixture.NewContext();

        var e = await Assert.ThrowsAsync<InvalidOperationException>(() => AuditWriter.AuditInTransaction(db, new AuditEvent { Action = NewAction() }));

        Assert.Contains("transaction", e.Message, StringComparison.Ordinal);
    }

    [RepoFact(Need.ScratchDatabase)]
    public async Task AuditInTransaction_does_not_flush_what_else_the_caller_has_pending()
    {
        var action = NewAction();
        var path = "/audit-pending-" + Guid.NewGuid().ToString("N");
        await using var db = fixture.NewContext();
        await using var transaction = await db.Database.BeginTransactionAsync();
        db.LegacyRedirects.Add(new LegacyRedirect { LegacyPath = path, TargetPath = "/t" }); // pending, never saved

        await AuditWriter.AuditInTransaction(db, new AuditEvent { Action = action });

        // The audit insert is one statement. A SaveChanges would have written the pending redirect as well.
        Assert.Equal(1, db.ChangeTracker.Entries<LegacyRedirect>().Count(e => e.State == EntityState.Added));
        await transaction.RollbackAsync();
    }

    [RepoFact(Need.ScratchDatabase)]
    public async Task The_database_refuses_to_change_or_remove_an_entry()
    {
        var action = NewAction();
        await Log().AuditAsync(new AuditEvent { Action = action });
        await using var db = fixture.NewContext();

        var update = await Assert.ThrowsAsync<PostgresException>(async () => await db.Database.ExecuteSqlAsync($"UPDATE audit_log SET outcome = 'error' WHERE action = {action}"));
        var delete = await Assert.ThrowsAsync<PostgresException>(async () => await db.Database.ExecuteSqlAsync($"DELETE FROM audit_log WHERE action = {action}"));

        Assert.Contains("append-only", update.MessageText, StringComparison.Ordinal);
        Assert.Contains("append-only", delete.MessageText, StringComparison.Ordinal);
        Assert.NotNull(await RowAsync(action));
    }
}
