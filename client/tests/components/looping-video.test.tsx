import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import type { MockInstance } from 'vitest'
import { render, screen, fireEvent, act, cleanup } from '@testing-library/react'
import { LoopingVideo } from '../../src/components/ui/LoopingVideo'
import { expectNoA11yViolations } from '../setup'

/**
 * Feature 051: the one place the web draws an ambient video (muted, looping, no controls, only while
 * it can be seen, and not at all under reduced motion).
 *
 * jsdom implements none of what decides whether it plays: `HTMLMediaElement.play/pause` exist and
 * log "not implemented", and there is no `IntersectionObserver`, no `matchMedia` and no layout. So this
 * file stands them in and asserts what the component DECIDES: whether it asked the element to play.
 * Each positive case is paired with the case that would still pass against a component that always
 * played, or never did.
 */

let play: MockInstance<() => Promise<void>>
let pause: MockInstance<() => void>
let consoleError: MockInstance<(...args: unknown[]) => void>

beforeEach(() => {
  play = vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined)
  pause = vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {})
  consoleError = vi.spyOn(console, 'error').mockImplementation(() => {})
})
afterEach(() => {
  // Unmount while the spies are still in place: the component pauses on unmount, and after the
  // restore below that would reach jsdom's real `pause` and log "not implemented".
  cleanup()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  delete (window as { matchMedia?: unknown }).matchMedia
})

const props = {
  src: '/media/abc/video.webm', poster: '/media/abc/poster.webp', label: 'A short clip', width: 1280, height: 720,
}
const video = () => screen.getByLabelText('A short clip') as HTMLVideoElement

/** An `IntersectionObserver` the test drives by hand. */
function stubObserver() {
  type Entry = { isIntersecting: boolean; intersectionRatio: number }
  const instances: FakeObserver[] = []
  class FakeObserver {
    observe = vi.fn()
    disconnect = vi.fn()
    unobserve = vi.fn()
    // Plain fields, not constructor parameter properties: the repo compiles with `erasableSyntaxOnly`.
    callback: (entries: Entry[]) => void
    options: { threshold: number }
    constructor(callback: (entries: Entry[]) => void, options: { threshold: number }) {
      this.callback = callback
      this.options = options
      instances.push(this)
    }
  }
  vi.stubGlobal('IntersectionObserver', FakeObserver)
  return {
    instances,
    report: (isIntersecting: boolean, intersectionRatio = isIntersecting ? 1 : 0) =>
      act(() => instances[instances.length - 1]!.callback([{ isIntersecting, intersectionRatio }])),
  }
}

/** A `matchMedia` whose answer, and its `change` event, the test drives by hand. */
function stubReducedMotion(initial: boolean) {
  const listeners = new Set<() => void>()
  const query = {
    matches: initial,
    media: '(prefers-reduced-motion: reduce)',
    addEventListener: (_type: string, listener: () => void) => { listeners.add(listener) },
    removeEventListener: (_type: string, listener: () => void) => { listeners.delete(listener) },
  }
  Object.defineProperty(window, 'matchMedia', { configurable: true, writable: true, value: () => query })
  return {
    listeners,
    set: (matches: boolean) => act(() => { query.matches = matches; listeners.forEach((l) => l()) }),
  }
}

