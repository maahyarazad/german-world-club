import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest'
import { buildMediaApp, uploader, resetMedia, upload, shortVideo, hasFfmpeg } from '../helpers/media.ts'
import { hasDatabase } from '../helpers/db.ts'
import { processVideoJob } from '../../src/modules/media/worker.ts'
import { probeVideo, probeStreams, deriveVideo, deriveHls } from '../../src/modules/media/derive-video.ts'
import { read, configure, SCOPE } from '../../src/db/counters.ts'
import type { GwcApp } from '../../src/app.ts'

/**
 * FR-058, FR-059 — video is asynchronous, and never gets stuck.
 *
 * A WebM transcode takes minutes and is CPU-bound. It fits no request budget in
 * resilience.md §1, so the upload answers `202 processing` and the work happens
 * on a queue. That trade only holds if two things are true, and this file
 * asserts both:
 *
 *  1. **Dimensions are known immediately** (FR-055). §10.9's layout-shift
 *     requirement needs width and height at first render, and a client cannot
 *     wait for a transcode to reserve the box. So the probe is synchronous even
 *     though the derivation is not.
 *  2. **`processing` is never terminal.** The asset reaches `ready`, or it
 *     reaches `failed` *with a reason*. A row stuck in `processing` is worse
 *     than either: the client polls forever, no page can render it, and nothing
 *     says why.
 */

// The HLS remux is optional for an asset, so one test needs it to fail; everything else runs the real one.
const hlsControl = vi.hoisted(() => ({ fail: false }))
vi.mock('../../src/modules/media/derive-video.ts', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../src/modules/media/derive-video.ts')>()
  return {
    ...real,
    deriveHls: (...args: Parameters<typeof real.deriveHls>) => {
      if (hlsControl.fail) throw new Error('simulated remux failure')
      return real.deriveHls(...args)
    },
  }
})

let app: GwcApp
beforeAll(async () => { app = await buildMediaApp() })
afterAll(async () => { await app.close() })

const RUNNABLE = hasDatabase && hasFfmpeg

describe.skipIf(!RUNNABLE)('upload answers 202 with dimensions already known', () => {
  let headers: Record<string, string>

  beforeAll(async () => { headers = (await uploader(app)).headers })
  beforeEach(async () => { await resetMedia(app.pg) })

  it('returns 202 `processing` rather than holding the request open', async () => {
    const response = await upload(app, headers, {
      file: await shortVideo(), filename: 'clip.mp4', contentType: 'video/mp4', alt: 'A club event clip',
    })

    expect(response.statusCode).toBe(202)
    const body = response.json()
    expect(body.state).toBe('processing')
    expect(body.kind).toBe('video')
  })

  it('records intrinsic dimensions before the request completes (FR-055)', async () => {
    const response = await upload(app, headers, {
      file: await shortVideo({ width: 320, height: 240 }), filename: 'clip.mp4', contentType: 'video/mp4', alt: 'A clip',
    })

    const body = response.json()
    expect(body.width).toBe(320)
    expect(body.height).toBe(240)
    // Duration too, which is what lets a player reserve its scrubber.
    expect(body.durationMs).toBeGreaterThan(0)
  })

  it('carries no derivatives yet — that is what `processing` means', async () => {
    const response = await upload(app, headers, {
      file: await shortVideo(), filename: 'clip.mp4', contentType: 'video/mp4', alt: 'A clip',
    })
    expect(response.json().variants).toEqual([])
  })

  it('is pollable through GET /media/:id', async () => {
    const created = await upload(app, headers, {
      file: await shortVideo(), filename: 'clip.mp4', contentType: 'video/mp4', alt: 'A clip',
    })

    const polled = await app.inject({ method: 'GET', url: `/media/${created.json().id}`, headers })
    expect(polled.statusCode).toBe(200)
    expect(polled.json().state).toBe('processing')
    // The field a client needs to tell "still working" from "gave up".
    expect(polled.json().failureReason).toBeNull()
  })
})

