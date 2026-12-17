import { createRequire } from 'node:module'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { CATEGORY_DEFS, MARKETPLACE_CATEGORIES, MARKETPLACE_MODES } from '../../../packages/contracts/src/marketplace.ts'
import { isValidMobileE164, checkMobile } from '../../../packages/contracts/src/mobile.ts'
import { sniffImageType } from '../../../packages/contracts/src/media.ts'
import { profilingMissing, profilingSteps } from '../../../packages/contracts/src/profiling.ts'
import type { ProfilingAnswers, ProfilingBranch } from '../../../packages/contracts/src/profiling.ts'
import { isExpoPushToken } from '../../../packages/contracts/src/push.ts'
import { isClientRequestId, isRequestId } from '../../../packages/contracts/src/request-id.ts'
import { jsonFile } from './emit.ts'
import { loadModule, repoRoot } from './source.ts'
import type { Generator } from './types.ts'

// Input-to-output pairs recorded by RUNNING the TypeScript implementations. The .NET tests replay the inputs and
// require the outputs, so a rule ported wrongly (a library with different metadata, a regex whose `$` means
// something else) fails with the exact input that exposes it. Nothing here is hand-written expected output.
//
// Deliberately NOT recorded: playableVideoOf, aspectOf, imageVariantsOf, isPortraitVideo, videoFitOf, boxWithin.
// Only the clients call them and the server never does, so a vector would pin behaviour nobody on the server needs.

const MIN_CASES = 15

function libphonenumberVersion(): string {
  const req = createRequire(resolve(repoRoot, 'packages/contracts/package.json'))
  const pkg = JSON.parse(readFileSync(req.resolve('libphonenumber-js/package.json'), 'utf8')) as { version: string }
  return pkg.version
}

function enforce(file: string, ...lists: readonly (readonly unknown[])[]): void {
  lists.forEach((l, i) => {
    if (l.length < MIN_CASES) throw new Error(`${file}: list ${i} has ${l.length} cases; the contract asks for at least ${MIN_CASES}`)
  })
}

// ---------------------------------------------------------------- mobile
const MOBILE_CHECKS: readonly (readonly [string, string])[] = [
  ['DE', '971585831595'], ['AE', '971585831595'], ['AE', '0585831595'], ['AE', '585831595'], ['AE', '058 583 1595'],
  ['DE', '+971 58 583 1595'], ['DE', '+971585831595'], ['DE', '00971585831595'], ['DE', '+971-58-583-1595'],
  ['DE', '0151 1234 5678'], ['DE', '15112345678'], ['AE', '50 123 4567'], ['DE', ''], ['DE', '   '], ['DE', '12345'],
  ['DE', 'abc'], ['DE', '1'.repeat(20)], ['DE', '9715858315'], ['DE', '+49971585831595'], ['AE', '+97144123456'],
  ['DE', '030 123456'], ['', '+971585831595'], ['', '0585831595'], ['DE', '+44 7911 123456'], ['GB', '07911 123456'],
  ['US', '(415) 555-2671'], ['DE', '0049 151 12345678'], ['XX', '0151 1234 5678'], ['de', '0151 1234 5678'],
  ['DE', '+'], ['DE', '++971585831595'], ['DE', '+971.58.583.1595'], ['DE', '(0151) 1234-5678'],
  // Non-ASCII digits and a full-width plus: where two phone-number libraries are most likely to disagree.
  ['AE', '٠٥٨٥٨٣١٥٩٥'], ['DE', '＋971585831595'],
  ['DE', ' +971585831595 '], ['DE', '+971585831595\n'],
]

const MOBILE_E164: readonly string[] = [
  '+971585831595', '+4915112345678', '+49971585831595', '+971971585831595', '971585831595', '', '+', '+abc',
  '0585831595', '+97144123456', '+12025550123', '+442071838750', '+447911123456', '+4915112345678 ',
  ' +4915112345678', '+49 151 12345678', '+٩٧١٥٨٥٨٣١٥٩٥',
  '+0585831595', '++971585831595', '+1', '+999999999999', '+4915112345678\n',
]

