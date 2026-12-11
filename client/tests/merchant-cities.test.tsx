import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest'
import { screen, fireEvent, waitFor, within } from '@testing-library/react'
import { PROBLEMS } from '@gwc/contracts/errors'
import type { City, OrganisationCity } from '@gwc/contracts/cities'
import { ConsoleRoutes } from '../src/console/routes'
import { de } from '../src/i18n/de'
import { fill } from '../src/lib/format'
import { resetCityCatalogue } from '../src/lib/cities'
import { clearCsrfToken } from '../src/lib/api'
import { renderConsole, mockCapabilityFetch, staffSnapshot } from './helpers/console'
import type { RouteHandler, RouteResult } from './helpers/console'
import { installScrollSpy, type ScrollSpy } from './helpers/scroll-spy'

/**
 * Feature 050, US5: a merchant organisation's cities, on the web.
 *
 * Three screens, one rule: the server says what is allowed and the screen shows it. The Cities page
 * lists each standing in words (the tint only reinforces), offers "Request again" on a declined row
 * and nowhere else, and gives a Manager or Staff account no way to ask. The offer editor offers only
 * authorised cities and will not save an offer with none. The staff queue is a Super Admin's.
 */
const t = de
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

const json = (body: unknown, status = 200): RouteResult => ({ body: JSON.stringify(body), status })
const refusal = (problem: { type: string; title: string; status: number }, extra: Record<string, unknown> = {}): RouteResult => ({
  body: JSON.stringify({ ...problem, ...extra }),
  status: problem.status,
  headers: { 'content-type': 'application/problem+json' },
})

const ORG = '00000000-0000-4000-8000-000000000002'
const merchant = (role: 'owner' | 'manager' | 'staff' = 'owner') => ({
  kind: 'merchant', id: '00000000-0000-4000-8000-000000000001', displayName: 'Meryem Menne',
  organisationId: ORG, organisationName: 'Café Test', organisationStatus: 'active', role, available: [],
})

const city = (id: string, name: string, countryName: string, region: City['region'], sortOrder: number): City => ({
  id, name, countryName, countryCode: id.slice(-2).toUpperCase(), region, sortOrder,
})
const CATALOGUE: City[] = [
  city('dubai-ae', 'Dubai', 'United Arab Emirates', 'middle-east', 146),
  city('sydney-au', 'Sydney', 'Australia', 'oceania', 241),
  city('berlin-de', 'Berlin', 'Germany', 'europe', 101),
  city('london-gb', 'London', 'United Kingdom', 'europe', 71),
]
const ref = (c: City) => ({ id: c.id, name: c.name, countryName: c.countryName })
const [DUBAI, SYDNEY, BERLIN, LONDON] = CATALOGUE as [City, City, City, City]

const standing = (c: City, status: OrganisationCity['status'], extra: Partial<OrganisationCity> = {}): OrganisationCity => ({
  city: ref(c), status, requestedAt: '2026-12-01T10:00:00.000Z',
  decidedAt: status === 'pending' ? null : '2026-12-02T10:00:00.000Z', activeOfferCount: 0, assignedManagerIds: [], ...extra,
})

type Call = { path: string; method: string; body: unknown }
const record = (calls: Call[], path: string, handler: RouteHandler): RouteHandler => async (options) => {
  calls.push({ path, method: options.method ?? 'GET', body: options.body ? JSON.parse(String(options.body)) : undefined })
  return handler(options)
}

// ---------------------------------------------------------------------------------------------
// The Cities page
// ---------------------------------------------------------------------------------------------

function citiesServer({ role = 'owner', rows, post, many }: {
  role?: 'owner' | 'manager' | 'staff'; rows: OrganisationCity[]; post?: RouteHandler; many?: RouteHandler
}) {
  const calls: Call[] = []
  let current = rows
  // A fake that behaves like the real route: a city already pending or authorised is skipped, the rest are requested.
  const echoMany: RouteHandler = (options) => {
    const { cityIds } = JSON.parse(String(options.body)) as { cityIds: string[] }
    const onItsWay = (id: string) => current.find((r) => r.city.id === id && r.status !== 'declined')
    const requested = cityIds.filter((id) => !onItsWay(id)).map((id) => standing(CATALOGUE.find((c) => c.id === id)!, 'pending'))
    const skipped = cityIds.flatMap((id) => { const r = onItsWay(id); return r ? [{ cityId: id, currentStatus: r.status }] : [] })
    return json({ requested, skipped }, requested.length > 0 ? 201 : 200)
  }
  mockCapabilityFetch(merchant(role), {
    extraRoutes: {
      '/merchant/city-catalogue': record(calls, '/merchant/city-catalogue', () => json({ cities: CATALOGUE })),
      '/merchant/cities/requests': record(calls, '/merchant/cities/requests', async (options) => {
        const result = await (many ?? echoMany)(options)
        if ((result.status ?? 200) < 300) {
          const made = (JSON.parse(String(result.body)) as { requested: OrganisationCity[] }).requested
          current = [...current.filter((r) => !made.some((m) => m.city.id === r.city.id)), ...made]
        }
        return result
      }),
      '/merchant/cities': record(calls, '/merchant/cities', async (options) => {
        if (options.method !== 'POST') return json({ cities: current })
        const result = await (post ?? (() => json(standing(SYDNEY, 'pending'), 201)))(options)
        if ((result.status ?? 200) < 300) {
          const made = JSON.parse(String(result.body)) as OrganisationCity
          current = [...current.filter((r) => r.city.id !== made.city.id), made]
        }
        return result
      }),
    },
  })
  return {
    calls,
    /** The single-city request (the per-row "Request again"). */
    posts: () => calls.filter((c) => c.method === 'POST' && c.path === '/merchant/cities'),
    /** The several-city request (the Owner's multi-select). */
    manyPosts: () => calls.filter((c) => c.method === 'POST' && c.path === '/merchant/cities/requests'),
    gets: () => calls.filter((c) => c.path === '/merchant/cities' && c.method === 'GET'),
  }
}
const showCities = () => renderConsole(<ConsoleRoutes />, { route: '/konsole/merchant/staedte' })
// By the row's heading: a success notice that starts with the same city name would match a plain text query too.
const rowFor = (name: string) => screen.getByRole('heading', { name: new RegExp(`^${name},`) }).closest('li') as HTMLElement