describe.skipIf(!RUNNABLE)('the job produces derivatives and a poster (FR-058)', () => {
  let headers: Record<string, string>

  beforeAll(async () => { headers = (await uploader(app)).headers })
  beforeEach(async () => { await resetMedia(app.pg) })

  it('reaches `ready` with a WebM, an MP4, an HLS rendition and a WebP poster', async () => {
    const created = await upload(app, headers, {
      file: await shortVideo(), filename: 'clip.mp4', contentType: 'video/mp4', alt: 'A clip',
    })
    const id = created.json().id

    // Driven directly rather than through the queue: this asserts what the job
    // does, and waiting on a scheduler would make it a test of the scheduler.
    const outcome = await processVideoJob(app, { assetId: id })
    expect(outcome.outcome).toBe('ready')

    const polled = await app.inject({ method: 'GET', url: `/media/${id}`, headers })
    const body = polled.json()

    expect(body.state).toBe('ready')
    expect(body.failureReason).toBeNull()

    // Keyed by variant AND format: a video now has several `video` files (feature 051), so keying by variant
    // alone would pass or fail on whichever one sorts last.
    const files = body.variants.map((v) => `${v.variant}/${v.format}`).sort()
    expect(files).toEqual(['poster/webp', 'video/m3u8', 'video/m4s', 'video/mp4', 'video/webm'])
  })

  it('records real dimensions and byte counts for both', async () => {
    const created = await upload(app, headers, {
      file: await shortVideo(), filename: 'clip.mp4', contentType: 'video/mp4', alt: 'A clip',
    })
    await processVideoJob(app, { assetId: created.json().id })

    const polled = await app.inject({ method: 'GET', url: `/media/${created.json().id}`, headers })
    for (const variant of polled.json().variants) {
      expect(variant.width, variant.variant).toBeGreaterThan(0)
      expect(variant.height).toBeGreaterThan(0)
      expect(variant.bytes).toBeGreaterThan(0)
    }
  })

  it('serves both derivatives at their content-addressed URLs', async () => {
    const created = await upload(app, headers, {
      file: await shortVideo(), filename: 'clip.mp4', contentType: 'video/mp4', alt: 'A clip',
    })
    await processVideoJob(app, { assetId: created.json().id })

    const polled = await app.inject({ method: 'GET', url: `/media/${created.json().id}`, headers })
    for (const variant of polled.json().variants) {
      const fetched = await app.inject({ method: 'GET', url: variant.url })
      expect(fetched.statusCode, variant.url).toBe(200)
      expect(fetched.rawPayload.length).toBe(variant.bytes)
    }
  })

  it('never upscales the video either', async () => {
    const created = await upload(app, headers, {
      file: await shortVideo({ width: 320, height: 240 }), filename: 'clip.mp4', contentType: 'video/mp4', alt: 'A clip',
    })
    await processVideoJob(app, { assetId: created.json().id })

    const polled = await app.inject({ method: 'GET', url: `/media/${created.json().id}`, headers })
    // Every video file, the MP4 and the HLS media included (feature 051).
    const videos = polled.json().variants.filter((v) => v.variant === 'video')
    expect(videos.length).toBeGreaterThanOrEqual(4)
    for (const video of videos) expect(video.width, video.format).toBeLessThanOrEqual(320)
  })

  it('does not redo the work when a retry lands on an already-ready asset', async () => {
    const created = await upload(app, headers, {
      file: await shortVideo(), filename: 'clip.mp4', contentType: 'video/mp4', alt: 'A clip',
    })
    await processVideoJob(app, { assetId: created.json().id })

    const repeat = await processVideoJob(app, { assetId: created.json().id })
    expect(repeat.outcome).toBe('already-ready')
  })
})

