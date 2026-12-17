using Gwc.Server.Generated.Model;
using Gwc.Server.Platform.Persistence;
using Microsoft.EntityFrameworkCore;

namespace Gwc.Server.Tests.Fixtures;

/// <summary>
/// Rows for tests, each built through the real entity classes and so through the real mapping. Every value that must be
/// unique carries a fresh GUID, so a test never depends on what an earlier run left in the scratch database (a member cannot
/// be deleted: the database refuses, on purpose).
/// </summary>
public static class TestRows
{
    public static string Email(string who = "t") => $"{who}.{Guid.NewGuid():N}@test.invalid";

    public static async Task<Member> MemberAsync(GwcDbContext db, MemberStatus? status = null, string? email = null)
    {
        var member = new Member { Email = email ?? Email("member"), Status = status };
        db.Members.Add(member);
        await db.SaveChangesAsync();
        return member;
    }

    // cities.sort_order and (name, country) are UNIQUE, the catalogue's 250 cities are already there, and a test's rows stay in
    // the scratch database, so a fixed value works exactly once. The next free value
    // is read from the table, under a lock so two tests in one run cannot both pick it.
    private static readonly SemaphoreSlim CityOrder = new(1, 1);

    public static async Task<City> CityAsync(GwcDbContext db, CityRegion region = CityRegion.Europe)
    {
        await CityOrder.WaitAsync();
        try
        {
            var highest = await db.Cities.MaxAsync(c => (short?)c.SortOrder) ?? 0;
            if (highest == short.MaxValue) throw new InvalidOperationException("The scratch database holds 32,767 probe cities: recreate it.");
            var city = new City { Id = DbFixture.Unique("city"), Name = $"Probe {Guid.NewGuid():N}", CountryCode = "DE", CountryName = "Germany", Region = region, SortOrder = (short)(highest + 1) };
            db.Cities.Add(city);
            await db.SaveChangesAsync();
            return city;
        }
        finally
        {
            CityOrder.Release();
        }
    }

    /// <summary>A member with a city: what a thread post needs before the database will accept it.</summary>
    public static async Task<(Member Member, City City)> MemberInACityAsync(GwcDbContext db)
    {
        var member = await MemberAsync(db);
        var city = await CityAsync(db);
        db.MemberCities.Add(new MemberCity { MemberId = member.Id, CityId = city.Id });
        await db.SaveChangesAsync();
        return (member, city);
    }

    public static Asset NewAsset(Guid uploader) => new()
    {
        Kind = AssetKind.Image,
        Mime = "image/webp",
        Checksum = Guid.NewGuid().ToByteArray(),
        Bytes = 1,
        Width = 1,
        Height = 1,
        Alt = "probe",
        StorageKey = $"probe/{Guid.NewGuid():N}",
        UploadedBy = uploader,
    };

    /// <summary>
    /// The id is assigned HERE and not left to the database's default: a post and its media are written in one save (the media
    /// trigger requires it), and EF cannot point the media row at an id that does not exist until the INSERT has run.
    /// </summary>
    public static ThreadPost NewPost((Member Member, City City) author, string body = "probe") =>
        new() { Id = Guid.NewGuid(), AuthorId = author.Member.Id, Body = body, CityId = author.City.Id };
}
