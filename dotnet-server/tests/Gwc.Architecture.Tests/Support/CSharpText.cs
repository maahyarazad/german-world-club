using System.Text;

namespace Gwc.Architecture.Tests.Support;

/// <summary>
/// Just enough C# lexing to scan source without being fooled by it: a rule that says "no <c>FromSqlRaw</c>" must not fire on the comment that
/// explains why, and one that says "no <c>SELECT *</c>" must look INSIDE string literals, which is where SQL is.
/// Output has the same length and the same line breaks as the input (removed characters become spaces), so an offset in the result is an
/// offset in the file and a line number can be computed from either.
/// </summary>
internal static class CSharpText
{
    /// <summary>Comments blanked; string, character and raw-string literals kept as written.</summary>
    public static string WithoutComments(string source) => Lex(source, keepLiterals: true);

    /// <summary>Comments blanked and the CONTENT of every literal blanked too (the quotes stay): what is left is code only.</summary>
    public static string CodeOnly(string source) => Lex(source, keepLiterals: false);

    public static int LineOf(string text, int offset)
    {
        var line = 1;
        for (var i = 0; i < offset && i < text.Length; i++) if (text[i] == '\n') line++;
        return line;
    }

    private static string Lex(string s, bool keepLiterals)
    {
        var o = new StringBuilder(s.Length);
        var i = 0;
        while (i < s.Length)
        {
            var c = s[i];
            var next = i + 1 < s.Length ? s[i + 1] : '\0';

            if (c == '/' && next == '/')
            {
                while (i < s.Length && s[i] != '\n' && s[i] != '\r') { o.Append(' '); i++; }
                continue;
            }
            if (c == '/' && next == '*')
            {
                o.Append("  "); i += 2;
                while (i < s.Length && !(s[i] == '*' && i + 1 < s.Length && s[i + 1] == '/')) { o.Append(Blank(s[i])); i++; }
                if (i < s.Length) { o.Append("  "); i += 2; }
                continue;
            }
            if (c == '\'' && IsCharLiteralStart(s, i))
            {
                var end = SkipChar(s, i);
                Emit(o, s, i, end, keepLiterals);
                i = end;
                continue;
            }
            if (TryStringStart(s, i, out var prefixLength, out var interpolationDollars, out var verbatim, out var quotes))
            {
                var end = SkipString(s, i + prefixLength, interpolationDollars, verbatim, quotes);
                Emit(o, s, i, end, keepLiterals, keepFrom: i + prefixLength + quotes, keepTo: end - quotes);
                i = end;
                continue;
            }
            o.Append(c);
            i++;
        }
        return o.ToString();
    }

    private static char Blank(char c) => c is '\n' or '\r' ? c : ' ';

    private static void Emit(StringBuilder o, string s, int from, int to, bool keep, int? keepFrom = null, int? keepTo = null)
    {
        for (var k = from; k < to; k++)
        {
            // The prefix and the quotes always stay (so `$"` is still recognisable as a string); only what is between them is content.
            var inContent = keepFrom is null || (k >= keepFrom && k < keepTo);
            o.Append(keep || !inContent ? s[k] : Blank(s[k]));
        }
    }

    /// <summary>An apostrophe starts a character literal, not (say) a stray one in an identifier: it is followed by a character and a closing quote, or an escape.</summary>
    private static bool IsCharLiteralStart(string s, int i)
    {
        if (i + 2 >= s.Length) return false;
        if (s[i + 1] == '\\') return true;
        return s[i + 2] == '\'';
    }

    private static int SkipChar(string s, int i)
    {
        var k = i + 1;
        while (k < s.Length && s[k] != '\'') k += s[k] == '\\' ? 2 : 1;
        return Math.Min(k + 1, s.Length);
    }

    /// <summary>Recognises <c>"</c>, <c>@"</c>, <c>$"</c>, <c>$@"</c>, <c>@$"</c>, <c>"""</c> (raw) and <c>$$"""</c>, and reports how long the prefix is and how many quotes open the literal.</summary>
    private static bool TryStringStart(string s, int i, out int prefixLength, out int dollars, out bool verbatim, out int quotes)
    {
        prefixLength = 0; dollars = 0; verbatim = false; quotes = 0;
        var k = i;
        while (k < s.Length && (s[k] == '$' || s[k] == '@'))
        {
            if (s[k] == '$') dollars++; else verbatim = true;
            k++;
        }
        if (k >= s.Length || s[k] != '"') return false;
        // A prefix is made only of `$` and `@` and sits directly against its quote; one that follows an identifier character is not the start of a string.
        if (k > i && i > 0 && (char.IsLetterOrDigit(s[i - 1]) || s[i - 1] == '_')) return false;
        var q = 0;
        while (k + q < s.Length && s[k + q] == '"') q++;
        quotes = q >= 3 ? q : 1;
        if (q == 2) quotes = 1; // "" is an empty string: one quote opens, the next closes (handled by SkipString)
        prefixLength = k - i;
        return true;
    }

    /// <summary>Returns the offset just past the closing quote(s). <paramref name="open"/> is the offset of the first opening quote.</summary>
    private static int SkipString(string s, int open, int dollars, bool verbatim, int quotes)
    {
        var k = open + quotes;
        if (quotes >= 3) // raw: ends at the same number of quotes; holes need `dollars` braces
        {
            while (k < s.Length)
            {
                if (s[k] == '"' && Run(s, k, '"') >= quotes) return k + quotes;
                if (dollars > 0 && s[k] == '{' && Run(s, k, '{') >= dollars) { k = SkipHole(s, k + Run(s, k, '{')); continue; }
                k++;
            }
            return s.Length;
        }
        while (k < s.Length)
        {
            var c = s[k];
            if (verbatim)
            {
                if (c == '"') { if (k + 1 < s.Length && s[k + 1] == '"') { k += 2; continue; } return k + 1; }
            }
            else
            {
                if (c == '\\') { k += 2; continue; }
                if (c == '"') return k + 1;
                if (c == '\n') return k; // an unterminated regular string ends at the line: lex on, do not swallow the file
            }
            if (dollars > 0 && c == '{')
            {
                if (k + 1 < s.Length && s[k + 1] == '{') { k += 2; continue; }
                k = SkipHole(s, k + 1);
                continue;
            }
            k++;
        }
        return s.Length;
    }

    /// <summary>Skips an interpolation hole's code (which may hold strings with braces and quotes in them) up to and including its closing braces.</summary>
    private static int SkipHole(string s, int k)
    {
        var depth = 1;
        while (k < s.Length && depth > 0)
        {
            var c = s[k];
            if (TryStringStart(s, k, out var prefix, out var d, out var v, out var q)) { k = SkipString(s, k + prefix, d, v, q); continue; }
            if (c == '\'' && IsCharLiteralStart(s, k)) { k = SkipChar(s, k); continue; }
            if (c == '{') depth++;
            else if (c == '}') depth--;
            k++;
        }
        return k;
    }

    private static int Run(string s, int k, char c)
    {
        var n = 0;
        while (k + n < s.Length && s[k + n] == c) n++;
        return n;
    }
}
