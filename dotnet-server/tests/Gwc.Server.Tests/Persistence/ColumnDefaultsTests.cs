using Gwc.Server.Generated.Model;
using Gwc.Server.Tests.Fixtures;
using Gwc.Server.Tests.Repo;
using Microsoft.EntityFrameworkCore;
using Xunit;

namespace Gwc.Server.Tests.Persistence;

/// <summary>
/// Defaults, from the side the enum columns do not cover (<c>data-access.md</c> §2). EF reads an unset property as "omit the
/// column", so what a property can SAY decides what a new row gets. Two cases, one rule each:
/// <list type="bullet">
/// <item>NOT NULL with a constant default that is not the CLR default (<c>visible DEFAULT true</c>): the property is nullable, so a
/// property nobody set is the database default, as in Node's INSERT that omits it, and an explicit <c>false</c> is stored.</item>
/// <item>NULLABLE with a default (<c>offers.per_person_limit DEFAULT 1</c>, NULL meaning "no limit"): the property is written as held,
/// so an explicit NULL is stored and not silently replaced by 1.</item>
/// </list>
/// </summary>
[Collection(DatabaseCollection.Name)]
public sealed class ColumnDefaultsTests(DbFixture fixture)
{
    [RepoFact(Need.ScratchDatabase)]
    public async Task A_flag_nobody_set_gets_the_database_default_and_an_explicit_false_is_stored()
    {
        await using var db = fixture.NewContext();
        var unset = new OfferCategory { Id = Guid.NewGuid(), Slug = DbFixture.Unique("d"), NameDe = "x", NameEn = "x" };
        var off = new OfferCategory { Id = Guid.NewGuid(), Slug = DbFixture.Unique("d"), NameDe = "x", NameEn = "x", Visible = false };
        var on = new OfferCategory { Id = Guid.NewGuid(), Slug = DbFixture.Unique("d"), NameDe = "x", NameEn = "x", Visible = true };
        db.OfferCategories.AddRange(unset, off, on);
        await db.SaveChangesAsync();

        Task<bool?> Visible(Guid id) => db.OfferCategories.Where(c => c.Id == id).Select(c => c.Visible).SingleAsync();
        Assert.True(await Visible(unset.Id));
        Assert.True(await Visible(on.Id));
        // Counter-assertion: false is a real value here, not "unset", so the first line is not simply "everything is true".
        Assert.False(await Visible(off.Id));
    }

    [RepoFact(Need.ScratchDatabase)]
    public async Task Every_property_with_a_constant_default_is_nullable_so_that_unset_can_be_said()
    {
        await using var db = fixture.NewContext();
        // What matters is a default that is not the CLR default of the underlying type (true, 1, 301): only there is an unset
        // property a different value from the one the database would pick. (In the runtime model most properties report the CLR
        // default as their "default value", so that is what is filtered out, rather than asking whether one was configured.)
        var constants = db.Model.GetEntityTypes()
            .SelectMany(e => e.GetProperties().Select(p => (Entity: e, Property: p)))
            .Where(x => x.Property.GetDefaultValue() is { } value
                && !value.Equals(Activator.CreateInstance(Nullable.GetUnderlyingType(x.Property.ClrType) ?? x.Property.ClrType)))
            .ToList();

        Assert.All(constants, x => Assert.True(
            Nullable.GetUnderlyingType(x.Property.ClrType) is not null,
            $"{x.Entity.GetTableName()}.{x.Property.GetColumnName()} is a non-nullable {x.Property.ClrType.Name} with the default {x.Property.GetDefaultValue()}: an unset property would be stored as {Activator.CreateInstance(x.Property.ClrType)}"));
        // 9 flags and one limit. A new one is a decision for whoever adds the column, so the count is pinned.
        Assert.Equal(10, constants.Count);
    }

    private static Offer NewOffer(int? limit) => new()
    {
        Id = Guid.NewGuid(),
        OrganisationId = Guid.NewGuid(),
        StoreId = Guid.NewGuid(),
        CategoryId = Guid.NewGuid(),
        Title = "probe",
        BenefitKind = BenefitKind.Freebie,
        ValidFrom = new DateTime(2026, 1, 1, 0, 0, 0, DateTimeKind.Utc),
        ValidUntil = new DateTime(2026, 2, 1, 0, 0, 0, DateTimeKind.Utc),
        PerPersonLimit = limit,
    };

    [RepoFact(Need.ScratchDatabase)]
    public async Task An_offer_with_no_per_person_limit_stores_NULL_and_not_the_default_of_one()
    {
        // Foreign keys are off so the offer needs no store, category or organisation; everything is rolled back.
        await using var session = await fixture.AsReplicaAsync();
        await session.BeginRollbackScopeAsync();
        var db = session.Context;
        var unlimited = NewOffer(null);
        var limited = NewOffer(3);
        db.Offers.AddRange(unlimited, limited);
        await db.SaveChangesAsync();

        Assert.Null(await db.Offers.Where(o => o.Id == unlimited.Id).Select(o => o.PerPersonLimit).SingleAsync());
        Assert.Equal(3, await db.Offers.Where(o => o.Id == limited.Id).Select(o => o.PerPersonLimit).SingleAsync());

        // Counter-assertion: the database default is intact (an INSERT that omits the column gets 1), so what kept NULL as NULL
        // above is the mapping and not a missing default.
        var omitted = Guid.NewGuid();
        await db.Database.ExecuteSqlAsync($"""
            INSERT INTO offers (id, organisation_id, store_id, category_id, title, benefit_kind, valid_from, valid_until)
            VALUES ({omitted}, {Guid.NewGuid()}, {Guid.NewGuid()}, {Guid.NewGuid()}, 'probe', 'freebie', '2026-01-01', '2026-02-01')
            """);
        Assert.Equal(1, await db.Offers.Where(o => o.Id == omitted).Select(o => o.PerPersonLimit).SingleAsync());
    }
}
