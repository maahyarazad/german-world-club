import fp from 'fastify-plugin'
import { withTransaction } from '../../db/query.ts'
import { workVideoDerivatives } from './queue.ts'
import { deriveVideo, deriveHls, type VideoOutput, type Rendition, type HlsRendition } from './derive-video.ts'
import { keyFor } from './storage.ts'
import { MIME_FOR_FORMAT } from './application/format.ts'
import { reserve, SCOPE } from '../../db/counters.ts'
import type { PoolClient } from 'pg'
import type { GwcApp } from '../../app.ts'

/**
 * The video derivative worker (FR-058, FR-059; feature 051, US5 and US7).
 *
 * This is the half of the asynchronous path that makes `202 processing` an
 * honest answer rather than a promise nobody keeps. The rule it exists to
 * enforce is narrow and absolute:
 *
 *   **An asset never stays `processing`.** It reaches `ready` or it reaches
 *   `failed` **with a reason**. A row stuck in `processing` is the worst of the
 *   three outcomes: a client polls forever, no page can render it, and nothing
 *   anywhere says why. The database already refuses a `failed` row with no
 *   reason (`assets_failure_reason_matches_state`); this is the code side of
 *   the same rule.
 *
 * Two exceptions to "a failure ends `failed`", both because a working video must not be
 * broken by a derivative that is only being added to it:
 *   - an asset that was ALREADY `ready` (made before the MP4 or the HLS rendition existed, and
 *     now being given it by the backfill) stays `ready` whatever happens: the failure is logged and
 *     the row is left exactly as it was. Writing `failed` over it would hide a video the web plays today.
 *   - HLS is optional for every asset, new or old: every client has a progressive file to fall back
 *     to, so a failed remux is logged, writes nothing, and the asset is still `ready`. The MP4 is not
 *     optional for a new upload, because the app has nothing to fall back to on iOS.
 *
 * Hence the `catch` around everything, and hence the transcode running under
 * the video breaker rather than bare: a dependency that is failing should stop
 * being hammered, and each refusal still lands as a recorded `failed` row. The HLS remux runs
 * OUTSIDE the breaker: it is a stream copy, optional, and its failures must not open a breaker that
 * stops every transcode.
 */

/** What a finished asset holds, as `variant/format`. HLS is the optional pair. */
const REQUIRED: ReadonlyArray<{ output: VideoOutput; variant: string; format: string }> = [
  { output: 'webm', variant: 'video', format: 'webm' },
  { output: 'mp4', variant: 'video', format: 'mp4' },
  { output: 'poster', variant: 'poster', format: 'webp' },
]
const HLS_FILES = ['video/m3u8', 'video/m4s'] as const

type Stored = { variant: string; format: string; width: number; height: number; bytes: number; buffer: Buffer }

/** Put one derived file in storage under its content-addressed key and describe the row it needs. */
async function store(app: GwcApp, checksum: Buffer, variant: string, format: string, file: { buffer: Buffer; width: number; height: number; bytes: number }): Promise<Stored> {
  await app.mediaStorage.put(keyFor(checksum, { variant, format }), file.buffer, {
    contentType: MIME_FOR_FORMAT[format] ?? 'application/octet-stream',
  })
  return { variant, format, width: file.width, height: file.height, bytes: file.bytes, buffer: file.buffer }
}

async function insertVariants(client: PoolClient, asset: { id: string; checksum: Buffer }, rows: readonly Stored[]) {
  for (const row of rows) {
    await client.query(
      `INSERT INTO asset_variants (asset_id, variant, format, width, height, bytes, storage_key)
       VALUES ($1, $2, $3, $4, $5, $6, $7)
       ON CONFLICT (asset_id, variant, format) DO UPDATE
         SET bytes = EXCLUDED.bytes, width = EXCLUDED.width, height = EXCLUDED.height`,
      [asset.id, row.variant, row.format, row.width, row.height, row.bytes, keyFor(asset.checksum, { variant: row.variant, format: row.format })],
    )
  }
}

