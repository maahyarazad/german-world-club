import { describe, it, expect } from 'vitest'
import {
  ACCEPTED_MEDIA_TYPES, APP_VIDEO_FORMATS, aspectOf, boxWithin, deliveryParamSchema, hlsPlaylistOf, imageVariantsOf, isAcceptedMediaType,
  isPortraitVideo, playableVideoOf, sniffImageType, videoFitOf,
} from './media.ts'
import type { MediaItem } from './media.ts'

/**
 * `sniffImageType` is how the app tells what a picked photo REALLY is before it
 * decides to upload or refuse it (feature 037, research R12). Wrong in either
 * direction is costly: calling a JPEG "HEIC" blocks a valid photo, and calling a
 * HEIC "JPEG" wastes an upload that the server will refuse. So both directions
 * are pinned, with the real byte layouts.
 */

const bytes = (...parts: Array<number | string>) =>
  Uint8Array.from(parts.flatMap((p) => (typeof p === 'number' ? [p] : [...p].map((c) => c.charCodeAt(0)))))
/** An ISO base media header: a 4-byte size, `ftyp`, then the major brand. */
const ftyp = (brand: string) => bytes(0, 0, 0, 24, 'ftyp', brand, 0, 0, 0, 0, 'mif1', brand)

describe('sniffImageType', () => {
  it('recognises the formats the club accepts, by their bytes', () => {
    expect(sniffImageType(bytes(0xff, 0xd8, 0xff, 0xe0, 0, 16, 'JFIF'))).toBe('image/jpeg')
    expect(sniffImageType(bytes(0x89, 'PNG', 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13))).toBe('image/png')
    expect(sniffImageType(bytes('RIFF', 1, 2, 3, 4, 'WEBPVP8 '))).toBe('image/webp')
    expect(sniffImageType(ftyp('avif'))).toBe('image/avif')
    expect(sniffImageType(ftyp('avis'))).toBe('image/avif')
  })

  it.each(['heic', 'heix', 'hevc', 'hevx', 'heim', 'heis'])('calls a %s-brand file HEIC, as an iPhone photo is', (brand) => {
    expect(sniffImageType(ftyp(brand))).toBe('image/heic')
  })

  it.each(['mif1', 'msf1'])('calls a %s-brand file HEIF', (brand) => {
    expect(sniffImageType(ftyp(brand))).toBe('image/heif')
  })

  it('looks at the bytes and not at a name: a JPEG is a JPEG whatever it is called', () => {
    // There is no name in the signature, so there is nothing for a `.heic` label to mislead.
    expect(sniffImageType(bytes(0xff, 0xd8, 0xff, 0xdb, 0, 0, 0, 0, 0, 0, 0, 0))).toBe('image/jpeg')
  })

  it('does not know video, text or anything short, and says null, never "unsupported"', () => {
    expect(sniffImageType(ftyp('isom'))).toBeNull() // an MP4
    expect(sniffImageType(ftyp('qt  '))).toBeNull() // a MOV
    expect(sniffImageType(bytes('just some text here'))).toBeNull()
    expect(sniffImageType(bytes())).toBeNull()
    expect(sniffImageType(bytes(0xff, 0xd8))).toBeNull()
    expect(sniffImageType(bytes('RIFF', 0, 0, 0, 0, 'WAVEfmt '))).toBeNull() // RIFF but not WebP
  })
})

describe('the accepted media types', () => {
  it('are exactly what the server accepts, and exclude the iPhone formats', () => {
    expect(Object.keys(ACCEPTED_MEDIA_TYPES).sort()).toEqual([
      'image/avif', 'image/jpeg', 'image/png', 'image/webp', 'video/mp4', 'video/quicktime', 'video/webm',
    ])
    expect(isAcceptedMediaType('image/heic')).toBe(false)
    expect(isAcceptedMediaType('image/heif')).toBe(false)
  })

  it('treat what the sniffer calls an accepted type as accepted, and HEIC as not', () => {
    expect(isAcceptedMediaType(sniffImageType(bytes(0xff, 0xd8, 0xff, 0)))).toBe(true)
    expect(isAcceptedMediaType(sniffImageType(ftyp('heic')))).toBe(false)
  })
})

/**
 * `playableVideoOf` is the one rule for which file of a video is played (feature 051). Each answer has
 * its counter-assertion: a function that always returned the first variant, or the poster, would pass
 * the positive case alone.
 */
