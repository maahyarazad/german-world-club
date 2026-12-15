import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import type { MockInstance } from 'vitest'
import { render, screen, fireEvent, cleanup } from '@testing-library/react'
import type { MediaItem } from '@gwc/contracts/media'
import { OFFER_MEDIA_ASPECT } from '@gwc/contracts/offers'
import { LocaleProvider } from '../../src/i18n/index'
import { t as de } from '../../src/i18n/de'
import { t as en } from '../../src/i18n/en'
import { OfferPicture } from '../../src/offers/OfferPicture'
import { FIT_CLASS, fitClassOf } from '../../src/offers/frame'

/**
 * Feature 042, US2: the picture of an offer in a 16:9 frame, or the club's
 * fallback when there is none (FR-001, FR-008, FR-011, research R1/R6).
 *
 * "No usable media" is the server's `null`; this is only what the client draws
 * for it. The counter-assertions matter as much as the positives: a component
 * that always drew the fallback would pass every "shows the fallback" test.
 */

const item = (over: Partial<MediaItem> = {}): MediaItem => ({
  assetId: '00000000-0000-4000-8000-0000000000a1',
  kind: 'image',
  alt: 'Zwei Kaffee auf dem Tisch',
  width: 1600,
  height: 900,
  durationMs: null,
  variants: [
    { variant: 'thumb', format: 'webp', width: 160, height: 90, url: '/media/aaa/thumb.webp' },
    { variant: 'small', format: 'webp', width: 480, height: 270, url: '/media/aaa/small.webp' },
    { variant: 'medium', format: 'webp', width: 960, height: 540, url: '/media/aaa/medium.webp' },
  ],
  posterUrl: null,
  ...over,
})

const renderPicture = (ui: React.ReactElement, locale: 'de' | 'en' = 'de') =>
  render(<LocaleProvider initialLocale={locale}>{ui}</LocaleProvider>)

describe('OfferPicture', () => {
  it('draws the club fallback when there is no media, with its real dimensions and a German description', () => {
    renderPicture(<OfferPicture item={null} />)
    const img = screen.getByRole('img')
    expect(img.getAttribute('src')).toContain('offer-fallback')
    expect(img.getAttribute('width')).toBe('1672')
    expect(img.getAttribute('height')).toBe('941')
    expect(img.getAttribute('alt')).toBe(de.clubOffers.fallbackAlt)
  })

  it('describes the fallback in the active interface language', () => {
    renderPicture(<OfferPicture item={undefined} />, 'en')
    expect(screen.getByRole('img').getAttribute('alt')).toBe(en.clubOffers.fallbackAlt)
    expect(en.clubOffers.fallbackAlt).not.toBe(de.clubOffers.fallbackAlt)
  })

  it('draws the offer\'s own picture, not the fallback, when there is one', () => {
    renderPicture(<OfferPicture item={item()} maxWidth={400} />)
    const img = screen.getByRole('img')
    // The smallest variant at least 400 px wide.
    expect(img.getAttribute('src')).toBe('/media/aaa/small.webp')
    expect(img.getAttribute('src')).not.toContain('offer-fallback')
    expect(img.getAttribute('width')).toBe('1600')
    expect(img.getAttribute('height')).toBe('900')
    expect(img.getAttribute('alt')).toBe('Zwei Kaffee auf dem Tisch')
  })

  it('swaps a picture that fails to load for the fallback', () => {
    renderPicture(<OfferPicture item={item()} />)
    const img = screen.getByRole('img')
    expect(img.getAttribute('src')).not.toContain('offer-fallback')
    fireEvent.error(img)
    expect(screen.getByRole('img').getAttribute('src')).toContain('offer-fallback')
    expect(screen.getByRole('img').getAttribute('alt')).toBe(de.clubOffers.fallbackAlt)
  })

  it('tries the next offer\'s picture again after a different item arrives', () => {
    const { rerender } = renderPicture(<OfferPicture item={item()} />)
    fireEvent.error(screen.getByRole('img'))
    expect(screen.getByRole('img').getAttribute('src')).toContain('offer-fallback')

    rerender(
      <LocaleProvider initialLocale="de">
        <OfferPicture item={item({ assetId: '00000000-0000-4000-8000-0000000000b2', alt: 'Anderes' })} />
      </LocaleProvider>,
    )
    expect(screen.getByRole('img').getAttribute('src')).toBe('/media/aaa/medium.webp')
    expect(screen.getByRole('img').getAttribute('alt')).toBe('Anderes')
  })

  it('shows a video through its still picture', () => {
    const video = item({
      kind: 'video', alt: 'Ein Video', durationMs: 4000, variants: [], posterUrl: '/media/vvv/poster.webp',
    })
    renderPicture(<OfferPicture item={video} />)
    expect(screen.getByRole('img').getAttribute('src')).toBe('/media/vvv/poster.webp')
  })

  it('treats an item with nothing to show as having no picture', () => {
    renderPicture(<OfferPicture item={item({ variants: [], posterUrl: null })} />)
    expect(screen.getByRole('img').getAttribute('src')).toContain('offer-fallback')
  })

  it('is a 16:9 frame, taken from the shared contract', () => {
    const { container } = renderPicture(<OfferPicture item={null} />)
    const frame = container.firstElementChild as HTMLElement
    expect(OFFER_MEDIA_ASPECT).toEqual({ width: 16, height: 9 })
    expect(frame.getAttribute('data-aspect')).toBe('16/9')
  })
})