/**
 * Process one job. Exported separately from the plugin so a suite can drive it
 * directly, without a queue in the way.
 *
 * It derives only what the asset is missing, so running it again is safe and a backfill never charges
 * the stored-bytes counter twice for a file already there.
 */
/**
 * What one run of the job did. `added` is the files this run wrote (`variant/format`), `reason` why it
 * did not finish, and `hls: 'failed'` that everything required was stored and only the optional stream
 * was not. A named type, so the backfill script and the tests read the same fields and not a guess.
 */
export type VideoJobResult =
  | { outcome: 'gone' | 'already-ready' }
  | { outcome: 'ready'; added: string[]; hls?: 'failed' }
  | { outcome: 'mp4-failed' | 'failed'; reason: string }

export async function processVideoJob(app: GwcApp, { assetId }: { assetId: string }): Promise<VideoJobResult> {
  const { rows } = await app.pg.query('SELECT * FROM assets WHERE id = $1', [assetId])
  if (rows.length === 0) return { outcome: 'gone' }
  const asset = rows[0]

  const { rows: have } = await app.pg.query(
    'SELECT variant, format, storage_key FROM asset_variants WHERE asset_id = $1', [asset.id],
  )
  const present = new Map<string, string>(have.map((r) => [`${r.variant}/${r.format}`, String(r.storage_key)]))
  const missing = REQUIRED.filter((r) => !present.has(`${r.variant}/${r.format}`))
  const needsHls = HLS_FILES.some((f) => !present.has(f))

  // A retry after the work already completed must not redo it. Storage is
  // content-addressed, so the bytes would be identical anyway — but the quota
  // reservation below would be charged a second time.
  if (asset.state === 'ready' && missing.length === 0 && !needsHls) return { outcome: 'already-ready' }

  // An asset that was working before this run keeps working whatever this run does.
  const wasReady = asset.state === 'ready'

  try {
    const original = missing.length > 0 ? await app.mediaStorage.get(asset.storage_key) : null

    const derived = missing.length > 0
      ? await app.breakers.mediaVideo.run(async () =>
          deriveVideo(original, {
            timeoutMs: app.breakers.mediaVideo.policy.timeout,
            want: missing.map((m) => m.output),
          }),
        )
      : {}

    // The MP4 the HLS rendition is remuxed from: the one just made, or the one the asset already has.
    let hls: HlsRendition | null = null
    let hlsFailed = false
    if (needsHls) {
      try {
        const mp4 = derived.mp4?.buffer
          ?? (present.has('video/mp4') ? await app.mediaStorage.get(present.get('video/mp4')) : null)
        if (!mp4) throw new Error('no mp4 to remux')
        hls = await deriveHls(mp4)
      } catch (err) {
        hlsFailed = true
        app.log.error({ err, assetId }, 'video hls failed')
      }
    }

    const required: Stored[] = []
    const add = async (variant: string, format: string, file: Rendition | undefined) => {
      if (file) required.push(await store(app, asset.checksum, variant, format, file))
    }
    await add('video', 'webm', derived.video)
    await add('video', 'mp4', derived.mp4)
    await add('poster', 'webp', derived.poster)

    const optional: Stored[] = []
    if (hls) {
      optional.push(await store(app, asset.checksum, 'video', 'm3u8', { ...hls.media, buffer: hls.playlist.buffer, bytes: hls.playlist.bytes }))
      optional.push(await store(app, asset.checksum, 'video', 'm4s', hls.media))
    }

    let written: Stored[] = []
    let hlsStored = false
    await withTransaction(app.pg, async (client: PoolClient) => {
      // Exact under a duplicate run. pg-boss can hand one asset to two workers (a job that outlives its
      // expiry), and both would derive it; the row lock makes the second wait, and what the first wrote
      // is then skipped, so a file is stored once and charged once whoever finishes first.
      await client.query('SELECT 1 FROM assets WHERE id = $1 FOR UPDATE', [asset.id])
      const { rows: now } = await client.query('SELECT variant, format FROM asset_variants WHERE asset_id = $1', [asset.id])
      const exists = new Set(now.map((r) => `${r.variant}/${r.format}`))
      const fresh = (rows: readonly Stored[]) => rows.filter((r) => !exists.has(`${r.variant}/${r.format}`))
      const requiredNew = fresh(required)
      const optionalNew = fresh(optional)

      await insertVariants(client, asset, requiredNew)
      let added = requiredNew.reduce((sum, o) => sum + o.bytes, 0)
      written = [...requiredNew]

      // The optional files are charged and written in a savepoint of their own: a quota refusal or a
      // failed insert for HLS must roll back HLS alone, never the files a client cannot do without.
      let reserved = false
      if (optionalNew.length > 0) {
        const extra = optionalNew.reduce((sum, o) => sum + o.bytes, 0)
        await client.query('SAVEPOINT hls')
        try {
          if (asset.uploaded_by) {
            await reserve(client, SCOPE.STORED_BYTES, asset.uploaded_by, added + extra, {
              defaultLimit: app.env.MEDIA_ACCOUNT_QUOTA_BYTES,
            })
          }
          await insertVariants(client, asset, optionalNew)
          await client.query('RELEASE SAVEPOINT hls')
          added += extra
          reserved = true
          hlsStored = true
          written = [...written, ...optionalNew]
        } catch (err) {
          await client.query('ROLLBACK TO SAVEPOINT hls')
          hlsFailed = true
          app.log.error({ err, assetId }, 'video hls not stored')
        }
      }
      if (!reserved && asset.uploaded_by && added > 0) {
        // The derivatives are stored bytes too, and the upload only reserved
        // the original's. Charged here, inside the same transaction that
        // records them, so the counter can never disagree with the rows.
        await reserve(client, SCOPE.STORED_BYTES, asset.uploaded_by, added, {
          defaultLimit: app.env.MEDIA_ACCOUNT_QUOTA_BYTES,
        })
      }

      await client.query(
        `UPDATE assets SET state = 'ready', failure_reason = NULL, bytes = bytes + $2, updated_at = now()
          WHERE id = $1`,
        [asset.id, added],
      )
    })

    app.log.info({ assetId: asset.id, hls: hlsStored }, 'video derivatives ready')
    return { outcome: 'ready', added: written.map((o) => `${o.variant}/${o.format}`), ...(hlsFailed ? { hls: 'failed' as const } : {}) }
  } catch (err) {
    /**
     * Every failure path ends here, and every one of them writes a reason.
     * `failure_reason` is truncated rather than stored whole: it is shown to a
     * client, and an ffmpeg stderr tail can carry absolute paths.
     */
    const reason = String(err?.message ?? 'unknown error').slice(0, 300)
    if (wasReady) {
      // A video that played before this run still plays: nothing is written over it.
      app.log.error({ err, assetId }, 'video derivative backfill failed')
      return { outcome: 'mp4-failed', reason }
    }
    await app.pg.query(
      `UPDATE assets SET state = 'failed', failure_reason = $2, updated_at = now() WHERE id = $1`,
      [assetId, reason],
    )
    app.log.error({ err, assetId }, 'video derivatives failed')
    return { outcome: 'failed', reason }
  }
}

export default fp(
  async function mediaWorker(app: GwcApp, opts = {}) {
    const queue = opts.queue ?? app.jobQueue
    if (!queue) return

    await workVideoDerivatives(queue, async (jobs) => {
      for (const job of [].concat(jobs)) {
        await processVideoJob(app, job.data ?? job)
      }
    })
  },
  { name: 'media-worker', dependencies: ['breakers'] },
)