describe('the Cities page (owner)', () => {
  it('shows a loader, never "no cities", while the standings are on their way', async () => {
    mockCapabilityFetch(merchant(), { extraRoutes: { '/merchant/cities': () => new Promise(() => {}), '/merchant/city-catalogue': () => json({ cities: CATALOGUE }) } })
    showCities()
    expect(await screen.findByRole('status')).toBeInTheDocument()
    expect(screen.queryByText(t.merchantCities.empty)).not.toBeInTheDocument()
  })

  it('shows each standing in words, with "Request again" on the declined one only', async () => {
    citiesServer({ rows: [standing(DUBAI, 'authorised', { activeOfferCount: 3 }), standing(SYDNEY, 'pending'), standing(BERLIN, 'declined')] })
    showCities()
    await screen.findByText(/^Dubai,/)

    expect(within(rowFor('Dubai')).getByText(t.merchantCities.status.authorised)).toBeInTheDocument()
    expect(within(rowFor('Sydney')).getByText(t.merchantCities.status.pending)).toBeInTheDocument()
    expect(within(rowFor('Berlin')).getByText(t.merchantCities.status.declined)).toBeInTheDocument()
    expect(within(rowFor('Dubai')).getByText(fill(t.merchantCities.activeOffers, { count: 3 }))).toBeInTheDocument()

    const again = screen.getAllByRole('button', { name: t.merchantCities.requestAgain })
    expect(again).toHaveLength(1)
    expect(within(rowFor('Berlin')).getByRole('button', { name: t.merchantCities.requestAgain })).toBeInTheDocument()
  })

  it('says so when nothing has been requested, once the answer is in', async () => {
    citiesServer({ rows: [] })
    showCities()
    expect(await screen.findByText(t.merchantCities.empty)).toBeInTheDocument()
  })

  const openRequest = async () => {
    fireEvent.click(screen.getByRole('button', { name: t.merchantCities.request }))
    return screen.findByRole('group', { name: t.city.picker })
  }
  const tick = (group: HTMLElement, name: RegExp) => fireEvent.click(within(group).getByRole('checkbox', { name }))
  const sendRequest = () => fireEvent.click(screen.getByRole('button', { name: t.merchantCities.requestSend }))

  it('offers a multi-select: Send waits for a choice, and a city that already has a standing cannot be ticked', async () => {
    const server = citiesServer({ rows: [standing(DUBAI, 'authorised'), standing(SYDNEY, 'pending'), standing(BERLIN, 'declined')] })
    showCities()
    await screen.findByText(/^Dubai,/)
    const group = await openRequest()

    // Checkboxes, not radios: the same control the Team section uses to give a Manager cities.
    expect(within(group).getAllByRole('checkbox')).toHaveLength(4)
    expect(screen.queryByRole('radio')).not.toBeInTheDocument()
    // Every city the organisation already has a standing with is shown in its place and cannot be chosen.
    for (const name of [/Dubai/, /Sydney/, /Berlin/]) expect(within(group).getByRole('checkbox', { name })).toBeDisabled()
    expect(within(group).getByRole('checkbox', { name: /London/ })).toBeEnabled()

    const send = screen.getByRole('button', { name: t.merchantCities.requestSend })
    expect(send).toBeDisabled()
    fireEvent.click(send)
    expect(server.manyPosts()).toEqual([])
    // The counter-assertion: choosing a city is what enables it.
    tick(group, /London/)
    expect(screen.getByRole('button', { name: t.merchantCities.requestSend })).toBeEnabled()
  })

  it('requests several cities in ONE call, shows them waiting, and brings the notice into view', async () => {
    const server = citiesServer({ rows: [standing(DUBAI, 'authorised')] })
    showCities()
    await screen.findByText(/^Dubai,/)
    const group = await openRequest()
    tick(group, /Sydney/)
    tick(group, /London/)
    expect(screen.getByText(fill(t.merchantCities.requestSelected, { count: 2 }))).toBeInTheDocument()
    sendRequest()

    await waitFor(() => expect(within(rowFor('Sydney')).getByText(t.merchantCities.status.pending)).toBeInTheDocument())
    expect(within(rowFor('London')).getByText(t.merchantCities.status.pending)).toBeInTheDocument()
    expect(server.manyPosts()).toHaveLength(1)
    expect(new Set((server.manyPosts()[0]!.body as { cityIds: string[] }).cityIds)).toEqual(new Set(['sydney-au', 'london-gb']))
    // The single request is for "Request again" only.
    expect(server.posts()).toEqual([])
    // The panel closed, and the notice names both cities and how many.
    expect(screen.queryByRole('group', { name: t.city.picker })).not.toBeInTheDocument()
    // In the order the server answered (here, the order they were ticked), "; " between them because a city
    // is already "Name, Country" and a comma between cities would read as one long place.
    expect(await screen.findByText(fill(t.merchantCities.requestedMany, { count: 2, cities: 'Sydney, Australia; London, United Kingdom' }))).toBeInTheDocument()
    // Nothing was skipped, so the notice does not say so (the counter-assertion).
    expect(screen.queryByText((text) => text.includes(fill(t.merchantCities.requestSkipped, { count: 1 })))).not.toBeInTheDocument()
    await waitFor(() => expect(scroll.revealed().length).toBeGreaterThan(0))
  })

  it('a city the server skipped is reported and the list is read again instead of guessed', async () => {
    // The page was loaded before another tab asked for Dubai, so its list does not know it is pending.
    const server = citiesServer({
      rows: [],
      many: () => json({ requested: [standing(SYDNEY, 'pending')], skipped: [{ cityId: 'dubai-ae', currentStatus: 'pending' }] }, 201),
    })
    showCities()
    await screen.findByText(t.merchantCities.empty)
    const group = await openRequest()
    tick(group, /Dubai/)
    tick(group, /Sydney/)
    sendRequest()

    expect(await screen.findByText((text) => text.includes(fill(t.merchantCities.requestSkipped, { count: 1 })))).toBeInTheDocument()
    expect(within(rowFor('Sydney')).getByText(t.merchantCities.status.pending)).toBeInTheDocument()
    await waitFor(() => expect(server.gets().length).toBeGreaterThanOrEqual(2))
  })

  it('when every city was already on its way, says so and does not claim a request was made', async () => {
    citiesServer({ rows: [], many: () => json({ requested: [], skipped: [{ cityId: 'dubai-ae', currentStatus: 'authorised' }] }, 200) })
    showCities()
    await screen.findByText(t.merchantCities.empty)
    tick(await openRequest(), /Dubai/)
    sendRequest()
    expect(await screen.findByText(fill(t.merchantCities.requestSkipped, { count: 1 }))).toBeInTheDocument()
    // The counter-assertion: no "was requested" notice for something that was not.
    expect(screen.queryByText(fill(t.merchantCities.requested, { city: 'Dubai, United Arab Emirates' }))).not.toBeInTheDocument()
  })

  it('"Request again" still sends the single request, for that city, and never the several-city one', async () => {
    const server = citiesServer({ rows: [standing(BERLIN, 'declined')], post: () => json(standing(BERLIN, 'pending'), 200) })
    showCities()
    await screen.findByText(/^Berlin,/)
    fireEvent.click(within(rowFor('Berlin')).getByRole('button', { name: t.merchantCities.requestAgain }))
    await waitFor(() => expect(within(rowFor('Berlin')).getByText(t.merchantCities.status.pending)).toBeInTheDocument())
    expect(server.posts()[0]?.body).toEqual({ cityId: 'berlin-de' })
    expect(server.manyPosts()).toEqual([])
    expect(within(rowFor('Berlin')).queryByRole('button', { name: t.merchantCities.requestAgain })).not.toBeInTheDocument()
  })

  it('a request that fails keeps the choice and the panel open, says so, and a second press sends again', async () => {
    const server = citiesServer({
      rows: [],
      many: () => json({ type: 'https://german-world-club.com/problems/internal', title: 'x', status: 500 }, 500),
    })
    showCities()
    await screen.findByText(t.merchantCities.empty)
    const group = await openRequest()
    tick(group, /Sydney/)
    tick(group, /London/)
    sendRequest()
    expect(await screen.findByText(t.merchantCities.requestFailed)).toBeInTheDocument()
    // Nothing was lost: both are still ticked and Send is available for another try.
    expect(within(screen.getByRole('group', { name: t.city.picker })).getByRole('checkbox', { name: /Sydney/ })).toBeChecked()
    expect(within(screen.getByRole('group', { name: t.city.picker })).getByRole('checkbox', { name: /London/ })).toBeChecked()
    expect(screen.getByRole('button', { name: t.merchantCities.requestSend })).toBeEnabled()
    sendRequest()
    await waitFor(() => expect(server.manyPosts()).toHaveLength(2))
  })

  it('searching does not lose what was ticked', async () => {
    const server = citiesServer({ rows: [] })
    showCities()
    await screen.findByText(t.merchantCities.empty)
    const group = await openRequest()
    tick(group, /Sydney/)
    fireEvent.change(screen.getByRole('searchbox', { name: t.city.search }), { target: { value: 'Lon' } })
    expect(within(group).queryByRole('checkbox', { name: /Sydney/ })).not.toBeInTheDocument()
    tick(group, /London/)
    fireEvent.change(screen.getByRole('searchbox', { name: t.city.search }), { target: { value: '' } })
    expect(within(group).getByRole('checkbox', { name: /Sydney/ })).toBeChecked()
    sendRequest()
    await waitFor(() => expect(server.manyPosts()).toHaveLength(1))
    expect(new Set((server.manyPosts()[0]!.body as { cityIds: string[] }).cityIds)).toEqual(new Set(['sydney-au', 'london-gb']))
  })

  it('"Request again" refused as already requested re-reads the list instead of guessing', async () => {
    const server = citiesServer({
      rows: [standing(BERLIN, 'declined')],
      post: () => refusal(PROBLEMS.CITY_ALREADY_REQUESTED, { currentStatus: 'pending' }),
    })
    showCities()
    await screen.findByText(/^Berlin,/)
    fireEvent.click(within(rowFor('Berlin')).getByRole('button', { name: t.merchantCities.requestAgain }))
    await waitFor(() => expect(server.gets().length).toBeGreaterThanOrEqual(2))
  })

  it('a failed load offers Try again instead of an empty list', async () => {
    mockCapabilityFetch(merchant(), { extraRoutes: { '/merchant/cities': () => json({ type: 'x', title: 'x', status: 500 }, 500) } })
    showCities()
    expect(await screen.findByText(t.merchantCities.loadFailed)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: t.merchantCities.retry })).toBeInTheDocument()
    expect(screen.queryByText(t.merchantCities.empty)).not.toBeInTheDocument()
  })
})

