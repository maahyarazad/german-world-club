using Gwc.Server.Generated.Model;
using Gwc.Server.Platform.Persistence;
using Gwc.Server.Tests.Fixtures;
using Gwc.Server.Tests.Repo;
using Microsoft.EntityFrameworkCore;
using Xunit;

namespace Gwc.Server.Tests.Persistence;

/// <summary>
/// <see cref="TextSearch.WhereAllWordsMatch{T}"/> against a real PostgreSQL: each word must be found in any column, case does not
/// matter, a word matches inside a longer one, and what a person typed is matched as itself (<c>%</c>, <c>_</c> and <c>\</c> are
/// not wildcards). Rows are made inside a transaction that is never committed.
/// </summary>
[Collection(DatabaseCollection.Name)]
public sealed class TextSearchQueryTests(DbFixture fixture)
{
    private static async Task<(ReplicaSession Session, Dictionary<string, Guid> Ids)> ArrangeAsync(DbFixture fixture, params (string De, string En)[] rows)
    {
        var session = await fixture.AsReplicaAsync();
        await session.BeginRollbackScopeAsync();
        var ids = new Dictionary<string, Guid>();
        foreach (var (de, en) in rows)
        {
            var category = new OfferCategory { Id = Guid.NewGuid(), Slug = DbFixture.Unique("s"), NameDe = de, NameEn = en };
            session.Context.OfferCategories.Add(category);
            ids[de] = category.Id;
        }
        await session.Context.SaveChangesAsync();
        return (session, ids);
    }

    private static async Task<List<string>> FindAsync(GwcDbContext db, IEnumerable<Guid> mine, string? query) =>
        await db.OfferCategories.Where(c => mine.Contains(c.Id)).WhereAllWordsMatch(query, c => c.NameDe, c => c.NameEn).OrderBy(c => c.NameDe).Select(c => c.NameDe).ToListAsync();

    [RepoFact(Need.ScratchDatabase)]
    public async Task A_word_is_found_inside_a_longer_one_whatever_its_case()
    {
        var (session, ids) = await ArrangeAsync(fixture, ("Fahrrad", "bicycle"), ("Auto", "car"));
        await using var _ = session;

        Assert.Equal(["Fahrrad"], await FindAsync(session.Context, ids.Values, "rad"));
        Assert.Equal(["Fahrrad"], await FindAsync(session.Context, ids.Values, "FAHR"));
        // Counter-assertion: a word that is in neither row finds nothing, so the matches above were not "everything".
        Assert.Empty(await FindAsync(session.Context, ids.Values, "boat"));
    }

    [RepoFact(Need.ScratchDatabase)]
    public async Task Every_word_is_required_and_each_may_be_found_in_a_different_column()
    {
        var (session, ids) = await ArrangeAsync(fixture, ("Fahrrad", "bicycle"), ("Fahrstuhl", "lift"));
        await using var _ = session;

        // "fahr" is in both German names; "bicycle" is only in the first row's English name: two columns, two words, ANDed.
        Assert.Equal(["Fahrrad"], await FindAsync(session.Context, ids.Values, "fahr bicycle"));
        Assert.Equal(["Fahrrad", "Fahrstuhl"], await FindAsync(session.Context, ids.Values, "fahr"));
        Assert.Empty(await FindAsync(session.Context, ids.Values, "fahr nothing"));
    }

    [RepoFact(Need.ScratchDatabase)]
    public async Task Percent_underscore_and_backslash_match_themselves_and_are_not_wildcards()
    {
        var (session, ids) = await ArrangeAsync(fixture, ("50% off", "a"), ("500 off", "b"), ("a_b", "c"), ("axb", "d"), (@"back\slash", "e"), ("backXslash", "f"));
        await using var _ = session;
        var db = session.Context;

        Assert.Equal(["50% off"], await FindAsync(db, ids.Values, "50%"));
        Assert.Equal(["a_b"], await FindAsync(db, ids.Values, "a_b"));
        Assert.Equal([@"back\slash"], await FindAsync(db, ids.Values, @"back\slash"));
        // Counter-assertion: unescaped, "50%" would also match "500 off" and "a_b" would also match "axb". Prove they exist.
        Assert.Equal(2, await db.OfferCategories.CountAsync(c => ids.Values.Contains(c.Id) && EF.Functions.ILike(c.NameDe, "50%%")));
        Assert.Equal(2, await db.OfferCategories.CountAsync(c => ids.Values.Contains(c.Id) && EF.Functions.ILike(c.NameDe, "a_b")));
    }

    [RepoFact(Need.ScratchDatabase)]
    public async Task A_search_narrows_the_visible_set_and_never_widens_it()
    {
        var (session, ids) = await ArrangeAsync(fixture, ("Fahrrad", "x"), ("Fahrrad hidden", "y"));
        await using var _ = session;
        var db = session.Context;
        var hidden = ids["Fahrrad hidden"];
        await db.OfferCategories.Where(c => c.Id == hidden).ExecuteUpdateAsync(s => s.SetProperty(c => c.Visible, false));

        // Visibility first, search ANDed on after: the matching-but-hidden row stays hidden.
        var found = await db.OfferCategories.Where(c => ids.Values.Contains(c.Id) && c.Visible == true).WhereAllWordsMatch("fahrrad", c => c.NameDe).Select(c => c.NameDe).ToListAsync();
        Assert.Equal(["Fahrrad"], found);
    }

    [RepoFact(Need.ScratchDatabase)]
    public async Task What_was_typed_is_a_parameter_and_never_part_of_the_statement()
    {
        await using var db = fixture.NewContext();

        var sql = db.OfferCategories.WhereAllWordsMatch("zzztypedword", c => c.NameDe).ToQueryString();

        // ToQueryString prints parameter values in `--` comment lines; the statement itself must not carry the word.
        var statement = string.Join('\n', sql.Split('\n').Where(line => !line.TrimStart().StartsWith("--", StringComparison.Ordinal)));
        Assert.DoesNotContain("zzztypedword", statement);
        Assert.Contains("ILIKE", statement);
        Assert.Contains("ESCAPE '\\'", statement);
    }

    [RepoFact(Need.ScratchDatabase)]
    public async Task No_search_leaves_the_query_alone_and_no_column_is_a_mistake()
    {
        await using var db = fixture.NewContext();
        var plain = db.OfferCategories.ToQueryString();

        Assert.Equal(plain, db.OfferCategories.WhereAllWordsMatch(null, c => c.NameDe).ToQueryString());
        Assert.Equal(plain, db.OfferCategories.WhereAllWordsMatch("   ", c => c.NameDe).ToQueryString());
        Assert.Throws<ArgumentException>(() => db.OfferCategories.WhereAllWordsMatch("x"));
    }
}
