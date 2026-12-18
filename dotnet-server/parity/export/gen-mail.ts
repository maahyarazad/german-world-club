import { jsonFile, textFile, csHeader } from './emit.ts'
import { EMAIL_CODE_TTL_SECONDS } from '../../../packages/contracts/src/onboarding.ts'
import { LOGO_BASE64, LOGO_WIDTH, LOGO_HEIGHT } from '../../../server/src/integrations/mail-logo.ts'
import { renderMail } from '../../../server/src/integrations/mail-templates.ts'
import type { Generator } from './types.ts'

// The footer prints the CURRENT year, so a recording made in one year would fail in the next. The year is pinned for the recording and the .NET test
// supplies the same one: what is verified is the template, not the calendar.
const YEAR = 2030
const realGetFullYear = Date.prototype.getFullYear
const ORIGIN = 'https://club.example'

const CASES: readonly { name: string; template: string; variables: Record<string, unknown> }[] = [
  { name: 'email-code', template: 'onboarding.email-code', variables: { code: '482913', name: 'Anna' } },
  { name: 'email-code-no-name', template: 'onboarding.email-code', variables: { code: '000123' } },
  { name: 'password-reset', template: 'auth.password-reset', variables: { token: 'a b/c+d?e=f&g' } },
  { name: 'address-in-use', template: 'onboarding.address-in-use', variables: {} },
  { name: 'approved', template: 'onboarding.approved', variables: { name: 'Jürgen <b>Müller</b>' } },
  { name: 'thank-you', template: 'onboarding.thank-you', variables: { name: 'Anna' } },
  { name: 'denied-with-reason', template: 'onboarding.denied', variables: { name: 'Anna', reason: 'Line one\nLine "two" & <script>alert(1)</script>' } },
  { name: 'denied-no-reason', template: 'onboarding.denied', variables: { name: 'Anna' } },
  { name: 'new-message-one', template: 'messaging.new-message', variables: { recipientName: 'Anna', listingTitle: 'Sofa "Bern" <new>', count: 1, conversationId: 'c1/2', messages: [{ senderName: 'Ben', body: 'Is it <still> available?\nThanks' }] } },
  { name: 'new-message-many', template: 'messaging.new-message', variables: { recipientName: '', listingTitle: 'Bike', count: 5, conversationId: 'abc', messages: [{ senderName: 'Ben', body: 'one' }, { senderName: 'Cy', body: 'two' }] } },
  { name: 'new-message-bad-count', template: 'messaging.new-message', variables: { listingTitle: 'X', count: 'nope', conversationId: 'z' } },
]

export const mail: Generator = {
  name: 'mail',
  async generate() {
    Date.prototype.getFullYear = () => YEAR
    let cases
    try {
      cases = CASES.map((c) => ({ ...c, rendered: renderMail(c.template, c.variables, { origin: ORIGIN }) }))
    } finally { Date.prototype.getFullYear = realGetFullYear }
    let unknown = ''
    try { renderMail('nope', {}, { origin: ORIGIN }) } catch (e) { unknown = (e as Error).message }
    let outside = ''
    try { renderMail('onboarding.approved', {}, { origin: '' }) } catch (e) { outside = (e as Error).message }
    return [
      jsonFile('contracts-generated/vectors/mail.json', { note: 'Recorded from integrations/mail-templates.ts with the footer year pinned to `year`.', year: YEAR, origin: ORIGIN, unknownTemplateError: unknown, emptyOriginError: outside, cases }),
      textFile('src/Gwc.Server/Generated/MailLogo.g.cs', [
        csHeader('server/src/integrations/mail-logo.ts and packages/contracts/src/onboarding.ts'),
        'namespace Gwc.Server.Generated;', '',
        '/// <summary>The club\'s logo for mail as a base64 PNG, embedded in each sent mail as an inline <c>cid:gwc-logo</c> attachment (never a URL, never a <c>data:</c> URI in a sent mail), and the lifetime a mail promises for an email code.</summary>',
        'public static class MailAssets', '{',
        `    public const int LogoWidth = ${LOGO_WIDTH};`, `    public const int LogoHeight = ${LOGO_HEIGHT};`,
        `    public const int EmailCodeTtlSeconds = ${EMAIL_CODE_TTL_SECONDS};`,
        `    public const string LogoBase64 = "${LOGO_BASE64}";`, '}',
      ].join('\n')),
    ]
  },
}