describe('playableVideoOf', () => {
  const variant = (name: MediaItem['variants'][number]['variant'], format: MediaItem['variants'][number]['format'], url: string) =>
    ({ variant: name, format, width: 1280, height: 720, url })
  const item = (over: Partial<MediaItem>): MediaItem => ({
    assetId: '00000000-0000-4000-8000-000000000001', kind: 'video', alt: 'Clip', width: 1280, height: 720,
    durationMs: 4000, variants: [], posterUrl: '/media/abc/poster.webp', ...over,
  })

  it('gives the video variant of a video, url intact', () => {
    const found = playableVideoOf(item({
      variants: [variant('thumb', 'webp', '/media/abc/thumb.webp'), variant('video', 'webm', '/media/abc/video.webm')],
    }))
    expect(found).toEqual(variant('video', 'webm', '/media/abc/video.webm'))
  })

  it('gives nothing for an image, even one that somehow carries a variant named video', () => {
    expect(playableVideoOf(item({ kind: 'image', variants: [variant('medium', 'webp', '/media/abc/medium.webp')], posterUrl: null }))).toBeNull()
    expect(playableVideoOf(item({ kind: 'image', variants: [variant('video', 'webm', '/media/abc/video.webm')] }))).toBeNull()
  })

  it('gives nothing for a video that has only a still: neither the poster nor an image variant is a source', () => {
    expect(playableVideoOf(item({ variants: [] }))).toBeNull()
    expect(playableVideoOf(item({ variants: [variant('thumb', 'webp', '/media/abc/thumb.webp')] }))).toBeNull()
  })
})

/**
 * Feature 051, US5: a video has two progressive files (WebM for the web, MP4 for the app). The choice
 * is a parameter of the one rule, and "is this a picture" is decided by the variant's name.
 */
describe('video formats', () => {
  const variant = (name: MediaItem['variants'][number]['variant'], format: MediaItem['variants'][number]['format'], url: string) =>
    ({ variant: name, format, width: 1280, height: 720, url })
  const item = (variants: MediaItem['variants'], over: Partial<MediaItem> = {}): MediaItem => ({
    assetId: '00000000-0000-4000-8000-000000000001', kind: 'video', alt: 'Clip', width: 1280, height: 720,
    durationMs: 4000, variants, posterUrl: '/media/abc/poster.webp', ...over,
  })
  const webm = variant('video', 'webm', '/media/abc/video.webm')
  const mp4 = variant('video', 'mp4', '/media/abc/video.mp4')
  const m3u8 = variant('video', 'm3u8', '/media/abc/video.m3u8')
  const m4s = variant('video', 'm4s', '/media/abc/video.m4s')
  const thumb = variant('thumb', 'webp', '/media/abc/thumb.webp')

  it('gives the web the WebM and the app the MP4 when a video has both', () => {
    const both = item([thumb, webm, mp4])
    expect(playableVideoOf(both)).toEqual(webm)
    expect(playableVideoOf(both, APP_VIDEO_FORMATS)).toEqual(mp4)
  })

  it('gives whichever one exists when only one does, in either order (counter: never null for a playable video)', () => {
    expect(playableVideoOf(item([webm]))).toEqual(webm)
    expect(playableVideoOf(item([webm]), APP_VIDEO_FORMATS)).toEqual(webm)
    expect(playableVideoOf(item([mp4]))).toEqual(mp4)
    expect(playableVideoOf(item([mp4]), APP_VIDEO_FORMATS)).toEqual(mp4)
  })

  it('never answers with an image variant, the poster, or an HLS file', () => {
    expect(playableVideoOf(item([thumb]))).toBeNull()
    expect(playableVideoOf(item([thumb]), APP_VIDEO_FORMATS)).toBeNull()
    // The stream files are not something to put in `src`, even when they are all the item has.
    expect(playableVideoOf(item([m3u8, m4s]))).toBeNull()
    expect(playableVideoOf(item([m3u8, m4s]), APP_VIDEO_FORMATS)).toBeNull()
    expect(playableVideoOf(item([webm, mp4, m3u8, m4s]))).toEqual(webm)
    expect(playableVideoOf(item([webm, mp4, m3u8, m4s]), APP_VIDEO_FORMATS)).toEqual(mp4)
  })

  it('imageVariantsOf keeps pictures and drops every file of the video, whatever its format', () => {
    const small = variant('small', 'webp', '/media/abc/small.webp')
    expect(imageVariantsOf(item([thumb, small, webm, mp4, m3u8, m4s]))).toEqual([thumb, small])
    // Counter: it keeps what is a picture even for an item that is not a video, and is not an always-empty filter.
    expect(imageVariantsOf(item([thumb], { kind: 'image', posterUrl: null }))).toEqual([thumb])
    expect(imageVariantsOf(item([webm, mp4]))).toEqual([])
  })

  it('hlsPlaylistOf is the playlist of a video and nothing else', () => {
    expect(hlsPlaylistOf(item([thumb, webm, mp4, m3u8, m4s]))).toEqual(m3u8)
    expect(hlsPlaylistOf(item([webm, mp4]))).toBeNull() // a video made before it had a stream
    expect(hlsPlaylistOf(item([m4s]))).toBeNull() // the media file alone is not a stream
    expect(hlsPlaylistOf(item([m3u8], { kind: 'image' }))).toBeNull()
  })

  it('names the new files in a delivery url, and still refuses what it never delivers', () => {
    const base = { checksum: 'a'.repeat(64), variant: 'video' as const }
    for (const ext of ['webm', 'mp4', 'm3u8', 'm4s']) {
      expect(deliveryParamSchema.safeParse({ ...base, ext }).success, ext).toBe(true)
    }
    for (const ext of ['mov', 'ts', 'm4v', 'bin']) {
      expect(deliveryParamSchema.safeParse({ ...base, ext }).success, ext).toBe(false)
    }
  })
})

