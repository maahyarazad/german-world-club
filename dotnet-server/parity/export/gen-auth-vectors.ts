import { createHash, createHmac, createPrivateKey, createPublicKey, sign } from 'node:crypto'
import { jsonFile } from './emit.ts'
import type { Generator } from './types.ts'
import { createSmsCountryPolicy, normalizeDestination, maskDestination } from '../../../server/src/integrations/sms-country-policy.ts'
import { TEST_PRIVATE_KEY, TEST_PUBLIC_KEY } from '../lib/tokens.ts'

// Deterministic auth vectors (T079). Ed25519 signs deterministically and every input below is fixed, so a re-run is byte-identical and
// `export:check` can compare it. argon2.json is NOT here: an Argon2 hash carries a random salt, so it is RECORDED once by a script and
// listed in RECORDED in run-all.ts (the same status as csrf.json).

const T0 = 1_800_000_000 // the `iat` of every token below; the .NET test sets its clock relative to it
const TTL = 86_400
const b64 = (x: Buffer | string) => Buffer.from(x).toString('base64url')

// A second, different Ed25519 key built from a fixed seed (a PKCS#8 wrapper around 32 bytes), for "signed by someone else".
const OTHER_SEED = Buffer.alloc(32, 7)
const OTHER_KEY = createPrivateKey({ key: Buffer.concat([Buffer.from('302e020100300506032b657004220420', 'hex'), OTHER_SEED]), format: 'der', type: 'pkcs8' })
const KEY = createPrivateKey(TEST_PRIVATE_KEY)

const claims = (over: Record<string, unknown> = {}) => ({
  sub: '0194a1c2-0000-7000-8000-000000000001', sid: '0194a1c2-0000-7000-8000-000000000002', aud: 'member', typ: 'access',
  jti: '01KX0000000000000000000000', iat: T0, exp: T0 + TTL, ...over,
})
const header = { alg: 'EdDSA', typ: 'JWT' }

function jws(h: object, c: object, key = KEY): { input: string; sig: Buffer; token: string } {
  const input = `${b64(JSON.stringify(h))}.${b64(JSON.stringify(c))}`
  const sig = sign(null, Buffer.from(input), key)
  return { input, sig, token: `${input}.${b64(sig)}` }
}

type Vector = { name: string; token: string; now: number; expectedAudience: string | null; expect: 'ok' | 'unauthenticated' | 'wrong-audience'; why: string }
const vectors: Vector[] = []
const add = (name: string, token: string, expect: Vector['expect'], why: string, now = T0 + 10, expectedAudience: string | null = 'member') =>
  vectors.push({ name, token, now, expectedAudience, expect, why })

const good = jws(header, claims())
add('valid-member', good.token, 'ok', 'a token the Node server would mint')
add('valid-admin-as-admin', jws(header, claims({ aud: 'admin' })).token, 'ok', 'staff audience, presented where staff is expected', T0 + 10, 'admin')
add('wrong-audience', jws(header, claims({ aud: 'admin' })).token, 'wrong-audience', 'a staff token on a member route is a distinct result (403), not unauthenticated')
add('accepted-29s-after-expiry', good.token, 'ok', 'inside the 30 s clock tolerance', T0 + TTL + 29)
add('expired-31s', good.token, 'unauthenticated', 'outside the 30 s clock tolerance', T0 + TTL + 31)

add('alg-none', `${b64(JSON.stringify({ alg: 'none', typ: 'JWT' }))}.${b64(JSON.stringify(claims()))}.`, 'unauthenticated', 'alg none with an empty signature')
add('alg-none-with-signature', `${b64(JSON.stringify({ alg: 'none', typ: 'JWT' }))}.${b64(JSON.stringify(claims()))}.${b64(good.sig)}`, 'unauthenticated', 'alg none that still carries a signature')
{
  const input = `${b64(JSON.stringify({ alg: 'HS256', typ: 'JWT' }))}.${b64(JSON.stringify(claims()))}`
  add('alg-hs256-public-key-as-secret', `${input}.${b64(createHmac('sha256', TEST_PUBLIC_KEY).update(input).digest())}`, 'unauthenticated', 'the classic key-confusion attack')
}
add('alg-rs256-label', jws({ alg: 'RS256', typ: 'JWT' }, claims()).token, 'unauthenticated', 'a different algorithm named in the header')
add('typ-refresh', jws(header, claims({ typ: 'refresh' })).token, 'unauthenticated', 'claim typ is not access')
{
  const { exp: _e, ...noExp } = claims()
  add('missing-exp', jws(header, noExp).token, 'unauthenticated', 'a token that never expires')
}
{
  const [h, , s] = good.token.split('.')
  add('tampered-payload', `${h}.${b64(JSON.stringify(claims({ sub: '0194a1c2-0000-7000-8000-0000000000ff' })))}.${s}`, 'unauthenticated', 'a payload altered after signing')
  add('truncated-signature', `${good.token.slice(0, -8)}`, 'unauthenticated', 'the signature loses its last bytes')
  add('padded-signature', `${good.token}==`, 'unauthenticated', 'base64url with padding is not canonical')
  // The last base64url character of a 64-byte signature carries 4 unused bits; flipping one of them leaves the decoded bytes the same.
  const last = s!.slice(-1)
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_'
  const flipped = alphabet[(alphabet.indexOf(last) ^ 1)]!
  add('non-canonical-base64url', `${h}.${b64(JSON.stringify(claims()))}.${s!.slice(0, -1)}${flipped}`, 'unauthenticated', 'trailing bits set in the last character: the same bytes spelled differently')
}
add('signed-by-another-key', jws(header, claims(), OTHER_KEY).token, 'unauthenticated', 'a valid signature from a key the server does not trust')
add('crit-header', jws({ ...header, crit: ['exp'] }, claims()).token, 'unauthenticated', 'a header that demands extensions this server does not understand')
add('oversized', jws(header, claims({ pad: 'x'.repeat(5000) })).token, 'unauthenticated', 'over 4 KiB, with a perfectly good signature')
add('two-parts', good.token.split('.').slice(0, 2).join('.'), 'unauthenticated', 'not three parts')
add('empty', '', 'unauthenticated', 'nothing')

