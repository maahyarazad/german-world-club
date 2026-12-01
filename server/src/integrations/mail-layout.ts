/**
 * The HTML of every automatic mail (feature 048).
 *
 * One layout for all of them, built from a small content model (`MailBlock`)
 * that `mail-templates.ts` also turns into the plain-text part, so the HTML and
 * the text cannot say different things.
 *
 * Two rules this file exists to enforce:
 *  - **Everything a person wrote reaches the HTML only through `escapeHtml`**,
 *    here, never at the call site. A denial reason, a member's name and a message
 *    body are free text, and a mail is rendered by clients with very different
 *    ideas about what a tag may do.
 *  - **A link never leaves the club.** `href` must start with the origin the mail
 *    was rendered for, or rendering throws. A mail cannot be turned into a
 *    phishing mail by a template that forgot to check a variable.
 *
 * Email HTML is table-based with inline styles, because many clients drop
 * `<style>` and none can be trusted with flexbox. The `<style>` block carries
 * only what inline styles cannot: the dark-mode rules (the standard media query,
 * and the `[data-ogsb]`/`[data-ogsc]` hooks Outlook.com uses). No script, no
 * external font, no image but the logo, no tracking pixel.
 */

export type MailBlock =
  | { kind: 'p'; text: string }
  | { kind: 'code'; label?: string; value: string }
  | { kind: 'button'; label: string; href: string }
  /** The URL shown as text, for a client that hides buttons. */
  | { kind: 'link'; href: string }
  | { kind: 'rows'; rows: Array<[label: string, value: string]> }
  | { kind: 'quote'; lines: Array<{ who: string; text: string }> }

export type MailSection = { lang: 'de' | 'en'; blocks: MailBlock[] }

export type EmailHtmlInput = {
  /** CANONICAL_ORIGIN: every link is built from it. */
  origin: string
  /**
   * What the logo's `src` is. A sent mail uses `cid:gwc-logo` (the logo travels inside the
   * message as an inline attachment, see mail.ts); the preview uses a `data:` URI so the file
   * opens in a browser. Never a URL: a mail must not depend on a server being reachable.
   */
  logoSrc: string
  /** The document title; the subject. */
  title: string
  heading: string
  sections: MailSection[]
}