// ---------------------------------------------------------------- media
const ascii = (s: string) => [...s].map((c) => c.charCodeAt(0))
const hex = (b: readonly number[]) => b.map((x) => x.toString(16).padStart(2, '0')).join('')
const ftyp = (brand: string) => [0, 0, 0, 0x18, ...ascii('ftyp'), ...ascii(brand), 0, 0, 0, 0]
const SNIFF: readonly (readonly [string, readonly number[]])[] = [
  ['jpeg (JFIF)', [0xff, 0xd8, 0xff, 0xe0, 0, 0x10, 0x4a, 0x46, 0x49, 0x46, 0, 1]],
  ['jpeg (Exif)', [0xff, 0xd8, 0xff, 0xe1, 0, 0x10, 0x45, 0x78, 0x69, 0x66, 0, 0]],
  ['jpeg, only the 3 magic bytes', [0xff, 0xd8, 0xff]],
  ['png', [0x89, ...ascii('PNG'), 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0x0d]],
  ['png, truncated to 7 bytes', [0x89, ...ascii('PNG'), 0x0d, 0x0a, 0x1a]],
  ['webp', [...ascii('RIFF'), 0x24, 0, 0, 0, ...ascii('WEBP')]],
  ['riff but not webp (a wav)', [...ascii('RIFF'), 0x24, 0, 0, 0, ...ascii('WAVE')]],
  ['avif', ftyp('avif')], ['avif sequence', ftyp('avis')],
  ['heic', ftyp('heic')], ['heic (heix)', ftyp('heix')], ['heic (hevc)', ftyp('hevc')], ['heic (hevx)', ftyp('hevx')],
  ['heic (heim)', ftyp('heim')], ['heic (heis)', ftyp('heis')],
  ['heif (mif1)', ftyp('mif1')], ['heif (msf1)', ftyp('msf1')],
  ['mp4 (isom): not an image', ftyp('isom')], ['quicktime: not an image', ftyp('qt  ')],
  ['gif', [...ascii('GIF89a'), 1, 0, 1, 0, 0, 0]], ['pdf', [...ascii('%PDF-1.7'), 0x0a, 0x25, 0xe2, 0xe3]],
  ['empty', []], ['11 bytes of zeros', Array(11).fill(0)], ['ftyp truncated before the brand', [0, 0, 0, 0x18, ...ascii('ftyp'), ...ascii('hei')]],
  ['a .heic NAME with JPEG bytes (the name is never read)', [0xff, 0xd8, 0xff, 0xdb, 0, 0x43, 0, 3, 2, 2, 2, 2]],
  ['html pretending to be an image', ascii('<html><body>')],
]

// ---------------------------------------------------------------- profiling
const city = (country: string, name: string) => ({ country, city: name })
function answers(over: Partial<ProfilingAnswers> = {}): ProfilingAnswers {
  return {
    settlingStatus: null, settlingCountry: null, settlingCity: null, settlingWorkDuration: null,
    languages: null, yearlyIncomeRange: null, qualificationLevel: null, occupation: null,
    relationshipStatus: null, kids: [], partner: null,
    desiredWorkType: null, futureWorkSector: null, futureWorkReady: null, futureWorkOffering: null,
    futureWorkIdea: null, futureWorkBusinessActivities: null, futureWorkPriorities: null,
    primaryCity: null, secondaryCities: [], gwcMatch: false,
    ...over,
  }
}
const full = (over: Partial<ProfilingAnswers> = {}) =>
  answers({
    settlingStatus: 'know_where', settlingCountry: 'DE', settlingCity: 'Berlin',
    languages: ['de'], yearlyIncomeRange: 'up_to_50k', qualificationLevel: 'bachelors_degree', occupation: 'engineer',
    relationshipStatus: ['single'], desiredWorkType: 'employee', futureWorkSector: 'technology_it', futureWorkReady: true,
    ...over,
  })