describe('LoopingVideo', () => {
  it('is a bare muted, looping video: no controls, no autoplay attribute, nothing to press', () => {
    const { container } = render(<LoopingVideo {...props} />)
    const el = video()
    expect(el.loop).toBe(true)
    expect(el.muted).toBe(true)
    expect(el.hasAttribute('playsinline')).toBe(true)
    // The point of the feature: a control is a setting, and none is offered.
    expect(el.getAttribute('controls')).toBeNull()
    expect(el.getAttribute('autoplay')).toBeNull()
    expect(el.getAttribute('src')).toBe(props.src)
    expect(el.getAttribute('poster')).toBe(props.poster)
    expect(el.getAttribute('width')).toBe('1280')
    expect(el.getAttribute('height')).toBe('720')
    expect(el.hasAttribute('disablepictureinpicture')).toBe(true)
    // Counter: it draws nothing but the video (no ▶, no scrubber, no button of any kind).
    expect(screen.queryAllByRole('button')).toHaveLength(0)
    expect(container.children).toHaveLength(1)
  })

  it('fetches only metadata until it is the first picture on a page', () => {
    const { rerender } = render(<LoopingVideo {...props} />)
    expect(video().getAttribute('preload')).toBe('metadata')
    rerender(<LoopingVideo {...props} eager />)
    expect(video().getAttribute('preload')).toBe('auto')
  })

  it('plays while active and pauses when it stops being active', () => {
    const { rerender } = render(<LoopingVideo {...props} active />)
    expect(play).toHaveBeenCalledTimes(1)
    expect(pause).not.toHaveBeenCalled()

    rerender(<LoopingVideo {...props} active={false} />)
    expect(pause).toHaveBeenCalled()

    // And it comes back: a gallery paged away and back plays again.
    const playsBefore = play.mock.calls.length
    rerender(<LoopingVideo {...props} active />)
    expect(play.mock.calls.length).toBe(playsBefore + 1)
  })

  it('does not play at all while it is not active (counter to the case above)', () => {
    render(<LoopingVideo {...props} active={false} />)
    expect(play).not.toHaveBeenCalled()
  })

  it('pauses when it leaves the page', () => {
    const { unmount } = render(<LoopingVideo {...props} />)
    pause.mockClear()
    unmount()
    expect(pause).toHaveBeenCalled()
  })

  it('plays only while a quarter of it is on screen, and lets go of its observer on unmount', () => {
    const observer = stubObserver()
    const { unmount } = render(<LoopingVideo {...props} />)
    const created = observer.instances[0]!
    expect(created.observe).toHaveBeenCalledWith(video())
    expect(created.options.threshold).toBe(0.25)
    // Nothing has been reported yet, so nothing is known to be visible: it must not start by itself.
    expect(play).not.toHaveBeenCalled()

    observer.report(false)
    expect(play).not.toHaveBeenCalled()

    observer.report(true)
    expect(play).toHaveBeenCalledTimes(1)

    // `isIntersecting` is true for one visible pixel; a sliver is not being looked at.
    observer.report(true, 0.1)
    expect(pause).toHaveBeenCalled()
    const playsBefore = play.mock.calls.length
    observer.report(true, 0.6)
    expect(play.mock.calls.length).toBe(playsBefore + 1)

    expect(created.disconnect).not.toHaveBeenCalled()
    unmount()
    expect(created.disconnect).toHaveBeenCalledTimes(1)
  })

  it('never plays under reduced motion, and follows the setting if it changes while open', () => {
    const motion = stubReducedMotion(true)
    render(<LoopingVideo {...props} />)
    expect(play).not.toHaveBeenCalled()
    // The poster is then what is shown: the attribute is still there for the browser to draw.
    expect(video().getAttribute('poster')).toBe(props.poster)

    motion.set(false)
    expect(play).toHaveBeenCalledTimes(1)

    motion.set(true)
    expect(pause).toHaveBeenCalled()
  })

  it('plays when reduced motion is off (counter to the case above), and stops listening on unmount', () => {
    const motion = stubReducedMotion(false)
    const { unmount } = render(<LoopingVideo {...props} />)
    expect(play).toHaveBeenCalledTimes(1)
    expect(motion.listeners.size).toBe(1)
    unmount()
    expect(motion.listeners.size).toBe(0)
  })

  it('reports a file the browser cannot play, once, so the caller can fall back to its still', () => {
    const onUnplayable = vi.fn()
    render(<LoopingVideo {...props} onUnplayable={onUnplayable} />)
    expect(onUnplayable).not.toHaveBeenCalled()
    fireEvent.error(video())
    expect(onUnplayable).toHaveBeenCalledTimes(1)
  })

  it('does not mind an error with nobody listening', () => {
    render(<LoopingVideo {...props} />)
    expect(() => fireEvent.error(video())).not.toThrow()
  })

  it('ignores a play() that a pause raced, and logs any other refusal under its own name', async () => {
    play.mockRejectedValueOnce({ name: 'AbortError' })
    const { unmount } = render(<LoopingVideo {...props} />)
    await act(async () => {})
    expect(consoleError).not.toHaveBeenCalled()
    unmount()

    // Counter: a silent catch would pass the half above. Autoplay refused (low-power mode) is logged.
    const refusal = new DOMException('play() was refused', 'NotAllowedError')
    play.mockRejectedValueOnce(refusal)
    render(<LoopingVideo {...props} />)
    await act(async () => {})
    expect(consoleError).toHaveBeenCalledWith('LoopingVideo.play', refusal)
  })

  it('has no accessibility violations', async () => {
    const { container } = render(<LoopingVideo {...props} />)
    // `video-caption` is not disabled: a muted loop with no speech is not what it is for, and the run
    // below says whether axe agrees. If it ever does not, disable only that rule here, with this reason.
    await expectNoA11yViolations(container)
  })
})
