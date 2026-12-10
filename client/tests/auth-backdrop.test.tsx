import { describe, it, expect, afterEach, vi } from 'vitest'
import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { screen, waitFor } from '@testing-library/react'
import ConsoleRoutes from '../src/console/routes'
import AuthCard from '../src/auth/AuthCard'
import { de } from '../src/i18n/de'
import { renderConsole, mockCapabilityFetch } from './helpers/console'

/**
 * The backdrop behind the sign-in family (`styles/auth-backdrop.css`).
 *
 * jsdom applies no stylesheet, so the markup half asserts the class that carries
 * the picture is on the page, and the stylesheet half READS the file: a test that
 * only looked at the class would pass against an empty stylesheet, and one that
 * only looked at the stylesheet would pass while a page stopped using it.
 */
const SRC = resolve(import.meta.dirname, '../src')
const css = readFileSync(resolve(SRC, 'styles/auth-backdrop.css'), 'utf8')
const BACKDROP = 'gwc-auth-backdrop'

afterEach(() => vi.unstubAllGlobals())

/** The body of the first `@media (...)` block, and what is left of the file outside it. */
function splitMedia(source: string): { query: string; inside: string; outside: string } {
  const at = source.indexOf('@media')
  if (at < 0) throw new Error('no @media block')
  const open = source.indexOf('{', at)
  let depth = 1
  let i = open + 1
  while (depth > 0 && i < source.length) {
    if (source[i] === '{') depth += 1
    if (source[i] === '}') depth -= 1
    i += 1
  }
  return {
    query: source.slice(at, open).trim(),
    inside: source.slice(open + 1, i - 1),
    outside: source.slice(0, at) + source.slice(i),
  }
}

/** The file's comments hold the words "background" and "url()", so strip them before looking for declarations. */
const withoutComments = (source: string) => source.replace(/\/\*[\s\S]*?\*\//g, '')

describe('the stylesheet', () => {
  const { query, inside, outside } = splitMedia(withoutComments(css))

  it('paints lg-screen-bg.webp, and that file exists', () => {
    expect(inside).toMatch(/background-image:\s*url\(['"]?\.\.\/assets\/lg-screen-bg\.webp['"]?\)/)
    expect(existsSync(resolve(SRC, 'assets/lg-screen-bg.webp'))).toBe(true)
  })

  it('does so from Tailwind\'s lg breakpoint (64rem) up, so a phone never downloads it', () => {
    expect(query).toBe('@media (min-width: 64rem)')
    // Counter-assertion: the same picture declared outside the query would be
    // fetched on every screen, and the test above would still pass.
    expect(outside).not.toMatch(/url\(/)
    expect(outside).not.toMatch(/background-image/)
  })

  it('covers the page, centred, without tiling', () => {
    expect(inside).toMatch(/background-size:\s*cover/)
    expect(inside).toMatch(/background-position:\s*center/)
    expect(inside).toMatch(/background-repeat:\s*no-repeat/)
  })

  it('selects the class AuthCard carries', () => {
    expect(inside).toContain(`.${BACKDROP}`)
  })

  it('is loaded by the console entry — a stylesheet nobody imports draws nothing', () => {
    expect(readFileSync(resolve(SRC, 'konsole.tsx'), 'utf8')).toMatch(/import\s+['"]\.\/styles\/auth-backdrop\.css['"]/)
  })
})

describe('AuthCard', () => {
  it('carries the backdrop class on its page element, over the plain ground it had before', () => {
    mockCapabilityFetch(null)
    renderConsole(<AuthCard title="Titel" />, { route: '/konsole/anmelden' })
    const main = screen.getByRole('main')
    expect(main).toHaveClass(BACKDROP)
    // The picture is laid over the ground, never instead of it.
    expect(main).toHaveClass('bg-ground')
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
