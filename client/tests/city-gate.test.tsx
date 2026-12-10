import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest'
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react'
import { PROBLEMS } from '@gwc/contracts/errors'
import type { City } from '@gwc/contracts/cities'
import ConsoleRoutes from '../src/console/routes'
import CityPicker from '../src/components/CityPicker'
import { groupCitiesByRegion, matchesCity } from '@gwc/contracts/cities'
import { LocaleProvider } from '../src/i18n/index'
import { resetCityCatalogue } from '../src/lib/cities'
import { de } from '../src/i18n/de'
import { renderConsole, mockCapabilityFetch, memberSnapshot } from './helpers/console'
import type { RouteHandler } from './helpers/console'

/**
 * Feature 050, US1: the city step.
 *
 * `city-required` is a refusal the console answers by showing the selection screen
 * instead of the member area, for exactly as long as the Member has no city, and the
 * choice reaches the server with the facts it was shown (`confirm`), never with a date
 * the client worked out. The picker is tested on its own as well, because the same
 * component serves the swap, the merchant request and the offer editor later.
 */

const t = de.city

const json = (body: unknown, status = 200) => ({ body: JSON.stringify(body), status })
const refusal = (problem: { type: string; title: string; status: number }) => ({
  body: JSON.stringify(problem),
  status: problem.status,
  headers: { 'content-type': 'application/problem+json' },
})

const city = (id: string, name: string, countryName: string, region: City['region'], sortOrder: number): City => ({
  id, name, countryName, countryCode: id.slice(-2).toUpperCase(), region, sortOrder,
})
// Deliberately NOT in region order, so the grouping test proves the picker orders regions itself.
const CATALOGUE: City[] = [
  city('dubai-ae', 'Dubai', 'United Arab Emirates', 'middle-east', 146),
  city('new-york-city-us', 'New York City', 'United States', 'north-central-america', 1),
  city('sao-paulo-br', 'São Paulo', 'Brazil', 'latin-america-caribbean', 46),
  city('berlin-de', 'Berlin', 'Germany', 'europe', 101),
  city('munich-de', 'Munich', 'Germany', 'europe', 100),
  city('istanbul-tr', 'Istanbul', 'Türkiye', 'europe', 128),
]

const NEXT_WINDOW = '2027-01-01'
const noCity = { city: null, chosenAt: null, canChange: true, reason: null, nextWindowOn: NEXT_WINDOW, openRecords: [] }

beforeEach(() => resetCityCatalogue())
afterEach(() => vi.unstubAllGlobals())

/** A server that has a Member with no city until the PUT succeeds, then lets them in. */
function server({ put, catalogue }: { put?: RouteHandler; catalogue?: RouteHandler } = {}) {
  let placed = false
  const requests: Array<{ path: string; body: unknown }> = []
  const record = (path: string, handler: RouteHandler): RouteHandler => async (options) => {
    requests.push({ path, body: options.body ? JSON.parse(String(options.body)) : undefined })
    return handler(options)
  }
  const fetchMock = mockCapabilityFetch(null, {
    extraRoutes: {
      '/auth/me': () => (placed ? json(memberSnapshot()) : refusal(PROBLEMS.CITY_REQUIRED)),
      '/member/city-catalogue': catalogue ?? (() => json({ cities: CATALOGUE })),
      '/member/city': record('/member/city', async (options) => {
        if (options.method === 'PUT') {
          const result = await (put ?? (() => json({})))(options)
          if ((result.status ?? 200) < 300) placed = true
          return result
        }
        return json(placed ? { ...noCity, city: { id: 'dubai-ae', name: 'Dubai', countryName: 'United Arab Emirates' } } : noCity)
      }),
      '/auth/sign-out': () => json({}),
    },
  })
  return { fetchMock, requests, place: () => { placed = true } }
}

const open = (route = '/konsole/mitglied/threads') => renderConsole(<ConsoleRoutes />, { route })

