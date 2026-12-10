import { describe, it, expect } from 'vitest'
import nodemailer from 'nodemailer'
import { createMailClient } from '../../src/integrations/mail.ts'
import { renderMail } from '../../src/integrations/mail-templates.ts'
import { renderEmailHtml } from '../../src/integrations/mail-layout.ts'

/**
 * Mail over SMTP (integrations/mail.ts). nodemailer's jsonTransport builds the
 * complete message without a network, so this checks what would really leave.
 */
const origin = 'https://club.test'
const client = () => createMailClient({
  transport: nodemailer.createTransport({ jsonTransport: true }),
  user: 'noreply@club.test',
  origin,
})
const sentMessage = async (template: string, variables: Record<string, unknown> = {}) => {
  const transport = nodemailer.createTransport({ jsonTransport: true })
  let captured: { message: string } | undefined
  const spy = { ...transport, sendMail: async (m: object) => (captured = await transport.sendMail(m) as unknown as { message: string }) }
  const mail = createMailClient({ transport: spy as never, user: 'noreply@club.test', origin })
  await mail.send({ to: 'anna@test.invalid', template, subjectKey: 'k', variables })
  return JSON.parse(captured!.message) as { from: { address: string }; to: { address: string }[]; subject: string; text: string; html: string; messageId: string; attachments?: Array<{ cid?: string; filename?: string; content?: string; contentType?: string; contentDisposition?: string }> }
}

describe('mail over SMTP', () => {
  it('sends the email code from SMTP_USER, with the code in subject and body', async () => {
    const m = await sentMessage('onboarding.email-code', { code: '482913', name: 'Anna' })
    expect(m.from.address).toBe('noreply@club.test')
    expect(m.to[0]!.address).toBe('anna@test.invalid')
    expect(m.subject).toContain('482913')
    expect(m.text).toContain('482913')
    expect(m.text).toContain('Hallo Anna')
    expect(m.text).toContain('Hello Anna')
    expect(m.messageId).toMatch(/@german-world-club>$/)
  })

  it('links the password reset to the console on the canonical origin', async () => {
    const m = await sentMessage('auth.password-reset', { token: 'tok en/1' })
    expect(m.text).toContain(`${origin}/konsole/passwort?token=tok%20en%2F1`)
  })

  const SAMPLES: Record<string, Record<string, unknown>> = {
    'onboarding.email-code': { code: '1', name: 'A' },
    'auth.password-reset': { token: 't' },
    'onboarding.address-in-use': {},
    'onboarding.approved': { name: 'A' },
    'onboarding.thank-you': { name: 'A' },
    'onboarding.denied': { name: 'A', reason: 'r' },
    'messaging.new-message': { recipientName: 'A', listingTitle: 'T', conversationId: 'c', count: 1, messages: [] },
  }

  it('has text for every template the server queues', () => {
    for (const [template, variables] of Object.entries(SAMPLES)) {
      const { subject, text } = renderMail(template, variables, { origin })
      expect(subject, template).toBeTruthy()
      expect(text, template).toContain('German World Club')
    }
    expect(renderMail('onboarding.denied', { name: 'A', reason: 'Incomplete' }, { origin }).text).toContain('Incomplete')
  })

  it('sends every template as branded HTML next to the text (feature 048)', async () => {
    for (const [template, variables] of Object.entries(SAMPLES)) {
      const { html } = renderMail(template, variables, { origin })
      // The logo travels inside the message (a cid: reference), never as a URL that has to be reachable.
      expect(html, template).toContain('src="cid:gwc-logo"')
      expect(html, template).not.toContain('gwc-logo-header.png')
      expect(html, template).not.toContain('http://localhost')
      expect(html, template).toContain('prefers-color-scheme: dark')
      expect(html, template).toContain('lang="de"')
      expect(html, template).toContain('lang="en"')
      // Counter-assertions: nothing of the reference template's other club, and
      // none of the shell-escape damage the pasted template carried.
      expect(html, template).not.toContain('german-industry-club')
      expect(html, template).not.toContain('\\!important')
      expect(html, template).not.toContain('#C8541A')
    }
    const m = await sentMessage('onboarding.email-code', { code: '482913', name: 'Anna' })
    expect(m.html).toContain('482913')
    expect(m.text).toContain('482913')
    // The attachment the cid: points at is really there: inline, a PNG, under that Content-ID.
    const logo = m.attachments?.find((a) => a.cid === 'gwc-logo')
    expect(logo, 'inline logo attachment').toBeTruthy()
    expect(logo!.contentDisposition).toBe('inline')
    expect(Buffer.from(logo!.content!, 'base64').subarray(1, 4).toString()).toBe('PNG')
  })

  it('embeds the logo as a data: URI for the browser preview, and only when asked', () => {
    const preview = renderMail('onboarding.email-code', { code: '1' }, { origin, logo: 'data' }).html
    expect(preview).toContain('src="data:image/png;base64,iVBORw0KGgo')
    // Counter-assertion: the default (a sent mail) is the cid reference, never a data: URI,
    // which Gmail and Outlook strip.
    expect(renderMail('onboarding.email-code', { code: '1' }, { origin }).html).not.toContain('data:image')
  })

  it('uses the app colour scheme: navy and gold by day, gold on near-black at night', () => {
    // A button (reset) and a quoted block (a denial reason) between them use every colour.
    const html = renderMail('auth.password-reset', { token: 't' }, { origin }).html
      + renderMail('onboarding.denied', { name: 'A', reason: 'r' }, { origin }).html
    for (const colour of ['#0B2545', '#C9A227', '#856B1A', '#F2F3F5', '#11181C']) expect(html).toContain(colour)
    for (const colour of ['#0B0D10', '#1A1D21', '#E0BD4A', '#ECEDEE']) expect(html).toContain(colour)
    // Counter-assertion: nothing of the colours it used before.
    for (const colour of ['#0a2457', '#9a6106', '#f7f8fa', '#fff7e4']) expect(html.toLowerCase()).not.toContain(colour.toLowerCase())
  })

  it('never lets user-written text into the HTML as markup', () => {
    const evil = '<script>alert(1)</script>'
    const cases: Array<[string, Record<string, unknown>]> = [
      ['onboarding.denied', { name: evil, reason: evil }],
      ['onboarding.email-code', { code: '1', name: evil }],
      ['messaging.new-message', { recipientName: evil, listingTitle: evil, conversationId: 'c', count: 1, messages: [{ senderName: evil, body: evil }] }],
    ]
    for (const [template, variables] of cases) {
      const { html } = renderMail(template, variables, { origin })
      expect(html, template).not.toContain('<script>alert')
      expect(html, template).toContain('&lt;script&gt;alert(1)&lt;/script&gt;')
    }
  })

  it('refuses to link anywhere but the canonical origin', () => {
    const input = (href: string) => ({
      origin, title: 't', heading: 'h',
      sections: [{ lang: 'de' as const, blocks: [{ kind: 'button' as const, label: 'x', href }] }],
    })
    expect(renderEmailHtml(input(`${origin}/konsole`))).toContain('href="https://club.test/konsole"')
    expect(() => renderEmailHtml(input('https://evil.test/konsole'))).toThrow(/canonical origin/)
  })

  it('refuses rather than sending half a mail', async () => {
    // Counter-assertions: an unknown template and a missing SMTP_HOST both
    // throw, so the outbox keeps the row and records why.
    await expect(client().send({ to: 'a@test.invalid', template: 'no.such.template', subjectKey: 'k' })).rejects.toThrow(/no mail text/)
    await expect(createMailClient().send({ to: 'a@test.invalid', template: 'onboarding.email-code', subjectKey: 'k' }))
      .rejects.toThrow(/SMTP is not configured/)
    expect(createMailClient({ host: 'smtp.test' }).configured).toBe(true)
  })
})

