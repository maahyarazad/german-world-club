using Gwc.Server.Generated.Model;
using Gwc.Server.Tests.Fixtures;
using Gwc.Server.Tests.Repo;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Metadata;
using Xunit;

namespace Gwc.Server.Tests.Persistence;

/// <summary>
/// PostgreSQL enums as CLR enums (<c>data-access.md</c> §2). Each case was run once while planning; these keep them true,
/// against the REAL context built by the same call production uses.
/// </summary>
[Collection(DatabaseCollection.Name)]
public sealed class EnumMappingTests(DbFixture fixture)
{
    [RepoFact(Need.ScratchDatabase)]
    public async Task A_filter_on_an_enum_column_translates_and_selects_only_that_label()
    {
        await using var db = fixture.NewContext();
        var locked = await TestRows.MemberAsync(db, MemberStatus.Locked);
        var active = await TestRows.MemberAsync(db, MemberStatus.Active);

        var found = await db.Members.Where(m => (m.Id == locked.Id || m.Id == active.Id) && m.Status == MemberStatus.Locked).Select(m => m.Id).ToListAsync();

        Assert.Equal([locked.Id], found);
        // Counter-assertion: the other label really is there, so the filter above narrowed something.
        Assert.Equal(2, await db.Members.CountAsync(m => m.Id == locked.Id || m.Id == active.Id));
    }

    [RepoFact(Need.ScratchDatabase)]
    public async Task An_ExecuteUpdate_writes_the_label_and_touches_only_the_matching_row()
    {
        await using var db = fixture.NewContext();
        var target = await TestRows.MemberAsync(db);
        var bystander = await TestRows.MemberAsync(db);

        var changed = await db.Members.Where(m => m.Id == target.Id).ExecuteUpdateAsync(s => s.SetProperty(m => m.Status, MemberStatus.Inactive));

        Assert.Equal(1, changed);
        Assert.Equal(MemberStatus.Inactive, await db.Members.Where(m => m.Id == target.Id).Select(m => m.Status).SingleAsync());
        Assert.Equal(MemberStatus.Active, await db.Members.Where(m => m.Id == bystander.Id).Select(m => m.Status).SingleAsync());
    }

    [RepoFact(Need.ScratchDatabase)]
    public async Task A_hyphenated_label_round_trips_and_is_stored_as_written()
    {
        await using var db = fixture.NewContext();
        var city = await TestRows.CityAsync(db, CityRegion.NorthCentralAmerica);

        Assert.Equal(CityRegion.NorthCentralAmerica, await db.Cities.Where(c => c.Id == city.Id).Select(c => c.Region).SingleAsync());
        // The wire form is the database's label with its hyphens, not the CLR name.
        var stored = await db.Database.SqlQuery<string>($"SELECT region::text AS \"Value\" FROM cities WHERE id = {city.Id}").SingleAsync();
        Assert.Equal("north-central-america", stored);
        // Counter-assertion: the filter on the same label finds the row, and on another label does not.
        Assert.Equal(1, await db.Cities.CountAsync(c => c.Id == city.Id && c.Region == CityRegion.NorthCentralAmerica));
        Assert.Equal(0, await db.Cities.CountAsync(c => c.Id == city.Id && c.Region == CityRegion.Europe));
    }

    [RepoFact(Need.ScratchDatabase)]
    public async Task A_null_enum_property_leaves_the_value_to_the_database_default()
    {
        await using var db = fixture.NewContext();
        var member = await TestRows.MemberAsync(db, status: null);

        Assert.Equal(MemberStatus.Active, await db.Members.Where(m => m.Id == member.Id).Select(m => m.Status).SingleAsync());
    }

    /// <summary>
    /// The hazard the nullable-with-default policy exists for. EF treats a property's CLR default as "never set" when the column
    /// has a default, so a non-nullable enum property would have its FIRST label silently replaced by the database's default.
    /// <c>organisation_users.role</c> is a real column where the two differ: first label <c>owner</c>, default <c>staff</c>.
    /// </summary>
    [RepoFact(Need.ScratchDatabase)]
    public async Task An_explicit_first_label_is_written_where_the_default_is_a_different_label()
    {
        await using var db = fixture.NewContext();
        var org = new Organisation { Kind = OrganisationKind.Merchant, LegalName = "Probe", Slug = DbFixture.Unique("org") };
        db.Organisations.Add(org);
        await db.SaveChangesAsync();

        var owner = new OrganisationUser { OrganisationId = org.Id, Email = TestRows.Email("owner"), Role = OrganisationRole.Owner };
        var unset = new OrganisationUser { OrganisationId = org.Id, Email = TestRows.Email("unset"), Role = null };
        db.OrganisationUsers.AddRange(owner, unset);
        await db.SaveChangesAsync();

        Assert.Equal(OrganisationRole.Owner, await db.OrganisationUsers.Where(u => u.Id == owner.Id).Select(u => u.Role).SingleAsync());
        // Counter-assertion: the same entity left unset DOES get the default, so the line above is not the default winning.
        Assert.Equal(OrganisationRole.Staff, await db.OrganisationUsers.Where(u => u.Id == unset.Id).Select(u => u.Role).SingleAsync());
    }

    [RepoFact(Need.ScratchDatabase)]
    public async Task Every_enum_column_in_the_catalogue_is_a_mapped_enum_property()
    {
        await using var db = fixture.NewContext();
        var catalogue = await db.Database.SqlQuery<string>($"""
            SELECT c.table_name || '.' || c.column_name AS "Value"
            FROM information_schema.columns c
            JOIN pg_type t ON t.typname = c.udt_name AND t.typtype = 'e'
            WHERE c.table_schema = 'public'
            ORDER BY 1
            """).ToListAsync();

        var mapped = new List<string>();
        foreach (var entity in db.Model.GetEntityTypes())
        {
            if (entity.GetTableName() is not { } table) continue;
            var storeObject = StoreObjectIdentifier.Table(table, entity.GetSchema());
            foreach (var property in entity.GetProperties())
            {
                var clr = Nullable.GetUnderlyingType(property.ClrType) ?? property.ClrType;
                if (clr.IsEnum && property.GetColumnName(storeObject) is { } column) mapped.Add($"{table}.{column}");
            }
        }
        mapped.Sort(StringComparer.Ordinal);

        Assert.True(catalogue.Count > 40, "the catalogue should hold the 49 enum columns; an empty list would make this test vacuous");
        Assert.Equal(catalogue, mapped);
    }

    [RepoFact(Need.ScratchDatabase)]
    public async Task The_only_entity_without_a_primary_key_is_world_cities()
    {
        await using var db = fixture.NewContext();
        var keyless = db.Model.GetEntityTypes().Where(e => e.FindPrimaryKey() is null).Select(e => e.GetTableName()).OrderBy(n => n).ToList();

        Assert.Equal(["world_cities"], keyless);
        // Counter-assertion: the two entities whose key contains an enum column had it restored by the generator, not lost.
        Assert.NotNull(db.Model.FindEntityType(typeof(AdminPermission))!.FindPrimaryKey());
        Assert.NotNull(db.Model.FindEntityType(typeof(AssetVariant))!.FindPrimaryKey());
    }
}