/**
 * Feature 051, plan D21 and D24: a video's shape is the delivered file's, never `MediaItem.width/height`,
 * because a phone's portrait clip is stored with the frame's landscape size and delivered portrait.
 */
describe('the shape of a video, and what is done about it', () => {
  type V = MediaItem['variants'][number]
  const file = (format: V['format'], width: number, height: number, name: V['variant'] = 'video'): V =>
    ({ variant: name, format, width, height, url: `/media/abc/video.${format}` })
  const item = (over: Partial<MediaItem> = {}): MediaItem => ({
    assetId: '00000000-0000-4000-8000-000000000001', kind: 'video', alt: 'Clip', width: 1280, height: 720,
    durationMs: 4000, variants: [file('webm', 1280, 720), file('mp4', 1280, 720)], posterUrl: '/media/abc/poster.webp', ...over,
  })

  it('reads a video\'s shape from its delivered file, not from the item (the phone case)', () => {
    const phone = item({ width: 640, height: 360, variants: [file('webm', 360, 640), file('mp4', 360, 640)] })
    expect(aspectOf(phone)).toEqual({ width: 360, height: 640 })
    expect(isPortraitVideo(phone)).toBe(true)
    expect(videoFitOf(phone)).toBe('contain')
    // Counter: with no file yet there is nothing better than the item's own size, and it is used.
    const processing = item({ width: 640, height: 360, variants: [] })
    expect(aspectOf(processing)).toEqual({ width: 640, height: 360 })
    expect(videoFitOf(processing)).toBe('cover')
  })

  it('treats landscape and square videos as cover, and only a taller-than-wide video as contain', () => {
    expect(videoFitOf(item())).toBe('cover')
    expect(videoFitOf(item({ variants: [file('webm', 1000, 1000)] }))).toBe('cover')
    expect(videoFitOf(item({ variants: [file('webm', 720, 1280)] }))).toBe('contain')
  })

  it('never treats a photo as a portrait video, however tall (photos keep their crop)', () => {
    const photo = item({ kind: 'image', width: 640, height: 1000, variants: [file('webp', 640, 1000, 'large')], posterUrl: null })
    expect(isPortraitVideo(photo)).toBe(false)
    expect(videoFitOf(photo)).toBe('cover')
    expect(aspectOf(photo)).toEqual({ width: 640, height: 1000 })
  })

  it('answers from an mp4 when it is all there is, and never from a stream file or the poster', () => {
    expect(aspectOf(item({ variants: [file('mp4', 360, 640)], width: 640, height: 360 }))).toEqual({ width: 360, height: 640 })
    // A playlist's or a fragment file's size is not the video's: with only those, the item's own size is used.
    const streamOnly = item({ width: 640, height: 360, variants: [file('m3u8', 100, 900), file('m4s', 100, 900)] })
    expect(aspectOf(streamOnly)).toEqual({ width: 640, height: 360 })
    // And when they sit beside the real files they change nothing.
    const both = item({ variants: [file('m3u8', 100, 900), file('webm', 1280, 720), file('m4s', 100, 900)] })
    expect(aspectOf(both)).toEqual({ width: 1280, height: 720 })
  })

  it('boxWithin is the largest box of the shape inside the limit', () => {
    expect(boxWithin({ width: 720, height: 1280 }, { width: Infinity, height: 520 })).toEqual({ width: 292, height: 520 })
    expect(boxWithin({ width: 720, height: 1280 }, { width: 360, height: 480 })).toEqual({ width: 270, height: 480 })
    expect(boxWithin({ width: 1280, height: 720 }, { width: 360, height: 480 })).toEqual({ width: 360, height: 202 })
    expect(boxWithin({ width: 1000, height: 1000 }, { width: 360, height: 480 })).toEqual({ width: 360, height: 360 })
    // Counter: it can also GROW a small shape up to the limit (the app lays out a ratio, not pixels).
    expect(boxWithin({ width: 2, height: 1 }, { width: 100, height: 100 })).toEqual({ width: 100, height: 50 })
  })

  it('boxWithin never exceeds its limit, even where the ratio is not exact', () => {
    for (const [w, h, lw, lh] of [[7, 10, 100, 70], [1280, 720, 333, 999], [3, 7, 11, 13]] as const) {
      const box = boxWithin({ width: w, height: h }, { width: lw, height: lh })
      expect(box.width).toBeLessThanOrEqual(lw)
      expect(box.height).toBeLessThanOrEqual(lh)
    }
  })

  it('boxWithin refuses "no limit at all" and a shape with no size, rather than answering NaN', () => {
    expect(() => boxWithin({ width: 1, height: 1 }, { width: Infinity, height: Infinity })).toThrow(RangeError)
    expect(() => boxWithin({ width: 0, height: 10 }, { width: 100, height: 100 })).toThrow(RangeError)
    expect(() => boxWithin({ width: 10, height: 10 }, { width: 0, height: 100 })).toThrow(RangeError)
  })
})
