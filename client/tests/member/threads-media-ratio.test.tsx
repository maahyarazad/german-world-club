import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, cleanup } from '@testing-library/react'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { MediaItem } from '@gwc/contracts/media'
import { LocaleProvider } from '../../src/i18n/index'
import { MediaGrid } from '../../src/member/threads/MediaGrid'
import { OFFER_FRAME_STYLE } from '../../src/offers/frame'

/**
 * Feature 051, User Story 9: a video in Threads is shown in the shape it has, not in 16:9 and not cropped.
 * jsdom has no layout, so what is asserted is what the page is TOLD to do: the box's `data-aspect`, its inline
 * `aspect-ratio` and `max-width`, and the classes that decide crop or letterbox. Seeing it is the manual task T093.
 */
afterEach(() => cleanup())
vi.spyOn(console, 'error').mockImplementation(() => {})

const video = (n: number, own: [number, number], delivered: [number, number] | null = own): MediaItem => ({
  assetId: `00000000-0000-4000-8000-0000000000${String(n).padStart(2, '0')}`,
  kind: 'video',
  alt: `Clip ${n}`,
  width: own[0],
  height: own[1],
  durationMs: 4000,
  variants: delivered
    ? [
        { variant: 'video', format: 'webm', width: delivered[0], height: delivered[1], url: `/media/c${n}/video.webm` },
        { variant: 'video', format: 'mp4', width: delivered[0], height: delivered[1], url: `/media/c${n}/video.mp4` },
      ]
    : [],
  posterUrl: `/media/c${n}/poster.webp`,
})
const photo = (n: number, w = 1000, h = 3000): MediaItem => ({
  assetId: `00000000-0000-4000-8000-0000000001${String(n).padStart(2, '0')}`,
  kind: 'image',
  alt: `Foto ${n}`,
  width: w,
  height: h,
  durationMs: null,
  variants: [
    { variant: 'small', format: 'webp', width: 480, height: Math.round((480 * h) / w), url: `/media/p${n}/small.webp` },
    { variant: 'large', format: 'webp', width: 1280, height: Math.round((1280 * h) / w), url: `/media/p${n}/large.webp` },
  ],
  posterUrl: null,
})

const grid = (media: MediaItem[]) =>
  render(<LocaleProvider initialLocale="de"><MediaGrid media={media} /></LocaleProvider>)
const box = (container: HTMLElement) => container.querySelector<HTMLElement>('[data-aspect]')

describe('a single Threads video has its own shape', () => {
  it('(1) landscape 1280×720: the box is 1280/720 and may be as wide as 924px (520 tall), not 16:9 by force', () => {
    const { container } = grid([video(1, [1280, 720])])
    const el = box(container)!
    expect(el.getAttribute('data-aspect')).toBe('1280/720')
    expect(el.style.aspectRatio).toBe('1280 / 720')
    expect(el.style.maxWidth).toBe('924px')
    // Counter: a different shape is a different box, so the value is read from the video and not a constant.
    cleanup()
    expect(box(grid([video(1, [1000, 1000])]).container)!.style.aspectRatio).toBe('1000 / 1000')
  })

  it('(2) portrait 720×1280: a narrow box, 292px at most, and no max-height (the crop is gone)', () => {
    const { container } = grid([video(1, [720, 1280])])
    const el = box(container)!
    expect(el.getAttribute('data-aspect')).toBe('720/1280')
    expect(el.style.aspectRatio).toBe('720 / 1280')
    expect(el.style.maxWidth).toBe('292px')
    expect(el.style.maxHeight).toBe('')
  })

  it('(3) square 1000×1000: 1000/1000 and 520px wide at most', () => {
    const el = box(grid([video(1, [1000, 1000])]).container)!
    expect(el.getAttribute('data-aspect')).toBe('1000/1000')
    expect(el.style.maxWidth).toBe('520px')
  })

  it('(4) the phone case: stored 640×360, delivered 360×640 → the box is the delivered shape', () => {
    const el = box(grid([video(1, [640, 360], [360, 640])]).container)!
    expect(el.getAttribute('data-aspect')).toBe('360/640')
    expect(el.style.maxWidth).toBe('292px')
    // Counter: with no delivered video file the fallback is the item's own size, so the fallback is real.
    cleanup()
    const old = box(grid([video(1, [640, 360], null)]).container)!
    expect(old.getAttribute('data-aspect')).toBe('640/360')
  })

  it('(4b) the poster is drawn at the delivered shape and letterboxed, never cropped', () => {
    const { container } = grid([video(1, [640, 360], [360, 640])])
    const poster = container.querySelector('img')!
    expect(poster.getAttribute('width')).toBe('360')
    expect(poster.getAttribute('height')).toBe('640')
    expect(poster.className).toContain('object-contain')
    expect(poster.className).not.toContain('object-cover')
  })
})