describe.skipIf(!RUNNABLE)('a failure is recorded, never left hanging (FR-059)', () => {
  let headers: Record<string, string>

  beforeAll(async () => { headers = (await uploader(app)).headers })
  beforeEach(async () => { await resetMedia(app.pg) })

  /**
   * The assertion this whole file is built around. The transcode is made to
   * fail by corrupting the stored original after the asset row exists — which
   * is a real failure mode (truncated upload, storage corruption), not only a
   * contrived one.
   */
  it('moves a broken asset to `failed` WITH a reason, not stuck in `processing`', async () => {
    const created = await upload(app, headers, {
      file: await shortVideo(), filename: 'clip.mp4', contentType: 'video/mp4', alt: 'A clip',
    })
    const id = created.json().id

    const { rows } = await app.pg.query('SELECT storage_key FROM assets WHERE id = $1', [id])
    await app.mediaStorage.put(rows[0].storage_key, Buffer.from('not a video at all'))

    const outcome = await processVideoJob(app, { assetId: id })
    expect(outcome.outcome).toBe('failed')

    const polled = await app.inject({ method: 'GET', url: `/media/${id}`, headers })
    const body = polled.json()

    expect(body.state).toBe('failed')
    expect(body.state, 'a stuck `processing` row is the defect FR-059 names').not.toBe('processing')
    expect(body.failureReason).toBeTruthy()
  })

  it('records no derivatives for a failed asset', async () => {
    const created = await upload(app, headers, {
      file: await shortVideo(), filename: 'clip.mp4', contentType: 'video/mp4', alt: 'A clip',
    })
    const { rows } = await app.pg.query('SELECT storage_key FROM assets WHERE id = $1', [created.json().id])
    await app.mediaStorage.put(rows[0].storage_key, Buffer.from('not a video at all'))

    await processVideoJob(app, { assetId: created.json().id })

    const polled = await app.inject({ method: 'GET', url: `/media/${created.json().id}`, headers })
    expect(polled.json().variants).toEqual([])
  })

  /**
   * The database enforces the same rule independently, so a future code path
   * that forgets to write a reason cannot produce the row either.
   */
  it('is refused by the database if a reason is ever omitted', async () => {
    const created = await upload(app, headers, {
      file: await shortVideo(), filename: 'clip.mp4', contentType: 'video/mp4', alt: 'A clip',
    })

    await expect(
      app.pg.query(`UPDATE assets SET state = 'failed' WHERE id = $1`, [created.json().id]),
    ).rejects.toThrow(/assets_failure_reason_matches_state/)
  })

  it('tolerates a job for an asset that has since been deleted', async () => {
    const outcome = await processVideoJob(app, { assetId: '00000000-0000-0000-0000-000000000000' })
    expect(outcome.outcome).toBe('gone')
  })
})

describe.skipIf(!hasFfmpeg)('probing is bounded, because a header read is not a transcode', () => {
  it('reads dimensions and duration from a real file', async () => {
    const probed = await probeVideo(await shortVideo({ width: 320, height: 240, seconds: 2 }))
    expect(probed.width).toBe(320)
    expect(probed.height).toBe(240)
    expect(probed.durationMs).toBeGreaterThan(1000)
  })

  it('returns nulls rather than throwing on something that is not a video', async () => {
    const probed = await probeVideo(Buffer.from('definitely not a video'))
    expect(probed.width).toBeNull()
    expect(probed.height).toBeNull()
  })
})


/**
 * An app whose queue never runs a job. The default inline queue starts the job itself on the next tick of
 * every upload, so a test that then calls `processVideoJob` runs it twice at once; the suites below assert
 * exact bytes and exact files, which only means something when the job runs exactly when the test says.
 */
const silentQueue = { send: async () => null, work: async () => undefined, stop: async () => undefined }

// ---------------------------------------------------------------------------------------------
// Feature 051, US5 and US7: an MP4 for the app, an HLS rendition for hls.js
// ---------------------------------------------------------------------------------------------

/** Bytes 4–8 of an ISO base media file: the first box's type. */
const boxType = (buffer: Buffer, at = 0) => buffer.subarray(at + 4, at + 8).toString('latin1')

