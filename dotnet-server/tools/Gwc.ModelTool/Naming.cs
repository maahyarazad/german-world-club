using System.Text;

namespace Gwc.ModelTool;

internal static class Naming
{
    /// <summary>
    /// snake_case, kebab-case and anything else that is not a letter or digit to PascalCase: <c>member_status</c> to
    /// <c>MemberStatus</c>, <c>middle-east</c> to <c>MiddleEast</c>. A leading digit gets an underscore, because an
    /// identifier cannot start with one.
    /// </summary>
    public static string Pascal(string source)
    {
        var sb = new StringBuilder(source.Length);
        var upperNext = true;
        foreach (var ch in source)
        {
            if (!char.IsAsciiLetterOrDigit(ch)) { upperNext = true; continue; }
            sb.Append(upperNext ? char.ToUpperInvariant(ch) : ch);
            upperNext = false;
        }
        if (sb.Length == 0) throw new InvalidOperationException($"'{source}' has no letters or digits to build an identifier from.");
        return char.IsAsciiDigit(sb[0]) ? "_" + sb : sb.ToString();
    }

    /// <summary>A string literal for generated code: every character that could end or confuse it is escaped.</summary>
    public static string Literal(string value)
    {
        var sb = new StringBuilder("\"");
        foreach (var ch in value)
        {
            switch (ch)
            {
                case '\\': sb.Append("\\\\"); break;
                case '"': sb.Append("\\\""); break;
                case '\n': sb.Append("\\n"); break;
                case '\r': sb.Append("\\r"); break;
                case '\t': sb.Append("\\t"); break;
                default:
                    if (ch < 0x20 || ch > 0x7e) sb.Append("\\u").Append(((int)ch).ToString("x4", System.Globalization.CultureInfo.InvariantCulture));
                    else sb.Append(ch);
                    break;
            }
        }
        return sb.Append('"').ToString();
    }
}