const PROFILING: readonly (readonly [string, ProfilingBranch, ProfilingAnswers])[] = [
  ['germany, nothing answered', 'germany', answers()],
  ['germany, needs help settling', 'germany', answers({ settlingStatus: 'need_help' })],
  ['germany, knows where, no place yet', 'germany', answers({ settlingStatus: 'know_where' })],
  ['germany, knows where, a German city', 'germany', answers({ settlingStatus: 'know_where', settlingCountry: 'DE', settlingCity: 'Berlin' })],
  ['germany, Dubai exactly', 'germany', answers({ settlingStatus: 'know_where', settlingCountry: 'AE', settlingCity: 'Dubai' })],
  ['germany, Dubai in other case and padded', 'germany', answers({ settlingStatus: 'know_where', settlingCountry: 'AE', settlingCity: '  DUBAI ' })],
  ['germany, Abu Dhabi is not Dubai', 'germany', answers({ settlingStatus: 'know_where', settlingCountry: 'AE', settlingCity: 'Abu Dhabi' })],
  ['germany, Dubai but the wrong country', 'germany', answers({ settlingStatus: 'know_where', settlingCountry: 'DE', settlingCity: 'Dubai' })],
  ['germany, Dubai with the work duration answered', 'germany', answers({ settlingStatus: 'know_where', settlingCountry: 'AE', settlingCity: 'Dubai', settlingWorkDuration: 'under_1' })],
  ['germany, a place of blanks only', 'germany', answers({ settlingStatus: 'know_where', settlingCountry: ' ', settlingCity: ' ' })],
  ['germany, languages empty list', 'germany', answers({ languages: [] })],
  ['germany, relationship single', 'germany', answers({ relationshipStatus: ['single'] })],
  ['germany, relationship kids, none entered', 'germany', answers({ relationshipStatus: ['kids'] })],
  ['germany, relationship kids, one entered', 'germany', answers({ relationshipStatus: ['kids'], kids: ['age_0_6'] })],
  ['germany, relationship partner', 'germany', answers({ relationshipStatus: ['partner'] })],
  ['germany, relationship family', 'germany', answers({ relationshipStatus: ['family'] })],
  ['germany, partner, kids and a partly answered partner', 'germany', answers({ relationshipStatus: ['partner', 'kids'], kids: ['age_6_14'], partner: { languages: ['en'], yearlyIncomeRange: null, qualificationLevel: 'bachelors_degree', occupation: null } })],
  ['germany, work type employee', 'germany', answers({ desiredWorkType: 'employee' })],
  ['germany, work type freelance', 'germany', answers({ desiredWorkType: 'freelance' })],
  ['germany, work type business_owner', 'germany', answers({ desiredWorkType: 'business_owner' })],
  ['germany, work type own_business', 'germany', answers({ desiredWorkType: 'own_business' })],
  ['germany, work type not_sure', 'germany', answers({ desiredWorkType: 'not_sure' })],
  ['germany, freelance with a blank offering', 'germany', answers({ desiredWorkType: 'freelance', futureWorkOffering: '   ', futureWorkIdea: 'idea' })],
  ['germany, everything answered (employee)', 'germany', full()],
  ['germany, everything answered (kids and partner)', 'germany', full({ relationshipStatus: ['partner', 'kids'], kids: ['age_0_6'], partner: { languages: ['en'], yearlyIncomeRange: 'over_100k', qualificationLevel: 'masters_degree', occupation: 'engineer' } })],
  ['elsewhere, nothing answered', 'elsewhere', answers()],
  ['elsewhere, a city but no GWC match', 'elsewhere', answers({ primaryCity: city('FR', 'Paris'), gwcMatch: false })],
  ['elsewhere, a GWC match, nothing else', 'elsewhere', answers({ primaryCity: city('AE', 'Dubai'), gwcMatch: true })],
  ['elsewhere, a GWC match and kids', 'elsewhere', answers({ primaryCity: city('AE', 'Dubai'), gwcMatch: true, relationshipStatus: ['kids'], kids: ['age_14_18'] })],
  ['elsewhere, a GWC match and a partner', 'elsewhere', answers({ primaryCity: city('AE', 'Dubai'), gwcMatch: true, relationshipStatus: ['partner'] })],
  ['elsewhere, work type chosen (ignored: Q7 is German-only)', 'elsewhere', answers({ primaryCity: city('AE', 'Dubai'), gwcMatch: true, desiredWorkType: 'freelance' })],
]

// ---------------------------------------------------------------- otp, expo, request ids
const OTP_PURPOSES = [
  'login', 'device_approval', 'mobile_verification', 'email_verification', 'password_reset', 'password_reset ',
  ' password_reset', 'PASSWORD_RESET', 'Password_Reset', '', 'unknown', 'passwordreset', 'reset', 'password-reset',
  'login\n', 'mobile', 'verify',
]

