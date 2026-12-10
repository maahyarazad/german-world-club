import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest'
import { screen, fireEvent, waitFor, within } from '@testing-library/react'
import { PROBLEMS } from '@gwc/contracts/errors'
import type { City, MemberCity } from '@gwc/contracts/cities'
import CitySection from '../src/member/profile/CitySection'
import { de } from '../src/i18n/de'
import { fill } from '../src/lib/format'
import { resetCityCatalogue } from '../src/lib/cities'
import { clearCsrfToken } from '../src/lib/api'
import { renderConsole, mockCapabilityFetch } from './helpers/console'
import type { RouteHandler } from './helpers/console'
import { installScrollSpy, settle, type ScrollSpy } from './helpers/scroll-spy'

/**
 * Feature 050, US3: the city section of the Member's profile.
 *
 * What the screen knows comes from the server (`GET /member/city`): whether a change is open,
 * why not, and the date the next one opens. It works none of that out. The confirmation names
 * both cities and the exact date, a cancelled confirmation sends nothing, and a confirmation
 * the server calls stale redraws from the answer it carries instead of retrying on its own.
 */
const t = de.city

const json = (body: unknown, status = 200) => ({ body: JSON.stringify(body), status })
const refusal = (problem: { type: string; title: string; status: number }, extra: Record<string, unknown> = {}) => ({
  body: JSON.stringify({ ...problem, ...extra }),
  status: problem.status,
  headers: { 'content-type': 'application/problem+json' },
})

const city = (id: string, name: string, countryName: string, region: City['region'], sortOrder: number): City => ({
  id, name, countryName, countryCode: id.slice(-2).toUpperCase(), region, sortOrder,
})
const CATALOGUE: City[] = [
  city('dubai-ae', 'Dubai', 'United Arab Emirates', 'middle-east', 146),
  city('sydney-au', 'Sydney', 'Australia', 'oceania', 241),
  city('berlin-de', 'Berlin', 'Germany', 'europe', 101),
]
const DUBAI = { id: 'dubai-ae', name: 'Dubai', countryName: 'United Arab Emirates' }
const SYDNEY = { id: 'sydney-au', name: 'Sydney', countryName: 'Australia' }
const BERLIN = { id: 'berlin-de', name: 'Berlin', countryName: 'Germany' }

const NEXT_WINDOW = '2027-02-01'
const open: MemberCity = { city: DUBAI, chosenAt: '2027-01-02T10:00:00.000Z', canChange: true, reason: null, nextWindowOn: NEXT_WINDOW, openRecords: [] }
const spent: MemberCity = { ...open, city: SYDNEY, canChange: false, reason: 'month-used' }
// The German date format the console uses, written out so a locale slip fails the test.
const NEXT_WINDOW_DE = '01.02.2027'

let scroll: ScrollSpy
beforeEach(() => {
  clearCsrfToken()
  resetCityCatalogue()
  scroll = installScrollSpy()
})
afterEach(() => {
  scroll.restore()
  vi.unstubAllGlobals()
})

function server({ facts = open, put }: { facts?: MemberCity; put?: RouteHandler } = {}) {
  let current = facts
  const requests: Array<{ path: string; method: string; body: unknown }> = []
  const record = (path: string, handler: RouteHandler): RouteHandler => async (options) => {
    requests.push({ path, method: options.method ?? 'GET', body: options.body ? JSON.parse(String(options.body)) : undefined })
    return handler(options)
  }
  mockCapabilityFetch(null, {
    extraRoutes: {
      '/member/city-catalogue': record('/member/city-catalogue', () => json({ cities: CATALOGUE })),
      '/member/city': record('/member/city', async (options) => {
        if (options.method !== 'PUT') return json(current)
        const result = await (put ?? (() => json(spent)))(options)
        if ((result.status ?? 200) < 300) current = JSON.parse(String(result.body))
        return result
      }),
    },
  })
  const puts = () => requests.filter((r) => r.method === 'PUT')
  return { requests, puts, setFacts: (next: MemberCity) => { current = next } }
}

const show = () => renderConsole(<CitySection />, { route: '/konsole/mitglied/profil' })

