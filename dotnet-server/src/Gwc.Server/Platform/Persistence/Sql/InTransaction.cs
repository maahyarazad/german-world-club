using Microsoft.EntityFrameworkCore.Infrastructure;

namespace Gwc.Server.Platform.Persistence.Sql;

internal static class InTransaction
{
    /// <summary>
    /// A transaction-scoped lock or setting taken outside a transaction does not fail: it is released the moment its own
    /// statement ends, so the caller believes it is protected and is not. That is worse than an exception, so this is one.
    /// </summary>
    public static void Require(DatabaseFacade database, string what)
    {
        if (database.CurrentTransaction is null)
            throw new InvalidOperationException($"{what} only lasts as long as a transaction, and none is open. Run it inside a command (the transaction behaviour opens one) or inside BeginTransactionAsync.");
    }
}
