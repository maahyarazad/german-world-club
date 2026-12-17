using Gwc.Server.Generated.Model;
using Microsoft.EntityFrameworkCore;

namespace Gwc.Server.Platform.Persistence;

/// <summary>
/// The hand-written half of the context. The other half is <c>Generated/Model/GwcDbContext.g.cs</c>, scaffolded from the
/// database Node's migrations build (<c>tools/Gwc.ModelTool</c>); this half is where the model learns what the scaffolder
/// cannot: the enum columns and the function that formats a row's version (<see cref="RowVersion"/>).
/// </summary>
public partial class GwcDbContext
{
    partial void OnModelCreatingPartial(ModelBuilder modelBuilder)
    {
        // The enum properties, their column types and defaults, and the primary keys the scaffolder dropped.
        modelBuilder.ConfigureEnumColumns();

        // Nullable columns that have a default, written as held, so an explicit NULL is storable (offers.per_person_limit).
        modelBuilder.ConfigureColumnDefaults();

        // The row-version function (RowVersion.Of): the microsecond version string, formatted by PostgreSQL.
        RowVersion.MapTo(modelBuilder);
    }
}
