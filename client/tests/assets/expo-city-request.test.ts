import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

/**
 * Feature 050 follow-up (FR-026): in the app, an Owner ticks several cities and sends one request.
 *
 * The app has no test runner, so this reads its source from here, as `expo-auth-screens.test.ts` does.
 * What it pins is what a typecheck cannot: that the Owner's selection goes through the several-city
 * endpoint exactly once, that "Request again" still uses the single one (a declined row is one city and
 * the 409 for it is meaningful), that the picker's multi mode is a checkbox list, and that the older
 * single-city call still exists for any code that uses it.
 */
const SRC = join(process.cwd(), '..', 'expo-client', 'german-world-club', 'src')
const read = (...parts: string[]) => readFileSync(join(SRC, ...parts), 'utf8')
const count = (source: string, pattern: RegExp) => (source.match(pattern) ?? []).length

describe('the Owner\'s city request in the app', () => {
  const screen = read('app', '(organisation)', 'cities.tsx')
  const picker = read('components', 'city-picker.tsx')
  const endpoints = read('api', 'endpoints.ts')

  it('sends the selection with ONE call to the several-city request', () => {
    expect(count(screen, /merchantApi\.requestCities\(/g)).toBe(1)
  })

  it('keeps the single request for "Request again" only', () => {
    expect(count(screen, /merchantApi\.requestCity\(/g)).toBe(1)
    // Counter-assertion: the single call is still defined, so older code paths keep working.
    expect(endpoints).toMatch(/requestCity:\s*\(cityId: string\)/)
  })

  it('posts the several-city request to its own path, with the ids in the body', () => {
    expect(endpoints).toMatch(/requestCities:\s*\(cityIds: string\[\]\)/)
    expect(endpoints).toContain("'/merchant/cities/requests'")
    expect(endpoints).toMatch(/body:\s*\{\s*cityIds\s*\}/)
  })

  it('renders the panel\'s picker as the multi-select, with a handler that ticks and unticks', () => {
    expect(screen).toMatch(/<CityPicker\b[^>]*\bmode="multi"/s)
    expect(screen).toMatch(/\bselectedIds=/)
    expect(screen).toMatch(/\bonToggle=/)
    // Counter-assertion: no single-select props left on the request panel's picker.
    const panelPicker = screen.slice(screen.indexOf('function PickList'))
    expect(panelPicker).not.toMatch(/\bonSelect=/)
  })

  it('has a multi mode in the picker that is a checkbox list, and still a radio list in single mode', () => {
    expect(picker).toMatch(/mode: 'multi'/)
    expect(picker).toMatch(/accessibilityRole=\{multi \? 'checkbox' : 'radio'\}/)
    expect(picker).toMatch(/checked: isSelected/)
  })

  it('draws the picker with StyleSheet, never an inline style object (the repository rule)', () => {
    expect(picker).not.toMatch(/style=\{\{/)
    expect(screen).not.toMatch(/style=\{\{/)
  })

  it('keeps Send disabled until something is ticked', () => {
    expect(screen).toMatch(/disabled=\{chosen\.length === 0\}/)
  })

  it('has the same notice words as the web page, in both languages of the app', () => {
    for (const locale of ['en.ts', 'de.ts']) {
      const catalogue = read('i18n', locale)
      for (const key of ['requestSelected', 'requestedMany', 'requestSkipped']) {
        expect(catalogue, `${locale} ${key}`).toMatch(new RegExp(`\\b${key}:`))
      }
    }
  })
})