/**
 * Feature 051: with `playVideo` a video plays instead of showing its still. Opt-in, so every case
 * has its counter: an image still draws an image, a video without `playVideo` still draws its still,
 * and a video that cannot be played falls back to its still (never to a hole).
 */
describe('OfferPicture with playVideo', () => {
  let play: MockInstance<() => Promise<void>>
  beforeEach(() => {
    play = vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined)
    vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {})
  })
  afterEach(() => {
    cleanup() // unmount while the spies are in place; see looping-video.test.tsx
    vi.restoreAllMocks()
  })

  const clip = (over: Partial<MediaItem> = {}): MediaItem => item({
    assetId: '00000000-0000-4000-8000-0000000000c1',
    kind: 'video', alt: 'Ein Clip', width: 1280, height: 720, durationMs: 4000,
    variants: [{ variant: 'video', format: 'webm', width: 1280, height: 720, url: '/media/vvv/video.webm' }],
    posterUrl: '/media/vvv/poster.webp',
    ...over,
  })
  const frameOf = (container: HTMLElement) => container.firstElementChild as HTMLElement

  it('plays a video: a muted, looping <video> with no controls and its poster, and no <img> beside it', () => {
    const { container } = renderPicture(<OfferPicture item={clip()} playVideo />)
    const video = container.querySelector('video')!
    expect(video).not.toBeNull()
    expect(video.getAttribute('src')).toBe('/media/vvv/video.webm')
    expect(video.getAttribute('poster')).toBe('/media/vvv/poster.webp')
    expect(video.loop).toBe(true)
    expect(video.muted).toBe(true)
    expect(video.getAttribute('controls')).toBeNull()
    expect(video.getAttribute('aria-label')).toBe('Ein Clip')
    expect(video.getAttribute('width')).toBe('1280')
    expect(video.getAttribute('height')).toBe('720')
    expect(container.querySelector('img')).toBeNull()
    expect(frameOf(container).getAttribute('data-aspect')).toBe('16/9')
    expect(play).toHaveBeenCalled()
  })

  // A video made since the app got its own file has an MP4 and an HLS rendition next to the WebM. The
  // browser plays the WebM and every still ignores the rest: none of those files is a picture.
  const everyFile = (): MediaItem['variants'] => [
    { variant: 'thumb', format: 'webp', width: 160, height: 90, url: '/media/vvv/thumb.webp' },
    { variant: 'small', format: 'webp', width: 480, height: 270, url: '/media/vvv/small.webp' },
    { variant: 'video', format: 'webm', width: 1280, height: 720, url: '/media/vvv/video.webm' },
    { variant: 'video', format: 'mp4', width: 1280, height: 720, url: '/media/vvv/video.mp4' },
    { variant: 'video', format: 'm3u8', width: 1280, height: 720, url: '/media/vvv/video.m3u8' },
    { variant: 'video', format: 'm4s', width: 1280, height: 720, url: '/media/vvv/video.m4s' },
  ]

  it('plays the WebM when the video also has an MP4 and a stream (counter: the app would pick the MP4)', () => {
    const { container } = renderPicture(<OfferPicture item={clip({ variants: everyFile() })} playVideo />)
    expect(container.querySelector('video')!.getAttribute('src')).toBe('/media/vvv/video.webm')
  })

  it('never takes a video file for a picture: the still is an image variant, whatever else the item has', () => {
    const { container } = renderPicture(<OfferPicture item={clip({ variants: everyFile() })} maxWidth={400} />)
    // Not playing, so the still: the smallest IMAGE at least 400 wide is not there, so the largest image.
    expect(container.querySelector('video')).toBeNull()
    expect(screen.getByRole('img').getAttribute('src')).toBe('/media/vvv/small.webp')
    // Counter: with only video files and no poster, there is no picture to take from them (the club's fallback).
    const only = everyFile().filter((v) => v.variant === 'video')
    renderPicture(<OfferPicture item={clip({ variants: only, posterUrl: null })} />)
    expect(screen.getAllByRole('img').at(-1)!.getAttribute('src')).toContain('offer-fallback')
  })

  it('keeps a video as its still unless asked to play it (counter: the default has not changed)', () => {
    const { container } = renderPicture(<OfferPicture item={clip()} />)
    expect(container.querySelector('video')).toBeNull()
    expect(screen.getByRole('img').getAttribute('src')).toBe('/media/vvv/poster.webp')
    expect(frameOf(container).getAttribute('data-aspect')).toBe('16/9')
    expect(play).not.toHaveBeenCalled()
  })

  it('still draws an image as an image', () => {
    const { container } = renderPicture(<OfferPicture item={item()} playVideo />)
    expect(container.querySelector('video')).toBeNull()
    expect(screen.getByRole('img').getAttribute('src')).toBe('/media/aaa/medium.webp')
    expect(frameOf(container).getAttribute('data-aspect')).toBe('16/9')
  })

  it('draws the still of a video that has no playable file', () => {
    const { container } = renderPicture(<OfferPicture item={clip({ variants: [] })} playVideo />)
    expect(container.querySelector('video')).toBeNull()
    expect(screen.getByRole('img').getAttribute('src')).toBe('/media/vvv/poster.webp')
    expect(frameOf(container).getAttribute('data-aspect')).toBe('16/9')
  })

  it('draws the club fallback for a video with no still and no playable file', () => {
    const { container } = renderPicture(<OfferPicture item={clip({ variants: [], posterUrl: null })} playVideo />)
    expect(container.querySelector('video')).toBeNull()
    expect(screen.getByRole('img').getAttribute('src')).toContain('offer-fallback')
  })

  it('does not play a video with nothing to go back to: a playable file but no still is not drawn as video', () => {
    // The server always makes a poster; if one were ever missing, a failure would have nothing to show.
    const { container } = renderPicture(<OfferPicture item={clip({ posterUrl: null })} playVideo />)
    expect(container.querySelector('video')).toBeNull()
    expect(screen.getByRole('img').getAttribute('src')).toContain('offer-fallback')
  })

  it('falls back to the still, not the club picture, when the browser cannot play the file', () => {
    const { container } = renderPicture(<OfferPicture item={clip()} playVideo />)
    fireEvent.error(container.querySelector('video')!)

    expect(container.querySelector('video')).toBeNull()
    expect(screen.getByRole('img').getAttribute('src')).toBe('/media/vvv/poster.webp')
    expect(frameOf(container).getAttribute('data-aspect')).toBe('16/9')

    // And only if the still fails too does the club's picture appear.
    fireEvent.error(screen.getByRole('img'))
    expect(screen.getByRole('img').getAttribute('src')).toContain('offer-fallback')
  })

  it('tries the next video again after a different asset arrives', () => {
    const { container, rerender } = renderPicture(<OfferPicture item={clip()} playVideo />)
    fireEvent.error(container.querySelector('video')!)
    expect(container.querySelector('video')).toBeNull()

    rerender(
      <LocaleProvider initialLocale="de">
        <OfferPicture item={clip({ assetId: '00000000-0000-4000-8000-0000000000c2', alt: 'Ein anderer Clip' })} playVideo />
      </LocaleProvider>,
    )
    expect(container.querySelector('video')).not.toBeNull()
    expect(container.querySelector('video')!.getAttribute('aria-label')).toBe('Ein anderer Clip')
  })

  it('passes `active` on, so a slide that is not in view does not play', () => {
    const { container, rerender } = renderPicture(<OfferPicture item={clip()} playVideo active={false} />)
    expect(container.querySelector('video')).not.toBeNull()
    expect(play).not.toHaveBeenCalled()

    rerender(
      <LocaleProvider initialLocale="de"><OfferPicture item={clip()} playVideo active /></LocaleProvider>,
    )
    expect(play).toHaveBeenCalledTimes(1)
  })
})

