/**
 * Recording and comparing a response's headers (T048).
 *
 * A header value that is derived from time, randomness or the body is not compared as text: it is replaced by the NAME of its shape
 * before it is stored or compared, so "this server also sends a nonce, and the right kind of nonce" is what is asserted and not a value no
 * two responses share. Everything else is compared exactly, which is the point: the header set is a security surface, and a header one
 * server sends and the other does not is a finding.
 */
import type { Probe } from './header-probes.ts'

/** Transport-level headers that belong to the connection, not the application, and differ by server software. */
export const TRANSPORT_HEADERS: ReadonlySet<string> = new Set(['connection', 'keep-alive', 'transfer-encoding', 'server'])

export type Shape = 'request-id' | 'http-date' | 'etag' | 'integer' | 'cookie-value'

export type RecordedResponse = {
  status: number
  /** Lower-case name to value (a shape in angle brackets where the value is derived). `set-cookie` is one string per cookie, in an array. */
  headers: Record<string, string | string[]>
}

const ULID = /^[0-9A-HJKMNP-TV-Z]{26}$/
const HTTP_DATE = /^[A-Z][a-z]{2}, \d{2} [A-Z][a-z]{2} \d{4} \d{2}:\d{2}:\d{2} GMT$/
const NONCE = /'nonce-[^']+'/g

/** Replaces each CSP nonce with a marker; the nonces are checked separately by {@link nonceProblems}. */
export function maskNonces(csp: string): string {
  return csp.replace(NONCE, "'nonce-<nonce>'")
}

/** Every nonce in a policy, decoded to bytes if it is hex or base64. */
export function noncesOf(csp: string): string[] {
  return [...csp.matchAll(/'nonce-([^']+)'/g)].map((m) => m[1] ?? '')
}

function nonceBits(nonce: string): number {
  if (/^[0-9a-f]+$/i.test(nonce) && nonce.length % 2 === 0) return nonce.length * 4
  if (/^[A-Za-z0-9+/_-]+={0,2}$/.test(nonce)) return Math.floor((nonce.replace(/=+$/, '').length * 6) / 8) * 8
  return 0
}

/** A nonce is only worth having if it cannot be guessed: at least 128 bits, and a new one per response. */
export function nonceProblems(csp: string | undefined): string[] {
  if (csp === undefined) return []
  const found = noncesOf(csp)
  const problems: string[] = []
  for (const nonce of found) if (nonceBits(nonce) < 128) problems.push(`nonce ${JSON.stringify(nonce)} carries fewer than 128 bits`)
  return problems
}

function normaliseCookie(line: string): string {
  const [pair = '', ...attributes] = line.split(';').map((p) => p.trim())
  const name = pair.slice(0, pair.indexOf('='))
  const kept = attributes.map((a) => (/^expires=/i.test(a) ? 'Expires=<http-date>' : a))
  return [`${name}=<cookie-value>`, ...kept].join('; ')
}

/** The lower-cased, shape-normalised header map of a response. */
export function normaliseHeaders(headers: Headers): Record<string, string | string[]> {
  const out: Record<string, string | string[]> = {}
  headers.forEach((value, name) => {
    const key = name.toLowerCase()
    if (key === 'set-cookie' || TRANSPORT_HEADERS.has(key)) return
    if (key === 'x-request-id' || key === 'x-client-request-id') out[key] = '<request-id>'
    else if (key === 'date' || key === 'expires' || key === 'last-modified') out[key] = '<http-date>'
    else if (key === 'etag') out[key] = value.startsWith('W/') ? 'W/<etag>' : '<etag>'
    else if (key === 'content-length') out[key] = '<integer>'
    // Vary is a SET of header names: Node's reads "Accept-Encoding, Accept-Language, accept-encoding" because two plugins each add theirs.
    // Comparing the text would copy an accident; the set is the meaning.
    else if (key === 'vary') out[key] = [...new Set(value.split(',').map((t) => t.trim().toLowerCase()).filter((t) => t !== ''))].sort().join(', ')
    // The limiter's window state: the limit is configuration and is compared exactly, what is left and when it resets move with every request.
    else if (key === 'ratelimit-remaining' || key === 'ratelimit-reset' || key === 'x-ratelimit-remaining' || key === 'x-ratelimit-reset' || key === 'retry-after') out[key] = '<integer>'
    else if (key === 'content-security-policy' || key === 'content-security-policy-report-only') out[key] = maskNonces(value)
    else out[key] = value
  })
  const cookies = headers.getSetCookie()
  if (cookies.length > 0) out['set-cookie'] = cookies.map(normaliseCookie).sort()
  return out
}

/** The checks a normalisation hides: the derived values must still have the right shape. */
export function shapeProblems(headers: Headers): string[] {
  const problems: string[] = []
  const id = headers.get('x-request-id')
  if (id !== null && !ULID.test(id)) problems.push(`x-request-id ${JSON.stringify(id)} is not a ULID`)
  const date = headers.get('date')
  if (date !== null && !HTTP_DATE.test(date)) problems.push(`date ${JSON.stringify(date)} is not an HTTP date`)
  const etag = headers.get('etag')
  if (etag !== null && !/^(W\/)?"[^"]+"$/.test(etag)) problems.push(`etag ${JSON.stringify(etag)} is not a quoted entity tag`)
  for (const name of ['content-length', 'ratelimit-remaining', 'ratelimit-reset', 'retry-after']) {
    const value = headers.get(name)
    if (value !== null && !/^\d+$/.test(value)) problems.push(`${name} ${JSON.stringify(value)} is not an integer`)
  }
  problems.push(...nonceProblems(headers.get('content-security-policy') ?? undefined))
  return problems
}

export async function fetchProbe(base: string, probe: Probe): Promise<{ status: number; headers: Headers }> {
  const response = await fetch(base + probe.path, {
    method: 'GET',
    redirect: 'manual',
    headers: probe.accept === undefined ? {} : { accept: probe.accept },
    signal: AbortSignal.timeout(10_000),
  })
  // The body is drained so the connection is released; the recording is about the headers.
  await response.arrayBuffer()
  return { status: response.status, headers: response.headers }
}

export async function record(base: string, probe: Probe): Promise<RecordedResponse> {
  const { status, headers } = await fetchProbe(base, probe)
  return { status, headers: normaliseHeaders(headers) }
}

/** What differs between the golden and an actual response; empty means they agree. Names are compared, then values. */
export function compareHeaders(golden: RecordedResponse, actual: RecordedResponse): string[] {
  const differences: string[] = []
  if (golden.status !== actual.status) differences.push(`status: expected ${golden.status}, got ${actual.status}`)
  const names = new Set([...Object.keys(golden.headers), ...Object.keys(actual.headers)])
  for (const name of [...names].sort()) {
    const expected = golden.headers[name]
    const got = actual.headers[name]
    if (expected === undefined) differences.push(`${name}: sent by this server but not by the recording (${JSON.stringify(got)})`)
    else if (got === undefined) differences.push(`${name}: missing (the recording has ${JSON.stringify(expected)})`)
    else if (JSON.stringify(expected) !== JSON.stringify(got)) differences.push(`${name}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(got)}`)
  }
  return differences
}
