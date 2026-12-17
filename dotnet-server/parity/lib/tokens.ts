/**
 * Access tokens minted directly, so a suite does not need the sign-in routes (which arrive in User Story 2) to be authenticated.
 *
 * The format is the one `server/src/modules/auth/tokens.ts` mints and `contracts/auth-interop.md` fixes: an EdDSA (Ed25519) JWT whose
 * claims are EXACTLY `sub, sid, aud, typ=access, jti, iat, exp` and nothing else. `node:crypto` only: no JWT library, because the
 * point is to show what the servers accept, not what a library is willing to produce.
 *
 * The key pair is the TEST pair Node's own suite uses (`server/tests/setup.ts`), unless `JWT_PRIVATE_KEY` is set. It is public in the
 * repository, so a server that accepts it is not a server to expose: the harness refuses non-local targets (`servers.ts`).
 */
import { createPrivateKey, randomBytes, sign } from 'node:crypto'

export const ACCESS_TOKEN_TTL_SECONDS = 86_400
export const ACCESS_CLAIMS = ['sub', 'sid', 'aud', 'typ', 'jti', 'iat', 'exp'] as const
export type Audience = 'member' | 'admin' | 'merchant' | 'partner'

/** The deterministic TEST key pair of `server/tests/setup.ts` (generated for tests only; no deployed environment reads it). */
export const TEST_PRIVATE_KEY = [
  '-----BEGIN PRIVATE KEY-----',
  'MC4CAQAwBQYDK2VwBCIEINTuctv5E1hK1bbY8fdp+K06/nwoy/HU++CXqI9EdVhC',
  '-----END PRIVATE KEY-----',
].join('\n')
export const TEST_PUBLIC_KEY = [
  '-----BEGIN PUBLIC KEY-----',
  'MCowBQYDK2VwAyEAGb9ECWmEzf6FQbrBZ9w7lshQhqowtrbLDFw4rXAxZuE=',
  '-----END PUBLIC KEY-----',
].join('\n')

const CROCKFORD = '0123456789ABCDEFGHJKMNPQRSTVWXYZ'

/** A ULID (time-sortable, 26 characters), like Node's `ulid(now)`. */
export function ulid(now: number = Date.now()): string {
  let time = ''
  let t = now
  for (let i = 0; i < 10; i++) { time = CROCKFORD[t % 32] + time; t = Math.floor(t / 32) }
  const bytes = randomBytes(16)
  let random = ''
  for (let i = 0; i < 16; i++) random += CROCKFORD[(bytes[i] as number) & 31]
  return time + random
}

export type Claims = { sub: string; sid: string; aud: Audience; typ: 'access'; jti: string; iat: number; exp: number }

export function buildClaims(input: { accountId: string; sessionId: string; audience: Audience; now?: number; ttlSeconds?: number }): Claims {
  const iat = Math.floor((input.now ?? Date.now()) / 1000)
  return { sub: input.accountId, sid: input.sessionId, aud: input.audience, typ: 'access', jti: ulid(input.now ?? Date.now()), iat, exp: iat + (input.ttlSeconds ?? ACCESS_TOKEN_TTL_SECONDS) }
}

const b64url = (input: Buffer | string): string => Buffer.from(input).toString('base64url')

/** Signs `claims` (any object: a test passes a defective set on purpose) as `header.payload.signature`. */
export function signJwt(claims: Record<string, unknown>, options: { privateKeyPem?: string; header?: Record<string, unknown> } = {}): string {
  const key = createPrivateKey(options.privateKeyPem ?? process.env.JWT_PRIVATE_KEY ?? TEST_PRIVATE_KEY)
  if (key.asymmetricKeyType !== 'ed25519') throw new Error('the signing key must be Ed25519')
  const signingInput = `${b64url(JSON.stringify(options.header ?? { alg: 'EdDSA', typ: 'JWT' }))}.${b64url(JSON.stringify(claims))}`
  return `${signingInput}.${b64url(sign(null, Buffer.from(signingInput), key))}`
}

export function mintAccessToken(input: { accountId: string; sessionId: string; audience: Audience; now?: number; ttlSeconds?: number }, options: { privateKeyPem?: string } = {}): string {
  return signJwt(buildClaims(input), options)
}

/** The claims of a token without verifying it, to assert what a server put in one. */
export function decodeJwt(token: string): { header: Record<string, unknown>; claims: Record<string, unknown> } {
  const [header, payload] = token.split('.')
  if (header === undefined || payload === undefined) throw new Error('not a JWT')
  return { header: JSON.parse(Buffer.from(header, 'base64url').toString('utf8')) as Record<string, unknown>, claims: JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as Record<string, unknown> }
}