/**
 * Feature 051, User Story 10: a PORTRAIT video is shown whole in the offers' 16:9 frame (`object-contain`, the card's
 * colour at its sides) and everything else still fills it (`object-cover`). The class is decided by `videoFitOf` from the
 * DELIVERED file's shape, for the video and for its still alike. jsdom has no layout, so the class is what is asserted.
 */
describe('OfferPicture, a portrait video is shown whole', () => {
  beforeEach(() => {
    vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined)
    vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {})
  })
  afterEach(() => {
    cleanup()
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
    delete (window as { matchMedia?: unknown }).matchMedia
  })

  const files = (w: number, h: number): MediaItem['variants'] => [
    { variant: 'video', format: 'webm', width: w, height: h, url: '/media/vvv/video.webm' },
    { variant: 'video', format: 'mp4', width: w, height: h, url: '/media/vvv/video.mp4' },
  ]
  const clip = (own: [number, number], delivered: [number, number] | null = own): MediaItem => item({
    assetId: '00000000-0000-4000-8000-0000000000d1',
    kind: 'video', alt: 'Ein Clip', width: own[0], height: own[1], durationMs: 4000,
    variants: delivered ? files(delivered[0], delivered[1]) : [],
    posterUrl: '/media/vvv/poster.webp',
  })
  const classesOf = (el: Element | null) => (el?.getAttribute('class') ?? '').split(/\s+/)
  const fit = (el: Element | null) => (classesOf(el).includes('object-contain') ? 'contain' : classesOf(el).includes('object-cover') ? 'cover' : 'none')

  it('(1) plays a portrait video object-contain, and its still is object-contain too without playVideo', () => {
    const { container } = renderPicture(<OfferPicture item={clip([360, 640])} playVideo />)
    expect(classesOf(container.querySelector('video'))).toContain('object-contain')
    expect(classesOf(container.querySelector('video'))).not.toContain('object-cover')
    cleanup()
    const still = renderPicture(<OfferPicture item={clip([360, 640])} />)
    expect(still.container.querySelector('video')).toBeNull()
    expect(fit(screen.getByRole('img'))).toBe('contain')
  })

  it('(2) the phone case: stored 640×360, delivered 360×640 is contain (the stored frame would say cover)', () => {
    const { container } = renderPicture(<OfferPicture item={clip([640, 360], [360, 640])} playVideo />)
    expect(fit(container.querySelector('video'))).toBe('contain')
    // Counter: the same item with no delivered file has only its stored frame to go on, so it is cover.
    cleanup()
    const old = renderPicture(<OfferPicture item={clip([640, 360], null)} playVideo />)
    expect(fit(old.container.querySelector('img'))).toBe('cover')
  })

  it('(3) a landscape and a square video are cover, and a portrait PHOTO is cover (photos are never contain)', () => {
    expect(fit(renderPicture(<OfferPicture item={clip([1280, 720])} playVideo />).container.querySelector('video'))).toBe('cover')
    cleanup()
    expect(fit(renderPicture(<OfferPicture item={clip([1000, 1000])} playVideo />).container.querySelector('video'))).toBe('cover')
    cleanup()
    const portraitPhoto = item({ width: 640, height: 1000 })
    expect(fit(renderPicture(<OfferPicture item={portraitPhoto} />).container.querySelector('img'))).toBe('cover')
  })

  it('(4) a portrait video the browser cannot play falls back to a still that is still contain', () => {
    const { container } = renderPicture(<OfferPicture item={clip([360, 640])} playVideo />)
    fireEvent.error(container.querySelector('video')!)
    expect(container.querySelector('video')).toBeNull()
    expect(fit(screen.getByRole('img'))).toBe('contain')
    expect(screen.getByRole('img').getAttribute('src')).toBe('/media/vvv/poster.webp')
  })

  it('(5) under reduced motion a portrait video is the whole still: its element is contain, and nothing plays', () => {
    const query = { matches: true, media: '(prefers-reduced-motion: reduce)', addEventListener: () => {}, removeEventListener: () => {} }
    Object.defineProperty(window, 'matchMedia', { configurable: true, writable: true, value: () => query })
    const { container } = renderPicture(<OfferPicture item={clip([360, 640])} playVideo />)
    expect(fit(container.querySelector('video'))).toBe('contain')
    expect(HTMLMediaElement.prototype.play).not.toHaveBeenCalled()
    // Counter: the same stub on a landscape video is cover, so the class is not simply "contain under reduced motion".
    cleanup()
    expect(fit(renderPicture(<OfferPicture item={clip([1280, 720])} playVideo />).container.querySelector('video'))).toBe('cover')
  })

  it('(7) the club’s fallback is cover, with no item and for a failed still', () => {
    expect(fit(renderPicture(<OfferPicture item={null} />).container.querySelector('img'))).toBe('cover')
    cleanup()
    renderPicture(<OfferPicture item={clip([360, 640])} />)
    fireEvent.error(screen.getByRole('img'))
    expect(screen.getByRole('img').getAttribute('src')).toContain('offer-fallback')
    expect(fit(screen.getByRole('img'))).toBe('cover')
  })

  it('has one class map: fitClassOf agrees with FIT_CLASS, and no item at all is cover', () => {
    expect(fitClassOf(clip([360, 640]))).toBe(FIT_CLASS.contain)
    expect(fitClassOf(clip([1280, 720]))).toBe(FIT_CLASS.cover)
    expect(fitClassOf(null)).toBe(FIT_CLASS.cover)
    expect(fitClassOf(undefined)).toBe(FIT_CLASS.cover)
    expect(FIT_CLASS.contain).not.toBe(FIT_CLASS.cover)
  })
})
