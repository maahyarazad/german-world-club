/**
 * The content of every mail the server sends, by template key.
 *
 * Rendered here because SMTP has no templates: whatever nodemailer is handed is
 * what arrives. Each mail is German first, then English, because a member has
 * no stored language preference to choose by — and it matches the club, whose
 * console defaults to German.
 *
 * Each mail is sent as text AND HTML (feature 048). A template builds its
 * content once, as `MailBlock`s per language; `blocksToText` makes the plain
 * part and `renderEmailHtml` (mail-layout.ts) the branded HTML from those same
 * blocks, so the two cannot disagree. The text part stays complete on its own:
 * it is what a client that strips HTML, a watch, and a screen reader show.
 */

import { EMAIL_CODE_TTL_SECONDS } from '@gwc/contracts/onboarding'
import { PASSWORD_RESET_TTL_SECONDS } from '@gwc/contracts/auth'
import { renderEmailHtml } from './mail-layout.ts'
import type { MailBlock } from './mail-layout.ts'
import { LOGO_BASE64 } from './mail-logo.ts'

/** The Content-ID the logo travels under: `<img src="cid:gwc-logo">` in the HTML, an inline attachment in the message. */
export const LOGO_CID = 'gwc-logo'

// From the same constants the server enforces, so a mail can never promise a
// lifetime the code or link does not have.
const CODE_MINUTES = Math.round(EMAIL_CODE_TTL_SECONDS / 60)
const RESET_MINUTES = Math.round(PASSWORD_RESET_TTL_SECONDS / 60)

type Variables = Record<string, unknown>
type Rendered = { subject: string; text: string; html: string }
type Content = { subject: string; heading: string; de: MailBlock[]; en: MailBlock[] }

const str = (value: unknown) => (value === undefined || value === null ? '' : String(value))
const greeting = (name: unknown, de: boolean) =>
  str(name) ? (de ? `Hallo ${str(name)},` : `Hello ${str(name)},`) : (de ? 'Hallo,' : 'Hello,')
const p = (text: string): MailBlock => ({ kind: 'p', text })

/** The plain-text part of one language's blocks. A `link` block is the URL as text, which a `button` already carries. */
function blocksToText(blocks: MailBlock[]): string {
  return blocks
    .map((block) => {
      switch (block.kind) {
        case 'p': return block.text
        case 'code': return `    ${block.value}`
        case 'button': return `${block.label}:\n${block.href}`
        case 'link': return ''
        case 'rows': return block.rows.map(([label, value]) => `${label}: ${value}`).join('\n')
        case 'quote': return block.lines.map((l) => `${l.who}:\n${l.text}`).join('\n\n')
      }
    })
    .filter((part) => part !== '')
    .join('\n\n')
}

const both = (de: string, en: string) => `${de}\n\nGerman World Club\n\n———\n\n${en}\n\nGerman World Club\n`

function finish({ subject, heading, de, en }: Content, origin: string, logoSrc: string): Rendered {
  return {
    subject,
    text: both(blocksToText(de), blocksToText(en)),
    html: renderEmailHtml({
      origin,
      logoSrc,
      title: subject,
      heading,
      sections: [{ lang: 'de', blocks: de }, { lang: 'en', blocks: en }],
    }),
  }
}

/**
 * `logo`: `'cid'` (the default, for a mail that is sent) points the logo at the inline attachment
 * `mail.ts` adds; `'data'` embeds it as a `data:` URI, for a file that has to open in a browser
 * on its own (the preview). Either way the logo comes from the base64 string in `mail-logo.ts`.
 */
