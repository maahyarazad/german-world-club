/**
 * T048: the response headers of the server under test (`BASE_URL`) equal the ones recorded from Node, probe by probe (presence and value;
 * time- and random-derived values by shape). `BASE_URL` must be the server's canonical host: a request to any other is answered with a
 * redirect, which is the canonical-origin rule working and not what this compares.
 *
 * Run against Node it passes by construction, which is the proof the comparison is not vacuous; the tampered-copy cases below prove it also
 * FAILS when a header changes, so a server that sent nothing could not pass.
 */
import { readFileSync, readdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { PROBES } from '../lib/header-probes.ts'
import { compareHeaders, fetchProbe, nonceProblems, normaliseHeaders, shapeProblems, type RecordedResponse } from '../lib/headers.ts'
import { describeNeeding } from '../lib/skip.ts'
import { BASE_URL } from '../lib/servers.ts'

const dir = join(dirname(fileURLToPath(import.meta.url)), '..', 'golden', 'headers')

type Golden = { probe: { name: string; path: string; accept: string | null }; response: RecordedResponse }
const goldens: Golden[] = readdirSync(dir).filter((f) => f.endsWith('.json')).sort().map((f) => JSON.parse(readFileSync(join(dir, f), 'utf8')) as Golden)

describe('the recordings', () => {
  it('exist for every probe, and each is a complete header set', () => {
    expect(goldens.map((g) => g.probe.name).sort()).toEqual(PROBES.map((p) => p.name).sort())
    for (const g of goldens) expect(Object.keys(g.response.headers).length, g.probe.name).toBeGreaterThan(8)
  })

  it('carry the security headers on every response, the error pages included', () => {
    for (const g of goldens) {
      const h = g.response.headers
      expect(h['content-security-policy'], g.probe.name).toBeTypeOf('string')
      expect(h['strict-transport-security'], g.probe.name).toBe('max-age=31536000; includeSubDomains')
      expect(h['x-content-type-options'], g.probe.name).toBe('nosniff')
      expect(h['x-frame-options'], g.probe.name).toBe('SAMEORIGIN')
      expect(h['referrer-policy'], g.probe.name).toBe('strict-origin-when-cross-origin')
      expect(h['x-request-id'], g.probe.name).toBe('<request-id>')
    }
  })

  it('give a gated or unindexed answer private, no-store and noindex, and a public indexed page neither', () => {
    const byName = new Map(goldens.map((g) => [g.probe.name, g.response.headers]))
    expect(byName.get('admin-read')?.['cache-control']).toBe('private, no-store')
    expect(byName.get('admin-read')?.['x-robots-tag']).toBe('noindex, nofollow')
    expect(byName.get('not-found-html')?.['cache-control']).toBe('private, no-store')
    // The counter-assertion: a posture that is public and indexed does not get them, so the two are not just "always".
    expect(byName.get('public-page')?.['x-robots-tag']).toBeUndefined()
    expect(byName.get('public-page')?.['cache-control']).not.toBe('private, no-store')
  })
})

describe('the comparison', () => {
  const golden = goldens.find((g) => g.probe.name === 'admin-read')!.response
  const copy = (): RecordedResponse => JSON.parse(JSON.stringify(golden)) as RecordedResponse

  it('accepts an identical response', () => {
    expect(compareHeaders(golden, copy())).toEqual([])
  })

  it('notices a header that is missing, one that is extra and one whose value changed', () => {
    const missing = copy()
    delete missing.headers['strict-transport-security']
    expect(compareHeaders(golden, missing).join('\n')).toContain('strict-transport-security: missing')

    const extra = copy()
    extra.headers['x-powered-by'] = 'Kestrel'
    expect(compareHeaders(golden, extra).join('\n')).toContain('x-powered-by: sent by this server')

    const changed = copy()
    changed.headers['x-frame-options'] = 'DENY'
    expect(compareHeaders(golden, changed).join('\n')).toContain('x-frame-options: expected "SAMEORIGIN"')

    expect(compareHeaders(golden, { ...copy(), status: 500 }).join('\n')).toContain('status: expected 401, got 500')
  })

  it('treats a derived value by its shape, and refuses a value with the wrong shape', () => {
    const headers = new Headers({
      'content-security-policy': "default-src 'self'; script-src 'nonce-0123456789abcdef0123456789abcdef'",
      'x-request-id': 'not-a-ulid',
      date: 'yesterday',
    })
    const problems = shapeProblems(headers)
    expect(problems.join('\n')).toContain('x-request-id')
    expect(problems.join('\n')).toContain('date')
    expect(normaliseHeaders(headers)['content-security-policy']).toBe("default-src 'self'; script-src 'nonce-<nonce>'")
  })

  it('compares Vary as a case-insensitive set of names, not as text', () => {
    const noisy = normaliseHeaders(new Headers({ vary: 'Accept-Encoding, Accept-Language, accept-encoding' }))
    const clean = normaliseHeaders(new Headers({ vary: 'accept-language,Accept-Encoding' }))
    expect(noisy['vary']).toBe('accept-encoding, accept-language')
    expect(compareHeaders({ status: 200, headers: noisy }, { status: 200, headers: clean })).toEqual([])
    // Counter-assertion: a different set is a difference.
    const other = normaliseHeaders(new Headers({ vary: 'Accept-Encoding, Origin' }))
    expect(compareHeaders({ status: 200, headers: noisy }, { status: 200, headers: other })).not.toEqual([])
  })

  it('refuses a nonce that is too short to be unguessable', () => {
    expect(nonceProblems("script-src 'nonce-abc123'")).toHaveLength(1)
    expect(nonceProblems("script-src 'nonce-0123456789abcdef0123456789abcdef'")).toEqual([])
    // 16 random bytes in base64, which is what dotnet-server mints.
    expect(nonceProblems("style-src 'nonce-AAECAwQFBgcICQoLDA0ODw=='")).toEqual([])
  })
})

describeNeeding(['server'], 'the server under test', () => {
  for (const g of goldens) {
    it(`sends the recorded headers for ${g.probe.name} (${g.probe.path})`, async () => {
      const probe = PROBES.find((p) => p.name === g.probe.name)!
      const { status, headers } = await fetchProbe(BASE_URL!, probe)

      expect(shapeProblems(headers), 'a derived value has the wrong shape').toEqual([])
      expect(compareHeaders(g.response, { status, headers: normaliseHeaders(headers) })).toEqual([])
    })
  }

  it('mints a different nonce for every response', async () => {
    const probe = PROBES.find((p) => p.name === 'public-page')!
    const first = (await fetchProbe(BASE_URL!, probe)).headers.get('content-security-policy')
    const second = (await fetchProbe(BASE_URL!, probe)).headers.get('content-security-policy')
    expect(first).not.toBeNull()
    expect(first).not.toEqual(second)
  })
})