describe('the city gate (web)', () => {
  it('shows the city step instead of the member area when the server says city-required', async () => {
    server()
    open()
    expect(await screen.findByRole('heading', { name: t.gate.title })).toBeInTheDocument()
    expect(screen.queryByText(de.portals.member)).not.toBeInTheDocument()
    // Sign-out is the only other control a Member without a city has.
    expect(await screen.findByRole('button', { name: t.gate.signOut })).toBeInTheDocument()
  })

  it('shows the same screen for any typed member address, not a page of refusals', async () => {
    server()
    open('/konsole/mitglied/marktplatz')
    expect(await screen.findByRole('heading', { name: t.gate.title })).toBeInTheDocument()
  })

  it('shows the loader, and no list and no "nothing matches", while the catalogue loads', async () => {
    server({ catalogue: () => new Promise(() => {}) })
    open('/konsole/stadt')
    expect(await screen.findByRole('status')).toBeInTheDocument()
    expect(screen.queryByRole('radio')).not.toBeInTheDocument()
    expect(screen.queryByText(t.noMatches)).not.toBeInTheDocument()
  })

  it('offers a retry when the catalogue fails to load, and the retry loads it', async () => {
    let fail = true
    server({ catalogue: () => (fail ? json({ type: PROBLEMS.INTERNAL.type, title: 'x', status: 500 }, 500) : json({ cities: CATALOGUE })) })
    open('/konsole/stadt')
    expect(await screen.findByText(t.gate.loadFailed)).toBeInTheDocument()
    fail = false
    fireEvent.click(screen.getByRole('button', { name: t.gate.retry }))
    expect(await screen.findAllByRole('radio')).toHaveLength(CATALOGUE.length)
  })

  it('sends the choice with what the Member was shown, then continues to the member area', async () => {
    const { requests } = server()
    open('/konsole/stadt')
    fireEvent.click(await screen.findByRole('radio', { name: /Dubai/ }))

    // The confirmation says the choice uses this month's change (FR-005) before it is spent.
    expect(await screen.findByText(t.firstChoice.confirm)).toBeInTheDocument()
    expect(requests.some((r) => r.body !== undefined)).toBe(false)

    fireEvent.click(screen.getByRole('button', { name: /Dubai/ }))
    await waitFor(() => expect(requests.find((r) => r.body !== undefined)).toBeDefined())
    expect(requests.find((r) => r.body !== undefined)?.body).toEqual({
      cityId: 'dubai-ae',
      confirm: { fromCityId: null, nextWindowOn: NEXT_WINDOW },
    })
    expect((await screen.findAllByText(de.portals.member)).length).toBeGreaterThan(0)
    expect(screen.queryByRole('heading', { name: t.gate.title })).not.toBeInTheDocument()
  })

  it('lets the Member go back and choose another city before anything is sent', async () => {
    const { requests } = server()
    open('/konsole/stadt')
    fireEvent.click(await screen.findByRole('radio', { name: /Berlin/ }))
    fireEvent.click(await screen.findByRole('button', { name: t.gate.chooseAnother }))
    expect(await screen.findAllByRole('radio')).toHaveLength(CATALOGUE.length)
    expect(requests.some((r) => r.body !== undefined)).toBe(false)
  })

  it('stays on the confirmation with a generic message when the save fails — the counter-assertion', async () => {
    server({ put: () => json({ type: PROBLEMS.INTERNAL.type, title: 'x', status: 500 }, 500) })
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {})
    open('/konsole/stadt')
    fireEvent.click(await screen.findByRole('radio', { name: /Berlin/ }))
    fireEvent.click(await screen.findByRole('button', { name: /Berlin/ }))
    expect(await screen.findByText(t.gate.saveFailed)).toBeInTheDocument()
    // Not let in, and the failure went to the console the project's way.
    expect(screen.queryByText(de.portals.member)).not.toBeInTheDocument()
    expect(logged).toHaveBeenCalledWith('CitySelection.apply', expect.anything())
    logged.mockRestore()
  })

  it('continues as signed in when the city was set on another device a moment ago', async () => {
    const harness = server({
      put: () => {
        harness.place()
        return refusal(PROBLEMS.CITY_UNCHANGED)
      },
    })
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {})
    open('/konsole/stadt')
    fireEvent.click(await screen.findByRole('radio', { name: /Dubai/ }))
    fireEvent.click(await screen.findByRole('button', { name: /Dubai/ }))
    expect((await screen.findAllByText(de.portals.member)).length).toBeGreaterThan(0)
    logged.mockRestore()
  })

  it('sends a Member who already has a city away from the city address', async () => {
    mockCapabilityFetch(memberSnapshot())
    open('/konsole/stadt')
    expect((await screen.findAllByText(de.portals.member)).length).toBeGreaterThan(0)
    expect(screen.queryByRole('heading', { name: t.gate.title })).not.toBeInTheDocument()
  })

  it('signs out from the city step', async () => {
    const { fetchMock } = server()
    open('/konsole/stadt')
    fireEvent.click(await screen.findByRole('button', { name: t.gate.signOut }))
    await waitFor(() => expect(fetchMock.mock.calls.some(([url]) => String(url) === '/auth/sign-out')).toBe(true))
    expect(await screen.findByText(de.signIn.title, { exact: false })).toBeInTheDocument()
  })
})