describe('a photo is exactly what it was', () => {
  it('(5) a single tall photo keeps max-height 520px, has no data-aspect and crops (object-cover)', () => {
    const { container } = grid([photo(1)])
    expect(box(container)).toBeNull()
    const wrapper = container.querySelector<HTMLElement>('img')!.parentElement as HTMLElement
    expect(wrapper.style.maxHeight).toBe('520px')
    expect(wrapper.style.aspectRatio).toBe('1000 / 3000')
    expect(wrapper.style.maxWidth).toBe('')
    expect(container.querySelector('img')!.className).toContain('object-cover')
    // Counter: the same numbers on a VIDEO give the other box, so the two branches are not the same code path.
    cleanup()
    const asVideo = grid([video(1, [1000, 3000])])
    expect(box(asVideo.container)).not.toBeNull()
    expect(box(asVideo.container)!.style.maxHeight).toBe('')
  })
})

describe('a video among several items keeps the grid’s cells and letterboxes in them', () => {
  it('(6) a video and a photo: square cells, video poster object-contain, photo object-cover', () => {
    const { container } = grid([video(1, [720, 1280]), photo(2, 1280, 720)])
    const cells = container.querySelectorAll('.aspect-square')
    expect(cells).toHaveLength(2)
    expect(container.querySelector('[data-aspect]')).toBeNull()
    const [poster, still] = Array.from(container.querySelectorAll('img'))
    expect(poster!.className).toContain('object-contain')
    expect(still!.className).toContain('object-cover')
  })

  it('(6b) five items: the tiles are 4/5 and the video in one is object-contain, the photos object-cover', () => {
    const { container } = grid([photo(1, 800, 600), video(2, [1280, 720]), photo(3, 800, 600), photo(4, 800, 600), photo(5, 800, 600)])
    expect(container.querySelectorAll('.aspect-\\[4\\/5\\]')).toHaveLength(5)
    const images = Array.from(container.querySelectorAll('img'))
    const poster = images.find((i) => i.getAttribute('alt') === 'Clip 2')!
    expect(poster.className).toContain('object-contain')
    for (const still of images.filter((i) => i !== poster)) expect(still.className, still.alt).toContain('object-cover')
    // The video's own cell is `VIDEO_CELL`: its button carries the contain class too.
    expect(poster.closest('button')!.className).toContain('object-contain')
  })
})

describe('nothing in Threads is forced to 16:9', () => {
  it('(7) no rendered element has aspect-ratio 16 / 9, whatever the video’s shape', () => {
    for (const media of [[video(1, [720, 1280])], [video(1, [1280, 720])], [video(1, [1000, 1000])], [video(1, [640, 360], [360, 640])]]) {
      const { container } = grid(media)
      const styles = Array.from(container.querySelectorAll<HTMLElement>('*')).map((e) => e.style.aspectRatio)
      expect(styles.filter((v) => v.replace(/\s/g, '') === '16/9')).toEqual([])
      cleanup()
    }
    // Counter: a real 16:9 video does get 1280/720, which is not the same as being forced to it.
    expect(box(grid([video(1, [1280, 720])]).container)!.style.aspectRatio).toBe('1280 / 720')
  })

  it('(7b) MediaGrid’s source has no aspect-video and no 16 / 9, and the scan is not blind', () => {
    const source = readFileSync(join(process.cwd(), 'src/member/threads/MediaGrid.tsx'), 'utf8')
    // Words in a comment would not matter, but the code must not say it either: strip comments before looking.
    const code = source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')
    expect(code).not.toMatch(/aspect-video|16\s*\/\s*9/)
    // Counter: the offers' frame does say 16/9, so the pattern recognises it when it is there.
    expect(String(OFFER_FRAME_STYLE.aspectRatio).replace(/\s/g, '')).toMatch(/16\/9/)
    expect('className="aspect-video"').toMatch(/aspect-video|16\s*\/\s*9/)
  })
})
