using Microsoft.EntityFrameworkCore;
using Npgsql;

namespace Gwc.Server.Platform.Persistence;

/// <summary>
/// A context on its OWN connection from the pool, configured by the same call production uses. For the few writes that must outlive the
/// request's transaction: the audit log's pool writer records a refusal even when the command that was refused rolls back, which the
/// request-scoped context cannot do (it would join the transaction and vanish with it).
/// </summary>
public sealed class GwcDbContextFactory(NpgsqlDataSource dataSource) : IDbContextFactory<GwcDbContext>
{
    public GwcDbContext CreateDbContext() =>
        new((DbContextOptions<GwcDbContext>)PersistenceModule.Configure(new DbContextOptionsBuilder<GwcDbContext>(), dataSource).Options);
}
