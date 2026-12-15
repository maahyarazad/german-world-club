import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, fireEvent, cleanup, waitFor } from '@testing-library/react'
import type { MediaItem } from '@gwc/contracts/media'
import { LocaleProvider } from '../../src/i18n/index'
import { t as de } from '../../src/i18n/de'
import { MediaGrid } from '../../src/member/threads/MediaGrid'

/**
 * Feature 051, User Story 8: a Threads video is a poster and a ▶ until it is pressed, and only the press
 * loads the player (Video.js, in `ThreadVideo`) and the file. `ThreadVideo` is faked, and "loaded" counts the
 * times the module's `default` was read: reading it is what asking for the player means. A getter, not a
 * counter bumped inside the factory: Vitest caches a factory's result, so a counter in the factory body would
 * say "1" or "0" whatever the component did, and a test for "nothing is loaded before the press" would pass
 * against a feed that loaded a player per post on render.
 */
const fake = vi.hoisted(() => ({ loaded: 0, failImport: false, last: null as null | Record<string, unknown> }))

vi.mock('../../src/member/threads/ThreadVideo', async () => {
  const React = await import('react')
  const FakePlayer = (props: { src: string; poster: string | null; label: string; onUnplayable: () => void }) => {
    fake.last = props
    return React.createElement('div', {
      'data-testid': 'thread-video', 'data-src': props.src, 'data-poster': props.poster ?? '', 'data-label': props.label,
    }, React.createElement('button', { onClick: props.onUnplayable }, 'simulate-unplayable'))
  }
  return {
    get default() {
      if (fake.failImport) throw new Error('simulated chunk failure')
      fake.loaded += 1
      return FakePlayer
    },
  }
})

beforeEach(() => {
  fake.loaded = 0
  fake.failImport = false
  fake.last = null
  vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined)
  vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {})
  vi.spyOn(console, 'error').mockImplementation(() => {})
})
afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

const settle = () => new Promise((resolve) => setTimeout(resolve, 25))

type Files = readonly ('webm' | 'mp4' | 'm3u8' | 'm4s')[]
const clip = (n: number, files: Files = ['webm', 'mp4']): MediaItem => ({
  assetId: `00000000-0000-4000-8000-00000000000${n}`,
  kind: 'video',
  alt: `Clip ${n}`,
  width: 1280,
  height: 720,
  durationMs: 4000,
  variants: files.map((format) => ({ variant: 'video' as const, format, width: 1280, height: 720, url: `/media/c${n}/video.${format}` })),
  posterUrl: `/media/c${n}/poster.webp`,
})

const grid = (media: MediaItem[]) =>
  render(<LocaleProvider initialLocale="de"><MediaGrid media={media} /></LocaleProvider>)
const playButtons = () => screen.getAllByRole('button', { name: de.memberThreads.playVideo })