describe('the Cities page (manager and staff accounts)', () => {
  it.each(['manager', 'staff'] as const)('%s: sees the cities assigned to them and has no way to ask for one', async (role) => {
    citiesServer({ role, rows: [standing(DUBAI, 'authorised')] })
    showCities()
    await screen.findByText(/^Dubai,/)
    expect(screen.getByText(t.merchantCities.introAssigned)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: t.merchantCities.request })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: t.merchantCities.requestAgain })).not.toBeInTheDocument()
  })

  it('with nothing assigned: says to ask the owner', async () => {
    citiesServer({ role: 'manager', rows: [] })
    showCities()
    expect(await screen.findByText(t.merchantCities.noneAssigned)).toBeInTheDocument()
  })
})

// ---------------------------------------------------------------------------------------------
// The offer editor
// ---------------------------------------------------------------------------------------------

const CATEGORY = '00000000-0000-4000-8000-00000000c001'
const OFFER = '00000000-0000-4000-8000-0000000000a1'
const offer = (over: Record<string, unknown> = {}) => ({
  id: OFFER, state: 'draft', title: 'Zwei Kaffee', description: null, categoryId: CATEGORY,
  benefit: { kind: 'percentage', value: 20 }, regularPriceCents: null, memberPriceCents: null, currency: 'EUR',
  validFrom: '2026-11-01T00:00:00.000Z', validUntil: '2026-12-31T00:00:00.000Z', conditions: null,
  remaining: null, perPersonLimit: 1, sortPosition: 0, publishedAt: null, media: [],
  cities: [ref(DUBAI)], canEdit: true, version: '2026-11-23T10:00:00.000000Z', ...over,
})

function editorServer({ rows, offers = [], role = 'owner', create, update }: {
  rows: OrganisationCity[]; offers?: unknown[]; role?: 'owner' | 'manager' | 'staff'; create?: RouteHandler; update?: RouteHandler
}) {
  const calls: Call[] = []
  mockCapabilityFetch(merchant(role), {
    extraRoutes: {
      '/merchant/categories': () => json({ items: [{ id: CATEGORY, slug: 'restaurants', nameDe: 'Küche', nameEn: 'Cuisine', position: 10 }] }),
      '/merchant/city-catalogue': () => json({ cities: CATALOGUE }),
      '/merchant/cities': () => json({ cities: rows }),
      [`/merchant/offers/${OFFER}`]: record(calls, 'update', update ?? (() => json(offer()))),
      '/merchant/offers': record(calls, 'offers', async (options) => {
        if (options.method === 'POST') return (create ?? (() => json(offer(), 201)))(options)
        return json({ items: offers })
      }),
    },
  })
  return { calls, creates: () => calls.filter((c) => c.method === 'POST'), updates: () => calls.filter((c) => c.path === 'update' && c.method === 'PATCH') }
}
const showNewOffer = () => renderConsole(<ConsoleRoutes />, { route: '/konsole/merchant/angebote/neu' })
const showOffer = () => renderConsole(<ConsoleRoutes />, { route: `/konsole/merchant/angebote/${OFFER}` })
const citiesGroup = () => screen.findByRole('group', { name: t.city.picker })
const fillNewOffer = async () => {
  fireEvent.change(await screen.findByLabelText(t.merchantOffers.fieldTitle), { target: { value: 'Zwei Kaffee' } })
  fireEvent.change(screen.getByLabelText(t.merchantOffers.category), { target: { value: CATEGORY } })
  fireEvent.change(screen.getByLabelText(t.merchantOffers.validFrom), { target: { value: '2026-11-01T10:00' } })
  fireEvent.change(screen.getByLabelText(t.merchantOffers.validUntil), { target: { value: '2026-12-31T10:00' } })
}
const save = () => screen.getByRole('button', { name: t.merchantOffers.save })

