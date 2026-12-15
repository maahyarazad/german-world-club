import { describe, it, expect, afterEach, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { screen, waitFor } from '@testing-library/react'
import ConsoleRoutes from '../src/console/routes'
import AuthCard from '../src/auth/AuthCard'
import { de } from '../src/i18n/de'
import { drawWave, waveLine, WAVE_A, WAVE_B, WAVE_LINES } from '../src/auth/wave'
import { renderConsole, mockCapabilityFetch } from './helpers/console'

/**
 * The backdrop behind the sign-in family: a <canvas> wave (`auth/AuthWave.tsx`, drawn by `auth/wave.ts`) that
 * replaced `lg-screen-bg.webp` and its stylesheet. jsdom has no 2D context, so the drawing is checked with a
 * recording context, and the markup half checks the canvas is on the page, hidden from assistive tech and below `lg`.
 */
const SRC = resolve(import.meta.dirname, '../src')
const BACKDROP = 'gwc-auth-backdrop'

afterEach(() => vi.unstubAllGlobals())

describe('the wave', () => {
  const recorder = () => {
    const calls: string[] = []
    const ctx = new Proxy({} as Record<string, unknown>, {
      get: (target, name: string) => (name in target ? target[name] : (...args: unknown[]) => { calls.push(`${name}:${args.length}`) }),
      set: (target, name: string, value) => { target[name] = value; return true },
    })
    return { ctx: ctx as unknown as CanvasRenderingContext2D, calls, set: ctx as unknown as Record<string, unknown> }
  }

  it('strokes sixteen hairlines in the colour it is given, each one curve through every point', () => {
    const { ctx, calls, set } = recorder()
    drawWave(ctx, 1920, 1080, 'gold')
    expect(set.strokeStyle).toBe('gold')
    expect(calls.filter((c) => c.startsWith('stroke:'))).toHaveLength(WAVE_LINES)
    expect(calls.filter((c) => c.startsWith('bezierCurveTo:'))).toHaveLength(WAVE_LINES * (WAVE_A.length - 1))
  })

  it('has the lines cross near x = 1380 (the twist) and keeps them apart at the left edge and the right', () => {
    expect(WAVE_A.length).toBe(WAVE_B.length)
    // Compared by point index: the two extremes list their points in the same order, not at the same x.
    const gap = (k: number) => Math.abs(waveLine(0)[k]![1] - waveLine(WAVE_LINES - 1)[k]![1])
    expect(gap(6)).toBeLessThan(15) // x of about 1380: the twist
    // Counter-assertion: a family that never spread would pass the line above.
    expect(gap(8)).toBeGreaterThan(200) // near the right peak
  })

  it('covers the area like background-size: cover (scales by the larger ratio, centred)', () => {
    const { ctx, calls } = recorder()
    drawWave(ctx, 960, 1080, 'gold') // a tall area: height decides the scale, the sides are cropped
    expect(calls).toContain('translate:2')
    expect(calls).toContain('scale:2')
  })

  it('is no longer a picture: the console entry does not load the old stylesheet (the files stay on disk)', () => {
    // A commented-out import is how the picture is switched off; an active one would draw the webp under the canvas.
    const activeImports = (source: string) =>
      source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '').match(/import\s+['"][^'"]*auth-backdrop\.css['"]/g) ?? []
    expect(activeImports(readFileSync(resolve(SRC, 'konsole.tsx'), 'utf8'))).toEqual([])
    // Counter-assertion: the matcher does see an import that is switched on, and ignores one that is commented out.
    expect(activeImports(`import './styles/auth-backdrop.css'`)).toHaveLength(1)
    expect(activeImports(`// import './styles/auth-backdrop.css'`)).toEqual([])
  })
})

describe('AuthCard', () => {
  it('carries the backdrop class on its page element, over the plain ground it had before', () => {
    mockCapabilityFetch(null)
    renderConsole(<AuthCard title="Titel" />, { route: '/konsole/anmelden' })
    const main = screen.getByRole('main')
    expect(main).toHaveClass(BACKDROP)
    // The wave is drawn over the ground, never instead of it.
    expect(main).toHaveClass('bg-ground')
    // A canvas, decoration only, and shown from `lg` up like the picture it replaced.
    const canvas = main.querySelector('canvas')!
    expect(canvas).toHaveAttribute('aria-hidden', 'true')
    expect(canvas.className).toContain('hidden')
    expect(canvas.className).toContain('lg:block')
    expect(canvas.className).toContain('pointer-events-none')
  })
})

describe('every page in the sign-in family shows it', () => {
  /** Each route renders through the real route table, so a page that grew its own frame is caught. */
  const PAGES: { name: string; route: string; ready: () => HTMLElement }[] = [
    { name: 'sign-in', route: '/konsole/anmelden', ready: () => screen.getByRole('button', { name: de.signIn.submit }) },
    {
      name: 'forgot password',
      route: '/konsole/passwort',
      ready: () => screen.getByRole('button', { name: de.passwordReset.requestSubmit }),
    },
    {
      name: 'reset password',
      route: '/konsole/passwort?token=abc123',
      ready: () => screen.getByRole('heading', { level: 1, name: de.passwordReset.confirmTitle }),
    },
    {
      name: 'registration',
      route: '/konsole/registrieren',
      ready: () => screen.getByRole('heading', { level: 1, name: de.onboarding.detailsTitle }),
    },
  ]

  it.each(PAGES)('$name', async ({ route, ready }) => {
    mockCapabilityFetch(null)
    renderConsole(<ConsoleRoutes />, { route })
    await waitFor(() => expect(ready()).toBeInTheDocument())
    expect(screen.getByRole('main')).toHaveClass(BACKDROP)
  })

  it('and the rest of onboarding (mobile code, application status, profiling) is built on AuthCard too', () => {
    // These need a session or a challenge to reach, so what is asserted is the
    // property that gives them the backdrop: they use the shared frame and never
    // draw a page element of their own.
    for (const file of ['onboarding/VerifyMobile.tsx', 'onboarding/Application.tsx', 'onboarding/Profiling.tsx', 'onboarding/profiling/steps.tsx']) {
      const source = readFileSync(resolve(SRC, file), 'utf8')
      expect(source, file).toMatch(/import AuthCard from /)
      expect(source, file).not.toMatch(/<main[\s>]/)
    }
  })

  it('STILL notices a page that is not behind the backdrop — the check is not vacuous', () => {
    // The console shell is deliberately not one of these pages.
    expect(readFileSync(resolve(SRC, 'console/ConsoleShell.tsx'), 'utf8')).not.toContain(BACKDROP)
    expect(document.querySelector(`.${BACKDROP}`)).toBeNull()
  })
})
