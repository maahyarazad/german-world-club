/**
 * Records the response headers of the Node server, one file per probe, under `golden/headers/` (T048). The recording is the ORACLE for
 * `SecurityHeadersMiddleware` and the CORS, compression and ETag setup: their header set is copied from here, never typed from memory.
 *
 *   NODE_URL=http://localhost:3101 node tools/record-golden-headers.ts
 *
 * Starts nothing itself. The Node server is one the engineer started with `NODE_ENV=test` against a SCRATCH database. `NODE_URL` must name
 * the host the server calls canonical (by default `localhost`, not `127.0.0.1`): any other host is answered with a redirect to it, and a
 * redirect's headers are not the page's. Refuses a target that is not on this machine or a private network (lib/servers.ts); never run it
 * against production.
 *
 * Re-running it overwrites the files. A diff after a Node change is the review of what the change did to the headers.
 */
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { PROBES } from '../lib/header-probes.ts'
import { record, shapeProblems, fetchProbe } from '../lib/headers.ts'
import { NODE_URL } from '../lib/servers.ts'

const out = join(dirname(fileURLToPath(import.meta.url)), '..', 'golden', 'headers')

if (NODE_URL === undefined) {
  console.error('NODE_URL is not set. Start the Node server (NODE_ENV=test, a scratch database), then: NODE_URL=http://localhost:<port> node tools/record-golden-headers.ts')
  process.exit(2)
}

mkdirSync(out, { recursive: true })
let failed = false

for (const probe of PROBES) {
  const response = await record(NODE_URL, probe)
  if (response.status >= 300 && response.status < 400) {
    console.error(`${probe.name}: ${probe.path} answered ${response.status} (a redirect). NODE_URL is not the server's canonical host, so this is the redirect's headers and not the page's.`)
    failed = true
    continue
  }
  // The shape checks run on the RAW response, because the stored one has already had its derived values replaced.
  const raw = await fetchProbe(NODE_URL, probe)
  const problems = shapeProblems(raw.headers)
  if (problems.length > 0) {
    console.error(`${probe.name}: ${problems.join('; ')}`)
    failed = true
    continue
  }
  const file = {
    note: 'Recorded from the Node server by tools/record-golden-headers.ts. A value in angle brackets is derived (time, randomness or the body) and is compared by shape.',
    probe: { name: probe.name, routeClass: probe.routeClass, method: 'GET', path: probe.path, accept: probe.accept ?? null, why: probe.why },
    response,
  }
  writeFileSync(join(out, `${probe.name}.json`), JSON.stringify(file, null, 2) + '\n')
  console.log(`${probe.name.padEnd(28)} ${response.status} ${Object.keys(response.headers).length} headers`)
}

if (failed) process.exit(1)
