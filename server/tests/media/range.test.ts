import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest'
import { randomBytes, randomUUID } from 'node:crypto'
import { buildMediaApp, uploader, resetMedia } from '../helpers/media.ts'
import { hasDatabase } from '../helpers/db.ts'
import { parseByteRange } from '../../src/modules/media/application/deliver.ts'
import type { GwcApp } from '../../src/app.ts'

/**
 * Feature 051, US5 (FR-015): the delivery route answers byte ranges.
 *
 * iOS's AVPlayer will not play a progressive MP4 from a server that cannot answer `Range` with `206`,
 * and hls.js reads one fragmented-MP4 file by the playlist's `#EXT-X-BYTERANGE` slices. Every case has
 * its counter-assertion: a server that implemented nothing fails the `206` cases, and one that treated
 * every header as a range fails the ones that must stay `200`.
 */

describe('parseByteRange (no server needed)', () => {
  const T = 1000

  it('reads the three single-range forms', () => {
    expect(parseByteRange('bytes=0-99', T)).toEqual({ kind: 'partial', start: 0, end: 99 })
    expect(parseByteRange('bytes=900-', T)).toEqual({ kind: 'partial', start: 900, end: 999 })
    expect(parseByteRange('bytes=-50', T)).toEqual({ kind: 'partial', start: 950, end: 999 })
  })

  it('clamps an end past the file, and a suffix longer than the file is the whole file', () => {
    expect(parseByteRange('bytes=990-5000', T)).toEqual({ kind: 'partial', start: 990, end: 999 })
    expect(parseByteRange('bytes=-5000', T)).toEqual({ kind: 'partial', start: 0, end: 999 })
  })

  it('refuses only a range that starts past the end, or asks for the last zero bytes', () => {
    expect(parseByteRange('bytes=1000-', T)).toEqual({ kind: 'unsatisfiable' })
    expect(parseByteRange('bytes=5000-6000', T)).toEqual({ kind: 'unsatisfiable' })
    expect(parseByteRange('bytes=-0', T)).toEqual({ kind: 'unsatisfiable' })
    expect(parseByteRange('bytes=0-0', 0)).toEqual({ kind: 'unsatisfiable' })
  })

  it('ignores what it will not honour (counter: none of these is read as a range)', () => {
    for (const header of [
      undefined, '', 'bytes=0-1,5-9', 'items=0-9', 'bytes=abc', 'bytes=-', 'bytes=5-2', 'bytes 0-9', 'bytes=0-9x',
    ]) {
      expect(parseByteRange(header, T), String(header)).toEqual({ kind: 'whole' })
    }
  })

  it('does not lose precision on an absurd number', () => {
    expect(parseByteRange(`bytes=${'9'.repeat(30)}-`, T)).toEqual({ kind: 'unsatisfiable' })
    expect(parseByteRange(`bytes=0-${'9'.repeat(30)}`, T)).toEqual({ kind: 'partial', start: 0, end: 999 })
  })
})

describe.skipIf(!hasDatabase)('as served', () => {
  let app: GwcApp
  /** 1,000 bytes that are all different from their neighbours, so a wrong slice cannot look right. */
  const BODY = Buffer.from(Array.from({ length: 1000 }, (_, i) => i % 251))
  let url: string

  beforeAll(async () => {
    app = await buildMediaApp()
  })
  afterAll(async () => { await app.close() })

  beforeEach(async () => {
    await resetMedia(app.pg)
    const { member } = await uploader(app)
    const checksum = randomBytes(32)
    const key = `test/${randomUUID()}-video.mp4`
    const { rows } = await app.pg.query(
      `INSERT INTO assets (kind, mime, checksum, bytes, width, height, duration_ms, alt, state, uploaded_by, uploader_kind, storage_key)
       VALUES ('video'::asset_kind, 'video/mp4', $1, $2, 1280, 720, 4000, 'A clip', 'ready'::asset_state, $3, 'member'::account_kind, $4)
       RETURNING id`,
      [checksum, BODY.length, member.id, `test/${randomUUID()}`],
    )
    await app.pg.query(
      `INSERT INTO asset_variants (asset_id, variant, format, width, height, bytes, storage_key)
       VALUES ($1, 'video'::asset_variant, 'mp4', 1280, 720, $2, $3)`,
      [rows[0].id, BODY.length, key],
    )
    await app.mediaStorage.put(key, BODY, { contentType: 'video/mp4' })
    url = `/media/${checksum.toString('hex')}/video.mp4`
  })

  const get = (range?: string) => app.inject({ method: 'GET', url, headers: range ? { range } : {} })

  it('says it accepts ranges, and sends the whole file without one', async () => {
    const res = await get()
    expect(res.statusCode).toBe(200)
    expect(res.headers['accept-ranges']).toBe('bytes')
    expect(res.headers['content-type']).toBe('video/mp4')
    expect(res.rawPayload.equals(BODY)).toBe(true)
  })

  it('answers 206 with exactly the slice', async () => {
    const res = await get('bytes=0-99')
    expect(res.statusCode).toBe(206)
    expect(res.headers['content-range']).toBe('bytes 0-99/1000')
    expect(res.headers['content-length']).toBe('100')
    expect(res.rawPayload.equals(BODY.subarray(0, 100))).toBe(true)

    const tail = await get('bytes=900-')
    expect(tail.statusCode).toBe(206)
    expect(tail.headers['content-range']).toBe('bytes 900-999/1000')
    expect(tail.rawPayload.equals(BODY.subarray(900))).toBe(true)

    const suffix = await get('bytes=-50')
    expect(suffix.headers['content-range']).toBe('bytes 950-999/1000')
    expect(suffix.rawPayload.equals(BODY.subarray(950))).toBe(true)

    const clamped = await get('bytes=990-5000')
    expect(clamped.headers['content-range']).toBe('bytes 990-999/1000')
    expect(clamped.rawPayload.length).toBe(10)
  })

  it('answers 416, with the size, for a start past the end', async () => {
    const res = await get('bytes=1000-')
    expect(res.statusCode).toBe(416)
    expect(res.headers['content-range']).toBe('bytes */1000')
    expect(res.rawPayload.length).toBe(0)
  })

  it('answers 200 with the whole file for anything it will not honour (counter: not every header is a range)', async () => {
    for (const range of ['bytes=0-1,5-9', 'items=0-9', 'bytes=abc']) {
      const res = await get(range)
      expect(res.statusCode, range).toBe(200)
      expect(res.rawPayload.equals(BODY), range).toBe(true)
      expect(res.headers['content-range'], range).toBeUndefined()
    }
  })

  it('keeps the immutable cache header and nosniff on a 206, as on a 200', async () => {
    const whole = await get()
    const part = await get('bytes=0-9')
    expect(part.headers['cache-control']).toBe(whole.headers['cache-control'])
    expect(part.headers['cache-control']).toContain('immutable')
    expect(part.headers['x-content-type-options']).toBe('nosniff')
    expect(part.headers['content-type']).toBe('video/mp4')
    // Compressing a slice would move the offsets the next request is computed from.
    expect(part.headers['content-encoding']).toBeUndefined()
  })
})
