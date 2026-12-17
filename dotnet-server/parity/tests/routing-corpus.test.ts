/**
 * T041 and T043: every request in `corpus/*.txt` gets the answer the Node server gave it (`golden/routing/corpus.json`, recorded by
 * `tools/record-routing-corpus.ts`): status, redirect target, kind of body, problem type, `Allow`, the CORS answer and the crawl posture.
 *
 * `BASE_URL` is the server under test. Its canonical origin is `CANONICAL_ORIGIN` when set and `BASE_URL` otherwise, and the cases that
 * name the non-canonical host use the other loopback spelling of it. The legacy-redirect cases need four rows in `legacy_redirects` of
 * the scratch database; the suite inserts them and, because both servers read that table once, refuses to go on until the server has been
 * restarted after the insert.
 */
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { differences, observe, parseCases, send, targetFor, type Observed } from '../lib/corpus.ts'
import { closeScratchPool } from '../lib/db.ts'
import { ensureLegacyRows } from '../lib/legacy-rows.ts'
import { describeNeeding, whyNot } from '../lib/skip.ts'
import { BASE_URL } from '../lib/servers.ts'

const here = dirname(fileURLToPath(import.meta.url))
type Recorded = { id: string; request: string; legacyRows: boolean; expected: Observed | { error: string } }
const golden = JSON.parse(readFileSync(join(here, '..', 'golden', 'routing', 'corpus.json'), 'utf8')) as { cases: Recorded[] }
const byId = new Map(golden.cases.map((c) => [c.id, c]))
const cases = [...parseCases('bad-paths.txt', join(here, '..', 'corpus', 'bad-paths.txt')), ...parseCases('hook-order.txt', join(here, '..', 'corpus', 'hook-order.txt'))]

const observed = (id: string): Observed => {
  const entry = byId.get(id)
  if (entry === undefined || 'error' in entry.expected) throw new Error(`${id} has no usable recording`)
  return entry.expected
}

describe('the recording', () => {
  it('covers every case in both files, and none failed to send', () => {
    expect(cases.length).toBeGreaterThanOrEqual(65)
    for (const c of cases) expect(byId.has(c.id), `${c.id} is not recorded: ${c.text}`).toBe(true)
    for (const r of golden.cases) expect('error' in r.expected, `${r.id}: ${JSON.stringify(r.expected)}`).toBe(false)
  })

  it.each([
    // The table in research.md D6, as the Node server answered it.
    ['GET /ABOUT | host: <alt>', { status: 301, location: '<canonical>/about' }],
    ['GET /about/', { status: 301, location: '<canonical>/about' }],
    ['GET /about?utm=1', { status: 301, location: '<canonical>/about' }],
    ['GET /NO/SUCH | host: <alt>', { status: 404, location: null }],
    ['GET //about', { status: 404, location: null }],
    ['GET /health/live | host: <alt>', { status: 200, location: null }],
    ['GET /old-page | host: <alt>', { status: 301, location: '<canonical>/about' }],
    ['GET /retired', { status: 410, location: null }],
    ['GET /member/devices', { status: 301, location: '<canonical>/about' }],
    ['GET /member/devices | authorization: Bearer garbage', { status: 301, location: '<canonical>/about' }],
    ['POST /old-page | content-type: application/json | body: {}', { status: 301, location: '<canonical>/about' }],
    ['POST /old-page | cookie: gwc_at=garbage | content-type: application/json | body: {}', { status: 403, location: null }],
    ['POST /ABOUT | host: <alt> | cookie: gwc_at=garbage | content-type: application/json | body: {}', { status: 403, location: null }],
    ['POST /old-page | cookie: gwc_at=garbage | authorization: Bearer garbage | content-type: application/json | body: {}', { status: 301, location: '<canonical>/about' }],
    ['OPTIONS /ABOUT | host: <alt> | origin: <canonical> | access-control-request-method: GET', { status: 204, location: null }],
    ['GET /%FF%FE', { status: 400, location: null }],
    ['GET /definitely/not/a/page', { status: 404, location: null }],
  ] as const)('keeps what research.md D6 says Node did: %s', (line, want) => {
    const c = cases.find((x) => x.text === line)
    expect(c, `no case "${line}"`).toBeDefined()
    expect({ status: observed(c!.id).status, location: observed(c!.id).location }).toEqual(want)
  })
})

describe('the comparison', () => {
  const base: Observed = { status: 404, location: null, kind: 'problem+json', problemType: 't', allow: null, corsOrigin: null, corsMethods: null, corsCredentials: null, robots: 'noindex, nofollow', noStore: true, bodyEmpty: false }

  it('accepts an identical answer and names every field that differs', () => {
    expect(differences(base, { ...base })).toEqual([])
    expect(differences(base, { ...base, status: 301, location: '<canonical>/x' }).join('\n')).toContain('status: expected 404, got 301')
    expect(differences(base, { ...base, kind: 'html' }).join('\n')).toContain('kind')
    expect(differences(base, { ...base, noStore: false }).join('\n')).toContain('noStore')
  })
})

describeNeeding(['server'], 'the server under test, on paths that need nothing from the database', () => {
  const target = targetFor(BASE_URL ?? 'http://127.0.0.1:1', process.env.CANONICAL_ORIGIN)
  for (const c of cases.filter((x) => !golden.cases.find((g) => g.id === x.id)?.legacyRows)) {
    it(`${c.id} ${c.text.slice(0, 100)}`, async (ctx) => {
      if (c.text.includes('<alt>') && target.altHost === null) ctx.skip()
      expect(differences(observed(c.id), observe(target, await send(target, c)))).toEqual([])
    })
  }
})

describe.skipIf(whyNot('server', 'database') !== null)('the server under test, on legacy redirects', () => {
  const target = targetFor(BASE_URL ?? 'http://127.0.0.1:1', process.env.CANONICAL_ORIGIN)
  beforeAll(async () => {
    const inserted = await ensureLegacyRows()
    if (inserted > 0) throw new Error(`Inserted ${inserted} legacy_redirects row(s). The server reads that table once and keeps it: restart it, then run this again.`)
  })
  afterAll(closeScratchPool)

  for (const c of cases.filter((x) => golden.cases.find((g) => g.id === x.id)?.legacyRows)) {
    it(`${c.id} ${c.text.slice(0, 100)}`, async (ctx) => {
      if (c.text.includes('<alt>') && target.altHost === null) ctx.skip()
      expect(differences(observed(c.id), observe(target, await send(target, c)))).toEqual([])
    })
  }
})
