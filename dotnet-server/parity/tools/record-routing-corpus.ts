/**
 * Records the Node server's answer to every case in `corpus/*.txt` into `golden/routing/corpus.json` (T041, T043). The recording is the
 * oracle `tests/routing-corpus.test.ts` replays against the server under test.
 *
 *   NODE_URL=http://localhost:3101 DATABASE_URL=<scratch> node tools/record-routing-corpus.ts
 *
 * Starts nothing. The Node server must be one the engineer started with `NODE_ENV=test` against the SCRATCH database in `DATABASE_URL`,
 * AFTER the legacy rows below exist (it reads that table once and keeps it): the tool inserts them, and if it had to it stops and says to
 * restart the server, because a recording made with a table the server has not seen would record "no redirect" as Node's behaviour.
 * `NODE_URL` must be the server's canonical origin (see record-golden-headers.ts). Never against production.
 */
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { LEGACY_ROWS, needsLegacy, observe, parseCases, send, targetFor } from '../lib/corpus.ts'
import { closeScratchPool } from '../lib/db.ts'
import { ensureLegacyRows } from '../lib/legacy-rows.ts'
import { NODE_URL } from '../lib/servers.ts'

const here = dirname(fileURLToPath(import.meta.url))

if (NODE_URL === undefined) { console.error('NODE_URL is not set (the Node server, started with NODE_ENV=test on a scratch database).'); process.exit(2) }

const inserted = await ensureLegacyRows()
await closeScratchPool()
if (inserted > 0) {
  console.error(`Inserted ${inserted} legacy_redirects row(s). The Node server reads that table once: restart it, then run this again.`)
  process.exit(3)
}

const target = targetFor(NODE_URL)
const cases = [...parseCases('bad-paths.txt', join(here, '..', 'corpus', 'bad-paths.txt')), ...parseCases('hook-order.txt', join(here, '..', 'corpus', 'hook-order.txt'))]
const recorded = []
for (const c of cases) {
  if (c.text.includes('<alt>') && target.altHost === null) { console.error(`skipped ${c.id}: ${target.canonicalHost} has no other loopback spelling`); continue }
  let observed
  try { observed = observe(target, await send(target, c)) } catch (error) { observed = { error: String(error) } }
  recorded.push({ id: c.id, request: c.text.length > 120 ? `${c.text.slice(0, 117)}...` : c.text, legacyRows: needsLegacy(c), expected: observed })
  console.log(`${c.id.padEnd(22)} ${'status' in observed ? String(observed.status) : 'ERROR'.padEnd(3)} ${c.text.slice(0, 90)}`)
}

mkdirSync(join(here, '..', 'golden', 'routing'), { recursive: true })
writeFileSync(
  join(here, '..', 'golden', 'routing', 'corpus.json'),
  JSON.stringify({ note: 'Recorded from the Node server by tools/record-routing-corpus.ts.', legacyRows: LEGACY_ROWS, cases: recorded }, null, 2) + '\n',
)
if (recorded.some((r) => 'error' in r.expected)) { console.error('At least one case failed to send; it is recorded as an error and must be looked at.'); process.exit(1) }
