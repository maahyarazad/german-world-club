import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, fireEvent, cleanup, act } from '@testing-library/react'
import { LocaleProvider, useLocale } from '../../src/i18n/index'
import ThreadVideo from '../../src/member/threads/ThreadVideo'

/**
 * Feature 051, User Story 8: the Threads player is Video.js v10, and this file tests OUR wiring of it, not
 * the library: jsdom cannot render a real player (no media pipeline, no layout), and the real thing is
 * exercised in headless Chrome against the console's own policy (plan, R-videojs) and by the manual task T087.
 * The stand-ins render what the wiring should produce, so a prop that is dropped, renamed or inverted shows up here.
 */
vi.mock('@videojs/react/video', async () => {
  const React = await import('react')
  const VideoPlayer = ({ poster, children }: { poster?: string; children: React.ReactNode }) =>
    React.createElement('div', { 'data-testid': 'player', 'data-poster': poster ?? '' }, children)
  const VideoSkin = ({ style, children }: { style?: React.CSSProperties; children: React.ReactNode }) =>
    React.createElement('div', { 'data-testid': 'skin', style }, children)
  // The real `Video` forwards its ref to the <video> and consumes `fallback` (undefined = its own default, a link to
  // videojs.org inside the element). The stand-in records which of the three it was given, so that can be asserted.
  const Video = React.forwardRef<HTMLVideoElement, Record<string, unknown>>(function Video({ fallback, ...props }, ref) {
    const given = fallback === undefined ? 'library-default' : fallback === null ? 'none' : 'custom'
    return React.createElement('video', { ...props, 'data-fallback': given, ref })
  })
  return { VideoPlayer, VideoSkin, Video }
})

// The player's language (T083). `createI18n()` hands back the provider, so the stand-in records the `locale` it is
// given on every render. The `de` pack is a side-effect import: replaced by nothing, but the factory records that it
// was imported at all, which is what "the German labels are in the same chunk" means to a test.
const i18n = vi.hoisted(() => ({ locales: [] as string[], dePackImported: false }))
vi.mock('@videojs/react/i18n', async () => {
  const React = await import('react')
  return {
    createI18n: () => ({
      I18nProvider: ({ locale, children }: { locale: string; children: React.ReactNode }) => {
        i18n.locales.push(locale)
        return React.createElement('div', { 'data-testid': 'i18n', 'data-locale': locale }, children)
      },
    }),
  }
})
vi.mock('@videojs/react/i18n/locales/de/register', () => {
  i18n.dePackImported = true
  return {}
})

beforeEach(() => {
  i18n.locales = []
  vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {})
  vi.spyOn(console, 'error').mockImplementation(() => {})
})
afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

const props = (over: Partial<Parameters<typeof ThreadVideo>[0]> = {}) => ({
  src: '/media/c1/video.webm', poster: '/media/c1/poster.webp', label: 'Ein Clip', onUnplayable: () => {}, ...over,
})
const video = (container: HTMLElement) => container.querySelector('video')!
/** The player needs the console's locale context, as it has inside the app. */
const mount = (ui: React.ReactElement, initialLocale: 'de' | 'en' = 'de') =>
  render(<LocaleProvider initialLocale={initialLocale}>{ui}</LocaleProvider>)

