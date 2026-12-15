import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import type { MockInstance } from 'vitest'
import { render, screen, cleanup, waitFor } from '@testing-library/react'
import { StreamedVideo } from '../../src/components/ui/StreamedVideo'
import { expectNoA11yViolations } from '../setup'

/**
 * Feature 051, US7: the web's one streamed video. "Native first, hls.js second, the progressive file
 * last, one instance per element, destroyed with it."
 *
 * hls.js is replaced by a fake that records what it was asked, and its factory counts how often the
 * real module would have been loaded: "hls.js is never downloaded" is a promise about Safari and about
 * a post with no stream, and the only way to prove it is to count. Every positive case has the case that
 * would still pass against a component that always (or never) streamed.
 */
type Handler = (event: string, data: Record<string, unknown>) => void
interface FakeInstance {
  config: Record<string, unknown>
  loadSource: MockInstance<(url: string) => void>
  attachMedia: MockInstance<(media: HTMLMediaElement) => void>
  startLoad: MockInstance<() => void>
  recoverMediaError: MockInstance<() => void>
  destroy: MockInstance<() => void>
  emit: (data: Record<string, unknown>) => void
}

const fake = vi.hoisted(() => ({
  /**
   * How many times the component asked for hls.js. Counted where the component reads `default` off the
   * imported module, not in the factory: vitest runs a factory once and caches its result, so a counter
   * in it would only ever move for the first test to import, and "never loaded" would pass vacuously.
   */
  loaded: 0,
  supported: true,
  failImport: false,
  instances: [] as unknown[],
}))

vi.mock('hls.js', () => {
  class FakeHls {
    static isSupported = () => fake.supported
    static Events = { ERROR: 'hlsError' }
    static ErrorTypes = { NETWORK_ERROR: 'networkError', MEDIA_ERROR: 'mediaError', OTHER_ERROR: 'otherError' }
    config: Record<string, unknown>
    handler: Handler | null = null
    loadSource = vi.fn()
    attachMedia = vi.fn()
    startLoad = vi.fn()
    recoverMediaError = vi.fn()
    destroy = vi.fn()
    constructor(config: Record<string, unknown>) {
      this.config = config
      fake.instances.push(this)
    }
    on(_event: string, handler: Handler) { this.handler = handler }
    emit(data: Record<string, unknown>) { this.handler?.('hlsError', data) }
  }
  return {
    get default() {
      fake.loaded += 1
      // A blocked or offline chunk: the component reads this inside the same try as the import itself.
      if (fake.failImport) throw new Error('chunk blocked')
      return FakeHls
    },
  }
})

const instances = () => fake.instances as FakeInstance[]

const PLAYLIST = '/media/abc/video.m3u8'
const FALLBACK = '/media/abc/video.webm'
const props = {
  playlist: PLAYLIST, fallback: FALLBACK, poster: '/media/abc/poster.webp', label: 'A short clip', width: 1280, height: 720,
}
const video = () => screen.getByLabelText('A short clip') as HTMLVideoElement

let play: MockInstance<() => Promise<void>>
let canPlayType: MockInstance<(type: string) => CanPlayTypeResult>
let consoleError: MockInstance<(...args: unknown[]) => void>

beforeEach(() => {
  fake.loaded = 0
  fake.supported = true
  fake.failImport = false
  fake.instances = []
  play = vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined)
  vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {})
  // jsdom answers '' (cannot play) to everything, which is the "no native HLS" browser.
  canPlayType = vi.spyOn(HTMLMediaElement.prototype, 'canPlayType').mockReturnValue('')
  consoleError = vi.spyOn(console, 'error').mockImplementation(() => {})
})
afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

const settle = () => new Promise((resolve) => setTimeout(resolve, 25))

