using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Infrastructure;

namespace Gwc.Server.Platform.Persistence.Sql;

/// <summary>
/// <c>pg_advisory_xact_lock</c>: a lock that serialises work no row exists to lock, released at commit or rollback.
/// Both key forms are Node's, byte for byte, because the two servers run side by side during the cutover and a lock only
/// excludes the other process if both take the SAME key: the admin-roles lock is <c>hashtext(...)</c> (int4) and the
/// member-city lock is <c>hashtextextended(..., 0)</c> (int8), and those are different keys even for one name.
/// A session-level lock (the job runner's) needs its own connection and is not here.
/// </summary>
public static class AdvisoryLock
{
    /// <summary><c>pg_advisory_xact_lock(hashtext(name))</c>, as <c>modules/admins/application/update.ts</c> takes it.</summary>
    public static Task ByHashTextAsync(this DatabaseFacade database, string name, CancellationToken cancellationToken)
    {
        InTransaction.Require(database, "An advisory lock");
        return database.ExecuteSqlAsync($"SELECT pg_advisory_xact_lock(hashtext({name}))", cancellationToken);
    }

    /// <summary><c>pg_advisory_xact_lock(hashtextextended(name, 0))</c>, as <c>modules/cities/application/change-city.ts</c> takes it.</summary>
    public static Task ByHashTextExtendedAsync(this DatabaseFacade database, string name, CancellationToken cancellationToken)
    {
        InTransaction.Require(database, "An advisory lock");
        return database.ExecuteSqlAsync($"SELECT pg_advisory_xact_lock(hashtextextended({name}, 0))", cancellationToken);
    }
}