describe('the offer editor’s cities', () => {
  it('offers only the authorised cities, not pending, declined or never-requested ones', async () => {
    editorServer({ rows: [standing(DUBAI, 'authorised'), standing(SYDNEY, 'pending'), standing(BERLIN, 'declined')] })
    showNewOffer()
    const group = await citiesGroup()
    expect(within(group).getByRole('checkbox', { name: /Dubai/ })).toBeInTheDocument()
    for (const name of [/Sydney/, /Berlin/, /London/]) expect(within(group).queryByRole('checkbox', { name })).not.toBeInTheDocument()
  })

  it('will not save a new offer until a city is ticked, then sends exactly the ticked cities', async () => {
    const server = editorServer({ rows: [standing(DUBAI, 'authorised'), standing(LONDON, 'authorised')] })
    showNewOffer()
    const group = await citiesGroup()
    await fillNewOffer()
    expect(save()).toBeDisabled()

    fireEvent.click(within(group).getByRole('checkbox', { name: /Dubai/ }))
    fireEvent.click(within(group).getByRole('checkbox', { name: /London/ }))
    expect(save()).toBeEnabled()
    fireEvent.click(within(group).getByRole('checkbox', { name: /Dubai/ }))
    fireEvent.click(save())

    await waitFor(() => expect(server.creates()).toHaveLength(1))
    expect((server.creates()[0]!.body as { cityIds: string[] }).cityIds).toEqual(['london-gb'])
  })

  it('with no authorised city: says so, links to the Cities page, and cannot save', async () => {
    editorServer({ rows: [standing(SYDNEY, 'pending')] })
    showNewOffer()
    expect(await screen.findByText(t.merchantOffers.cities.none)).toBeInTheDocument()
    expect(screen.getByRole('link', { name: t.merchantOffers.cities.request })).toHaveAttribute('href', '/konsole/merchant/staedte')
    await fillNewOffer()
    expect(save()).toBeDisabled()
  })

  it('a Manager with nothing assigned is told to ask the owner, not to request a city', async () => {
    editorServer({ rows: [], role: 'manager' })
    showNewOffer()
    expect(await screen.findByText(t.merchantOffers.cities.noneAssigned)).toBeInTheDocument()
    expect(screen.queryByRole('link', { name: t.merchantOffers.cities.request })).not.toBeInTheDocument()
  })

  it('an edit that leaves the cities alone does not send them', async () => {
    const server = editorServer({ rows: [standing(DUBAI, 'authorised')], offers: [offer()] })
    showOffer()
    const group = await citiesGroup()
    expect(within(group).getByRole('checkbox', { name: /Dubai/ })).toBeChecked()
    fireEvent.change(screen.getByLabelText(t.merchantOffers.fieldTitle), { target: { value: 'Neuer Titel' } })
    fireEvent.click(save())
    await waitFor(() => expect(server.updates()).toHaveLength(1))
    const body = server.updates()[0]!.body as Record<string, unknown>
    expect(body.title).toBe('Neuer Titel')
    expect('cityIds' in body).toBe(false)
  })

  it('an edit that changes the cities sends the new set', async () => {
    const server = editorServer({ rows: [standing(DUBAI, 'authorised'), standing(LONDON, 'authorised')], offers: [offer()] })
    showOffer()
    const group = await citiesGroup()
    fireEvent.click(within(group).getByRole('checkbox', { name: /London/ }))
    fireEvent.click(save())
    await waitFor(() => expect(server.updates()).toHaveLength(1))
    expect((server.updates()[0]!.body as { cityIds: string[] }).cityIds.sort()).toEqual(['dubai-ae', 'london-gb'])
  })

  it('names the cities a refusal is about, by name and not by id', async () => {
    editorServer({
      rows: [standing(DUBAI, 'authorised'), standing(LONDON, 'authorised')], offers: [offer()],
      update: () => refusal(PROBLEMS.CITY_NOT_ASSIGNED, { cityIds: ['london-gb'] }),
    })
    showOffer()
    const group = await citiesGroup()
    fireEvent.click(within(group).getByRole('checkbox', { name: /London/ }))
    fireEvent.click(save())
    expect(await screen.findByText(fill(t.merchantOffers.cities.refusals.notAssigned, { cities: 'London, United Kingdom' }))).toBeInTheDocument()
  })

  it('shows an offer in a city no longer authorised, ticked and marked, so it can be moved off it', async () => {
    editorServer({ rows: [standing(LONDON, 'authorised')], offers: [offer({ cities: [ref(DUBAI)] })] })
    showOffer()
    const group = await citiesGroup()
    const lapsed = within(group).getByRole('checkbox', { name: new RegExp(`Dubai.*${t.merchantOffers.cities.lapsed}`) })
    expect(lapsed).toBeChecked()
  })

  it('canEdit: false makes the editor read-only and says why', async () => {
    editorServer({ rows: [standing(DUBAI, 'authorised')], offers: [offer({ canEdit: false })], role: 'manager' })
    showOffer()
    expect(await screen.findByText(t.merchantOffers.cities.readOnly)).toBeInTheDocument()
    expect(screen.getByLabelText(t.merchantOffers.fieldTitle)).toBeDisabled()
    expect(screen.queryByRole('button', { name: t.merchantOffers.save })).not.toBeInTheDocument()
  })
})

describe('the merchant offers list', () => {
  const listed = [
    offer({ id: 'a1', title: 'Nur Dubai', cities: [ref(DUBAI)] }),
    offer({ id: 'a2', title: 'Beide Städte', cities: [ref(DUBAI), ref(LONDON)] }),
    offer({ id: 'a3', title: 'Nur London', cities: [ref(LONDON)] }),
  ]
  const showList = () => {
    mockCapabilityFetch(merchant(), { extraRoutes: { '/merchant/offers': () => json({ items: listed }) } })
    return renderConsole(<ConsoleRoutes />, { route: '/konsole/merchant/angebote' })
  }

  it('shows each offer’s cities, and narrows to one city without a request', async () => {
    showList()
    await screen.findByText('Nur Dubai')
    expect(within(screen.getByText('Beide Städte').closest('li') as HTMLElement).getByText(/Dubai/)).toBeInTheDocument()
    expect(within(screen.getByText('Beide Städte').closest('li') as HTMLElement).getByText(/London/)).toBeInTheDocument()

    fireEvent.change(screen.getByLabelText(t.merchantOffers.cities.filterLabel), { target: { value: 'london-gb' } })
    expect(screen.getByText('Nur London')).toBeInTheDocument()
    expect(screen.getByText('Beide Städte')).toBeInTheDocument()
    expect(screen.queryByText('Nur Dubai')).not.toBeInTheDocument()
  })

  it('the filter offers only the cities the offers are in', async () => {
    showList()
    await screen.findByText('Nur Dubai')
    const select = screen.getByLabelText(t.merchantOffers.cities.filterLabel) as HTMLSelectElement
    expect([...select.options].map((o) => o.value)).toEqual(['', 'dubai-ae', 'london-gb'])
  })
})