export const authVectors: Generator = {
  name: 'auth-vectors',
  async generate() {
    const otp = [
      ['0194a1c2-0000-7000-8000-000000000010', '1234'], ['0194a1c2-0000-7000-8000-000000000010', '0000'], ['0194a1c2-0000-7000-8000-000000000011', '123456'],
      ['0194a1c2-0000-7000-8000-000000000012', '9999'], ['0194a1c2-0000-7000-8000-000000000013', '4821'], ['0194a1c2-0000-7000-8000-000000000014', '000000'],
    ].map(([challengeId, code]) => ({ challengeId, code, sha256Hex: createHash('sha256').update(`${challengeId}:${code}`).digest('hex') }))
    const refresh = ['abc', 'Zm9v-_bar0123456789', '0'.repeat(43), 'ünïcödé-token'].map((plaintext) => ({ plaintext, sha256Hex: createHash('sha256').update(plaintext, 'utf8').digest('hex') }))
    const destinations = ['+49 151 1234 5678', '4915112345678', '0049 151 1234 5678', '+971585831595', '+1 212 555 0100', '+1 416 555 0100', '+1 876 555 0100', '+1 21', '+850 123 4567', '+7 701 123 4567',
      '+351 912 345 678', '+31 6 12345678', '011 49 151 1234 5678', '+44 7700 900123', '+33 6 12 34 56 78', '+998 90 123 45 67', '12', '', 'abc', '+49(151)1234-5678', '+999 1234567', '+86 138 0013 8000',
      '+98 912 345 6789', '+963 944 123 456', '+53 5 123 4567', '+91 98765 43210', '+1 202 555 0100', '+1 340 555 0100']
    const configs = [{ name: 'default' }, { name: 'blocked-override', blocked: '49, 7, x1' }, { name: 'allowed-de-fr', allowed: 'de,fr,us' }, { name: 'allowed-narrow-n', allowed: 'N' }]
    const policy = configs.map((c) => {
      const warnings: string[] = []
      const p = createSmsCountryPolicy({ blockedOverride: c.blocked, allowedFilter: c.allowed, warn: (m) => warnings.push(m) })
      return { name: c.name, blocked: c.blocked ?? null, allowed: c.allowed ?? null, warnings, activeCountries: p.activeCountries().length, blockedCodes: [...p.blockedCodes()].sort(),
        decisions: destinations.map((d) => ({ input: d, ...p.resolveDestination(d) })) }
    })
    const normalisation = destinations.map((d) => ({ input: d, digits: normalizeDestination(d).digits, masked: maskDestination(d) }))
    return [
      jsonFile('contracts-generated/vectors/sms-policy.json', { note: 'Recorded from integrations/sms-country-policy.ts. activeCountries is the size of the active allowlist.', policy, normalisation }),
      jsonFile('contracts-generated/vectors/jwt.json', {
        note: 'Recorded by running the Node signing path with fixed claims. `now` is the instant the token is judged at; every token has iat = 1800000000.',
        publicKeyPem: TEST_PUBLIC_KEY, otherPublicKeyPem: createPublicKey(OTHER_KEY).export({ type: 'spki', format: 'pem' }), iat: T0, vectors,
      }),
      jsonFile('contracts-generated/vectors/otp.json', { note: 'sha256("<challengeId>:<code>") for OTP challenges and sha256(utf8 plaintext) for refresh tokens.', otp, refresh }),
    ]
  },
}
