using System.Text;

namespace Gwc.Server.Platform.Integrations;

/// <summary>The content model of an automatic mail (feature 048): a template builds it once per language, and the plain-text part and the branded HTML are both made from the same blocks, so they cannot disagree.</summary>
public abstract record MailBlock
{
    public sealed record P(string Text) : MailBlock;
    public sealed record Code(string Value, string? Label = null) : MailBlock;
    public sealed record Button(string Label, string Href) : MailBlock;
    /// <summary>The URL shown as text, for a client that hides buttons.</summary>
    public sealed record Link(string Href) : MailBlock;
    public sealed record Rows(IReadOnlyList<(string Label, string Value)> Items) : MailBlock;
    public sealed record Quote(IReadOnlyList<(string Who, string Text)> Lines) : MailBlock;
}

public sealed record MailSection(string Lang, IReadOnlyList<MailBlock> Blocks);

public sealed record EmailHtmlInput(string Origin, string LogoSrc, string Title, string Heading, IReadOnlyList<MailSection> Sections);

/// <summary>
/// The HTML of every automatic mail (<c>integrations/mail-layout.ts</c>). Two rules this file exists to enforce: everything a person wrote reaches the HTML only through <see cref="Esc"/>, here and never at
/// the call site; and a link never leaves the club (<c>href</c> must start with the origin the mail was rendered for, or rendering throws), so no template that forgot to check a variable can become a phishing mail.
/// Table-based with inline styles because many clients drop <c>&lt;style&gt;</c> and none can be trusted with flexbox; the style block carries only the dark-mode rules. The colours are the app's, written as
/// literals because an email client has no stylesheet to resolve a token against: keep them in step with <c>Colors</c> by hand.
/// </summary>
public static class MailLayout
{
    public static string Esc(string? value) => value is null ? "" : value.Replace("&", "&amp;", StringComparison.Ordinal).Replace("<", "&lt;", StringComparison.Ordinal).Replace(">", "&gt;", StringComparison.Ordinal).Replace("\"", "&quot;", StringComparison.Ordinal).Replace("'", "&#39;", StringComparison.Ordinal);

    private const string PAGE = "#F2F3F5", CARD = "#ffffff", INK = "#11181C", MUTED = "#60646C", HAIRLINE = "#D9DCE0", NAVY = "#0B2545", ON_NAVY = "#ffffff", GOLD = "#C9A227", GOLD_TEXT = "#856B1A", NOTICE = "#F2F3F5";
    private const string D_PAGE = "#0B0D10", D_CARD = "#1A1D21", D_INK = "#ECEDEE", D_MUTED = "#A0A5AB", D_HAIRLINE = "#30343A", D_GOLD = "#E0BD4A", D_ON_GOLD = "#0B0D10", D_NOTICE = "#2A2E33";
    private const string FONT = "Arial, Helvetica, sans-serif";
    private const string DeWebApp = "Zur Web-App", EnWebApp = "Web application";

    private static string Language(string lang) => lang == "de" ? "Deutsch" : "English";

    private static void AssertInside(string origin, string href)
    {
        if (string.IsNullOrEmpty(origin) || !href.StartsWith(origin, StringComparison.Ordinal)) throw new InvalidOperationException("mail link must start with the canonical origin");
    }

