import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, fireEvent, cleanup } from '@testing-library/react'
import { LocaleProvider, useLocale } from '../../src/i18n/index'
import ThreadVideo from '../../src/member/threads/ThreadVideo'
import React, { act } from 'react'

/**
 * Feature 051, User Story 8: the Threads player is built from Video.js's own parts (player, media element,
 * MuteButton, PlayButton as the replay), none of it hand-rolled. jsdom cannot run the real library, so stand-ins
 * render what OUR wiring should produce; the real parts were exercised in headless Chrome (plan, R-videojs).
 */
const seen = vi.hoisted(() => ({ locales: [] as string[], dePack: false, playerProps: [] as Record<string, unknown>[] }))

vi.mock('@videojs/react', async () => {
  const React = await import('react')
  const state = { ended: false, muted: true }
  return {
    Container: ({ children, className }: { children: React.ReactNode; className?: string }) =>
      React.createElement('div', { className, 'data-testid': 'container' }, children),
    PlayButton: ({ render }: { render: (p: object, s: object) => React.ReactElement }) =>
      render({ 'aria-label': 'Replay', type: 'button' }, { ended: (globalThis as { __ended?: boolean }).__ended ?? state.ended }),
    MuteButton: ({ render }: { render: (p: object, s: object) => React.ReactElement }) =>
      render({ 'aria-label': 'Mute', type: 'button' }, { muted: true }),
    createI18n: () => ({
      I18nProvider: ({ locale, children }: { locale: string; children: React.ReactNode }) => {
        seen.locales.push(locale)
        return React.createElement('div', { 'data-testid': 'i18n', 'data-locale': locale }, children)
      },
    }),
  }
})
vi.mock('@videojs/react/video', async () => {
  const React = await import('react')
  const VideoPlayer = (props: { children: React.ReactNode } & Record<string, unknown>) => {
    seen.playerProps.push(props)
    return React.createElement('div', { 'data-testid': 'player' }, props.children)
  }
  const Video = React.forwardRef<HTMLVideoElement, Record<string, unknown>>(function Video({ fallback, ...props }, ref) {
    return React.createElement('video', { ...props, 'data-fallback': fallback === null ? 'none' : 'other', ref })
  })
  return { VideoPlayer, Video }
})
vi.mock('@videojs/react/icons', async () => {
  const React = await import('react')
  const icon = (name: string) => () => React.createElement('svg', { 'data-icon': name })
  return { RestartIcon: icon('restart'), VolumeHighIcon: icon('high'), VolumeOffIcon: icon('off') }
})
vi.mock('@videojs/react/i18n/locales/de/register', () => {
  seen.dePack = true
  return {}
})

beforeEach(() => {
  seen.locales = []
  seen.playerProps = []
  delete (globalThis as { __ended?: boolean }).__ended
  vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {})
  vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined)
  vi.spyOn(console, 'error').mockImplementation(() => {})
})
afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

const props = (over: Partial<Parameters<typeof ThreadVideo>[0]> = {}) => ({
  src: '/media/c1/video.webm', poster: '/media/c1/poster.webp', label: 'Ein Clip', onUnplayable: () => {}, ...over,
})
const mount = (over = {}, locale: 'de' | 'en' = 'de') =>
  render(<LocaleProvider initialLocale={locale}><ThreadVideo {...props(over)} /></LocaleProvider>)
const video = (c: HTMLElement) => c.querySelector('video')!

describe('ThreadVideo', () => {
  it('plays the file it is given, muted, inline and by itself, with the poster on the media element', () => {
    const { container } = mount()
    const el = video(container)
    expect(el.getAttribute('src')).toBe('/media/c1/video.webm')
    expect(el.muted).toBe(true)
    expect(el.hasAttribute('playsinline')).toBe(true)
    expect(el.hasAttribute('autoplay')).toBe(true)
    expect(el.getAttribute('poster')).toBe('/media/c1/poster.webp')
    expect(el.getAttribute('aria-label')).toBe('Ein Clip')
    expect(el.className).toContain('object-contain')
  })

  it('does not give the poster to the player (it is the element’s own), and plays once with no native controls', () => {
    const { container } = mount()
    expect(seen.playerProps.every((p) => p.poster === undefined)).toBe(true)
    expect(video(container).hasAttribute('loop')).toBe(false)
    expect(video(container).hasAttribute('controls')).toBe(false)
    // Counter: a video with no still has no poster attribute, not the string "null".
    cleanup()
    expect(video(mount({ poster: null }).container).hasAttribute('poster')).toBe(false)
  })

  it('uses the library’s mute button, and keeps its videojs.org link out', () => {
    const { container } = mount()
    expect(screen.getByRole('button', { name: 'Mute' })).toBeTruthy()
    expect(video(container).getAttribute('data-fallback')).toBe('none')
    expect(container.querySelectorAll('a')).toHaveLength(0)
  })

  it('shows the replay play-button only once the video has ended (counter: hidden before)', () => {
    const { container } = mount()
    const replay = container.querySelector<HTMLButtonElement>('button[aria-label="Replay"]')!
    expect(replay.hidden).toBe(true)
    cleanup()
    ;(globalThis as { __ended?: boolean }).__ended = true
    const ended = mount().container.querySelector<HTMLButtonElement>('button[aria-label="Replay"]')!
    expect(ended.hidden).toBe(false)
    expect(ended.querySelector('[data-icon="restart"]')).not.toBeNull()
  })

  it('speaks the interface language, follows a switch, and has the German pack in its chunk', () => {
    expect(seen.dePack).toBe(true)
    mount({}, 'en')
    expect(screen.getByTestId('i18n').getAttribute('data-locale')).toBe('en')
    cleanup()
    let switchTo: (l: 'de' | 'en') => void = () => {}
    const Switcher = () => { switchTo = useLocale().setLocale; return null }
    render(<LocaleProvider initialLocale="de"><Switcher /><ThreadVideo {...props()} /></LocaleProvider>)
    expect(screen.getByTestId('i18n').getAttribute('data-locale')).toBe('de')
    act(() => switchTo('en'))
    expect(screen.getByTestId('i18n').getAttribute('data-locale')).toBe('en')
  })

  it('reports a file that cannot be played once, logged the console’s way', () => {
    const onUnplayable = vi.fn()
    const { container } = mount({ onUnplayable })
    fireEvent.error(video(container))
    expect(onUnplayable).toHaveBeenCalledTimes(1)
    expect(console.error).toHaveBeenCalledWith('ThreadVideo.play', expect.anything())
  })

  it('plays on mount and pauses on unmount, and survives StrictMode’s mount-cleanup-mount (video was stuck paused)', () => {
    const play = vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined)
    const pause = vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {})
    const { unmount } = mount()
    expect(play).toHaveBeenCalledTimes(1)
    expect(pause).not.toHaveBeenCalled()
    unmount()
    expect(pause).toHaveBeenCalledTimes(1)
    // StrictMode runs setup, cleanup, setup: every cleanup pause is followed by a play, so it ends playing.
    play.mockClear()
    pause.mockClear()
    render(<React.StrictMode><LocaleProvider initialLocale="de"><ThreadVideo {...props()} /></LocaleProvider></React.StrictMode>)
    expect(play).toHaveBeenCalledTimes(2)
    expect(pause).toHaveBeenCalledTimes(1)
    expect(play.mock.invocationCallOrder.at(-1)!).toBeGreaterThan(pause.mock.invocationCallOrder[0]!)
  })
})