export function escapeHtml(value: unknown): string {
  if (value === undefined || value === null) return ''
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

// The app's palette (`Colors` in expo-client/.../src/constants/theme.ts), written as literals
// because an email client has no stylesheet to resolve a token against. Light values are inline
// on every element; the dark values are in the <style> block below, where the standard media
// query and Outlook.com's hooks apply them over the inline ones.
const PAGE = '#F2F3F5' // backgroundElement
const CARD = '#ffffff' // background
const INK = '#11181C' // text
const MUTED = '#60646C' // textSecondary
const HAIRLINE = '#D9DCE0' // border
const NAVY = '#0B2545' // primary / tint: the confirm buttons and the heading band
const ON_NAVY = '#ffffff' // onTint
const GOLD = '#C9A227' // accent
const GOLD_TEXT = '#856B1A' // accentText: the gold that may carry text (5.1:1 on white)
const NOTICE = '#F2F3F5' // a quoted block
// Dark scheme
const D_PAGE = '#0B0D10'
const D_CARD = '#1A1D21'
const D_INK = '#ECEDEE'
const D_MUTED = '#A0A5AB'
const D_HAIRLINE = '#30343A'
const D_GOLD = '#E0BD4A' // primary AND accentText at night
const D_ON_GOLD = '#0B0D10' // onTint
const D_NOTICE = '#2A2E33' // backgroundSelected
const FONT = 'Arial, Helvetica, sans-serif'

const LABELS = {
  de: { language: 'Deutsch', webApp: 'Zur Web-App' },
  en: { language: 'English', webApp: 'Web application' },
} as const

function assertInside(origin: string, href: string) {
  if (!origin || !href.startsWith(origin)) {
    throw new Error('mail link must start with the canonical origin')
  }
}

function renderBlock(block: MailBlock, origin: string): string {
  switch (block.kind) {
    case 'p':
      return `<p class="text-body" style="margin: 0 0 16px; color: ${INK}; font-size: 16px; line-height: 1.6; white-space: pre-line;">${escapeHtml(block.text)}</p>`

    case 'code':
      return `<p class="text-body" style="text-align: center; margin: 24px 0; color: ${INK};">${
        block.label
          ? `<span class="text-muted" style="display: block; font-size: 13px; color: ${MUTED}; letter-spacing: 1px; text-transform: uppercase;">${escapeHtml(block.label)}</span>`
          : ''
      }<span class="text-accent" style="font-size: 28px; font-weight: bold; letter-spacing: 6px; color: ${GOLD_TEXT};">${escapeHtml(block.value)}</span></p>`

    case 'button':
      assertInside(origin, block.href)
      return `<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin: 8px 0 20px;"><tr><td class="btn" bgcolor="${NAVY}" style="background-color: ${NAVY}; border-radius: 6px;"><a href="${escapeHtml(block.href)}" target="_blank" class="btn-link" style="display: inline-block; padding: 12px 24px; font-family: ${FONT}; font-size: 15px; font-weight: bold; color: ${ON_NAVY}; text-decoration: none;">${escapeHtml(block.label)}</a></td></tr></table>`

    case 'link':
      assertInside(origin, block.href)
      return `<p class="text-muted" style="margin: 0 0 16px; font-size: 13px; line-height: 1.5; color: ${MUTED}; word-break: break-all;"><a href="${escapeHtml(block.href)}" target="_blank" class="text-accent" style="color: ${GOLD_TEXT};">${escapeHtml(block.href)}</a></p>`

    case 'rows':
      return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin: 0 0 16px; font-size: 15px; line-height: 1.5; border-collapse: collapse;">${block.rows
        .map(
          ([label, value]) =>
            `<tr><td class="text-muted divider" width="38%" style="padding: 6px 0; color: ${MUTED}; border-bottom: 1px solid ${HAIRLINE};">${escapeHtml(label)}</td><td class="text-body divider" style="padding: 6px 0; color: ${INK}; border-bottom: 1px solid ${HAIRLINE};">${escapeHtml(value)}</td></tr>`,
        )
        .join('')}</table>`

    case 'quote':
      return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin: 0 0 16px;"><tr><td class="notice" bgcolor="${NOTICE}" style="background-color: ${NOTICE}; padding: 12px 16px; border-left: 3px solid ${GOLD}; border-radius: 6px; font-size: 15px; line-height: 1.5;">${block.lines
        .map(
          (line) =>
            `<p class="text-body" style="margin: 0 0 8px; color: ${INK};"><strong>${escapeHtml(line.who)}</strong><br />${`<span style="white-space: pre-line;">${escapeHtml(line.text)}</span>`}</p>`,
        )
        .join('')}</td></tr></table>`
  }
}

function renderSection(section: MailSection, index: number, origin: string): string {
  const separator = index === 0 ? '' : `<tr><td class="text-muted divider" style="padding: 8px 20px 0; border-top: 1px solid ${HAIRLINE}; font-size: 12px; letter-spacing: 1px; text-transform: uppercase; color: ${MUTED};">${LABELS[section.lang].language}</td></tr>`
  const label = index === 0
    ? `<span class="text-muted" style="display: block; margin-bottom: 12px; font-size: 12px; letter-spacing: 1px; text-transform: uppercase; color: ${MUTED};">${LABELS[section.lang].language}</span>`
    : ''
  return `${separator}<tr><td lang="${section.lang}" class="text-body" style="padding: ${index === 0 ? '24px' : '12px'} 20px 8px; color: ${INK}; font-size: 16px; line-height: 1.6; font-family: ${FONT};">${label}${section.blocks.map((b) => renderBlock(b, origin)).join('')}</td></tr>`
}