/** Feature 020: the message email, German then English, link and no-reply note. */
describe('messaging.new-message', () => {
  const origin = 'https://german-world-club.com'
  const vars = (count: number) => ({
    recipientName: 'Sabine', listingTitle: 'Kinderfahrrad 20 Zoll', conversationId: '00000000-0000-4000-8000-0000000000c1',
    count,
    messages: [
      { senderName: 'Bernd Buyer', body: 'Noch da?', at: '2026-11-12T10:00:00.000Z' },
      { senderName: 'Bernd Buyer', body: 'Ich könnte heute kommen.', at: '2026-11-12T10:01:00.000Z' },
    ].slice(0, count),
  })

  it('names the listing in both languages and links to the conversation', () => {
    const { subject, text } = renderMail('messaging.new-message', vars(1), { origin })
    expect(subject).toContain('„Kinderfahrrad 20 Zoll“')
    expect(subject).toContain('"Kinderfahrrad 20 Zoll"')
    expect(text).toContain(`${origin}/konsole/mitglied/nachrichten/00000000-0000-4000-8000-0000000000c1`)
    expect(text).toContain('Bernd Buyer')
    expect(text).toContain('Noch da?')
    expect(text).toContain('Antworten auf diese E-Mail werden nicht gelesen')
    expect(text).toContain('Replies to this email are not read')
  })

  it('says how many when there are several', () => {
    const { subject, text } = renderMail('messaging.new-message', vars(2), { origin })
    expect(subject).toMatch(/^2 neue Nachrichten/)
    expect(subject).toContain('2 new messages')
    expect(text).toContain('Ich könnte heute kommen.')
  })

  it('renders with no messages at all rather than throwing', () => {
    // Counter-assertion for robustness: a cleared or partial variables object
    // must still produce a mail, never an exception inside mail.deliver.
    const { subject, text } = renderMail('messaging.new-message', {}, { origin })
    expect(subject).toBeTruthy()
    expect(text).toContain('German World Club')
  })
})
