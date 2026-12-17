using System.Text.RegularExpressions;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Infrastructure;

namespace Gwc.Server.Platform.Persistence.Sql;

/// <summary>
/// <c>SET LOCAL name = value</c> cannot take a bind parameter, so this is <c>set_config(name, value, true)</c>, the same
/// effect in a form that can: the setting lasts until the transaction ends and is empty afterwards.
/// </summary>
public static partial class SetLocal
{
    // A custom setting is `prefix.name`; a built-in one has no dot. Either way: letters, digits and underscores.
    [GeneratedRegex(@"^[a-z_][a-z0-9_]*(\.[a-z_][a-z0-9_]*)?\z")]
    private static partial Regex SettingName();

    public static Task SetLocalAsync(this DatabaseFacade database, string name, string value, CancellationToken cancellationToken)
    {
        InTransaction.Require(database, "A SET LOCAL setting");
        // The name is code, never a request value, but a typo that reached the database would set nothing and say nothing.
        if (!SettingName().IsMatch(name)) throw new ArgumentException("not a valid setting name", nameof(name));
        return database.ExecuteSqlAsync($"SELECT set_config({name}, {value}, true)", cancellationToken);
    }
}
