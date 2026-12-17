using Gwc.Server.Generated.Model;
using Gwc.Server.Tests.Fixtures;
using Gwc.Server.Tests.Repo;
using Microsoft.EntityFrameworkCore;
using Xunit;

namespace Gwc.Server.Tests.Persistence;

/// <summary>
/// The city boundary's trap (<c>data-access.md</c> §5). In SQL <c>NULL = NULL</c> is not true, and Node's city scope relies on
/// it: an item with no city matches no member, and a member with no city sees nothing. EF compiles <c>x.CityId == viewerCity</c>
/// with a null <c>viewerCity</c> to <c>IS NULL</c>, which DOES match every city-less item. So the scope must never be written
/// unguarded; <c>InViewerCity</c> (T113) is, and this pins both halves of the reason.
/// </summary>
[Collection(DatabaseCollection.Name)]
public sealed class NullSemanticsTests(DbFixture fixture)
{
    [RepoFact(Need.ScratchDatabase)]
    public async Task An_unguarded_comparison_with_a_null_viewer_city_compiles_to_IS_NULL()
    {
        await using var db = fixture.NewContext();
        string? viewerCity = null;

        var unguarded = db.ThreadPosts.Where(p => p.CityId == viewerCity).ToQueryString();
        var guarded = db.ThreadPosts.Where(p => viewerCity != null && p.CityId == viewerCity).ToQueryString();

        Assert.Contains("IS NULL", unguarded);
        Assert.DoesNotContain("IS NULL", guarded);
        Assert.Contains("FALSE", guarded);
    }

    [RepoFact(Need.ScratchDatabase)]
    public async Task The_unguarded_form_returns_a_city_less_post_to_a_city_less_viewer_and_the_guarded_form_does_not()
    {
        // Triggers are off so a post with no city can exist (the guard that normally forbids it is not what is under test);
        // everything is rolled back.
        await using var session = await fixture.AsReplicaAsync();
        await session.BeginRollbackScopeAsync();
        var db = session.Context;
        var cityLess = new ThreadPost { AuthorId = Guid.NewGuid(), Body = "no city", CityId = null };
        db.ThreadPosts.Add(cityLess);
        await db.SaveChangesAsync();
        string? viewerCity = null;

        var unguarded = await db.ThreadPosts.Where(p => p.Id == cityLess.Id && p.CityId == viewerCity).CountAsync();
        var guarded = await db.ThreadPosts.Where(p => p.Id == cityLess.Id && viewerCity != null && p.CityId == viewerCity).CountAsync();

        Assert.Equal(1, unguarded);
        Assert.Equal(0, guarded);
        // Counter-assertion: with a real city the same guarded form still finds a matching post, so it is not simply "always empty".
        var city = "probe-city";
        var located = new ThreadPost { AuthorId = Guid.NewGuid(), Body = "has city", CityId = city };
        db.ThreadPosts.Add(located);
        await db.SaveChangesAsync();
        string? realViewer = city;
        Assert.Equal(1, await db.ThreadPosts.Where(p => p.Id == located.Id && realViewer != null && p.CityId == realViewer).CountAsync());
    }
}
