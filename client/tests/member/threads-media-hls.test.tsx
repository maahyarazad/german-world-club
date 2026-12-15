import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import type { MockInstance } from 'vitest'
import { render, screen, fireEvent, cleanup, waitFor } from '@testing-library/react'
import type { MediaItem } from '@gwc/contracts/media'
import { LocaleProvider } from '../../src/i18n/index'
import { t as de } from '../../src/i18n/de'
import { MediaGrid } from '../../src/member/threads/MediaGrid'

/**
 * Feature 051, US7: a Threads video streams only when pressed, and through hls.js only where the
 * browser has no HLS of its own. hls.js is faked, and "loaded" counts the times a component asked for
 * it (see `streamed-video.test.tsx` for why it is counted where `default` is read): a feed that
 * downloaded a player per post on render is the failure this file exists to catch.
 */
const fake = vi.hoisted(() => ({ loaded: 0, instances: [] as { loadSource: MockInstance<(url: string) => void> }[] }))

vi.mock('hls.js', () => {
  class FakeHls {
    static isSupported = () => true
    static Events = { ERROR: 'hlsError' }
    static ErrorTypes = { NETWORK_ERROR: 'networkError', MEDIA_ERROR: 'mediaError' }
    loadSource = vi.fn()
    attachMedia = vi.fn()
    startLoad = vi.fn()
    recoverMediaError = vi.fn()
    destroy = vi.fn()
    constructor() { fake.instances.push(this) }
    on() {}
  }
  return {
    get default() {
      fake.loaded += 1
      return FakeHls
    },
  }
})

beforeEach(() => {
  fake.loaded = 0
  fake.instances = []
  vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined)
  vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {})
  // jsdom: no native HLS, so a browser like Chrome's.
  vi.spyOn(HTMLMediaElement.prototype, 'canPlayType').mockReturnValue('')
  vi.spyOn(console, 'error').mockImplementation(() => {})
})
afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

const settle = () => new Promise((resolve) => setTimeout(resolve, 25))

const clip = (n: number, withStream = true): MediaItem => ({
  assetId: `00000000-0000-4000-8000-00000000000${n}`,
  kind: 'video',
  alt: `Clip ${n}`,
  width: 1280,
  height: 720,
  durationMs: 4000,
  variants: [
    { variant: 'video', format: 'webm', width: 1280, height: 720, url: `/media/c${n}/video.webm` },
    { variant: 'video', format: 'mp4', width: 1280, height: 720, url: `/media/c${n}/video.mp4` },
    ...(withStream
      ? ([
          { variant: 'video', format: 'm3u8', width: 1280, height: 720, url: `/media/c${n}/video.m3u8` },
          { variant: 'video', format: 'm4s', width: 1280, height: 720, url: `/media/c${n}/video.m4s` },
        ] as const)
      : []),
  ],
  posterUrl: `/media/c${n}/poster.webp`,
})

const grid = (media: MediaItem[]) =>
  render(<LocaleProvider initialLocale="de"><MediaGrid media={media} /></LocaleProvider>)
const playButtons = () => screen.getAllByRole('button', { name: de.memberThreads.playVideo })

describe('Threads video, streamed on demand', () => {
  it('(a) renders a poster and a play button, no <video>, and loads nothing before the press', async () => {
    const { container } = grid([clip(1)])
    await settle()
    expect(container.querySelector('video')).toBeNull()
    expect(playButtons()).toHaveLength(1)
    expect(container.querySelector('img')!.getAttribute('src')).toBe('/media/c1/poster.webp')
    expect(fake.loaded).toBe(0)
    expect(fake.instances).toHaveLength(0)
  })

  it('(b) streams the playlist through hls.js when the video has one and the browser has MSE', async () => {
    const { container } = grid([clip(1)])
    fireEvent.click(playButtons()[0]!)
    await waitFor(() => expect(fake.instances).toHaveLength(1))
    expect(fake.instances[0]!.loadSource).toHaveBeenCalledWith('/media/c1/video.m3u8')
    const video = container.querySelector('video')!
    expect(video.getAttribute('poster')).toBe('/media/c1/poster.webp')
    expect(video.muted).toBe(true)
    expect(video.hasAttribute('controls')).toBe(true)
    // The poster button went away: the press replaced it.
    expect(screen.queryAllByRole('button', { name: de.memberThreads.playVideo })).toHaveLength(0)
  })

  it('(c) plays the progressive WebM, as before, when the video has no stream, and never loads hls.js', async () => {
    const { container } = grid([clip(1, false)])
    fireEvent.click(playButtons()[0]!)
    await waitFor(() => expect(container.querySelector('video')!.getAttribute('src')).toBe('/media/c1/video.webm'))
    expect(fake.loaded).toBe(0)
    expect(fake.instances).toHaveLength(0)
  })

  it('(c) does not start anything for a video with no playable file at all (counter: the button stays)', async () => {
    const { container } = grid([{ ...clip(1), variants: [] }])
    fireEvent.click(playButtons()[0]!)
    await settle()
    expect(container.querySelector('video')).toBeNull()
    expect(playButtons()).toHaveLength(1)
    expect(fake.loaded).toBe(0)
  })

  it('(d) puts only pictures in an image’s srcset, however many video files the item also has', () => {
    const image: MediaItem = {
      ...clip(1),
      kind: 'image',
      alt: 'Ein Foto',
      variants: [
        { variant: 'thumb', format: 'webp', width: 160, height: 90, url: '/media/p1/thumb.webp' },
        { variant: 'small', format: 'webp', width: 480, height: 270, url: '/media/p1/small.webp' },
        ...clip(1).variants,
      ],
      posterUrl: null,
    }
    const { container } = grid([image])
    const srcset = container.querySelector('img')!.getAttribute('srcset')!
    for (const extension of ['.m3u8', '.m4s', '.mp4', '.webm']) expect(srcset, extension).not.toContain(extension)
    // Counter: the srcset is not simply empty.
    expect(srcset).toContain('/media/p1/thumb.webp 160w')
    expect(srcset).toContain('/media/p1/small.webp 480w')
  })

  it('(e) five videos create no player until one is pressed, and pressing one creates exactly one', async () => {
    const { container } = grid([clip(1), clip(2), clip(3), clip(4), clip(5)])
    await settle()
    expect(playButtons()).toHaveLength(5)
    expect(container.querySelector('video')).toBeNull()
    expect(fake.loaded).toBe(0)
    expect(fake.instances).toHaveLength(0)

    fireEvent.click(playButtons()[2]!)
    await waitFor(() => expect(fake.instances).toHaveLength(1))
    await settle()
    expect(fake.instances).toHaveLength(1)
    expect(fake.instances[0]!.loadSource).toHaveBeenCalledWith('/media/c3/video.m3u8')
    // The other four are still posters.
    expect(playButtons()).toHaveLength(4)
    expect(container.querySelectorAll('video')).toHaveLength(1)
  })
})