describe('the city section (web)', () => {
  it('shows a loader, never a "no city" state, while the city is on its way', async () => {
    mockCapabilityFetch(null, { extraRoutes: { '/member/city': () => new Promise(() => {}), '/member/city-catalogue': () => json({ cities: CATALOGUE }) } })
    show()
    expect(await screen.findByRole('status')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: t.section.change })).not.toBeInTheDocument()
  })

  it('shows the city, and an enabled Change city while a change is open', async () => {
    server()
    show()
    expect(await screen.findByText(/Dubai, United Arab Emirates/)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: t.section.change })).toBeEnabled()
    expect(screen.queryByText(new RegExp(NEXT_WINDOW_DE))).not.toBeInTheDocument()
  })

  it('when this month is used: names the exact date the next change opens, and the button is disabled', async () => {
    server({ facts: spent })
    show()
    expect(await screen.findByText(fill(t.section.blockedMonthUsed, { date: NEXT_WINDOW_DE }))).toBeInTheDocument()
    expect(screen.getByRole('button', { name: t.section.change })).toBeDisabled()
  })

  it('when a listing is active: says to close it first, and the button is disabled', async () => {
    server({ facts: { ...open, canChange: false, reason: 'open-records', openRecords: [{ id: 'l1', title: 'A sofa', category: 'general' }] } })
    show()
    expect(await screen.findByText(t.section.blockedOpenRecords)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: t.section.change })).toBeDisabled()
  })

  describe('open records (US4)', () => {
    const records = [
      { id: 'l1', title: 'A sofa', category: 'general' },
      { id: 'l2', title: 'A flat in Dubai Marina', category: 'property' },
    ]
    const blocked: MemberCity = { ...open, canChange: false, reason: 'open-records', openRecords: records }

    it('lists each active listing with a link to it, and a way to the Member\'s own listings', async () => {
      server({ facts: blocked })
      show()
      const list = await screen.findByRole('list', { name: t.openRecords.heading })
      const links = within(list).getAllByRole('link')
      expect(links.map((a) => a.textContent)).toEqual(['A sofa', 'A flat in Dubai Marina'])
      expect(links.map((a) => a.getAttribute('href'))).toEqual(['/konsole/mitglied/marktplatz/l1', '/konsole/mitglied/marktplatz/l2'])
      // Where they can actually close them: the Marketplace's own-listings view.
      expect(screen.getByRole('link', { name: t.openRecords.manage })).toHaveAttribute('href', '/konsole/mitglied?view=mine')
      expect(screen.getByRole('button', { name: t.section.change })).toBeDisabled()
    })

    it('shows no list when nothing blocks (the counter-assertion), and the button is enabled', async () => {
      server({ facts: open })
      show()
      expect(await screen.findByRole('button', { name: t.section.change })).toBeEnabled()
      expect(screen.queryByRole('list', { name: t.openRecords.heading })).not.toBeInTheDocument()
      expect(screen.queryByRole('link', { name: t.openRecords.manage })).not.toBeInTheDocument()
    })

    it('opens up once the list is empty: the same screen, read again after the listings were closed', async () => {
      const { setFacts } = server({ facts: blocked })
      const first = show()
      expect(await screen.findByRole('list', { name: t.openRecords.heading })).toBeInTheDocument()
      expect(screen.getByRole('button', { name: t.section.change })).toBeDisabled()
      first.unmount()

      setFacts(open)
      show()
      expect(await screen.findByRole('button', { name: t.section.change })).toBeEnabled()
      expect(screen.queryByRole('list', { name: t.openRecords.heading })).not.toBeInTheDocument()
    })

    it('a used month with nothing open shows the date and no list, even if the server sent none', async () => {
      server({ facts: spent })
      show()
      expect(await screen.findByText(fill(t.section.blockedMonthUsed, { date: NEXT_WINDOW_DE }))).toBeInTheDocument()
      expect(screen.queryByRole('list', { name: t.openRecords.heading })).not.toBeInTheDocument()
    })

    it('a change refused because a listing went live meanwhile shows the list the refusal carries', async () => {
      const refused = refusal(PROBLEMS.CITY_OPEN_RECORDS, { openRecords: records })
      const { puts } = server({ put: () => refused })
      show()
      fireEvent.click(await screen.findByRole('button', { name: t.section.change }))
      fireEvent.click(await screen.findByRole('radio', { name: /Sydney/ }))
      fireEvent.click(await screen.findByRole('button', { name: fill(t.confirm.apply, { city: 'Sydney' }) }))
      const list = await screen.findByRole('list', { name: t.openRecords.heading })
      expect(within(list).getAllByRole('link')).toHaveLength(2)
      // Back on the blocked screen: nothing was sent twice, and the button is off.
      expect(puts()).toHaveLength(1)
      expect(screen.getByRole('button', { name: t.section.change })).toBeDisabled()
    })
  })

  it('shows the picker with the current city unavailable, and sends nothing until it is confirmed', async () => {
    const { puts } = server()
    show()
    fireEvent.click(await screen.findByRole('button', { name: t.section.change }))
    expect(await screen.findAllByRole('radio')).toHaveLength(CATALOGUE.length)
    expect(screen.getByRole('radio', { name: /Dubai/ })).toBeDisabled()
    expect(screen.getByRole('radio', { name: /Sydney/ })).toBeEnabled()
    expect(puts()).toHaveLength(0)
  })

  it('the confirmation names from, to and the exact date, and Cancel sends nothing and uses nothing', async () => {
    const { puts } = server()
    show()
    fireEvent.click(await screen.findByRole('button', { name: t.section.change }))
    fireEvent.click(await screen.findByRole('radio', { name: /Sydney/ }))

    expect(await screen.findByText(fill(t.confirm.body, { from: 'Dubai, United Arab Emirates', to: 'Sydney, Australia' }))).toBeInTheDocument()
    expect(screen.getByText(fill(t.confirm.warning, { date: NEXT_WINDOW_DE }))).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: t.confirm.cancel }))
    expect(puts()).toHaveLength(0)
    // Back to where it started: the city unchanged and Change city offered again.
    expect(await screen.findByRole('button', { name: t.section.change })).toBeEnabled()
    expect(screen.queryByText(fill(t.confirm.body, { from: 'Dubai, United Arab Emirates', to: 'Sydney, Australia' }))).not.toBeInTheDocument()
  })

  it('confirming sends what the Member was shown, then shows the new city and the closed window, and reveals the message', async () => {
    const { puts } = server()
    show()
    fireEvent.click(await screen.findByRole('button', { name: t.section.change }))
    fireEvent.click(await screen.findByRole('radio', { name: /Sydney/ }))
    await settle()
    expect(scroll.revealed()).toHaveLength(0)

    fireEvent.click(await screen.findByRole('button', { name: fill(t.confirm.apply, { city: 'Sydney' }) }))
    await waitFor(() => expect(puts()).toHaveLength(1))
    expect(puts()[0]!.body).toEqual({ cityId: 'sydney-au', confirm: { fromCityId: 'dubai-ae', nextWindowOn: NEXT_WINDOW } })

    const done = await screen.findByText(fill(t.changed, { city: 'Sydney, Australia' }))
    await waitFor(() => expect(scroll.revealed()).toContain(done.closest('[role="alert"]')))
    expect(await screen.findByText(fill(t.section.blockedMonthUsed, { date: NEXT_WINDOW_DE }))).toBeInTheDocument()
    expect(screen.getByRole('button', { name: t.section.change })).toBeDisabled()
  })

  it('a stale confirmation redraws from the answer it carries, and does not send again by itself', async () => {
    // Another device changed the city meanwhile: the server's current facts say Berlin, month used.
    const current: MemberCity = { ...open, city: BERLIN, canChange: false, reason: 'month-used' }
    const { puts } = server({ put: () => refusal(PROBLEMS.CITY_CONFIRMATION_STALE, { current }) })
    show()
    fireEvent.click(await screen.findByRole('button', { name: t.section.change }))
    fireEvent.click(await screen.findByRole('radio', { name: /Sydney/ }))
    fireEvent.click(await screen.findByRole('button', { name: fill(t.confirm.apply, { city: 'Sydney' }) }))

    expect(await screen.findByText(t.stale)).toBeInTheDocument()
    // Redrawn from the refusal's own facts: Berlin, blocked, and the confirmation is gone.
    expect(await screen.findByText(/Berlin, Germany/)).toBeInTheDocument()
    expect(screen.getByText(fill(t.section.blockedMonthUsed, { date: NEXT_WINDOW_DE }))).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: fill(t.confirm.apply, { city: 'Sydney' }) })).not.toBeInTheDocument()
    await settle()
    expect(puts()).toHaveLength(1)
  })

  it('any other refusal says the change did not happen and leaves the confirmation open to try again', async () => {
    let fail = true
    const { puts } = server({ put: () => (fail ? refusal(PROBLEMS.INTERNAL) : json(spent)) })
    show()
    fireEvent.click(await screen.findByRole('button', { name: t.section.change }))
    fireEvent.click(await screen.findByRole('radio', { name: /Sydney/ }))
    fireEvent.click(await screen.findByRole('button', { name: fill(t.confirm.apply, { city: 'Sydney' }) }))
    expect(await screen.findByText(t.changeFailed)).toBeInTheDocument()
    // Counter-assertion: still Dubai, and the same button now works.
    expect(screen.getByText(fill(t.confirm.body, { from: 'Dubai, United Arab Emirates', to: 'Sydney, Australia' }))).toBeInTheDocument()
    fail = false
    fireEvent.click(screen.getByRole('button', { name: fill(t.confirm.apply, { city: 'Sydney' }) }))
    expect(await screen.findByText(fill(t.changed, { city: 'Sydney, Australia' }))).toBeInTheDocument()
    expect(puts()).toHaveLength(2)
  })

  it('two presses in one frame send one request', async () => {
    const { puts } = server()
    show()
    fireEvent.click(await screen.findByRole('button', { name: t.section.change }))
    fireEvent.click(await screen.findByRole('radio', { name: /Sydney/ }))
    const apply = await screen.findByRole('button', { name: fill(t.confirm.apply, { city: 'Sydney' }) })
    fireEvent.click(apply)
    fireEvent.click(apply)
    await screen.findByText(fill(t.changed, { city: 'Sydney, Australia' }))
    expect(puts()).toHaveLength(1)
  })

  it('a failed read says so and offers a retry, rather than showing an empty section', async () => {
    let fail = true
    mockCapabilityFetch(null, { extraRoutes: {
      '/member/city': () => (fail ? refusal(PROBLEMS.INTERNAL) : json(open)),
      '/member/city-catalogue': () => json({ cities: CATALOGUE }),
    } })
    show()
    const message = await screen.findByText(t.section.loadFailed)
    expect(within(message.closest('[role="alert"]') as HTMLElement).getByRole('button', { name: t.gate.retry })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: t.section.change })).not.toBeInTheDocument()
    fail = false
    fireEvent.click(screen.getByRole('button', { name: t.gate.retry }))
    expect(await screen.findByText(/Dubai, United Arab Emirates/)).toBeInTheDocument()
  })
})