// ---------------------------------------------------------------------------------------------
// The staff queue
// ---------------------------------------------------------------------------------------------

const row = (org: string, name: string, c: City, status: OrganisationCity['status'] = 'pending') => ({
  organisationId: org, organisationName: name, city: ref(c), status, requestedAt: '2026-12-01T10:00:00.000Z',
})
const ORG_A = '00000000-0000-4000-8000-0000000000b1'
const ORG_B = '00000000-0000-4000-8000-0000000000b2'

function queueServer({ superadmin = true, items, decide }: { superadmin?: boolean; items: ReturnType<typeof row>[]; decide?: RouteHandler }) {
  const calls: Call[] = []
  let current = items
  const routes: Record<string, RouteHandler> = {
    '/admin/merchant-cities': record(calls, '/admin/merchant-cities', (options) => {
      void options
      return json({ items: current, nextCursor: null })
    }),
  }
  for (const r of items) {
    const path = `/admin/merchant-cities/${r.organisationId}/${r.city.id}/decision`
    routes[path] = record(calls, path, async (options) => {
      const result = await (decide ?? (() => json({ ...r, status: JSON.parse(String(options.body)).decision })))(options)
      if ((result.status ?? 200) < 300 || result.status === 409) current = current.filter((x) => x !== r)
      return result
    })
  }
  mockCapabilityFetch(staffSnapshot({ grants: { merchant_offers: true }, isSuperadmin: superadmin }), { extraRoutes: routes })
  return { calls, decisions: () => calls.filter((c) => c.method === 'PUT'), loads: () => calls.filter((c) => c.path === '/admin/merchant-cities') }
}
const showQueue = () => renderConsole(<ConsoleRoutes />, { route: '/konsole/admin/stadtanfragen' })

describe('the staff queue of city requests (super admin)', () => {
  it('lists each waiting request with the organisation’s public name and the city', async () => {
    queueServer({ items: [row(ORG_A, 'Café Alpha', SYDNEY), row(ORG_B, 'Bistro Beta', LONDON)] })
    showQueue()
    const alpha = (await screen.findByText('Café Alpha')).closest('tr') as HTMLElement
    expect(within(alpha).getByText(/Sydney/)).toBeInTheDocument()
    expect(screen.getByText('Bistro Beta')).toBeInTheDocument()
  })

  it('shows a loader, then says when nothing is waiting', async () => {
    queueServer({ items: [] })
    showQueue()
    expect(await screen.findByText(t.adminCityRequests.empty)).toBeInTheDocument()
  })

  it('Authorise sends the decision and the row leaves the queue', async () => {
    const server = queueServer({ items: [row(ORG_A, 'Café Alpha', SYDNEY), row(ORG_B, 'Bistro Beta', LONDON)] })
    showQueue()
    const alpha = (await screen.findByText('Café Alpha')).closest('tr') as HTMLElement
    fireEvent.click(within(alpha).getByRole('button', { name: t.adminCityRequests.authorise }))
    await waitFor(() => expect(screen.queryByText('Café Alpha')).not.toBeInTheDocument())
    expect(server.decisions()).toEqual([{
      path: `/admin/merchant-cities/${ORG_A}/sydney-au/decision`, method: 'PUT', body: { decision: 'authorised' },
    }])
    // The other request is untouched.
    expect(screen.getByText('Bistro Beta')).toBeInTheDocument()
  })

  it('Decline sends the other decision', async () => {
    const server = queueServer({ items: [row(ORG_A, 'Café Alpha', SYDNEY)] })
    showQueue()
    const alpha = (await screen.findByText('Café Alpha')).closest('tr') as HTMLElement
    fireEvent.click(within(alpha).getByRole('button', { name: t.adminCityRequests.decline }))
    await waitFor(() => expect(server.decisions()).toHaveLength(1))
    expect(server.decisions()[0]!.body).toEqual({ decision: 'declined' })
  })

  it('a request someone else decided first: says what it became, and drops the row', async () => {
    queueServer({
      items: [row(ORG_A, 'Café Alpha', SYDNEY)],
      decide: () => refusal(PROBLEMS.CITY_REQUEST_DECIDED, { currentStatus: 'authorised' }),
    })
    showQueue()
    const alpha = (await screen.findByText('Café Alpha')).closest('tr') as HTMLElement
    fireEvent.click(within(alpha).getByRole('button', { name: t.adminCityRequests.decline }))
    expect(await screen.findByText(fill(t.adminCityRequests.alreadyDecided, { status: t.adminCityRequests.statuses.authorised }))).toBeInTheDocument()
    await waitFor(() => expect(screen.queryByText('Café Alpha')).not.toBeInTheDocument())
  })

  it('staff with the grant who are not a super admin never reach the queue', async () => {
    const server = queueServer({ superadmin: false, items: [row(ORG_A, 'Café Alpha', SYDNEY)] })
    showQueue()
    // The page sends them back to the console's home; nothing is requested, and the sidebar has no entry.
    await waitFor(() => expect(screen.queryByText(t.adminCityRequests.title)).not.toBeInTheDocument())
    expect(server.loads()).toHaveLength(0)
    expect(screen.queryByRole('link', { name: t.adminCityRequests.title })).not.toBeInTheDocument()
  })

  it('a super admin has the sidebar entry', async () => {
    queueServer({ items: [] })
    showQueue()
    expect(await screen.findByRole('link', { name: t.adminCityRequests.title })).toBeInTheDocument()
  })
})

// ---------------------------------------------------------------------------------------------
// The Owner's team (US6)
// ---------------------------------------------------------------------------------------------

const OWNER_ID = '00000000-0000-4000-8000-000000000001'
const MANAGER_ID = '00000000-0000-4000-8000-0000000000b1'
const STAFF_ID = '00000000-0000-4000-8000-0000000000b2'
const member = (id: string, displayName: string | null, role: 'owner' | 'manager' | 'staff', cityIds: string[]) => ({ id, displayName, role, cityIds })
const TEAM = [
  member(OWNER_ID, 'Meryem Menne', 'owner', []),
  member(MANAGER_ID, 'Max Manager', 'manager', ['dubai-ae']),
  member(STAFF_ID, null, 'staff', []),
]

