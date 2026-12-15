import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest'
import { buildMediaApp, uploader, resetMedia, upload, shortVideo, rotatedVideo, hasFfmpeg } from '../helpers/media.ts'
import { hasDatabase } from '../helpers/db.ts'
import { processVideoJob } from '../../src/modules/media/worker.ts'
import { probeVideo, deriveVideo } from '../../src/modules/media/derive-video.ts'
import type { GwcApp } from '../../src/app.ts'

/**
 * Feature 051, plan D21: a video's stored size is what a person SEES.
 *
 * A phone records a portrait clip as a landscape frame plus a rotation flag. The probe used to read the
 * frame only, so a 360x640 clip was stored as 640x360 while every file the worker made from it came out
 * 360x640 (ffmpeg rotates on decode). Every Threads box is sized from the stored value, so a portrait
 * video was drawn landscape and cropped. These tests pin the displayed size, with the counters that
 * make "swaps only for a quarter turn" a claim and not an accident.
 */

describe.skipIf(!hasFfmpeg)('probeVideo reports the displayed size', () => {
  it('swaps for a quarter turn, in either direction', async () => {
    // The sign ffmpeg prints for 90 and 270 is its own business; both are a quarter turn.
    expect(await probeVideo(await rotatedVideo({ degrees: 90 }))).toMatchObject({ width: 360, height: 640 })
    expect(await probeVideo(await rotatedVideo({ degrees: 270 }))).toMatchObject({ width: 360, height: 640 })
  })

  it('does not swap for no turn or a half turn (counter: the swap is not unconditional)', async () => {
    expect(await probeVideo(await shortVideo({ seconds: 3, width: 640, height: 360 }))).toMatchObject({ width: 640, height: 360 })
    expect(await probeVideo(await rotatedVideo({ degrees: 180 }))).toMatchObject({ width: 640, height: 360 })
    expect(await probeVideo(await rotatedVideo({ degrees: 0 }))).toMatchObject({ width: 640, height: 360 })
  })

  it('does not swap twice: the files the worker makes carry no flag, so they probe as they are drawn', async () => {
    const phone = await rotatedVideo({ degrees: 90 })
    const derived = await deriveVideo(phone, { timeoutMs: 60_000, want: ['webm', 'mp4', 'poster'] })
    expect(derived.video).toMatchObject({ width: 360, height: 640 })
    expect(derived.mp4).toMatchObject({ width: 360, height: 640 })
    expect(derived.poster).toMatchObject({ width: 360, height: 640 })
    // Probing our own MP4 again must give the same answer; a second swap would turn it landscape.
    expect(await probeVideo(derived.mp4!.buffer)).toMatchObject({ width: 360, height: 640 })
  })

  it('keeps the duration it always reported', async () => {
    expect((await probeVideo(await rotatedVideo({ degrees: 90 }))).durationMs).toBeGreaterThan(2000)
  })
})

describe.skipIf(!(hasDatabase && hasFfmpeg))('an uploaded phone clip is stored and delivered portrait', () => {
  let app: GwcApp
  let headers: Record<string, string>
  beforeAll(async () => { app = await buildMediaApp(); ({ headers } = await uploader(app)) })
  afterAll(async () => { await app.close() })
  beforeEach(async () => { await resetMedia(app.pg) })

  it('stores the displayed size, and the delivered files agree with it', async () => {
    const created = await upload(app, headers, {
      file: await rotatedVideo({ degrees: 90 }), filename: 'phone.mp4', contentType: 'video/mp4', alt: 'A portrait clip',
    })
    expect(created.statusCode).toBe(202)
    expect(created.json()).toMatchObject({ width: 360, height: 640 })

    await processVideoJob(app, { assetId: created.json().id })
    const body = (await app.inject({ method: 'GET', url: `/media/${created.json().id}`, headers })).json()
    expect(body).toMatchObject({ state: 'ready', width: 360, height: 640 })
    for (const variant of body.variants.filter((v: { variant: string }) => v.variant === 'video' || v.variant === 'poster')) {
      // The playlist and the fragment file carry no picture size of their own worth comparing here.
      if (variant.format === 'm3u8' || variant.format === 'm4s') continue
      expect(variant, `${variant.variant}/${variant.format}`).toMatchObject({ width: 360, height: 640 })
    }
  })

  it('leaves an ordinary landscape clip landscape (counter)', async () => {
    const created = await upload(app, headers, {
      file: await shortVideo({ seconds: 3, width: 640, height: 360 }), filename: 'land.mp4', contentType: 'video/mp4', alt: 'A landscape clip',
    })
    expect(created.json()).toMatchObject({ width: 640, height: 360 })
  })
})