describe('the city picker', () => {
  const picker = (props: Partial<Parameters<typeof CityPicker>[0]> = {}) =>
    render(
      <LocaleProvider initialLocale="de">
        <CityPicker cities={CATALOGUE} value={null} onChange={() => {}} {...(props as object)} />
      </LocaleProvider>,
    )
  const names = () => screen.queryAllByRole('radio').map((r) => (r as HTMLInputElement).value)
  const search = (value: string) => fireEvent.change(screen.getByRole('searchbox'), { target: { value } })

  it('groups by region in the owner\'s order, and by list order within a region', () => {
    picker()
    const legends = screen.getAllByText((_, el) => el?.tagName === 'LEGEND').map((el) => el.textContent)
    expect(legends).toEqual([
      t.region['north-central-america'], t.region['latin-america-caribbean'], t.region.europe, t.region['middle-east'],
    ])
    // Europe holds Munich (100), Berlin (101), Istanbul (128) — by sort order, not insertion order.
    const europe = screen.getByRole('group', { name: t.region.europe })
    expect(within(europe).getAllByRole('radio').map((r) => (r as HTMLInputElement).value)).toEqual(['munich-de', 'berlin-de', 'istanbul-tr'])
  })

  it('matches on the city', () => {
    picker()
    search('dub')
    expect(names()).toEqual(['dubai-ae'])
  })

  it('matches on the country, case-insensitively', () => {
    picker()
    search('GERMANY')
    expect(names().sort()).toEqual(['berlin-de', 'munich-de'])
  })

  it('does not fold accents, like the club\'s other searches', () => {
    picker()
    search('sao')
    expect(names()).toEqual([])
    expect(screen.getByText(t.noMatches)).toBeInTheDocument()
    search('são')
    expect(names()).toEqual(['sao-paulo-br'])
  })

  it('shows every city again when the search is cleared', () => {
    picker()
    search('dub')
    search('')
    expect(names()).toHaveLength(CATALOGUE.length)
  })

  it('shows a disabled city in its place and will not choose it', () => {
    const onChange = vi.fn()
    picker({ disabledIds: new Set(['dubai-ae']), onChange })
    const dubai = screen.getByRole('radio', { name: /Dubai/ })
    expect(dubai).toBeDisabled()
    fireEvent.click(dubai)
    expect(onChange).not.toHaveBeenCalled()
    // Counter-assertion: an enabled neighbour is chosen.
    fireEvent.click(screen.getByRole('radio', { name: /Berlin/ }))
    expect(onChange).toHaveBeenCalledWith(expect.objectContaining({ id: 'berlin-de' }))
  })

  it('in multi mode toggles cities in and out', () => {
    const onChange = vi.fn()
    picker({ mode: 'multi', value: ['dubai-ae'], onChange } as never)
    fireEvent.click(screen.getByRole('checkbox', { name: /Berlin/ }))
    expect(onChange).toHaveBeenLastCalledWith(['dubai-ae', 'berlin-de'])
    fireEvent.click(screen.getByRole('checkbox', { name: /Dubai/ }))
    expect(onChange).toHaveBeenLastCalledWith([])
  })

  it('exposes the matching and grouping rules as plain functions', () => {
    expect(matchesCity(CATALOGUE[0]!, '  uAe ')).toBe(false)
    expect(matchesCity(CATALOGUE[0]!, '  emirates ')).toBe(true)
    expect(groupCitiesByRegion([]).length).toBe(0)
  })
})
