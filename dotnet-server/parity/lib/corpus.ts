/**
 * The routing corpus: parse a case file, send each case with NO normalisation of the request target, and reduce the answer to the fields
 * that decide whether two servers route alike. The same code records Node's answers (tools/record-routing-corpus.ts) and replays them
 * against the server under test (tests/routing-corpus.test.ts), so a difference can only be a difference in the servers.
 */
import { readFileSync } from 'node:fs'
import http from 'node:http'

export type Case = { id: string; file: string; line: number; text: string; method: string; target: string; headers: Record<string, string>; body: string | undefined }

/** What a case's answer is reduced to. Anything not here (timing, ids, nonces, body prose) is not what routing parity is about. */
export type Observed = {
  status: number
  /** The Location header with the canonical origin replaced by `<canonical>`, or `null`. */
  location: string | null
  /** `problem+json`, `html`, `json`, `xml`, `text`, `none` (no body) or the raw type. */
  kind: string
  /** The problem's `type`, when the body is a problem. */
  problemType: string | null
  allow: string | null
  corsOrigin: string | null
  corsMethods: string | null
  corsCredentials: string | null
  /** `x-robots-tag` and whether the answer is `private, no-store`: the posture the answer carried. */
  robots: string | null
  noStore: boolean
  bodyEmpty: boolean
}

export function parseCases(file: string, path: string): Case[] {
  const cases: Case[] = []
  readFileSync(path, 'utf8').split('\n').forEach((raw, index) => {
    const line = raw.trim()
    if (line === '' || line.startsWith('#')) return
    const [request = '', ...extras] = line.split(' | ')
    const firstSpace = request.indexOf(' ')
    if (firstSpace < 0) throw new Error(`${file}:${index + 1}: expected "METHOD target", got ${JSON.stringify(line)}`)
    const method = request.slice(0, firstSpace)
    let target = request.slice(firstSpace + 1).trim()
    const long = /^@long:(\d+)$/.exec(target)
    if (long !== null) target = '/' + 'a'.repeat(Number(long[1]))
    const headers: Record<string, string> = {}
    let body: string | undefined
    for (const extra of extras) {
      const colon = extra.indexOf(':')
      if (colon < 0) throw new Error(`${file}:${index + 1}: expected "name: value", got ${JSON.stringify(extra)}`)
      const name = extra.slice(0, colon).trim().toLowerCase()
      const value = extra.slice(colon + 1).trim()
      if (name === 'body') body = value
      else headers[name] = value
    }
    cases.push({ id: `${file}:${index + 1}`, file, line: index + 1, text: line, method, target, headers, body })
  })
  return cases
}

export type Target = { port: number; connectHost: string; canonicalOrigin: string; canonicalHost: string; altHost: string | null }

/** The other loopback spelling of the canonical host: `localhost` and `127.0.0.1` are different hosts to a canonical-origin rule. */
export function targetFor(base: string, canonicalOrigin: string = base): Target {
  const url = new URL(base)
  const canonical = new URL(canonicalOrigin)
  const port = Number(url.port || (url.protocol === 'https:' ? 443 : 80))
  const other = canonical.hostname === 'localhost' ? `127.0.0.1:${port}` : canonical.hostname === '127.0.0.1' ? `localhost:${port}` : null
  return { port, connectHost: url.hostname === 'localhost' ? '127.0.0.1' : url.hostname, canonicalOrigin: canonical.origin, canonicalHost: canonical.host, altHost: other }
}

export type Raw = { status: number; headers: http.IncomingHttpHeaders; body: Buffer }

export function send(target: Target, c: Case, timeoutMs = 10_000): Promise<Raw> {
  const fill = (v: string): string => v.replaceAll('<canonical>', target.canonicalOrigin).replaceAll('<alt>', target.altHost ?? target.canonicalHost)
  const headers: Record<string, string> = { host: target.canonicalHost }
  for (const [name, value] of Object.entries(c.headers)) headers[name] = fill(value)
  if (c.body !== undefined) headers['content-length'] = String(Buffer.byteLength(c.body))
  return new Promise((resolve, reject) => {
    const request = http.request(
      { host: target.connectHost, port: target.port, method: c.method, path: c.target, headers, agent: false, setHost: false, timeout: timeoutMs },
      (response) => {
        const chunks: Buffer[] = []
        response.on('data', (chunk: Buffer) => chunks.push(chunk))
        response.on('end', () => resolve({ status: response.statusCode ?? 0, headers: response.headers, body: Buffer.concat(chunks) }))
        response.on('error', reject)
      },
    )
    request.on('timeout', () => request.destroy(new Error(`timed out after ${timeoutMs} ms`)))
    request.on('error', reject)
    if (c.body !== undefined) request.write(c.body)
    request.end()
  })
}

const text = (value: string | string[] | undefined): string | null => (value === undefined ? null : Array.isArray(value) ? value.join(', ') : value)

export function observe(target: Target, raw: Raw): Observed {
  const contentType = (text(raw.headers['content-type']) ?? '').toLowerCase()
  let kind = 'none'
  if (raw.body.length > 0 || contentType !== '') {
    kind = contentType.startsWith('application/problem+json') ? 'problem+json'
      : contentType.startsWith('text/html') ? 'html'
      : contentType.startsWith('application/json') ? 'json'
      : contentType.includes('xml') ? 'xml'
      : contentType.startsWith('text/') ? 'text'
      : contentType === '' ? 'none' : contentType.split(';')[0] ?? 'none'
  }
  let problemType: string | null = null
  if (kind === 'problem+json') {
    try { problemType = (JSON.parse(raw.body.toString('utf8')) as { type?: string }).type ?? null } catch { problemType = '(unparseable)' }
  }
  const location = text(raw.headers.location)
  const cache = (text(raw.headers['cache-control']) ?? '').split(',').map((t) => t.trim().toLowerCase())
  return {
    status: raw.status,
    location: location === null ? null : location.replaceAll(target.canonicalOrigin, '<canonical>'),
    kind,
    problemType,
    allow: text(raw.headers.allow),
    corsOrigin: text(raw.headers['access-control-allow-origin']),
    corsMethods: text(raw.headers['access-control-allow-methods']),
    corsCredentials: text(raw.headers['access-control-allow-credentials']),
    robots: text(raw.headers['x-robots-tag']),
    noStore: cache.includes('no-store') && cache.includes('private'),
    bodyEmpty: raw.body.length === 0,
  }
}

/** The legacy rows the hook-order cases rely on. */
export const LEGACY_ROWS = [
  { path: '/old-page', target: '/about', status: 301 },
  { path: '/retired', target: '/gone', status: 410 },
  { path: '/member/devices', target: '/about', status: 301 },
  { path: '/admin/stores', target: '/about', status: 301 },
] as const

/** Cases that need the legacy rows. */
export const needsLegacy = (c: Case): boolean => /\/(old-page|retired)\b|\/member\/events|\/admin\/admins/.test(c.target) && c.file === 'hook-order.txt'

export function differences(expected: Observed, actual: Observed): string[] {
  return (Object.keys(expected) as (keyof Observed)[])
    .filter((k) => JSON.stringify(expected[k]) !== JSON.stringify(actual[k]))
    .map((k) => `${k}: expected ${JSON.stringify(expected[k])}, got ${JSON.stringify(actual[k])}`)
}