const EXPO: readonly unknown[] = [
  'ExponentPushToken[xxxxxxxxxxxxxxxxxxxxxx]', 'ExpoPushToken[xxxxxxxxxxxxxxxxxxxxxx]', 'ExponentPushToken[a]', 'ExponentPushToken[]',
  'ExponentPushToken[a]b]', 'ExponentPushToken[abc', 'exponentpushtoken[abc]', 'ExponentPushToken[abc]\n', ' ExponentPushToken[abc]',
  'ExponentPushToken[abc] ', 'ExpoPushToken[with spaces and ! symbols]', 'ExponentPushToken[[abc]',
  '123e4567-e89b-12d3-a456-426614174000', '123E4567-E89B-12D3-A456-426614174000', '123e4567e89b12d3a456426614174000',
  'zzzzzzzz-zzzz-zzzz-zzzz-zzzzzzzzzzzz', '123e4567-e89b-12d3-a456-42661417400', '123e4567-e89b-12d3-a456-4266141740000',
  '123e4567-e89b-12d3-a456-426614174000\n', '', 'fcm:APA91bH...', null, 123, true, {}, [],
]

const REQUEST_IDS: readonly string[] = [
  '01ARZ3NDEKTSV4RRFFQ69G5FAV', '01arz3ndektsv4rrffq69g5fav', '01ARZ3NDEKTSV4RRFFQ69G5FAI', '01ARZ3NDEKTSV4RRFFQ69G5FAL',
  '01ARZ3NDEKTSV4RRFFQ69G5FAO', '01ARZ3NDEKTSV4RRFFQ69G5FAU', '01ARZ3NDEKTSV4RRFFQ69G5FA', '01ARZ3NDEKTSV4RRFFQ69G5FAVV',
  '01ARZ3NDEKTSV4RRFFQ69G5FAV\n', ' 01ARZ3NDEKTSV4RRFFQ69G5FAV', '7ZZZZZZZZZZZZZZZZZZZZZZZZZ', '00000000000000000000000000', '',
  'abcdefgh', 'abc_def-ghi', 'abcdefg', 'a'.repeat(64), 'a'.repeat(65), 'with space', 'tab\there', 'new\nline', 'cafécafé',
  'abcdefgh\n', '12345678', '--------', '________', 'abc.def.ghi',
]

// ---------------------------------------------------------------- text search (server/src/db/text-search.ts)
// Whitespace and case folding are where a port quietly differs from JavaScript: `\s` is not char.IsWhiteSpace (U+FEFF
// splits in JavaScript and not in .NET's whitespace test, U+0085 the other way round), and toLowerCase is not
// ToLowerInvariant for the characters below.
/**
 * SAFE_DETAIL_KEYS is a module-private Set in server/src/ops/audit.ts, so it is read from the source text rather than imported: the
 * names inside `new Set([...])`, with the line comments removed (they discuss keys that are deliberately ABSENT). A key added to Node
 * changes this list, and the .NET test that compares it fails until the port has the key too.
 */
function auditSafeKeys(): string[] {
  const text = readFileSync(resolve(repoRoot, 'server/src/ops/audit.ts'), 'utf8')
  const body = /const SAFE_DETAIL_KEYS = new Set\(\[([\s\S]*?)\]\)/.exec(text)?.[1]
  if (body === undefined) throw new Error('SAFE_DETAIL_KEYS was not found in server/src/ops/audit.ts: the generator must be updated')
  const code = body.split('\n').map((line) => line.replace(/\/\/.*$/, '')).join('\n')
  return [...code.matchAll(/'([^']+)'/g)].map((m) => m[1] as string)
}

// Not SAFE: credentials, one-time codes, contact details, and near misses (case, plural, a prefix) that a lax port might let through.
const AUDIT_UNSAFE = ['code', 'token', 'password', 'email', 'mobile', 'Reason', 'reasons', 'adminChanges', 'before', 'after', 'refreshToken', '__proto__', '']