export function renderMail(
  template: string,
  variables: Variables,
  { origin, logo = 'cid' }: { origin: string; logo?: 'cid' | 'data' },
): Rendered {
  const logoSrc = logo === 'data' ? `data:image/png;base64,${LOGO_BASE64}` : `cid:${LOGO_CID}`
  switch (template) {
    case 'onboarding.email-code':
      return finish({
        subject: `${str(variables.code)} – Ihr Bestätigungscode / your confirmation code`,
        heading: 'Ihr Bestätigungscode / Your confirmation code',
        de: [
          p(greeting(variables.name, true)),
          p('Ihr Code zur Bestätigung Ihrer E-Mail-Adresse lautet:'),
          { kind: 'code', label: 'Code', value: str(variables.code) },
          p(`Er ist ${CODE_MINUTES} Minuten gültig. Falls Sie keinen Code angefordert haben, können Sie diese Nachricht ignorieren.`),
        ],
        en: [
          p(greeting(variables.name, false)),
          p('Your code to confirm your email address is:'),
          { kind: 'code', label: 'Code', value: str(variables.code) },
          p(`It is valid for ${CODE_MINUTES} minutes. If you did not ask for a code, you can ignore this message.`),
        ],
      }, origin, logoSrc)

    case 'auth.password-reset': {
      const link = `${origin}/konsole/passwort?token=${encodeURIComponent(str(variables.token))}`
      return finish({
        subject: 'Passwort zurücksetzen / Reset your password',
        heading: 'Passwort zurücksetzen / Reset your password',
        de: [
          p('Hallo,'),
          p('über den folgenden Link legen Sie ein neues Passwort fest:'),
          { kind: 'button', label: 'Neues Passwort festlegen', href: link },
          { kind: 'link', href: link },
          p(`Der Link ist ${RESET_MINUTES} Minuten gültig und nur einmal verwendbar. Alle angemeldeten Sitzungen werden dabei beendet. Falls Sie das nicht angefordert haben, ignorieren Sie diese Nachricht – Ihr Passwort bleibt unverändert.`),
        ],
        en: [
          p('Hello,'),
          p('Use the following link to set a new password:'),
          { kind: 'button', label: 'Set a new password', href: link },
          { kind: 'link', href: link },
          p(`The link is valid for ${RESET_MINUTES} minutes and works once. Every signed-in session is ended when you use it. If you did not ask for this, ignore this message – your password stays as it is.`),
        ],
      }, origin, logoSrc)
    }

    case 'onboarding.address-in-use':
      return finish({
        subject: 'Registrierung mit Ihrer E-Mail-Adresse / Registration with your email address',
        heading: 'Registrierung mit Ihrer E-Mail-Adresse / Registration with your email address',
        de: [
          p('Hallo,'),
          p('soeben wurde versucht, mit dieser E-Mail-Adresse eine Mitgliedschaft zu beantragen. Für diese Adresse besteht bereits ein Konto.'),
          p('Waren Sie das, melden Sie sich einfach an – bei vergessenem Passwort über „Passwort vergessen?“. Waren Sie es nicht, müssen Sie nichts tun.'),
          { kind: 'button', label: 'Zur Anmeldung', href: `${origin}/konsole/anmelden` },
        ],
        en: [
          p('Hello,'),
          p('Someone just tried to apply for membership with this email address. An account already exists for it.'),
          p('If that was you, simply sign in – use "Forgot password?" if you need to. If it was not you, there is nothing to do.'),
          { kind: 'button', label: 'Sign in', href: `${origin}/konsole/anmelden` },
        ],
      }, origin, logoSrc)

    case 'onboarding.approved':
      return finish({
        subject: 'Willkommen im German World Club / Welcome to the German World Club',
        heading: 'Willkommen im German World Club / Welcome to the German World Club',
        de: [
          p(greeting(variables.name, true)),
          p('Ihre Mitgliedschaft wurde bestätigt. Sie können sich jetzt in der App und in der Web-App anmelden.'),
          { kind: 'button', label: 'Jetzt anmelden', href: `${origin}/konsole` },
        ],
        en: [
          p(greeting(variables.name, false)),
          p('Your membership has been approved. You can now sign in in the app and in the web application.'),
          { kind: 'button', label: 'Sign in now', href: `${origin}/konsole` },
        ],
      }, origin, logoSrc)

    case 'onboarding.thank-you':
      return finish({
        subject: 'Vielen Dank für Ihren Antrag / Thank you for your application',
        heading: 'Vielen Dank für Ihren Antrag / Thank you for your application',
        de: [
          p(greeting(variables.name, true)),
          p('vielen Dank für Ihren Mitgliedsantrag beim German World Club. Die Prüfung kann bis zu 48 Stunden dauern. Sobald eine Entscheidung vorliegt, informieren wir Sie per E-Mail.'),
          { kind: 'rows', rows: [['Status', 'In Prüfung'], ['Dauer', 'bis zu 48 Stunden']] },
        ],
        en: [
          p(greeting(variables.name, false)),
          p('Thank you for applying to the German World Club. The approval process may take up to 48 hours. We will email you as soon as a decision has been made.'),
          { kind: 'rows', rows: [['Status', 'Under review'], ['Duration', 'Up to 48 hours']] },
        ],
      }, origin, logoSrc)

    case 'onboarding.denied': {
      // Staff-written free text: it reaches the HTML only through the layout's escaping.
      const reason = str(variables.reason)
      return finish({
        subject: 'Ihr Mitgliedsantrag / Your membership application',
        heading: 'Ihr Mitgliedsantrag / Your membership application',
        de: [
          p(greeting(variables.name, true)),
          p('Ihr Mitgliedsantrag wurde leider nicht angenommen.'),
          ...(reason ? [{ kind: 'quote', lines: [{ who: 'Begründung', text: reason }] } as MailBlock] : []),
        ],
        en: [
          p(greeting(variables.name, false)),
          p('Unfortunately, your membership application was not accepted.'),
          ...(reason ? [{ kind: 'quote', lines: [{ who: 'Reason', text: reason }] } as MailBlock] : []),
        ],
      }, origin, logoSrc)
    }

    // Feature 020: a message about a listing. The email links to the
    // conversation; replies to the email itself are not read (Q2), which the
    // text says in both languages — the headers set in mail.ts stop auto-
    // responders, this stops people. Names only, never contact details.
    case 'messaging.new-message': {
      const title = str(variables.listingTitle)
      const count = Math.max(1, Number(variables.count) || 1)
      const quoted = (Array.isArray(variables.messages) ? variables.messages : []) as Array<Record<string, unknown>>
      const link = `${origin}/konsole/mitglied/nachrichten/${encodeURIComponent(str(variables.conversationId))}`
      const lines = quoted.map((m) => ({ who: str(m.senderName), text: str(m.body) }))
      const more = (de: boolean): MailBlock[] => (count > quoted.length && quoted.length > 0
        ? [p(de ? `… und ${count - quoted.length} weitere.` : `… and ${count - quoted.length} more.`)]
        : [])
      return finish({
        subject: count > 1
          ? `${count} neue Nachrichten zu „${title}“ / ${count} new messages about "${title}"`
          : `Neue Nachricht zu „${title}“ / New message about "${title}"`,
        heading: count > 1 ? 'Neue Nachrichten / New messages' : 'Neue Nachricht / New message',
        de: [
          p(greeting(variables.recipientName, true)),
          p(`${count > 1 ? `Sie haben ${count} neue Nachrichten` : 'Sie haben eine neue Nachricht'} zu Ihrer Unterhaltung über „${title}“.`),
          ...(lines.length > 0 ? [{ kind: 'quote', lines } as MailBlock] : []),
          ...more(true),
          { kind: 'button', label: 'Zur Unterhaltung', href: link },
          { kind: 'link', href: link },
          p('Antworten auf diese E-Mail werden nicht gelesen – bitte antworten Sie über den Link.'),
        ],
        en: [
          p(greeting(variables.recipientName, false)),
          p(`${count > 1 ? `You have ${count} new messages` : 'You have a new message'} in your conversation about "${title}".`),
          ...(lines.length > 0 ? [{ kind: 'quote', lines } as MailBlock] : []),
          ...more(false),
          { kind: 'button', label: 'Open the conversation', href: link },
          { kind: 'link', href: link },
          p('Replies to this email are not read – please answer through the link.'),
        ],
      }, origin, logoSrc)
    }

    default:
      // A template with no text is a bug, not a mail to send half-empty: the
      // outbox keeps the row, records this as its last error, and retries.
      throw new Error(`no mail text for template "${template}"`)
  }
}
