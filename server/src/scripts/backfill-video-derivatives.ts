import { loadEnv } from '../config/env.ts'
import { buildApp } from '../app.ts'
import { processVideoJob } from '../modules/media/worker.ts'
import { findAssetsMissingDerivatives, type BackfillScope } from '../modules/media/application/backfill.ts'

/**
 * Give videos made before feature 051 their MP4 (for the app) and their HLS rendition (for hls.js).
 *
 *   npm run -w server media:backfill-derivatives                  dry run: counts, changes nothing
 *   npm run -w server media:backfill-derivatives -- --apply       does the work, 50 videos at most
 *   ... -- --apply --limit 200 --only hls
 *
 * **A dry run unless `--apply`**, and it prints which database it is about to change: the owner
 * decides when this runs, because a transcode is minutes of CPU and a laptop's `.env` must never
 * point at the production database (it would transcode, store and charge real members' videos).
 *
 * It runs the job itself, in this process, one asset at a time, instead of queueing it. The server's
 * queue is the in-process one (nothing starts pg-boss at boot), so a job sent to pg-boss would sit
 * there with no worker; and running here keeps the CPU load off the API process. The storage driver
 * is the server's own (`FILE_STORAGE_PATH`), so run it on the host that holds the files.
 *
 * `--only mp4|hls|all` decides which missing file SELECTS an asset; the job then makes everything the
 * asset lacks. A video that is already `ready` stays `ready` whatever happens here (`processVideoJob`).
 */
const flag = (name: string) => process.argv.includes(`--${name}`)
const value = (name: string, fallback: string) => {
  const at = process.argv.indexOf(`--${name}`)
  return at === -1 ? fallback : String(process.argv[at + 1])
}

const apply = flag('apply')
const only = value('only', 'all') as BackfillScope
const limit = Number(value('limit', '50'))
if (!['mp4', 'hls', 'all'].includes(only)) {
  console.error('media:backfill-derivatives: --only must be mp4, hls or all')
  process.exit(1)
}
if (!Number.isInteger(limit) || limit < 1 || limit > 10_000) {
  console.error('media:backfill-derivatives: --limit must be a whole number between 1 and 10000')
  process.exit(1)
}

const env = loadEnv()
const target = (() => {
  try {
    const url = new URL(env.DATABASE_URL)
    return `${url.hostname}:${url.port || '5432'}${url.pathname}`
  } catch {
    return '(unreadable DATABASE_URL)'
  }
})()

const app = await buildApp({ env })
await app.ready()
try {
  const { total, ids } = await findAssetsMissingDerivatives(app.pg, { only, limit })
  console.log(`database: ${target}`)
  console.log(`${total} ready video(s) lack ${only === 'all' ? 'an MP4 or an HLS rendition' : only === 'mp4' ? 'an MP4' : 'an HLS rendition'}.`)
  if (!apply) {
    console.log(`first ${Math.min(ids.length, 10)}: ${ids.slice(0, 10).join(', ') || '(none)'}`)
    console.log('Dry run: nothing was changed. Re-run with --apply to process up to --limit of them.')
  } else {
    let made = 0
    for (const assetId of ids) {
      const result = await processVideoJob(app, { assetId })
      if (result.outcome === 'ready') made += 1
      const detail = 'added' in result ? result.added.join(',') : 'reason' in result ? result.reason : ''
      console.log(`${assetId} ${result.outcome} ${detail}${'hls' in result && result.hls ? ` hls:${result.hls}` : ''}`)
    }
    console.log(`processed ${ids.length}, ${made} gained files, ${Math.max(0, total - ids.length)} still to do.`)
  }
} finally {
  await app.close()
}
