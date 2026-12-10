import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { renderMail } from '../integrations/mail-templates.ts'

/**
 * Writes every automatic mail as an HTML file you can open in a browser
 * (feature 048): `server/tmp/mail-preview/<template>.html` and an `index.html`.
 *
 * Development only, like `seed:demo`: the content is sample content (a fixed code,
 * a name, a reason with a tag in it to show it is escaped), and nothing is sent.
 */
if (process.env.NODE_ENV !== 'development') {
  console.error('mail:preview runs only with NODE_ENV=development.')
  process.exit(1)
}

const origin = process.env.CANONICAL_ORIGIN || 'http://localhost:3000'
const samples: Record<string, Record<string, unknown>> = {
  'onboarding.email-code': { code: '482913', name: 'Anna' },
  'auth.password-reset': { token: 'sample-token' },
  'onboarding.address-in-use': {},
  'onboarding.approved': { name: 'Anna' },
  'onboarding.thank-you': { name: 'Anna' },
  'onboarding.denied': { name: 'Anna', reason: 'Incomplete <b>profile</b>' },
  'messaging.new-message': {
    recipientName: 'Anna', listingTitle: 'LG TV OLED55', conversationId: 'sample', count: 3,
    messages: [{ senderName: 'Ben', body: 'Is it still available?' }, { senderName: 'Ben', body: 'I can collect it <today>.' }],
  },
}

const out = join(import.meta.dirname, '../../tmp/mail-preview')
mkdirSync(out, { recursive: true })
for (const [template, variables] of Object.entries(samples)) {
  writeFileSync(join(out, `${template}.html`), renderMail(template, variables, { origin, logo: 'data' }).html)
}
writeFileSync(
  join(out, 'index.html'),
  `<!doctype html><meta charset="utf-8"><title>Mail preview</title><ul>${Object.keys(samples)
    .map((t) => `<li><a href="${t}.html">${t}</a></li>`)
    .join('')}</ul>`,
)
console.log(`Wrote ${Object.keys(samples).length} mails to ${out}`)
console.log('The logo is embedded in each file (a data: URI), so they open on their own. A sent mail carries it as an inline attachment instead.')