describe('StreamedVideo source selection', () => {
  it('(a) plays the progressive file when the asset has no stream, and never loads hls.js', async () => {
    render(<StreamedVideo {...props} playlist={null} />)
    await settle()
    expect(video().getAttribute('src')).toBe(FALLBACK)
    expect(fake.loaded).toBe(0)
    expect(instances()).toHaveLength(0)
    expect(play).toHaveBeenCalled()
  })

  it('(a) shows only the poster when there is neither a stream nor a file (counter: it sets no src at all)', async () => {
    render(<StreamedVideo {...props} playlist={null} fallback={null} />)
    await settle()
    expect(video().hasAttribute('src')).toBe(false)
    expect(video().getAttribute('poster')).toBe('/media/abc/poster.webp')
    expect(play).not.toHaveBeenCalled()
    expect(fake.loaded).toBe(0)
  })

  it('(b) gives a browser that plays HLS itself the playlist, and never loads hls.js', async () => {
    canPlayType.mockReturnValue('maybe')
    render(<StreamedVideo {...props} />)
    await settle()
    expect(video().getAttribute('src')).toBe(PLAYLIST)
    expect(canPlayType).toHaveBeenCalledWith('application/vnd.apple.mpegurl')
    expect(fake.loaded).toBe(0)
    expect(instances()).toHaveLength(0)
  })

  it('(c) streams through hls.js where only Media Source Extensions exist: one load, one attach, no src', async () => {
    render(<StreamedVideo {...props} />)
    await waitFor(() => expect(instances()).toHaveLength(1))
    const [hls] = instances()
    expect(hls!.loadSource).toHaveBeenCalledTimes(1)
    expect(hls!.loadSource).toHaveBeenCalledWith(PLAYLIST)
    expect(hls!.attachMedia).toHaveBeenCalledTimes(1)
    expect(hls!.attachMedia).toHaveBeenCalledWith(video())
    // Counter: the native branch was not taken, so the element has no `src` of its own (hls.js sets a blob).
    expect(video().hasAttribute('src')).toBe(false)
    expect(fake.loaded).toBe(1)
    // The two settings the page's policy and a short clip call for.
    expect(hls!.config).toMatchObject({ enableWorker: false, autoStartLoad: true })
    expect(play).toHaveBeenCalled()
  })

  it('(d) falls back to the progressive file when the browser can do neither', async () => {
    fake.supported = false
    render(<StreamedVideo {...props} />)
    await waitFor(() => expect(video().getAttribute('src')).toBe(FALLBACK))
    expect(instances()).toHaveLength(0)
    expect(fake.loaded).toBe(1) // counter: it did ask, which is how it learned the answer
  })
})

describe('StreamedVideo lifetime', () => {
  it('(e) destroys its instance exactly once when it unmounts', async () => {
    const { unmount } = render(<StreamedVideo {...props} />)
    await waitFor(() => expect(instances()).toHaveLength(1))
    const [hls] = instances()
    expect(hls!.destroy).not.toHaveBeenCalled()
    unmount()
    expect(hls!.destroy).toHaveBeenCalledTimes(1)
  })

  it('(e) replaces the instance when the playlist changes: the old one destroyed, one new one made', async () => {
    const { rerender } = render(<StreamedVideo {...props} />)
    await waitFor(() => expect(instances()).toHaveLength(1))
    rerender(<StreamedVideo {...props} playlist="/media/def/video.m3u8" />)
    await waitFor(() => expect(instances()).toHaveLength(2))
    const [first, second] = instances()
    expect(first!.destroy).toHaveBeenCalledTimes(1)
    expect(second!.destroy).not.toHaveBeenCalled()
    expect(second!.loadSource).toHaveBeenCalledWith('/media/def/video.m3u8')
  })

  it('(f) creates nothing when it unmounted while the chunk was loading', async () => {
    const { unmount } = render(<StreamedVideo {...props} />)
    unmount() // before the dynamic import has resolved
    await settle()
    expect(instances()).toHaveLength(0)
    // Counter: the same mount, kept, does make one (case (c)), so this is the guard and not a dead path.
    render(<StreamedVideo {...props} />)
    await waitFor(() => expect(instances()).toHaveLength(1))
  })
})

