using System.Linq.Expressions;
using System.Text;
using Gwc.Server.Generated;
using Microsoft.EntityFrameworkCore;

namespace Gwc.Server.Platform.Persistence;

/// <summary>
/// A typed search as SQL predicates (<c>server/src/db/text-search.ts</c>, feature 042). A search is its words: each must be
/// found in any of the given columns (<c>title ILIKE '%word%' OR description ILIKE '%word%'</c>), and the words are ANDed,
/// so typing more narrows and case does not matter. The <c>pg_trgm</c> indexes stay the database's.
/// <para>
/// What the caller keeps true: the <c>columns</c> are expressions written in code, never anything from the request (only
/// the VALUES are parameters), and the search is applied AFTER the visibility predicate and never as an OR branch of it, so
/// a search can narrow what a requester may see and cannot widen it.
/// </para>
/// </summary>
public static class TextSearch
{
    // JavaScript's \s, which is what Node splits on. char.IsWhiteSpace is a different set: it also splits on U+0085 and not on
    // U+FEFF, and a port that used it would read the same typed text as a different list of words.
    private static readonly char[] JsWhitespace =
    [
        .. new[] { 0x09, 0x0a, 0x0b, 0x0c, 0x0d, 0x20, 0xa0, 0x1680 }.Select(c => (char)c),
        .. Enumerable.Range(0x2000, 0x0b).Select(c => (char)c), // U+2000 to U+200A
        .. new[] { 0x2028, 0x2029, 0x202f, 0x205f, 0x3000, 0xfeff }.Select(c => (char)c),
    ];

    /// <summary>The words of a search: split on whitespace, repeats removed (case-insensitively), at most <see cref="SearchConstants.MaxTerms"/>.</summary>
    public static IReadOnlyList<string> Terms(string? query)
    {
        if (string.IsNullOrEmpty(query)) return [];
        var seen = new HashSet<string>(StringComparer.Ordinal);
        var terms = new List<string>();
        foreach (var term in query.Split(JsWhitespace, StringSplitOptions.RemoveEmptyEntries))
        {
            if (!seen.Add(JsLowerCase(term))) continue;
            terms.Add(term);
            // The route already refuses more; this keeps a caller that skipped it bounded.
            if (terms.Count == SearchConstants.MaxTerms) break;
        }
        return terms;
    }

    /// <summary>Escapes the characters that mean something to LIKE, for use with <c>ESCAPE '\'</c>: <c>\</c>, <c>%</c> and <c>_</c> typed by a person match themselves.</summary>
    public static string EscapeLike(string term)
    {
        var sb = new StringBuilder(term.Length + 4);
        foreach (var c in term)
        {
            if (c is '\\' or '%' or '_') sb.Append('\\');
            sb.Append(c);
        }
        return sb.ToString();
    }

    /// <summary>
    /// Keeps the rows where every word of <paramref name="query"/> appears in at least one of <paramref name="columns"/>.
    /// No search leaves the query untouched.
    /// </summary>
    public static IQueryable<T> WhereAllWordsMatch<T>(this IQueryable<T> source, string? query, params Expression<Func<T, string?>>[] columns)
    {
        if (columns.Length == 0) throw new ArgumentException("A search needs at least one column.", nameof(columns));
        foreach (var term in Terms(query))
        {
            var pattern = new PatternHolder($"%{EscapeLike(term)}%");
            var parameter = Expression.Parameter(typeof(T), "x");
            Expression? any = null;
            foreach (var column in columns)
            {
                var value = new ReplaceParameter(column.Parameters[0], parameter).Visit(column.Body)!;
                // The pattern is read from a field of a captured object, which EF turns into a SQL PARAMETER, so what was
                // typed is never part of the statement text and one plan serves every search.
                var match = Expression.Call(ILike, Expression.Constant(EF.Functions), value, Expression.Field(Expression.Constant(pattern), nameof(PatternHolder.Value)), Expression.Constant("\\"));
                any = any is null ? match : Expression.OrElse(any, match);
            }
            source = source.Where(Expression.Lambda<Func<T, bool>>(any!, parameter));
        }
        return source;
    }

    private static readonly System.Reflection.MethodInfo ILike = typeof(NpgsqlDbFunctionsExtensions)
        .GetMethod(nameof(NpgsqlDbFunctionsExtensions.ILike), [typeof(DbFunctions), typeof(string), typeof(string), typeof(string)])!;

    private sealed class PatternHolder(string value)
    {
        public readonly string Value = value;
    }

    private sealed class ReplaceParameter(ParameterExpression from, ParameterExpression to) : ExpressionVisitor
    {
        protected override Expression VisitParameter(ParameterExpression node) => node == from ? to : base.VisitParameter(node);
    }

    /// <summary>
    /// JavaScript's <c>toLowerCase()</c> as far as de-duplicating words needs it. .NET's invariant lower-casing is one
    /// character to one character; JavaScript's is not, in exactly two cases: <c>İ</c> (U+0130) becomes <c>i</c> plus a
    /// combining dot, and a capital sigma at the end of a word becomes the final sigma <c>ς</c>. Both are done here, with
    /// "end of a word" read as "after a letter and before a non-letter".
    /// </summary>
    private static string JsLowerCase(string text)
    {
        const char CapitalIWithDot = (char)0x0130, CapitalSigma = (char)0x03a3, SmallSigma = (char)0x03c3, FinalSigma = (char)0x03c2, CombiningDot = (char)0x0307;
        var sb = new StringBuilder(text.Length + 1);
        for (var i = 0; i < text.Length; i++)
        {
            var c = text[i];
            if (c == CapitalIWithDot) sb.Append('i').Append(CombiningDot);
            else if (c == CapitalSigma) sb.Append(i > 0 && char.IsLetter(text[i - 1]) && (i + 1 == text.Length || !char.IsLetter(text[i + 1])) ? FinalSigma : SmallSigma);
            else sb.Append(char.ToLowerInvariant(c));
        }
        return sb.ToString();
    }
}