describe.skipIf(!RUNNABLE)('the MP4 the app plays (FR-012)', () => {
  let app: GwcApp
  let headers: Record<string, string>
  let member: { id: string }

  beforeAll(async () => { app = await buildMediaApp({ queue: silentQueue }); ({ headers, member } = await uploader(app)) })
  afterAll(async () => { await app.close() })
  beforeEach(async () => { hlsControl.fail = false; await resetMedia(app.pg) })

  const process = async (file: Buffer, filename = 'clip.mp4', contentType = 'video/mp4') => {
    const created = await upload(app, headers, { file, filename, contentType, alt: 'A clip' })
    const id = created.json().id
    const outcome = await processVideoJob(app, { assetId: id })
    const polled = await app.inject({ method: 'GET', url: `/media/${id}`, headers })
    return { id, outcome, asset: polled.json() }
  }
  const fileOf = (asset, format: string) => asset.variants.find((v) => v.variant === 'video' && v.format === format)

  it('is H.264 + AAC in yuv420p, served as video/mp4, with its index first', async () => {
    const { asset } = await process(await shortVideo({ audio: true }))
    const mp4 = fileOf(asset, 'mp4')
    expect(mp4, 'a video/mp4 variant exists').toBeTruthy()

    const served = await app.inject({ method: 'GET', url: mp4.url })
    expect(served.statusCode).toBe(200)
    expect(served.headers['content-type']).toBe('video/mp4')
    expect(boxType(served.rawPayload)).toBe('ftyp')

    expect(await probeStreams(served.rawPayload)).toEqual({ videoCodec: 'h264', audioCodec: 'aac', pixelFormat: 'yuv420p' })
    // `+faststart`: the `moov` atom comes before the media data, or iOS has to fetch the tail first.
    const bytes = served.rawPayload
    expect(bytes.indexOf('moov')).toBeGreaterThan(-1)
    expect(bytes.indexOf('moov')).toBeLessThan(bytes.indexOf('mdat'))
    // Counter: the WebM next to it is NOT H.264, so the assertion above was about the MP4 and not any file.
    const webm = await app.inject({ method: 'GET', url: fileOf(asset, 'webm').url })
    expect((await probeStreams(webm.rawPayload)).videoCodec).toBe('vp9')
  })

  it('is still made for a clip with no audio track (counter: audio is not what makes it work)', async () => {
    const { outcome, asset } = await process(await shortVideo({ audio: false }))
    expect(outcome.outcome).toBe('ready')
    const served = await app.inject({ method: 'GET', url: fileOf(asset, 'mp4').url })
    const streams = await probeStreams(served.rawPayload)
    expect(streams.videoCodec).toBe('h264')
    expect(streams.audioCodec).toBeNull()
  })

  it('has an even width and height for an odd source, never larger than it', async () => {
    const { outcome, asset } = await process(
      await shortVideo({ width: 321, height: 241, codec: 'vp9' }), 'clip.webm', 'video/webm',
    )
    expect(outcome.outcome).toBe('ready')
    const mp4 = fileOf(asset, 'mp4')
    expect(mp4.width % 2).toBe(0)
    expect(mp4.height % 2).toBe(0)
    expect(mp4.width).toBeLessThanOrEqual(321)
    expect(mp4.height).toBeLessThanOrEqual(241)
  })

  it('is charged to the stored-bytes counter together with every other file, exactly', async () => {
    const original = await shortVideo({ audio: true })
    const { id, asset } = await process(original)
    const { rows } = await app.pg.query('SELECT bytes FROM assets WHERE id = $1', [id])
    const derived = asset.variants.reduce((sum, v) => sum + v.bytes, 0)
    const counter = await read(app.pg as never, SCOPE.STORED_BYTES, member.id)
    expect(Number(rows[0].bytes)).toBe(original.length + derived)
    expect(counter.used).toBe(original.length + derived)
    // Counter: the MP4 and HLS files are inside that sum, not left out of it.
    expect(asset.variants.filter((v) => ['mp4', 'm3u8', 'm4s'].includes(v.format)).length).toBe(3)
  })
})