function teamServer({ role = 'owner', rows, team = TEAM, put, teamFails = false }: {
  role?: 'owner' | 'manager' | 'staff'; rows: OrganisationCity[]; team?: ReturnType<typeof member>[]; put?: RouteHandler; teamFails?: boolean
}) {
  const calls: Call[] = []
  let current = team
  const extraRoutes: Record<string, RouteHandler> = {
    '/merchant/city-catalogue': () => json({ cities: CATALOGUE }),
    '/merchant/cities': record(calls, '/merchant/cities', () => json({ cities: rows })),
    '/merchant/team': record(calls, '/merchant/team', () => (teamFails ? json({ error: 'x' }, 500) : json({ team: current }))),
  }
  for (const m of team) {
    extraRoutes[`/merchant/team/${m.id}/cities`] = record(calls, `/merchant/team/${m.id}/cities`, async (options) => {
      const result = await (put ?? (() => json({ ...m, cityIds: (JSON.parse(String(options.body)) as { cityIds: string[] }).cityIds })))(options)
      if ((result.status ?? 200) < 300) {
        const saved = JSON.parse(String(result.body)) as ReturnType<typeof member>
        current = current.map((c) => (c.id === saved.id ? saved : c))
      }
      return result
    })
  }
  mockCapabilityFetch(merchant(role), { extraRoutes })
  return {
    calls,
    puts: () => calls.filter((c) => c.method === 'PUT'),
    teamLoads: () => calls.filter((c) => c.path === '/merchant/team'),
    cityLoads: () => calls.filter((c) => c.path === '/merchant/cities'),
  }
}
// Sydney is waiting and London was declined: neither may be offered for assignment.
const MIXED = [standing(DUBAI, 'authorised'), standing(BERLIN, 'authorised'), standing(SYDNEY, 'pending'), standing(LONDON, 'declined')]
const teamRow = (name: string) => screen.getByRole('heading', { name }).closest('li') as HTMLElement

describe('the Cities page: the team (owner)', () => {
  it('lists managers and staff accounts only, with the cities each holds, and never the owner', async () => {
    teamServer({ rows: MIXED })
    showCities()
    await screen.findByRole('heading', { name: t.merchantCities.team.title })
    const manager = await waitFor(() => teamRow('Max Manager'))
    expect(within(manager).getByText(t.merchantCities.team.roles.manager)).toBeInTheDocument()
    expect(within(manager).getByText('Dubai, United Arab Emirates')).toBeInTheDocument()
    const staff = teamRow(t.merchantCities.team.unnamed)
    expect(within(staff).getByText(t.merchantCities.team.roles.staff)).toBeInTheDocument()
    expect(within(staff).getByText(t.merchantCities.team.noCities)).toBeInTheDocument()
    expect(screen.queryByRole('heading', { name: 'Meryem Menne' })).not.toBeInTheDocument()
  })

  it('edit offers only the authorised cities, ticked as they are now, and saves exactly the ticked ones', async () => {
    const server = teamServer({ rows: MIXED })
    showCities()
    fireEvent.click(within(await waitFor(() => teamRow('Max Manager'))).getByRole('button', { name: t.merchantCities.team.edit }))

    const dubai = await screen.findByRole('checkbox', { name: /Dubai/ })
    expect(dubai).toBeChecked()
    expect(screen.getByRole('checkbox', { name: /Berlin/ })).not.toBeChecked()
    // Waiting and declined cities are not on offer, in any state: the server would refuse them.
    expect(screen.queryByRole('checkbox', { name: /Sydney/ })).not.toBeInTheDocument()
    expect(screen.queryByRole('checkbox', { name: /London/ })).not.toBeInTheDocument()

    fireEvent.click(screen.getByRole('checkbox', { name: /Berlin/ }))
    fireEvent.click(screen.getByRole('button', { name: t.merchantCities.team.save }))

    expect(await screen.findByText(fill(t.merchantCities.team.saved, { name: 'Max Manager' }))).toBeInTheDocument()
    expect(server.puts()).toEqual([{ path: `/merchant/team/${MANAGER_ID}/cities`, method: 'PUT', body: { cityIds: ['dubai-ae', 'berlin-de'] } }])
    expect(within(teamRow('Max Manager')).getByText('Berlin, Germany')).toBeInTheDocument()
    await waitFor(() => expect(scroll.revealed().length).toBeGreaterThan(0))
  })

  it('unticking everything saves an empty set', async () => {
    const server = teamServer({ rows: MIXED })
    showCities()
    fireEvent.click(within(await waitFor(() => teamRow('Max Manager'))).getByRole('button', { name: t.merchantCities.team.edit }))
    fireEvent.click(await screen.findByRole('checkbox', { name: /Dubai/ }))
    fireEvent.click(screen.getByRole('button', { name: t.merchantCities.team.save }))
    await screen.findByText(fill(t.merchantCities.team.saved, { name: 'Max Manager' }))
    expect(server.puts()[0]!.body).toEqual({ cityIds: [] })
    expect(within(teamRow('Max Manager')).getByText(t.merchantCities.team.noCities)).toBeInTheDocument()
  })

  it('Cancel closes the panel and sends nothing', async () => {
    const server = teamServer({ rows: MIXED })
    showCities()
    fireEvent.click(within(await waitFor(() => teamRow('Max Manager'))).getByRole('button', { name: t.merchantCities.team.edit }))
    fireEvent.click(await screen.findByRole('checkbox', { name: /Berlin/ }))
    fireEvent.click(screen.getByRole('button', { name: t.merchantCities.team.cancel }))
    expect(screen.queryByRole('checkbox', { name: /Berlin/ })).not.toBeInTheDocument()
    expect(server.puts()).toHaveLength(0)
  })

  it('a save that fails stays open, says so, and keeps the ticks for another try', async () => {
    const server = teamServer({ rows: MIXED, put: () => refusal({ type: 'about:blank', title: 'Down', status: 500 }) })
    showCities()
    fireEvent.click(within(await waitFor(() => teamRow('Max Manager'))).getByRole('button', { name: t.merchantCities.team.edit }))
    fireEvent.click(await screen.findByRole('checkbox', { name: /Berlin/ }))
    fireEvent.click(screen.getByRole('button', { name: t.merchantCities.team.save }))
    expect(await screen.findByText(t.merchantCities.team.saveFailed)).toBeInTheDocument()
    expect(screen.getByRole('checkbox', { name: /Berlin/ })).toBeChecked()
    expect(server.puts()).toHaveLength(1)
  })

  it('a city that stopped being assignable re-reads the page instead of guessing', async () => {
    const server = teamServer({
      rows: MIXED,
      put: () => refusal(PROBLEMS.CITY_NOT_ASSIGNABLE, { reason: 'not-authorised', cityIds: ['berlin-de'] }),
    })
    showCities()
    fireEvent.click(within(await waitFor(() => teamRow('Max Manager'))).getByRole('button', { name: t.merchantCities.team.edit }))
    fireEvent.click(await screen.findByRole('checkbox', { name: /Berlin/ }))
    const before = { cities: server.cityLoads().length, team: server.teamLoads().length }
    fireEvent.click(screen.getByRole('button', { name: t.merchantCities.team.save }))
    await waitFor(() => expect(screen.queryByRole('checkbox', { name: /Berlin/ })).not.toBeInTheDocument())
    await waitFor(() => expect(server.cityLoads().length).toBeGreaterThan(before.cities))
    expect(server.teamLoads().length).toBeGreaterThan(before.team)
  })

  it('with no authorised city: says only an authorised city can be assigned, and offers no edit', async () => {
    teamServer({ rows: [standing(SYDNEY, 'pending')] })
    showCities()
    await waitFor(() => teamRow('Max Manager'))
    expect(screen.getByText(t.merchantCities.team.noneAuthorised)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: t.merchantCities.team.edit })).not.toBeInTheDocument()
  })

  it('says so when there are no managers or staff, once the answer is in', async () => {
    teamServer({ rows: MIXED, team: [TEAM[0]!] })
    showCities()
    expect(await screen.findByText(t.merchantCities.team.empty)).toBeInTheDocument()
  })

  it('a failed load offers Try again instead of an empty team', async () => {
    const server = teamServer({ rows: MIXED, teamFails: true })
    showCities()
    const retry = await screen.findByRole('button', { name: t.merchantCities.team.retry })
    expect(screen.queryByText(t.merchantCities.team.empty)).not.toBeInTheDocument()
    fireEvent.click(retry)
    await waitFor(() => expect(server.teamLoads().length).toBeGreaterThan(1))
  })
})