export function renderEmailHtml({ origin, logoSrc, title, heading, sections }: EmailHtmlInput): string {
  const year = new Date().getFullYear()
  const home = escapeHtml(origin)
  return `<!DOCTYPE html>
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
<title>${escapeHtml(title)}</title>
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
    body, .bg-page { background-color: ${D_PAGE} !important; }
    .card { background-color: ${D_CARD} !important; box-shadow: none !important; }
    .text-body { color: ${D_INK} !important; }
    .text-muted { color: ${D_MUTED} !important; }
    .text-accent { color: ${D_GOLD} !important; }
    .divider { border-color: ${D_HAIRLINE} !important; }
    .notice { background-color: ${D_NOTICE} !important; }
    .btn { background-color: ${D_GOLD} !important; }
    .btn-link { color: ${D_ON_GOLD} !important; }
    .logo-tile { background-color: #ffffff !important; }
  }
  /* Outlook.com dark mode (data-ogsc = text colour, data-ogsb = background) */
  [data-ogsb] body, [data-ogsb] .bg-page { background-color: ${D_PAGE} !important; }
  [data-ogsb] .card { background-color: ${D_CARD} !important; }
  [data-ogsb] .notice { background-color: ${D_NOTICE} !important; }
  [data-ogsb] .btn { background-color: ${D_GOLD} !important; }
  [data-ogsb] .logo-tile { background-color: #ffffff !important; }
  [data-ogsc] .text-body { color: ${D_INK} !important; }
  [data-ogsc] .text-muted { color: ${D_MUTED} !important; }
  [data-ogsc] .text-accent { color: ${D_GOLD} !important; }
  [data-ogsc] .btn-link { color: ${D_ON_GOLD} !important; }
  [data-ogsc] .divider { border-color: ${D_HAIRLINE} !important; }
</style>
</head>
<body id="body" class="bg-page" style="margin: 0; padding: 0; background-color: ${PAGE}; font-family: ${FONT};">
<table class="bg-page" role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="${PAGE}">
<tbody>
  <!-- Brand header: logo (left) and web app link (right) -->
  <tr><td align="center">
    <table role="presentation" width="600" cellpadding="0" cellspacing="0" border="0" style="margin: 5px auto 0 auto; max-width: 100%;">
      <tr>
        <td align="left" width="40%" style="padding: 14px 0;">
          <a href="${home}" target="_blank" style="text-decoration: none;">
            <img src="${escapeHtml(logoSrc)}" alt="German World Club" title="German World Club" width="140" height="92" border="0" class="logo-tile" style="display: block; width: 140px; height: auto; border: 0; padding: 6px; border-radius: 6px;" />
          </a>
        </td>
        <td align="right" valign="bottom" style="padding: 14px 0; font-family: ${FONT}; font-size: 13px; line-height: 21px;">
          <a href="${home}/konsole" target="_blank" class="text-accent" style="color: ${GOLD_TEXT}; text-decoration: none; font-weight: bold;">${LABELS.de.webApp} / ${LABELS.en.webApp} &rarr;</a>
        </td>
      </tr>
    </table>
  </td></tr>
  <!-- Heading band -->
  <tr><td align="center">
    <table class="card" role="presentation" width="600" cellpadding="0" cellspacing="0" border="0" style="background-color: ${CARD}; margin: 5px auto 0 auto; max-width: 100%;">
      <tr><td bgcolor="${NAVY}" style="background-color: ${NAVY}; padding: 28px 20px; text-align: left; border-top-left-radius: 8px; border-top-right-radius: 8px;">
        <p style="margin: 0; font-size: 12px; line-height: 16px; letter-spacing: 0.08em; text-transform: uppercase; color: ${D_MUTED};">German World Club</p>
        <h1 style="margin: 8px 0 0; font-size: 24px; line-height: 30px; font-weight: bold; color: ${ON_NAVY};">${escapeHtml(heading)}</h1>
      </td></tr>
    </table>
  </td></tr>
  <!-- Body: German, then English -->
  <tr><td align="center">
    <table class="card" role="presentation" width="600" cellpadding="0" cellspacing="0" border="0" style="background-color: ${CARD}; margin: 0 auto 5px auto; max-width: 100%; box-shadow: 0 0 10px rgba(0, 0, 0, 0.1);">
      ${sections.map((s, i) => renderSection(s, i, origin)).join('\n      ')}
      <tr><td class="text-muted divider" style="font-size: 13px; line-height: 1.5; color: ${MUTED}; text-align: center; padding: 20px; border-top: 1px solid ${HAIRLINE};">
        Antworten auf diese E-Mail werden nicht gelesen. / Replies to this email are not read.<br />
        &copy; ${year} German World Club
      </td></tr>
    </table>
  </td></tr>
</tbody>
</table>
</body>
</html>
`
}