const SEARCH_INPUTS: readonly (string | undefined)[] = [
  undefined, '', '   ', 'rad', 'Fahrrad', 'fahr  rad', 'a b c d e f g h', 'Rad rad RAD', '50%', '100_percent', 'back\\slash',
  '%_\\', 'a\tb\nc\rd', 'a\u00a0b', 'a\ufeffb', 'a\u0085b', 'a\u2003b', 'a\u3000b', 'a\u180eb', 'a\u200bb',
  'Stra\u00dfe STRASSE', '\u0130stanbul istanbul', '\u01c5 \u01c6 \u01c4', 'CAF\u00c9 caf\u00e9', 'ΣΑΣ σας', '  lead and trail  ',
  'one two three four five six seven eight', 'x'.repeat(100),
]

// ---------------------------------------------------------------- canonical origin and legacy paths
// [url, host, protocol, canonicalOrigin]: every duplicate form §10.6 names (a host, a scheme, a case, a slash, a parameter), the spellings
// where JavaScript's `split('?')`, `toLowerCase` and `URLSearchParams` disagree with a naive port, and the paths that are exempt by prefix.
const CANON = 'https://www.german-world-club.example'
const DEV = 'http://localhost:3101'
const CANONICAL_CASES: readonly (readonly [string, string | undefined, string | undefined, string])[] = [
  ['/', 'www.german-world-club.example', 'https', CANON],
  ['/en', 'www.german-world-club.example', 'https', CANON],
  ['/EN', 'www.german-world-club.example', 'https', CANON],
  ['/en/', 'www.german-world-club.example', 'https', CANON],
  ['/about', 'german-world-club.example', 'https', CANON],
  ['/about', 'WWW.German-World-Club.EXAMPLE', 'https', CANON],
  ['/about', 'www.german-world-club.example:443', 'https', CANON],
  ['/about', 'www.german-world-club.example:8443', 'https', CANON],
  ['/about', 'www.german-world-club.example', 'http', CANON],
  ['/About', 'www.german-world-club.example', 'https', CANON],
  ['/ABOUT/Team', 'www.german-world-club.example', 'https', CANON],
  ['/about/', 'www.german-world-club.example', 'https', CANON],
  ['/about//team', 'www.german-world-club.example', 'https', CANON],
  ['//about', 'www.german-world-club.example', 'https', CANON],
  ['/about///', 'www.german-world-club.example', 'https', CANON],
  ['///', 'www.german-world-club.example', 'https', CANON],
  ['/about?utm_source=x', 'www.german-world-club.example', 'https', CANON],
  ['/about?a=1&b=2', 'www.german-world-club.example', 'https', CANON],
  ['/about?', 'www.german-world-club.example', 'https', CANON],
  ['/about??x', 'www.german-world-club.example', 'https', CANON],
  ['/about?a?b', 'www.german-world-club.example', 'https', CANON],
  ['/about?x=1#frag', 'www.german-world-club.example', 'https', CANON],
  ['/about?%FF', 'www.german-world-club.example', 'https', CANON],
  ['/media/Abc/Original.JPG', 'www.german-world-club.example', 'https', CANON],
  ['/media/abc/', 'www.german-world-club.example', 'https', CANON],
  ['/Media/abc', 'www.german-world-club.example', 'https', CANON],
  ['/health/live', 'localhost', 'http', CANON],
  ['/Health/Live/', 'www.german-world-club.example', 'https', CANON],
  ['/health', 'localhost:3101', 'http', CANON],
  ['/Robots.txt', 'www.german-world-club.example', 'https', CANON],
  ['/robots.txt/', 'www.german-world-club.example', 'https', CANON],
  ['/SITEMAP.XML', 'www.german-world-club.example', 'https', CANON],
  ['/\u0130mprint', 'www.german-world-club.example', 'https', CANON],
  ['/\u212Aonsole', 'www.german-world-club.example', 'https', CANON],
  ['/Caf\u00e9', 'www.german-world-club.example', 'https', CANON],
  ['/caf%C3%A9', 'www.german-world-club.example', 'https', CANON],
  ['/CAF%C3%A9', 'www.german-world-club.example', 'https', CANON],
  ['/a b', 'www.german-world-club.example', 'https', CANON],
  ['/about', undefined, 'https', CANON],
  ['/about', 'www.german-world-club.example', undefined, CANON],
  ['/ABOUT', undefined, undefined, CANON],
  ['/about', '', 'https', CANON],
  ['/', '127.0.0.1:3101', 'http', DEV],
  ['/', 'localhost:3101', 'http', DEV],
  ['/ABOUT', 'localhost:3101', 'http', DEV],
  ['/about', 'localhost', 'http', DEV],
  ['/about', 'localhost:80', 'http', 'http://localhost'],
  ['/about', 'localhost', 'http', 'http://localhost:80'],
  ['/about', 'localhost:443', 'http', 'http://localhost'],
  ['/about', 'EXAMPLE.com:80', 'http', 'http://example.com/'],
  ['/about', 'example.com', 'http', 'http://example.com/base/'],
  ['/x', 'example.com', 'http', 'HTTP://EXAMPLE.COM'],
]