describe('Threads video, played on demand in Video.js', () => {
  it('(1) renders a poster and a play button, no <video>, and loads nothing before the press', async () => {
    const { container } = grid([clip(1)])
    await settle()
    expect(container.querySelector('video')).toBeNull()
    expect(container.querySelector('[src$=".webm"], [src$=".mp4"]')).toBeNull()
    expect(playButtons()).toHaveLength(1)
    expect(container.querySelector('img')!.getAttribute('src')).toBe('/media/c1/poster.webp')
    expect(fake.loaded).toBe(0)
  })

  it('(2) a press loads the player once and gives it the WebM, the poster and the alt', async () => {
    grid([clip(1)])
    fireEvent.click(playButtons()[0]!)
    const player = await screen.findByTestId('thread-video')
    expect(player.getAttribute('data-src')).toBe('/media/c1/video.webm')
    expect(player.getAttribute('data-poster')).toBe('/media/c1/poster.webp')
    expect(player.getAttribute('data-label')).toBe('Clip 1')
    expect(fake.loaded).toBe(1)
    // The poster button went away: the press replaced it.
    expect(screen.queryAllByRole('button', { name: de.memberThreads.playVideo })).toHaveLength(0)
  })

  it('(3) plays the MP4 when that is all the video has (counter: the WebM is not hard-coded)', async () => {
    grid([clip(1, ['mp4'])])
    fireEvent.click(playButtons()[0]!)
    expect((await screen.findByTestId('thread-video')).getAttribute('data-src')).toBe('/media/c1/video.mp4')
  })

  it('(4) is never given a playlist or a fragment file, even when the video also has them (FR-021)', async () => {
    grid([clip(1, ['m3u8', 'webm', 'm4s', 'mp4'])])
    fireEvent.click(playButtons()[0]!)
    const src = (await screen.findByTestId('thread-video')).getAttribute('data-src')!
    expect(src).toBe('/media/c1/video.webm')
    expect(src).not.toMatch(/\.(m3u8|m4s)$/)
    // Counter: a video that has ONLY the stream files has nothing to play, and the player is not asked for.
    cleanup()
    fake.loaded = 0
    grid([clip(1, ['m3u8', 'm4s'])])
    fireEvent.click(playButtons()[0]!)
    await settle()
    expect(screen.queryByTestId('thread-video')).toBeNull()
    expect(fake.loaded).toBe(0)
  })

  it('(5) falls back to the browser’s own <video controls muted> with the same file when the player cannot load', async () => {
    fake.failImport = true
    const { container } = grid([clip(1)])
    fireEvent.click(playButtons()[0]!)
    await waitFor(() => expect(container.querySelector('video')).not.toBeNull())
    const video = container.querySelector('video')!
    expect(video.getAttribute('src')).toBe('/media/c1/video.webm')
    expect(video.hasAttribute('controls')).toBe(true)
    expect(video.muted).toBe(true)
    expect(video.getAttribute('poster')).toBe('/media/c1/poster.webp')
    expect(video.getAttribute('aria-label')).toBe('Clip 1')
    expect(console.error).toHaveBeenCalledWith('MediaGrid.loadPlayer', expect.any(Error))
    expect(screen.queryByTestId('thread-video')).toBeNull()
  })

  it('(6) an unplayable file puts the poster and ▶ back, and a second press tries again', async () => {
    grid([clip(1)])
    fireEvent.click(playButtons()[0]!)
    fireEvent.click(await screen.findByText('simulate-unplayable'))
    await waitFor(() => expect(playButtons()).toHaveLength(1))
    expect(screen.queryByTestId('thread-video')).toBeNull()
    fireEvent.click(playButtons()[0]!)
    expect(await screen.findByTestId('thread-video')).toBeTruthy()
  })

  it('(6b) the native fallback’s own error puts the poster back too, and logs it', async () => {
    fake.failImport = true
    const { container } = grid([clip(1)])
    fireEvent.click(playButtons()[0]!)
    await waitFor(() => expect(container.querySelector('video')).not.toBeNull())
    fireEvent.error(container.querySelector('video')!)
    await waitFor(() => expect(playButtons()).toHaveLength(1))
    expect(console.error).toHaveBeenCalledWith('MediaGrid.nativeVideo', expect.anything())
  })

  it('(7) does not start anything for a video with no playable file (counter: the button stays)', async () => {
    const { container } = grid([{ ...clip(1), variants: [] }])
    fireEvent.click(playButtons()[0]!)
    await settle()
    expect(container.querySelector('video')).toBeNull()
    expect(screen.queryByTestId('thread-video')).toBeNull()
    expect(playButtons()).toHaveLength(1)
    expect(fake.loaded).toBe(0)
  })

  it('(7b) a second press while the player is loading does not start a second load', async () => {
    grid([clip(1)])
    const button = playButtons()[0]!
    fireEvent.click(button)
    fireEvent.click(button)
    await screen.findByTestId('thread-video')
    expect(fake.loaded).toBe(1)
  })

  it('(8) a photo renders an image and no play button, and puts only pictures in its srcset', () => {
    const image: MediaItem = {
      ...clip(1, ['webm', 'mp4', 'm3u8', 'm4s']),
      kind: 'image',
      alt: 'Ein Foto',
      variants: [
        { variant: 'thumb', format: 'webp', width: 160, height: 90, url: '/media/p1/thumb.webp' },
        { variant: 'small', format: 'webp', width: 480, height: 270, url: '/media/p1/small.webp' },
        ...clip(1, ['webm', 'mp4', 'm3u8', 'm4s']).variants,
      ],
      posterUrl: null,
    }
    const { container } = grid([image])
    expect(screen.queryAllByRole('button', { name: de.memberThreads.playVideo })).toHaveLength(0)
    const srcset = container.querySelector('img')!.getAttribute('srcset')!
    for (const extension of ['.m3u8', '.m4s', '.mp4', '.webm']) expect(srcset, extension).not.toContain(extension)
    // Counter: the srcset is not simply empty.
    expect(srcset).toContain('/media/p1/thumb.webp 160w')
    expect(srcset).toContain('/media/p1/small.webp 480w')
  })

  it('(9) five videos load no player until one is pressed, and pressing one loads exactly one', async () => {
    const { container } = grid([clip(1), clip(2), clip(3), clip(4), clip(5)])
    await settle()
    expect(playButtons()).toHaveLength(5)
    expect(container.querySelector('video')).toBeNull()
    expect(fake.loaded).toBe(0)

    fireEvent.click(playButtons()[2]!)
    expect((await screen.findByTestId('thread-video')).getAttribute('data-src')).toBe('/media/c3/video.webm')
    await settle()
    expect(screen.getAllByTestId('thread-video')).toHaveLength(1)
    // The other four are still posters.
    expect(playButtons()).toHaveLength(4)
  })
})