describe('the Cities page: the team is the owner’s alone', () => {
  it.each(['manager', 'staff'] as const)('%s: no team section, and the team is never requested', async (role) => {
    const server = teamServer({ role, rows: [standing(DUBAI, 'authorised')] })
    showCities()
    await screen.findByText(/^Dubai,/)
    expect(screen.queryByRole('heading', { name: t.merchantCities.team.title })).not.toBeInTheDocument()
    expect(server.teamLoads()).toHaveLength(0)
  })
})

// ---------------------------------------------------------------------------------------------
// Removing a city (US7)
// ---------------------------------------------------------------------------------------------

const LIVE_OFFER = '00000000-0000-4000-8000-0000000000c1'

function removalServer({ role = 'owner', rows, del }: { role?: 'owner' | 'manager' | 'staff'; rows: OrganisationCity[]; del?: (cityId: string) => RouteResult }) {
  const calls: Call[] = []
  let current = rows
  const extraRoutes: Record<string, RouteHandler> = {
    '/merchant/city-catalogue': () => json({ cities: CATALOGUE }),
    '/merchant/team': () => json({ team: [] }),
    '/merchant/cities': record(calls, '/merchant/cities', () => json({ cities: current })),
  }
  for (const r of rows) {
    extraRoutes[`/merchant/cities/${r.city.id}`] = record(calls, `/merchant/cities/${r.city.id}`, () => {
      const result = (del ?? (() => ({ status: 204 })))(r.city.id)
      if ((result.status ?? 200) < 300) current = current.filter((c) => c.city.id !== r.city.id)
      return result
    })
  }
  mockCapabilityFetch(merchant(role), { extraRoutes })
  return { calls, deletes: () => calls.filter((c) => c.method === 'DELETE'), loads: () => calls.filter((c) => c.path === '/merchant/cities' && c.method === 'GET') }
}
const blockedBy = (...offers: { id: string; title: string }[]) => refusal(PROBLEMS.CITY_HAS_ACTIVE_OFFERS, { offers })

describe('the Cities page: removing a city (owner)', () => {
  it('Remove asks first, naming what it ends; confirming sends the delete, drops the row and brings the notice into view', async () => {
    const server = removalServer({ rows: [standing(DUBAI, 'authorised'), standing(BERLIN, 'authorised')] })
    showCities()
    await screen.findByText(/^Dubai,/)
    fireEvent.click(within(rowFor('Dubai')).getByRole('button', { name: t.merchantCities.remove }))

    expect(within(rowFor('Dubai')).getByText(fill(t.merchantCities.removeConfirm, { city: 'Dubai, United Arab Emirates' }))).toBeInTheDocument()
    // Nothing is sent until it is confirmed.
    expect(server.deletes()).toHaveLength(0)
    fireEvent.click(within(rowFor('Dubai')).getByRole('button', { name: fill(t.merchantCities.removeConfirmYes, { city: 'Dubai' }) }))

    expect(await screen.findByText(fill(t.merchantCities.removed, { city: 'Dubai, United Arab Emirates' }))).toBeInTheDocument()
    expect(server.deletes()).toEqual([{ path: '/merchant/cities/dubai-ae', method: 'DELETE', body: undefined }])
    await waitFor(() => expect(screen.queryByRole('heading', { name: /^Dubai,/ })).not.toBeInTheDocument())
    expect(screen.getByRole('heading', { name: /^Berlin,/ })).toBeInTheDocument()
    await waitFor(() => expect(scroll.revealed().length).toBeGreaterThan(0))
  })

  it('Keep backs out and sends nothing', async () => {
    const server = removalServer({ rows: [standing(DUBAI, 'authorised')] })
    showCities()
    await screen.findByText(/^Dubai,/)
    fireEvent.click(within(rowFor('Dubai')).getByRole('button', { name: t.merchantCities.remove }))
    fireEvent.click(within(rowFor('Dubai')).getByRole('button', { name: t.merchantCities.removeKeep }))
    expect(within(rowFor('Dubai')).queryByText(/Dubai, United Arab Emirates\? /)).not.toBeInTheDocument()
    expect(within(rowFor('Dubai')).getByRole('button', { name: t.merchantCities.remove })).toBeInTheDocument()
    expect(server.deletes()).toHaveLength(0)
  })

  it('a refusal names the active offers as links to their editors, and the city stays', async () => {
    removalServer({
      rows: [standing(DUBAI, 'authorised', { activeOfferCount: 1 })],
      del: () => blockedBy({ id: LIVE_OFFER, title: 'Zwei Kaffee' }),
    })
    showCities()
    await screen.findByText(/^Dubai,/)
    fireEvent.click(within(rowFor('Dubai')).getByRole('button', { name: t.merchantCities.remove }))
    fireEvent.click(within(rowFor('Dubai')).getByRole('button', { name: fill(t.merchantCities.removeConfirmYes, { city: 'Dubai' }) }))

    const row = await waitFor(() => rowFor('Dubai'))
    expect(await within(row).findByText(fill(t.merchantCities.removeBlocked, { city: 'Dubai, United Arab Emirates' }))).toBeInTheDocument()
    const link = within(row).getByRole('link', { name: 'Zwei Kaffee' })
    expect(link).toHaveAttribute('href', `/konsole/merchant/angebote/${LIVE_OFFER}`)
    // Still listed and still authorised; no success notice.
    expect(within(row).getByText(t.merchantCities.status.authorised)).toBeInTheDocument()
    expect(screen.queryByText(fill(t.merchantCities.removed, { city: 'Dubai, United Arab Emirates' }))).not.toBeInTheDocument()
  })

  it('a request that is waiting is cancelled at once, with no question', async () => {
    const server = removalServer({ rows: [standing(SYDNEY, 'pending')] })
    showCities()
    await screen.findByText(/^Sydney,/)
    fireEvent.click(within(rowFor('Sydney')).getByRole('button', { name: t.merchantCities.cancelRequest }))
    await waitFor(() => expect(screen.queryByRole('heading', { name: /^Sydney,/ })).not.toBeInTheDocument())
    expect(server.deletes().map((c) => c.path)).toEqual(['/merchant/cities/sydney-au'])
  })

  it('a declined request can be cleared, and asking again is still offered beside it', async () => {
    const server = removalServer({ rows: [standing(BERLIN, 'declined')] })
    showCities()
    await screen.findByText(/^Berlin,/)
    expect(within(rowFor('Berlin')).getByRole('button', { name: t.merchantCities.requestAgain })).toBeInTheDocument()
    fireEvent.click(within(rowFor('Berlin')).getByRole('button', { name: t.merchantCities.remove }))
    await waitFor(() => expect(screen.queryByRole('heading', { name: /^Berlin,/ })).not.toBeInTheDocument())
    expect(server.deletes().map((c) => c.path)).toEqual(['/merchant/cities/berlin-de'])
  })

  it('a removal that fails stays on the row and says so', async () => {
    removalServer({ rows: [standing(DUBAI, 'authorised')], del: () => refusal({ type: 'about:blank', title: 'Down', status: 500 }) })
    showCities()
    await screen.findByText(/^Dubai,/)
    fireEvent.click(within(rowFor('Dubai')).getByRole('button', { name: t.merchantCities.remove }))
    fireEvent.click(within(rowFor('Dubai')).getByRole('button', { name: fill(t.merchantCities.removeConfirmYes, { city: 'Dubai' }) }))
    expect(await screen.findByText(t.merchantCities.removeFailed)).toBeInTheDocument()
    expect(rowFor('Dubai')).toBeInTheDocument()
  })

  it('a city that is already gone re-reads the list instead of guessing', async () => {
    const server = removalServer({ rows: [standing(DUBAI, 'authorised')], del: () => refusal(PROBLEMS.NOT_FOUND) })
    showCities()
    await screen.findByText(/^Dubai,/)
    const before = server.loads().length
    fireEvent.click(within(rowFor('Dubai')).getByRole('button', { name: t.merchantCities.remove }))
    fireEvent.click(within(rowFor('Dubai')).getByRole('button', { name: fill(t.merchantCities.removeConfirmYes, { city: 'Dubai' }) }))
    await waitFor(() => expect(server.loads().length).toBeGreaterThan(before))
  })

  it.each(['manager', 'staff'] as const)('%s: no remove or cancel control on any row', async (role) => {
    removalServer({ role, rows: [standing(DUBAI, 'authorised')] })
    showCities()
    await screen.findByText(/^Dubai,/)
    expect(screen.queryByRole('button', { name: t.merchantCities.remove })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: t.merchantCities.cancelRequest })).not.toBeInTheDocument()
  })
})

