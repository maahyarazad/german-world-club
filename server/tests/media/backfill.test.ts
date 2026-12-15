import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest'
import { buildMediaApp, uploader, resetMedia } from '../helpers/media.ts'
import { hasDatabase } from '../helpers/db.ts'
import { seedReadyAsset } from '../offers/helpers.ts'
import { findAssetsMissingDerivatives } from '../../src/modules/media/application/backfill.ts'
import type { GwcApp } from '../../src/app.ts'

/**
 * Feature 051: which finished videos still lack a delivered file. Each case has its counter-assertion:
 * a query that listed every video, or none, passes only half of them.
 */
let app: GwcApp
let member: { id: string }
beforeAll(async () => { app = await buildMediaApp(); ({ member } = await uploader(app)) })
afterAll(async () => { await app.close() })
beforeEach(async () => { await resetMedia(app.pg) })

describe.skipIf(!hasDatabase)('findAssetsMissingDerivatives', () => {
  const asset = (over: Record<string, unknown> = {}) =>
    seedReadyAsset(app.pg, { uploaderId: member.id, uploaderKind: 'member', kind: 'video', ...over })
  const give = (id: string, ...formats: string[]) => Promise.all(formats.map((format) => app.pg.query(
    `INSERT INTO asset_variants (asset_id, variant, format, width, height, bytes, storage_key)
     VALUES ($1, 'video'::asset_variant, $2, 1280, 720, 5000, $3)`, [id, format, `test/${id}-${format}`],
  )))

  it('lists a ready video with neither file, under every scope', async () => {
    const id = await asset()
    for (const only of ['mp4', 'hls', 'all'] as const) {
      expect((await findAssetsMissingDerivatives(app.pg, { only })).ids, only).toEqual([id])
    }
  })

  it('lists a video with its MP4 but no stream only for hls and all', async () => {
    const id = await asset()
    await give(id, 'mp4')
    expect((await findAssetsMissingDerivatives(app.pg, { only: 'mp4' })).ids).toEqual([])
    expect((await findAssetsMissingDerivatives(app.pg, { only: 'hls' })).ids).toEqual([id])
    expect((await findAssetsMissingDerivatives(app.pg, { only: 'all' })).ids).toEqual([id])
  })

  it('does not list a video that has both (counter: it is the missing file, not the video, that selects)', async () => {
    const complete = await asset()
    await give(complete, 'mp4', 'm3u8', 'm4s')
    const lacking = await asset()
    expect((await findAssetsMissingDerivatives(app.pg, { only: 'all' })).ids).toEqual([lacking])
  })

  it('never lists an image, a video still processing, or one that failed', async () => {
    await asset({ kind: 'image' })
    await asset({ state: 'processing' })
    await asset({ state: 'failed' })
    expect(await findAssetsMissingDerivatives(app.pg, { only: 'all' })).toEqual({ total: 0, ids: [] })
  })

  it('bounds a run by the limit and still reports how many there are, oldest first', async () => {
    const ids = [await asset(), await asset(), await asset()]
    const page = await findAssetsMissingDerivatives(app.pg, { only: 'all', limit: 2 })
    expect(page.total).toBe(3)
    expect(page.ids).toEqual(ids.slice(0, 2))
  })
})