describe.skipIf(!RUNNABLE)('the HLS rendition hls.js plays (FR-019)', () => {
  let app: GwcApp
  let headers: Record<string, string>
  let member: { id: string }

  beforeAll(async () => { app = await buildMediaApp({ queue: silentQueue }); ({ headers, member } = await uploader(app)) })
  afterAll(async () => { await app.close() })
  beforeEach(async () => { hlsControl.fail = false; await resetMedia(app.pg) })

  const process = async (file: Buffer) => {
    const created = await upload(app, headers, { file, filename: 'clip.mp4', contentType: 'video/mp4', alt: 'A clip' })
    const id = created.json().id
    const outcome = await processVideoJob(app, { assetId: id })
    const asset = (await app.inject({ method: 'GET', url: `/media/${id}`, headers })).json()
    return { id, outcome, asset }
  }
  const fileOf = (asset, format: string) => asset.variants.find((v) => v.variant === 'video' && v.format === format)

  it('is a complete VOD playlist that names only the one media file', async () => {
    const { asset } = await process(await shortVideo({ seconds: 6, audio: true }))
    const playlist = await app.inject({ method: 'GET', url: fileOf(asset, 'm3u8').url })
    expect(playlist.statusCode).toBe(200)
    expect(playlist.headers['content-type']).toBe('application/vnd.apple.mpegurl')
    expect(playlist.headers['cache-control']).toContain('immutable')

    const text = playlist.body
    expect(text.startsWith('#EXTM3U')).toBe(true)
    expect(text).toContain('#EXT-X-ENDLIST')
    const references = text.split('\n').map((l) => l.trim()).filter((l) => l && !l.startsWith('#'))
    expect(references.length).toBeGreaterThan(0)
    for (const reference of references) expect(reference).toBe('video.m4s')
    // Counter: nothing in it leaves the delivery directory or names the original.
    expect(text).not.toMatch(/https?:|\.\.|\/|original/)
    // The relative name resolves to the media file this asset really has.
    expect(fileOf(asset, 'm4s').url.endsWith('/video.m4s')).toBe(true)
    expect(fileOf(asset, 'm3u8').url.replace('video.m3u8', 'video.m4s')).toBe(fileOf(asset, 'm4s').url)
  })

  it('addresses real fMP4 boxes by contiguous byte ranges that cover the whole file', async () => {
    const { asset } = await process(await shortVideo({ seconds: 6 }))
    const playlist = (await app.inject({ method: 'GET', url: fileOf(asset, 'm3u8').url })).body
    const media = fileOf(asset, 'm4s')

    const ranged = async (length: number, offset: number) => {
      const res = await app.inject({ method: 'GET', url: media.url, headers: { range: `bytes=${offset}-${offset + length - 1}` } })
      expect(res.statusCode, `bytes ${offset}+${length}`).toBe(206)
      expect(res.rawPayload.length).toBe(length)
      return res.rawPayload
    }

    const map = /#EXT-X-MAP:URI="video\.m4s",BYTERANGE="(\d+)@(\d+)"/.exec(playlist)
    expect(map, 'the init section is a byte range').toBeTruthy()
    const init = await ranged(Number(map[1]), Number(map[2]))
    expect(boxType(init)).toBe('ftyp')
    expect(init.includes('moov')).toBe(true)

    const segments = [...playlist.matchAll(/#EXT-X-BYTERANGE:(\d+)@(\d+)/g)].map((m) => ({ length: Number(m[1]), offset: Number(m[2]) }))
    expect(segments.length).toBeGreaterThanOrEqual(1)
    let next = Number(map[1])
    for (const segment of segments) {
      expect(segment.offset, 'contiguous with the one before').toBe(next)
      const bytes = await ranged(segment.length, segment.offset)
      // A segment index first, then the movie fragment (feature 051 plan.md R-hls).
      expect(['sidx', 'moof', 'styp']).toContain(boxType(bytes))
      expect(bytes.includes('moof')).toBe(true)
      next = segment.offset + segment.length
    }
    expect(next, 'the ranges end where the file ends').toBe(media.bytes)
  })

  it('never lets a failed remux change the asset: it is still ready, without HLS, and not charged for it', async () => {
    hlsControl.fail = true
    const original = await shortVideo({ audio: true })
    const { id, outcome, asset } = await process(original)

    expect(outcome.outcome).toBe('ready')
    expect(outcome.hls).toBe('failed')
    expect(asset.state).toBe('ready')
    expect(asset.variants.map((v) => `${v.variant}/${v.format}`).sort()).toEqual(['poster/webp', 'video/mp4', 'video/webm'])
    const counter = await read(app.pg as never, SCOPE.STORED_BYTES, member.id)
    expect(counter.used).toBe(original.length + asset.variants.reduce((sum, v) => sum + v.bytes, 0))
    void id
  })

  it('does not make a corrupt original look fine because HLS is optional (counter: a new upload still fails)', async () => {
    const created = await upload(app, headers, { file: await shortVideo(), filename: 'clip.mp4', contentType: 'video/mp4', alt: 'A clip' })
    const { rows } = await app.pg.query('SELECT storage_key FROM assets WHERE id = $1', [created.json().id])
    await app.mediaStorage.put(rows[0].storage_key, Buffer.from('not a video at all'))
    const outcome = await processVideoJob(app, { assetId: created.json().id })
    expect(outcome.outcome).toBe('failed')
    expect((await app.inject({ method: 'GET', url: `/media/${created.json().id}`, headers })).json().state).toBe('failed')
  })

  it('rolls back HLS alone when only HLS would cross the quota', async () => {
    const original = await shortVideo({ seconds: 3 })
    // What a real run would make, to size the ceiling between "required fits" and "HLS fits too".
    const sample = await deriveVideo(original, { timeoutMs: 60_000, want: ['webm', 'mp4', 'poster'] })
    const hlsSample = await deriveHls(sample.mp4.buffer)
    const required = sample.video.bytes + sample.mp4.bytes + sample.poster.bytes
    const hlsBytes = hlsSample.playlist.bytes + hlsSample.media.bytes

    const created = await upload(app, headers, { file: original, filename: 'clip.mp4', contentType: 'video/mp4', alt: 'A clip' })
    const used = (await read(app.pg as never, SCOPE.STORED_BYTES, member.id)).used
    const client = await app.pg.connect()
    try {
      await configure(client, SCOPE.STORED_BYTES, member.id, { limit: used + required + Math.floor(hlsBytes / 2) })
    } finally { client.release() }

    const outcome = await processVideoJob(app, { assetId: created.json().id })
    expect(outcome.outcome).toBe('ready')
    const asset = (await app.inject({ method: 'GET', url: `/media/${created.json().id}`, headers })).json()
    expect(asset.state).toBe('ready')
    expect(asset.variants.map((v) => `${v.variant}/${v.format}`).sort()).toEqual(['poster/webp', 'video/mp4', 'video/webm'])
    // Counter: the files that fit were charged, and only those.
    const counter = await read(app.pg as never, SCOPE.STORED_BYTES, member.id)
    expect(counter.used).toBe(used + asset.variants.reduce((sum, v) => sum + v.bytes, 0))
  })
})

describe.skipIf(!RUNNABLE)('an asset made before the MP4 and the stream gets them, and never stops being ready (FR-016)', () => {
  let app: GwcApp
  let headers: Record<string, string>
  let member: { id: string }

  beforeAll(async () => { app = await buildMediaApp({ queue: silentQueue }); ({ headers, member } = await uploader(app)) })
  afterAll(async () => { await app.close() })
  beforeEach(async () => { hlsControl.fail = false; await resetMedia(app.pg) })

  /** A finished asset, then turned back into what the platform made before feature 051: WebM and poster only. */
  const oldAsset = async () => {
    const created = await upload(app, headers, { file: await shortVideo({ audio: true }), filename: 'clip.mp4', contentType: 'video/mp4', alt: 'A clip' })
    const id = created.json().id
    await processVideoJob(app, { assetId: id })
    const { rows } = await app.pg.query(
      `DELETE FROM asset_variants WHERE asset_id = $1 AND format IN ('mp4', 'm3u8', 'm4s') RETURNING bytes`, [id],
    )
    const removed = rows.reduce((sum, r) => sum + Number(r.bytes), 0)
    await app.pg.query('UPDATE assets SET bytes = bytes - $2 WHERE id = $1', [id, removed])
    await app.pg.query(`UPDATE counters SET used = used - $2 WHERE scope = 'media.stored_bytes' AND subject = $1`, [member.id, removed])
    return { id, removed }
  }
  const files = async (id: string) => (await app.pg.query(
    'SELECT variant, format, bytes FROM asset_variants WHERE asset_id = $1 ORDER BY variant, format', [id],
  )).rows.map((r) => ({ name: `${r.variant}/${r.format}`, bytes: Number(r.bytes) }))

  it('gains exactly the missing files, is charged exactly their bytes, and a third run does nothing', async () => {
    const { id } = await oldAsset()
    const before = await files(id)
    expect(before.map((f) => f.name)).toEqual(['poster/webp', 'video/webm'])
    const counterBefore = (await read(app.pg as never, SCOPE.STORED_BYTES, member.id)).used

    const outcome = await processVideoJob(app, { assetId: id })
    expect(outcome.outcome).toBe('ready')
    expect([...outcome.added].sort()).toEqual(['video/m3u8', 'video/m4s', 'video/mp4'])

    const after = await files(id)
    expect(after.map((f) => f.name)).toEqual(['poster/webp', 'video/m3u8', 'video/m4s', 'video/mp4', 'video/webm'])
    // The WebM and the poster were not re-derived and not re-charged.
    for (const name of ['poster/webp', 'video/webm']) {
      expect(after.find((f) => f.name === name).bytes).toBe(before.find((f) => f.name === name).bytes)
    }
    const gained = after.filter((f) => !before.some((b) => b.name === f.name)).reduce((sum, f) => sum + f.bytes, 0)
    expect((await read(app.pg as never, SCOPE.STORED_BYTES, member.id)).used).toBe(counterBefore + gained)

    expect((await processVideoJob(app, { assetId: id })).outcome).toBe('already-ready')
    expect(await files(id)).toEqual(after)
  })

  it('gives only the stream to an asset that already has its MP4, from that MP4 and not from the original', async () => {
    const { id } = await oldAsset()
    await processVideoJob(app, { assetId: id })
    await app.pg.query(`DELETE FROM asset_variants WHERE asset_id = $1 AND format IN ('m3u8', 'm4s')`, [id])
    // The original is now unusable: a stream made from it would fail, one made from the stored MP4 will not.
    const { rows } = await app.pg.query('SELECT storage_key FROM assets WHERE id = $1', [id])
    await app.mediaStorage.put(rows[0].storage_key, Buffer.from('not a video at all'))

    const outcome = await processVideoJob(app, { assetId: id })
    expect(outcome.outcome).toBe('ready')
    expect([...outcome.added].sort()).toEqual(['video/m3u8', 'video/m4s'])
  })

  it('stays ready, untouched, when the MP4 cannot be made (counter: a new upload with the same fault fails)', async () => {
    const { id } = await oldAsset()
    const before = await files(id)
    const { rows } = await app.pg.query('SELECT storage_key FROM assets WHERE id = $1', [id])
    await app.mediaStorage.put(rows[0].storage_key, Buffer.from('not a video at all'))

    const outcome = await processVideoJob(app, { assetId: id })
    expect(outcome.outcome).toBe('mp4-failed')
    const asset = (await app.inject({ method: 'GET', url: `/media/${id}`, headers })).json()
    expect(asset.state).toBe('ready')
    expect(asset.failureReason).toBeNull()
    expect(await files(id)).toEqual(before)
  })

  it('stays ready, untouched, when the quota would be crossed', async () => {
    const { id } = await oldAsset()
    const before = await files(id)
    const used = (await read(app.pg as never, SCOPE.STORED_BYTES, member.id)).used
    const client = await app.pg.connect()
    try { await configure(client, SCOPE.STORED_BYTES, member.id, { limit: used }) } finally { client.release() }

    const outcome = await processVideoJob(app, { assetId: id })
    expect(outcome.outcome).toBe('mp4-failed')
    expect((await app.inject({ method: 'GET', url: `/media/${id}`, headers })).json().state).toBe('ready')
    expect(await files(id)).toEqual(before)
    expect((await read(app.pg as never, SCOPE.STORED_BYTES, member.id)).used).toBe(used)
  })
})

describe.skipIf(!RUNNABLE)('two runs of one job store and charge every file once (a duplicate delivery)', () => {
  let app: GwcApp
  let headers: Record<string, string>
  let member: { id: string }

  beforeAll(async () => { app = await buildMediaApp({ queue: silentQueue }); ({ headers, member } = await uploader(app)) })
  afterAll(async () => { await app.close() })
  beforeEach(async () => { hlsControl.fail = false; await resetMedia(app.pg) })

  it('charges the stored-bytes counter once, whichever run finishes first (counter: one run is not charged twice either)', async () => {
    const original = await shortVideo({ audio: true })
    const created = await upload(app, headers, { file: original, filename: 'clip.mp4', contentType: 'video/mp4', alt: 'A clip' })
    const id = created.json().id

    // Both derive concurrently, as pg-boss would let two workers; only one may write.
    const [a, b] = await Promise.all([processVideoJob(app, { assetId: id }), processVideoJob(app, { assetId: id })])
    expect([a.outcome, b.outcome]).toEqual(['ready', 'ready'])
    const wrote = [a, b].map((r) => r.added.length).sort((x, y) => x - y)
    expect(wrote, 'one run wrote all five files, the other none').toEqual([0, 5])

    const { rows } = await app.pg.query('SELECT variant, format, bytes FROM asset_variants WHERE asset_id = $1', [id])
    expect(rows.length).toBe(5)
    const derived = rows.reduce((sum, r) => sum + Number(r.bytes), 0)
    expect((await read(app.pg as never, SCOPE.STORED_BYTES, member.id)).used).toBe(original.length + derived)
    expect(Number((await app.pg.query('SELECT bytes FROM assets WHERE id = $1', [id])).rows[0].bytes)).toBe(original.length + derived)
  })
})