function staffRemovalServer({ items, del }: { items: ReturnType<typeof row>[]; del?: () => RouteResult }) {
  const calls: Call[] = []
  let current = items
  const routes: Record<string, RouteHandler> = {
    '/admin/merchant-cities': record(calls, '/admin/merchant-cities', () => json({ items: current, nextCursor: null })),
  }
  for (const r of items) {
    const path = `/admin/merchant-cities/${r.organisationId}/${r.city.id}`
    routes[path] = record(calls, path, () => {
      const result = (del ?? (() => ({ status: 204 })))()
      if ((result.status ?? 200) < 300) current = current.filter((x) => x !== r)
      return result
    })
  }
  mockCapabilityFetch(staffSnapshot({ grants: { merchant_offers: true }, isSuperadmin: true }), { extraRoutes: routes })
  return { deletes: () => calls.filter((c) => c.method === 'DELETE') }
}

describe('the staff page: removing an authorised city (super admin)', () => {
  it('Remove asks first, then deletes, drops the row and says what happened', async () => {
    const server = staffRemovalServer({ items: [row(ORG_A, 'Café Alpha', SYDNEY, 'authorised'), row(ORG_B, 'Bistro Beta', LONDON, 'authorised')] })
    showQueue()
    const alpha = (await screen.findByText('Café Alpha')).closest('tr') as HTMLElement
    fireEvent.click(within(alpha).getByRole('button', { name: t.adminCityRequests.remove }))
    expect(within(alpha).getByText(fill(t.adminCityRequests.removeConfirm, { city: 'Sydney, Australia', organisation: 'Café Alpha' }))).toBeInTheDocument()
    expect(server.deletes()).toHaveLength(0)
    fireEvent.click(within(alpha).getByRole('button', { name: t.adminCityRequests.removeConfirmYes }))

    expect(await screen.findByText(fill(t.adminCityRequests.removed, { city: 'Sydney, Australia', organisation: 'Café Alpha' }))).toBeInTheDocument()
    expect(server.deletes().map((c) => c.path)).toEqual([`/admin/merchant-cities/${ORG_A}/sydney-au`])
    await waitFor(() => expect(screen.queryByText('Café Alpha')).not.toBeInTheDocument())
    expect(screen.getByText('Bistro Beta')).toBeInTheDocument()
  })

  it('a refusal names the active offers and the row stays', async () => {
    staffRemovalServer({
      items: [row(ORG_A, 'Café Alpha', SYDNEY, 'authorised')],
      del: () => blockedBy({ id: LIVE_OFFER, title: 'Zwei Kaffee' }, { id: '00000000-0000-4000-8000-0000000000c2', title: 'Brunch' }),
    })
    showQueue()
    const alpha = (await screen.findByText('Café Alpha')).closest('tr') as HTMLElement
    fireEvent.click(within(alpha).getByRole('button', { name: t.adminCityRequests.remove }))
    fireEvent.click(within(alpha).getByRole('button', { name: t.adminCityRequests.removeConfirmYes }))
    expect(await screen.findByText(fill(t.adminCityRequests.removeBlocked, { city: 'Sydney, Australia', organisation: 'Café Alpha', offers: 'Zwei Kaffee, Brunch' }))).toBeInTheDocument()
    expect(screen.getByText('Café Alpha')).toBeInTheDocument()
  })

  it('a waiting request has Authorise and Decline, never Remove', async () => {
    staffRemovalServer({ items: [row(ORG_A, 'Café Alpha', SYDNEY, 'pending')] })
    showQueue()
    const alpha = (await screen.findByText('Café Alpha')).closest('tr') as HTMLElement
    expect(within(alpha).getByRole('button', { name: t.adminCityRequests.authorise })).toBeInTheDocument()
    expect(within(alpha).queryByRole('button', { name: t.adminCityRequests.remove })).not.toBeInTheDocument()
  })
})