describe('ThreadVideo wiring', () => {
  it('plays the file it is given, muted and inline, starting by itself because a press mounted it', () => {
    const { container } = mount(<ThreadVideo {...props()} />)
    const el = video(container)
    expect(el.getAttribute('src')).toBe('/media/c1/video.webm')
    expect(el.muted).toBe(true)
    expect(el.hasAttribute('playsinline')).toBe(true)
    expect(el.hasAttribute('autoplay')).toBe(true)
    expect(el.getAttribute('preload')).toBe('metadata')
  })

  it('neither loops nor draws native controls (counter: a post’s video ends, and the skin supplies the controls)', () => {
    const { container } = mount(<ThreadVideo {...props()} />)
    expect(video(container).hasAttribute('loop')).toBe(false)
    expect(video(container).hasAttribute('controls')).toBe(false)
  })

  it('gives the poster to the player and the label to the video', () => {
    const { container } = mount(<ThreadVideo {...props()} />)
    expect(screen.getByTestId('player').getAttribute('data-poster')).toBe('/media/c1/poster.webp')
    expect(video(container).getAttribute('aria-label')).toBe('Ein Clip')
    // Counter: a video with no still gives the player none, not the string "null".
    cleanup()
    mount(<ThreadVideo {...props({ poster: null })} />)
    expect(screen.getByTestId('player').getAttribute('data-poster')).toBe('')
  })

  it('fills its parent and letterboxes instead of cropping: 100% by 100% with object-fit contain', () => {
    mount(<ThreadVideo {...props()} />)
    const skin = screen.getByTestId('skin')
    expect(skin.style.width).toBe('100%')
    expect(skin.style.height).toBe('100%')
    expect(skin.style.getPropertyValue('--media-object-fit')).toBe('contain')
    // Counter: it is not the library's `cover` example.
    expect(skin.style.getPropertyValue('--media-object-fit')).not.toBe('cover')
  })

  it('never lets the library draw its default "not working?" link to another site', () => {
    // The real `Video` renders a videojs.org link inside the element unless `fallback` is null.
    const { container } = mount(<ThreadVideo {...props()} />)
    expect(video(container).getAttribute('data-fallback')).toBe('none')
    expect(video(container).getAttribute('data-fallback')).not.toBe('library-default')
    expect(container.querySelectorAll('a')).toHaveLength(0)
  })

  it('reports a file that cannot be played once, logs it the console’s way, and shows nothing itself', () => {
    const onUnplayable = vi.fn()
    const { container } = mount(<ThreadVideo {...props({ onUnplayable })} />)
    fireEvent.error(video(container))
    expect(onUnplayable).toHaveBeenCalledTimes(1)
    expect(console.error).toHaveBeenCalledWith('ThreadVideo.play', expect.anything())
    // Counter: nothing is reported while the file is fine.
    cleanup()
    const quiet = vi.fn()
    mount(<ThreadVideo {...props({ onUnplayable: quiet })} />)
    expect(quiet).not.toHaveBeenCalled()
  })

  it('pauses on unmount, so a post scrolled away or a page left stops playing', () => {
    const pause = vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {})
    const { unmount } = mount(<ThreadVideo {...props()} />)
    expect(pause).not.toHaveBeenCalled()
    unmount()
    expect(pause).toHaveBeenCalledTimes(1)
  })

  it('has the German pack in its own chunk, so the controls never flash English first', () => {
    expect(i18n.dePackImported).toBe(true)
  })

  it('speaks the interface’s language: "de" under a German console, "en" under an English one', () => {
    mount(<ThreadVideo {...props()} />, 'de')
    expect(screen.getByTestId('i18n').getAttribute('data-locale')).toBe('de')
    cleanup()
    mount(<ThreadVideo {...props()} />, 'en')
    expect(screen.getByTestId('i18n').getAttribute('data-locale')).toBe('en')
  })

  it('follows a language switch made while it is on screen (counter: it is not read once at load)', () => {
    let switchTo: (next: 'de' | 'en') => void = () => {}
    const Switcher = () => {
      switchTo = useLocale().setLocale
      return null
    }
    const { container } = mount(<><Switcher /><ThreadVideo {...props()} /></>, 'de')
    const before = video(container)
    expect(screen.getByTestId('i18n').getAttribute('data-locale')).toBe('de')
    act(() => switchTo('en'))
    expect(screen.getByTestId('i18n').getAttribute('data-locale')).toBe('en')
    act(() => switchTo('de'))
    expect(screen.getByTestId('i18n').getAttribute('data-locale')).toBe('de')
    // The same <video> went through both switches: the language re-rendered the player, it did not restart the
    // video (a remount would put a playing video back at 0:00).
    expect(video(container)).toBe(before)
  })
})
