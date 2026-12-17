using Gwc.Server.Generated.Model;
using Gwc.Server.Platform.Config;
using Gwc.Server.Platform.Persistence;
using Gwc.Server.Tests.Repo;
using Microsoft.EntityFrameworkCore;
using Npgsql;
using Xunit;

namespace Gwc.Server.Tests.Fixtures;

/// <summary>
/// A scratch PostgreSQL database that Node's migrations have been applied to. It READS <c>DATABASE_URL</c> and REFUSES to
/// run unless the database's name contains <c>test</c> or <c>scratch</c>: a test suite that inserts and deletes rows is one
/// wrong environment variable away from a real database, and the name is the only thing that tells them apart.
/// A test class that needs it is declared with <c>[RepoFact(Need.ScratchDatabase)]</c> (skipped with a loud reason when the
/// database is absent, FAILED under <c>CI</c>); this guard is the second lock behind that door.
/// </summary>
public sealed class DbFixture : IAsyncLifetime
{
    private NpgsqlDataSource? _dataSource;

    public string DatabaseName { get; private set; } = "";
    public string ConnectionString { get; private set; } = "";
    public NpgsqlDataSource DataSource
    {
        get
        {
            // Skipped tests never get here. Under CI a missing database is a red build with the reason, not a green skip.
            Needs.Require(Need.ScratchDatabase);
            return _dataSource ?? throw new InvalidOperationException("The fixture is not initialised.");
        }
    }

    /// <summary>A context configured by the same call production uses, on the one shared data source.</summary>
    public GwcDbContext NewContext() => new(
        (DbContextOptions<GwcDbContext>)PersistenceModule.Configure(new DbContextOptionsBuilder<GwcDbContext>(), DataSource).Options);

    /// <summary>
    /// A context on its OWN connection with <c>session_replication_role = replica</c>, which switches triggers off: for the
    /// fixtures that must create what a trigger refuses (a job listing offer, an old row), as
    /// <c>server/tests/marketplace/helpers.ts</c> does. The setting is reset and the connection closed on disposal, so it
    /// cannot leak into a pooled connection another test then uses.
    /// </summary>
    public async Task<ReplicaSession> AsReplicaAsync()
    {
        var connection = await DataSource.OpenConnectionAsync();
        await using (var command = new NpgsqlCommand("SET session_replication_role = replica", connection)) await command.ExecuteNonQueryAsync();
        var options = new DbContextOptionsBuilder<GwcDbContext>().UseNpgsql(connection, npgsql => npgsql.MapEnums()).UseQueryTrackingBehavior(QueryTrackingBehavior.NoTracking).Options;
        return new ReplicaSession(connection, new GwcDbContext(options));
    }

    /// <summary>A value no earlier test run left behind, for rows that must not collide.</summary>
    public static string Unique(string prefix) => $"{prefix}-{Guid.NewGuid():N}"[..Math.Min(40, prefix.Length + 33)];

    public Task InitializeAsync()
    {
        // The name rule (the database's name contains 'test' or 'scratch') lives in Needs, once, and a fixture that is built
        // anyway (xunit builds a collection's fixture even when every test in it is skipped) must not connect past it.
        if (Needs.WhyNot(Need.ScratchDatabase) is not null) return Task.CompletedTask;

        var url = Environment.GetEnvironmentVariable("DATABASE_URL")!;
        DatabaseName = new Uri(url).AbsolutePath.TrimStart('/');
        ConnectionString = DatabaseUrl.Convert(url, tightestDeadlineMs: 1000, isTest: true).ConnectionString;
        _dataSource = PersistenceModule.CreateDataSource(ConnectionString);
        return Task.CompletedTask;
    }

    public async Task DisposeAsync()
    {
        if (_dataSource is not null) await _dataSource.DisposeAsync();
    }
}

public sealed class ReplicaSession(NpgsqlConnection connection, GwcDbContext context) : IAsyncDisposable
{
    public GwcDbContext Context { get; } = context;

    /// <summary>The session's own connection, for a test that must speak to PostgreSQL directly (a catalogue query, dynamic table names).</summary>
    public NpgsqlConnection Connection { get; } = connection;

    /// <summary>
    /// Opens a transaction that is NEVER committed: it is rolled back when the session is disposed, so a test that creates
    /// rows with triggers off leaves nothing in the database. Every statement of the test must go through
    /// <see cref="Context"/> or <see cref="Connection"/>, the one connection the transaction is on.
    /// </summary>
    public Task BeginRollbackScopeAsync() => Context.Database.BeginTransactionAsync();

    public async ValueTask DisposeAsync()
    {
        // Roll back by name before anything else, so "never committed" is a statement and not a side effect of disposal.
        if (Context.Database.CurrentTransaction is { } open) await open.RollbackAsync();
        await Context.DisposeAsync();
        try
        {
            await using var reset = new NpgsqlCommand("RESET session_replication_role", Connection);
            await reset.ExecuteNonQueryAsync();
        }
        finally
        {
            await Connection.DisposeAsync();
        }
    }
}

[CollectionDefinition(Name)]
public sealed class DatabaseCollection : ICollectionFixture<DbFixture>
{
    /// <summary>One shared fixture, and the tests that use it do not run in parallel with each other: they share one database.</summary>
    public const string Name = "scratch database";
}