const LEGACY_PATHS: readonly string[] = [
  '/', '/old-page', '/Old-Page', '/old-page/', '/old-page//', '//old-page', '/old//page', '/old-page?x=1', '/old-page?', '/OLD-PAGE/?x=1',
  '//', '///', '/a/', '/a/b/c/', '/\u0130mprint', '/\u212Aonsole', '/Caf\u00e9', '/caf%C3%A9', '/CAF%C3%A9', '/a b', '/a?b?c', '/a??c', '',
]

export const vectors: Generator = {
  name: 'vectors',
  generate: async () => {
    const otp = await loadModule<{ digitsForPurpose: (purpose: string) => number }>('server/src/modules/auth/otp.ts')

    const mobileChecks = MOBILE_CHECKS.map(([country, typed]) => ({ input: { country, typed }, output: checkMobile(country, typed) }))
    const mobileValid = MOBILE_E164.map((e164) => ({ input: { e164 }, output: isValidMobileE164(e164) }))
    enforce('mobile.json', mobileChecks, mobileValid)

    const steps = PROFILING.map(([name, branch, a]) => ({
      name, input: { branch, answers: a }, steps: profilingSteps(branch, a), missing: profilingMissing(branch, a),
    }))
    enforce('profiling.json', steps)

    const sniff = SNIFF.map(([name, bytes]) => ({ name, input: { hex: hex(bytes) }, output: sniffImageType(Uint8Array.from(bytes)) }))
    enforce('media-sniff.json', sniff)

    const categories = Object.entries(CATEGORY_DEFS).map(([category, def]) => ({
      category,
      modes: [...def.modes],
      requiredFields: def.fields.filter((f) => f.required).map((f) => f.key),
      filterableFields: def.fields.filter((f) => f.filterable).map((f) => f.key),
      fields: def.fields.map((f) => JSON.parse(JSON.stringify(f)) as unknown),
    }))
    const modeAllowed = MARKETPLACE_CATEGORIES.flatMap((category) =>
      MARKETPLACE_MODES.map((mode) => ({ input: { category, mode }, output: CATEGORY_DEFS[category].modes.includes(mode) })),
    )
    // The four categories give 8 mode pairs; the per-category facts bring the file past the floor of 15.
    enforce('category-modes.json', [...modeAllowed, ...categories.map((c) => c.modes), ...categories.map((c) => c.requiredFields), ...categories.map((c) => c.filterableFields)])

    const digits = OTP_PURPOSES.map((purpose) => ({ input: { purpose }, output: otp.digitsForPurpose(purpose) }))
    enforce('otp-digits.json', digits)

    const expo = EXPO.map((token) => ({ input: { token }, output: isExpoPushToken(token) }))
    enforce('expo-token.json', expo)

    const requestIds = REQUEST_IDS.map((value) => ({ input: { value }, isRequestId: isRequestId(value), isClientRequestId: isClientRequestId(value) }))
    enforce('request-id.json', requestIds)

    const audit = await loadModule<{ sanitizeDetail: (detail: unknown) => Record<string, unknown> | null }>('server/src/ops/audit.ts')
    const safeKeys = auditSafeKeys()
    const auditCases: { name: string; input: { detail: unknown }; output: Record<string, unknown> | null }[] = [
      ['null', null], ['text', 'reason'], ['number', 42], ['true', true], ['array', [1, 2]], ['empty object', {}],
      ['safe and unsafe', { reason: 'r', code: '123456', token: 't', email: 'a@b.c' }],
      ['only unsafe', { code: '123456', password: 'p' }],
      ['a null value is kept', { reason: null }],
      ['a nested change is kept whole', { adminChange: { before: { role: 'staff' }, after: { role: 'administrator' } } }],
      ['an array value is kept', { cityIds: ['berlin', 'munich'] }],
      ['every safe key together', Object.fromEntries(safeKeys.map((k) => [k, 1]))],
      ...safeKeys.map((k): [string, unknown] => [`safe: ${k}`, { [k]: 'v' }]),
      ...AUDIT_UNSAFE.map((k): [string, unknown] => [`unsafe: ${JSON.stringify(k)}`, { [k]: 'v' }]),
    ].map(([name, detail]) => ({ name: name as string, input: { detail }, output: audit.sanitizeDetail(detail) }))
    enforce('audit-detail.json', auditCases)

    const search = await loadModule<{ searchTerms: (q?: string) => string[]; escapeLike: (t: string) => string }>('server/src/db/text-search.ts')
    const searchCases = SEARCH_INPUTS.map((q) => ({
      input: { q: q ?? null },
      terms: search.searchTerms(q),
      escaped: (q ?? '').length > 0 ? search.escapeLike(q as string) : '',
    }))
    enforce('search-terms.json', searchCases)

    const canon = await loadModule<{
      canonicalise: (url: string, req: { host: string | undefined; protocol: string | undefined }, origin: string) => string | null
      normaliseHost: (host: string | undefined, protocol: string) => string | undefined
      MEANINGFUL_PARAMS: readonly string[]
    }>('server/src/plugins/03-canonical-origin.ts')
    const canonicalCases = CANONICAL_CASES.map(([url, host, protocol, origin]) => ({
      input: { url, host: host ?? null, protocol: protocol ?? null, origin },
      output: canon.canonicalise(url, { host, protocol }, origin),
    }))
    const hostCases = CANONICAL_CASES.filter(([, host]) => host !== undefined).map(([, host, protocol]) => ({
      input: { host: host as string, protocol: (protocol ?? 'http') as string },
      output: canon.normaliseHost(host, protocol ?? 'http') ?? null,
    }))
    enforce('canonical-origin.json', canonicalCases, hostCases)

    const legacy = await loadModule<{ normalisePath: (url: string) => string }>('server/src/plugins/04-legacy-redirects.ts')
    const legacyCases = LEGACY_PATHS.map((url) => ({ input: { url }, output: legacy.normalisePath(url) }))
    enforce('legacy-path.json', legacyCases)

    const dir = 'contracts-generated/vectors/'
    return [
      jsonFile(dir + 'mobile.json', {
        source: 'packages/contracts/src/mobile.ts',
        libphonenumberJs: libphonenumberVersion(),
        note: 'Metadata differs between libphonenumber releases; the .NET port records which release it matches (spike S13).',
        checkMobile: mobileChecks,
        isValidMobileE164: mobileValid,
      }),
      jsonFile(dir + 'profiling.json', { source: 'packages/contracts/src/profiling.ts', cases: steps }),
      jsonFile(dir + 'media-sniff.json', { source: 'packages/contracts/src/media.ts', sniffImageType: sniff }),
      jsonFile(dir + 'category-modes.json', { source: 'packages/contracts/src/marketplace.ts', categories, modeAllowed }),
      jsonFile(dir + 'otp-digits.json', { source: 'server/src/modules/auth/otp.ts', digitsForPurpose: digits }),
      jsonFile(dir + 'expo-token.json', { source: 'packages/contracts/src/push.ts', isExpoPushToken: expo }),
      jsonFile(dir + 'search-terms.json', { source: 'server/src/db/text-search.ts', maxTerms: 'SearchConstants.MaxTerms', cases: searchCases }),
      jsonFile(dir + 'audit-detail.json', { source: 'server/src/ops/audit.ts', safeKeys, cases: auditCases }),
      jsonFile(dir + 'canonical-origin.json', {
        source: 'server/src/plugins/03-canonical-origin.ts',
        meaningfulParams: [...canon.MEANINGFUL_PARAMS],
        canonicalise: canonicalCases,
        normaliseHost: hostCases,
      }),
      jsonFile(dir + 'legacy-path.json', { source: 'server/src/plugins/04-legacy-redirects.ts', normalisePath: legacyCases }),
      jsonFile(dir + 'request-id.json', { source: 'packages/contracts/src/request-id.ts', cases: requestIds }),
    ]
  },
}