    private static string RenderBlock(MailBlock block, string origin)
    {
        switch (block)
        {
            case MailBlock.P p:
                return $"<p class=\"text-body\" style=\"margin: 0 0 16px; color: {INK}; font-size: 16px; line-height: 1.6; white-space: pre-line;\">{Esc(p.Text)}</p>";
            case MailBlock.Code c:
                return $"<p class=\"text-body\" style=\"text-align: center; margin: 24px 0; color: {INK};\">{(!string.IsNullOrEmpty(c.Label) ? $"<span class=\"text-muted\" style=\"display: block; font-size: 13px; color: {MUTED}; letter-spacing: 1px; text-transform: uppercase;\">{Esc(c.Label)}</span>" : "")}<span class=\"text-accent\" style=\"font-size: 28px; font-weight: bold; letter-spacing: 6px; color: {GOLD_TEXT};\">{Esc(c.Value)}</span></p>";
            case MailBlock.Button b:
                AssertInside(origin, b.Href);
                return $"<table role=\"presentation\" cellpadding=\"0\" cellspacing=\"0\" border=\"0\" style=\"margin: 8px 0 20px;\"><tr><td class=\"btn\" bgcolor=\"{NAVY}\" style=\"background-color: {NAVY}; border-radius: 6px;\"><a href=\"{Esc(b.Href)}\" target=\"_blank\" class=\"btn-link\" style=\"display: inline-block; padding: 12px 24px; font-family: {FONT}; font-size: 15px; font-weight: bold; color: {ON_NAVY}; text-decoration: none;\">{Esc(b.Label)}</a></td></tr></table>";
            case MailBlock.Link l:
                AssertInside(origin, l.Href);
                return $"<p class=\"text-muted\" style=\"margin: 0 0 16px; font-size: 13px; line-height: 1.5; color: {MUTED}; word-break: break-all;\"><a href=\"{Esc(l.Href)}\" target=\"_blank\" class=\"text-accent\" style=\"color: {GOLD_TEXT};\">{Esc(l.Href)}</a></p>";
            case MailBlock.Rows r:
                return $"<table role=\"presentation\" width=\"100%\" cellpadding=\"0\" cellspacing=\"0\" border=\"0\" style=\"margin: 0 0 16px; font-size: 15px; line-height: 1.5; border-collapse: collapse;\">{string.Concat(r.Items.Select(row => $"<tr><td class=\"text-muted divider\" width=\"38%\" style=\"padding: 6px 0; color: {MUTED}; border-bottom: 1px solid {HAIRLINE};\">{Esc(row.Label)}</td><td class=\"text-body divider\" style=\"padding: 6px 0; color: {INK}; border-bottom: 1px solid {HAIRLINE};\">{Esc(row.Value)}</td></tr>"))}</table>";
            case MailBlock.Quote q:
                return $"<table role=\"presentation\" width=\"100%\" cellpadding=\"0\" cellspacing=\"0\" border=\"0\" style=\"margin: 0 0 16px;\"><tr><td class=\"notice\" bgcolor=\"{NOTICE}\" style=\"background-color: {NOTICE}; padding: 12px 16px; border-left: 3px solid {GOLD}; border-radius: 6px; font-size: 15px; line-height: 1.5;\">{string.Concat(q.Lines.Select(line => $"<p class=\"text-body\" style=\"margin: 0 0 8px; color: {INK};\"><strong>{Esc(line.Who)}</strong><br /><span style=\"white-space: pre-line;\">{Esc(line.Text)}</span></p>"))}</td></tr></table>";
            default:
                throw new InvalidOperationException("unknown mail block");
        }
    }

    private static string RenderSection(MailSection section, int index, string origin)
    {
        var separator = index == 0 ? "" : $"<tr><td class=\"text-muted divider\" style=\"padding: 8px 20px 0; border-top: 1px solid {HAIRLINE}; font-size: 12px; letter-spacing: 1px; text-transform: uppercase; color: {MUTED};\">{Language(section.Lang)}</td></tr>";
        var label = index == 0 ? $"<span class=\"text-muted\" style=\"display: block; margin-bottom: 12px; font-size: 12px; letter-spacing: 1px; text-transform: uppercase; color: {MUTED};\">{Language(section.Lang)}</span>" : "";
        return $"{separator}<tr><td lang=\"{section.Lang}\" class=\"text-body\" style=\"padding: {(index == 0 ? "24px" : "12px")} 20px 8px; color: {INK}; font-size: 16px; line-height: 1.6; font-family: {FONT};\">{label}{string.Concat(section.Blocks.Select(b => RenderBlock(b, origin)))}</td></tr>";
    }

    /// <summary>The plain-text part of one language's blocks. A link block is the URL as text, which a button already carries.</summary>
    public static string BlocksToText(IEnumerable<MailBlock> blocks) => string.Join("\n\n", blocks.Select(static block => block switch
    {
        MailBlock.P p => p.Text,
        MailBlock.Code c => $"    {c.Value}",
        MailBlock.Button b => $"{b.Label}:\n{b.Href}",
        MailBlock.Link => "",
        MailBlock.Rows r => string.Join("\n", r.Items.Select(static i => $"{i.Label}: {i.Value}")),
        MailBlock.Quote q => string.Join("\n\n", q.Lines.Select(static l => $"{l.Who}:\n{l.Text}")),
        _ => "",
    }).Where(static part => part != ""));

    public static string Render(EmailHtmlInput input, int year)
    {
        var home = Esc(input.Origin);
        var sectionsHtml = string.Join("\n      ", input.Sections.Select((s, i) => RenderSection(s, i, input.Origin)));
        return $$"""
<!DOCTYPE html>
<html lang="de" xmlns="http://www.w3.org/1999/xhtml" xmlns:v="urn:schemas-microsoft-com:vml" xmlns:o="urn:schemas-microsoft-com:office:office">
<head>
<meta charset="UTF-8" />
<meta http-equiv="Content-Type" content="text/html; charset=UTF-8" />
<meta http-equiv="X-UA-Compatible" content="IE=edge" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<meta name="x-apple-disable-message-reformatting" />
<meta name="format-detection" content="telephone=no, date=no, address=no, email=no, url=no" />
<!-- Light by default; the dark styles below apply when the reader's system is dark -->
<meta name="color-scheme" content="light dark" />
<meta name="supported-color-schemes" content="light dark" />
<title>{{Esc(input.Title)}}</title>
<!--[if mso]>
<noscript><xml><o:OfficeDocumentSettings><o:AllowPNG /><o:PixelsPerInch>96</o:PixelsPerInch></o:OfficeDocumentSettings></xml></noscript>
<style>table, td, div, p, span, h1 { font-family: Arial, Helvetica, sans-serif !important; } table { border-collapse: collapse; }</style>
<![endif]-->
<style type="text/css">
  :root { color-scheme: light dark; supported-color-schemes: light dark; }
  html, body { margin: 0 !important; padding: 0 !important; width: 100% !important; }
  * { -ms-text-size-adjust: 100%; -webkit-text-size-adjust: 100%; }
  table, td { mso-table-lspace: 0pt; mso-table-rspace: 0pt; }
  table { border-collapse: collapse; border-spacing: 0; }
  img { -ms-interpolation-mode: bicubic; border: 0; outline: none; text-decoration: none; }
  a { text-decoration: none; }
  /* Stop iOS / Gmail restyling auto-detected links */
  a[x-apple-data-detectors], u + #body a, #MessageViewBody a {
    color: inherit !important; text-decoration: none !important; font-size: inherit !important;
    font-family: inherit !important; font-weight: inherit !important; line-height: inherit !important;
  }
  @media (prefers-color-scheme: dark) {
    body, .bg-page { background-color: {{D_PAGE}} !important; }
    .card { background-color: {{D_CARD}} !important; box-shadow: none !important; }
    .text-body { color: {{D_INK}} !important; }
    .text-muted { color: {{D_MUTED}} !important; }
    .text-accent { color: {{D_GOLD}} !important; }
    .divider { border-color: {{D_HAIRLINE}} !important; }
    .notice { background-color: {{D_NOTICE}} !important; }
    .btn { background-color: {{D_GOLD}} !important; }
    .btn-link { color: {{D_ON_GOLD}} !important; }
    .logo-tile { background-color: #ffffff !important; }
  }
  /* Outlook.com dark mode (data-ogsc = text colour, data-ogsb = background) */
  [data-ogsb] body, [data-ogsb] .bg-page { background-color: {{D_PAGE}} !important; }
  [data-ogsb] .card { background-color: {{D_CARD}} !important; }
  [data-ogsb] .notice { background-color: {{D_NOTICE}} !important; }
  [data-ogsb] .btn { background-color: {{D_GOLD}} !important; }
  [data-ogsb] .logo-tile { background-color: #ffffff !important; }
  [data-ogsc] .text-body { color: {{D_INK}} !important; }
  [data-ogsc] .text-muted { color: {{D_MUTED}} !important; }
  [data-ogsc] .text-accent { color: {{D_GOLD}} !important; }
  [data-ogsc] .btn-link { color: {{D_ON_GOLD}} !important; }
  [data-ogsc] .divider { border-color: {{D_HAIRLINE}} !important; }
</style>
</head>
<body id="body" class="bg-page" style="margin: 0; padding: 0; background-color: {{PAGE}}; font-family: {{FONT}};">
<table class="bg-page" role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="{{PAGE}}">
<tbody>
  <!-- Brand header: logo (left) and web app link (right) -->
  <tr><td align="center">
    <table role="presentation" width="600" cellpadding="0" cellspacing="0" border="0" style="margin: 5px auto 0 auto; max-width: 100%;">
      <tr>
        <td align="left" width="40%" style="padding: 14px 0;">
          <a href="{{home}}" target="_blank" style="text-decoration: none;">
            <img src="{{Esc(input.LogoSrc)}}" alt="German World Club" title="German World Club" width="140" height="92" border="0" class="logo-tile" style="display: block; width: 140px; height: auto; border: 0; padding: 6px; border-radius: 6px;" />
          </a>
        </td>
        <td align="right" valign="bottom" style="padding: 14px 0; font-family: {{FONT}}; font-size: 13px; line-height: 21px;">
          <a href="{{home}}/konsole" target="_blank" class="text-accent" style="color: {{GOLD_TEXT}}; text-decoration: none; font-weight: bold;">{{DeWebApp}} / {{EnWebApp}} &rarr;</a>
        </td>
      </tr>
    </table>
  </td></tr>
  <!-- Heading band -->
  <tr><td align="center">
    <table class="card" role="presentation" width="600" cellpadding="0" cellspacing="0" border="0" style="background-color: {{CARD}}; margin: 5px auto 0 auto; max-width: 100%;">
      <tr><td bgcolor="{{NAVY}}" style="background-color: {{NAVY}}; padding: 28px 20px; text-align: left; border-top-left-radius: 8px; border-top-right-radius: 8px;">
        <p style="margin: 0; font-size: 12px; line-height: 16px; letter-spacing: 0.08em; text-transform: uppercase; color: {{D_MUTED}};">German World Club</p>
        <h1 style="margin: 8px 0 0; font-size: 24px; line-height: 30px; font-weight: bold; color: {{ON_NAVY}};">{{Esc(input.Heading)}}</h1>
      </td></tr>
    </table>
  </td></tr>
  <!-- Body: German, then English -->
  <tr><td align="center">
    <table class="card" role="presentation" width="600" cellpadding="0" cellspacing="0" border="0" style="background-color: {{CARD}}; margin: 0 auto 5px auto; max-width: 100%; box-shadow: 0 0 10px rgba(0, 0, 0, 0.1);">
      {{sectionsHtml}}
      <tr><td class="text-muted divider" style="font-size: 13px; line-height: 1.5; color: {{MUTED}}; text-align: center; padding: 20px; border-top: 1px solid {{HAIRLINE}};">
        Antworten auf diese E-Mail werden nicht gelesen. / Replies to this email are not read.<br />
        &copy; {{year}} German World Club
      </td></tr>
    </table>
  </td></tr>
</tbody>
</table>
</body>
</html>

""";
    }
}