describe('StreamedVideo failures', () => {
  const fatal = (type: string) => ({ fatal: true, type, details: 'test' })

  it('(g) retries a fatal network error once, and on the second gives up for the progressive file', async () => {
    render(<StreamedVideo {...props} />)
    await waitFor(() => expect(instances()).toHaveLength(1))
    const [hls] = instances()

    hls!.emit(fatal('networkError'))
    expect(hls!.startLoad).toHaveBeenCalledTimes(1)
    expect(hls!.destroy).not.toHaveBeenCalled()
    expect(video().hasAttribute('src')).toBe(false)

    hls!.emit(fatal('networkError'))
    expect(hls!.startLoad).toHaveBeenCalledTimes(1) // not again
    expect(hls!.destroy).toHaveBeenCalledTimes(1)
    expect(video().getAttribute('src')).toBe(FALLBACK)
    expect(consoleError).toHaveBeenCalledWith('StreamedVideo.hls', expect.objectContaining({ fatal: true }))
  })

  it('(g) recovers a fatal media error once, and the other fatal kinds end the stream at once', async () => {
    render(<StreamedVideo {...props} />)
    await waitFor(() => expect(instances()).toHaveLength(1))
    const [hls] = instances()

    hls!.emit(fatal('mediaError'))
    expect(hls!.recoverMediaError).toHaveBeenCalledTimes(1)
    expect(hls!.destroy).not.toHaveBeenCalled()

    hls!.emit(fatal('otherError'))
    expect(hls!.recoverMediaError).toHaveBeenCalledTimes(1)
    expect(hls!.destroy).toHaveBeenCalledTimes(1)
    expect(video().getAttribute('src')).toBe(FALLBACK)
  })

  it('(g) neither retries nor gives up for a non-fatal error (counter), but still reports it', async () => {
    render(<StreamedVideo {...props} />)
    await waitFor(() => expect(instances()).toHaveLength(1))
    const [hls] = instances()
    hls!.emit({ fatal: false, type: 'networkError', details: 'fragLoadError' })
    expect(hls!.startLoad).not.toHaveBeenCalled()
    expect(hls!.recoverMediaError).not.toHaveBeenCalled()
    expect(hls!.destroy).not.toHaveBeenCalled()
    expect(video().hasAttribute('src')).toBe(false)
    expect(consoleError).toHaveBeenCalledWith('StreamedVideo.hls', expect.objectContaining({ fatal: false }))
  })

  it('(h) uses the progressive file, and says why, when the hls.js chunk cannot be loaded', async () => {
    fake.failImport = true
    render(<StreamedVideo {...props} />)
    await waitFor(() => expect(video().getAttribute('src')).toBe(FALLBACK))
    expect(consoleError).toHaveBeenCalledWith('StreamedVideo.import', expect.anything())
    expect(instances()).toHaveLength(0)
  })

  it('shows nothing about a failure on screen (the person sees the video, or the old file)', async () => {
    fake.failImport = true
    const { container } = render(<StreamedVideo {...props} />)
    await waitFor(() => expect(video().getAttribute('src')).toBe(FALLBACK))
    expect(container.textContent).toBe('')
    expect(container.querySelector('[role="alert"]')).toBeNull()
  })
})

describe('StreamedVideo element', () => {
  it('(i) is muted, with controls, inline, and keeps its poster and size', () => {
    render(<StreamedVideo {...props} className="cell" />)
    const el = video()
    expect(el.muted).toBe(true)
    expect(el.hasAttribute('controls')).toBe(true)
    expect(el.playsInline).toBe(true)
    expect(el.getAttribute('preload')).toBe('none')
    expect(el.getAttribute('poster')).toBe('/media/abc/poster.webp')
    expect(el.getAttribute('width')).toBe('1280')
    expect(el.getAttribute('height')).toBe('720')
    expect(el.className).toBe('cell')
    // Counter: it does not use the attribute that cannot be told to wait for hls.js.
    expect(el.hasAttribute('autoplay')).toBe(false)
    expect(el.loop).toBe(false)
  })

  it('(j) has no accessibility violations', async () => {
    const { container } = render(<StreamedVideo {...props} playlist={null} />)
    await expectNoA11yViolations(container)
  })
})
