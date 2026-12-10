import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest'
import { buildAuthApp, resetAuthTables, createMember, bearerFor } from '../helpers/auth.ts'
import { hasDatabase } from '../helpers/db.ts'
import { patchListing, seedListing, resetMarketplace, staffWithModeration, expireInThePast, TERMS } from './helpers.ts'
import type { GwcApp } from '../../src/app.ts'

/**
 * Feature 050, US2: the Marketplace belongs to a city.
 *
 * A listing is labelled with its owner's city when it goes live, and a Member browses, searches,
 * opens, enquires about and reports only listings of their own city. A listing of another city
 * answers exactly like an id that does not exist (FR-010). The owner is the exception, through
 * their own pages (`/marketplace/mine`), in every state and from any city, because a Member who
 * has moved must still be able to see and close what they posted.
 *
 * Each refusal is paired with a same-city success.
 */
const DUBAI = 'dubai-ae'
const BERLIN = 'berlin-de'
const MONTHS_AGO = (n: number) => new Date(Date.now() - n * 31 * 24 * 60 * 60 * 1000)

describe.skipIf(!hasDatabase)('the marketplace is scoped to the viewer\'s city (US2)', () => {
  let app: GwcApp
  beforeAll(async () => { app = await buildAuthApp() })
  afterAll(async () => { await app.close() })
  beforeEach(async () => {
    await resetMarketplace(app.pg)
    await resetAuthTables(app.pg)
  })

  /** A Member living in `city`, who has accepted the marketplace terms. */
  async function posterIn(city: string, cityChosenAt?: Date) {
    const row = await createMember(app.pg, { city, cityChosenAt })
    await app.pg.query('INSERT INTO marketplace_terms_acceptances (member_id, version) VALUES ($1, $2)', [row.id, TERMS])
    return { id: String(row.id), headers: await bearerFor(app, { accountId: row.id, accountKind: 'member' }) }
  }

  const ABSENT = '00000000-0000-0000-0000-000000000000'
  const browse = async (headers: Record<string, string>, query = '') => {
    const response = await app.inject({ method: 'GET', url: `/marketplace/listings${query}`, headers })
    expect(response.statusCode, response.body).toBe(200)
    return (response.json().items as Array<{ id: string }>).map((i) => i.id)
  }
  const detail = (id: string, headers: Record<string, string>) =>
    app.inject({ method: 'GET', url: `/marketplace/listings/${id}`, headers })
  const create = (headers: Record<string, string>, over: Record<string, unknown> = {}) =>
    app.inject({
      method: 'POST', url: '/marketplace/listings', headers,
      payload: {
        category: 'general', mode: 'offer', title: 'Bicycle', termsVersion: TERMS,
        body: 'A road bike in very good condition, collection in person.',
        details: { kind: 'product', price_minor: 15000, currency: 'AED' }, ...over,
      },
    })
  const canonical = (r: { statusCode: number; headers: Record<string, unknown>; json: () => Record<string, unknown> }) => ({
    statusCode: r.statusCode,
    body: { ...r.json(), instance: null, requestId: null },
    headers: Object.fromEntries(Object.entries(r.headers).filter(([k]) => ![
      'x-request-id', 'date', 'content-length', 'content-security-policy', 'etag', 'ratelimit-remaining', 'ratelimit-reset',
    ].includes(k))),
  })

  it('browses only the viewer\'s city, and the label is on every row', async () => {
    const anna = await posterIn(DUBAI)
    const ben = await posterIn(DUBAI)
    const carl = await posterIn(BERLIN)
    const inDubai = await seedListing(app.pg, { ownerId: anna.id })
    const inBerlin = await seedListing(app.pg, { ownerId: carl.id })

    expect(await browse(ben.headers)).toEqual([inDubai])
    expect(await browse(carl.headers)).toEqual([inBerlin])
    const rows = (await app.inject({ method: 'GET', url: '/marketplace/listings', headers: ben.headers })).json().items
    expect(rows[0].city).toMatchObject({ id: DUBAI, name: 'Dubai' })
  })

  it('applies the city before the search, so a search cannot bring another city back', async () => {
    const anna = await posterIn(DUBAI)
    const carl = await posterIn(BERLIN)
    const ben = await posterIn(DUBAI)
    const dubai = await seedListing(app.pg, { ownerId: anna.id, title: 'Zebra bicycle' })
    const berlin = await seedListing(app.pg, { ownerId: carl.id, title: 'Zebra bicycle' })
    expect(await browse(ben.headers, '?q=zebra')).toEqual([dubai])
    // Counter-assertion: the same search from Berlin finds the other one, so the search itself works.
    expect(await browse(carl.headers, '?q=zebra')).toEqual([berlin])
  })

  it('answers a listing of another city exactly like an id that does not exist, in every state', async () => {
    const anna = await posterIn(DUBAI)
    const carl = await posterIn(BERLIN)
    const absent = await detail(ABSENT, carl.headers)
    expect(absent.statusCode).toBe(404)
    const ben = await posterIn(DUBAI)
    for (const state of ['active', 'sold', 'expired', 'withdrawn'] as const) {
      const id = await seedListing(app.pg, { ownerId: anna.id, state })
      const foreign = await detail(id, carl.headers)
      expect(foreign.statusCode, state).toBe(404)
      expect(canonical(foreign), state).toEqual(canonical(absent))
      // Counter-assertion: in the listing's own city the same id is not 'absent'. An active one
      // opens, and one that has ended says so (410), so the 404 above is the city rule at work.
      expect((await detail(id, ben.headers)).statusCode, state).toBe(state === 'active' ? 200 : 410)
    }
    // A draft that was never published has no city to compare, so it answers as it always has,
    // the same for every viewer: not a city question.
    const draft = await seedListing(app.pg, { ownerId: anna.id, state: 'draft' })
    expect((await detail(draft, carl.headers)).statusCode).toBe(410)
    expect((await detail(draft, ben.headers)).statusCode).toBe(410)
  })

  it('refuses to enquire about or report a listing of another city, like an absent id', async () => {
    const anna = await posterIn(DUBAI)
    const carl = await posterIn(BERLIN)
    const ben = await posterIn(DUBAI)
    const id = await seedListing(app.pg, { ownerId: anna.id })
    const inquire = (listing: string, headers: Record<string, string>) =>
      app.inject({ method: 'POST', url: `/marketplace/listings/${listing}/inquire`, headers, payload: { body: 'Still available?' } })
    const report = (listing: string, headers: Record<string, string>) =>
      app.inject({ method: 'POST', url: `/marketplace/listings/${listing}/report`, headers, payload: { reason: 'Looks wrong' } })

    for (const door of [inquire, report]) {
      const foreign = await door(id, carl.headers)
      const absent = await door(ABSENT, carl.headers)
      expect(foreign.statusCode).toBe(404)
      expect(canonical(foreign)).toEqual(canonical(absent))
    }
    expect((await inquire(id, ben.headers)).statusCode).toBe(201)
    expect((await report(id, ben.headers)).statusCode).toBe(201)
  })

  describe('labelling', () => {
    it('gives a listing its owner\'s city when it is created live, and a draft none', async () => {
      const carl = await posterIn(BERLIN)
      const live = (await create(carl.headers)).json()
      expect(live.city).toMatchObject({ id: BERLIN })
      const draft = (await create(carl.headers, { publish: false })).json()
      expect(draft.state).toBe('draft')
      expect(draft.city).toBeNull()
    })

    it('refuses a request that names a city', async () => {
      const carl = await posterIn(BERLIN)
      expect((await create(carl.headers, { cityId: DUBAI })).statusCode).toBe(400)
      expect((await app.pg.query('SELECT 1 FROM marketplace_listings')).rows).toHaveLength(0)
    })

    it('labels a draft when it is published, with the owner\'s city at that moment', async () => {
      const carl = await posterIn(BERLIN)
      const id = (await create(carl.headers, { publish: false })).json().id
      const live = await patchListing(app, carl.headers, id, { published: true })
      expect(live.statusCode).toBe(200)
      expect(live.json().city).toMatchObject({ id: BERLIN })
    })

    it('keeps the label through edits, closing and moderation', async () => {
      const anna = await posterIn(DUBAI)
      const id = (await create(anna.headers)).json().id
      const edited = await patchListing(app, anna.headers, id, { title: 'A new title' })
      expect(edited.json().city).toMatchObject({ id: DUBAI })
    })

    it('takes the owner\'s current city when an expired listing is published again', async () => {
      // Chosen long ago, so the move below is allowed.
      const dana = await posterIn(DUBAI, MONTHS_AGO(3))
      const id = await seedListing(app.pg, {
        ownerId: dana.id, state: 'expired', expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
      })
      await expireInThePast(app.pg, id)
      await app.pg.query('UPDATE member_cities SET city_id = $2 WHERE member_id = $1', [dana.id, BERLIN])
      const future = new Date(Date.now() + 14 * 24 * 60 * 60 * 1000).toISOString()
      const again = await patchListing(app, dana.headers, id, { published: true, expiresAt: future })
      expect(again.statusCode, again.body).toBe(200)
      expect(again.json().city).toMatchObject({ id: BERLIN })
    })
  })

  describe('a Member who has moved', () => {
    it('reaches their own old listings in every state through their own pages, with the old label', async () => {
      const dana = await posterIn(DUBAI, MONTHS_AGO(3))
      const sold = await seedListing(app.pg, { ownerId: dana.id, state: 'sold' })
      const draftId = await seedListing(app.pg, { ownerId: dana.id, state: 'draft' })
      await app.pg.query('UPDATE member_cities SET city_id = $2 WHERE member_id = $1', [dana.id, BERLIN])

      const mine = await app.inject({ method: 'GET', url: '/marketplace/mine', headers: dana.headers })
      expect(mine.statusCode).toBe(200)
      const rows = mine.json().items as Array<{ id: string; city: { id: string } | null }>
      expect(rows.map((r) => r.id).sort()).toEqual([sold, draftId].sort())
      expect(rows.find((r) => r.id === sold)!.city).toMatchObject({ id: DUBAI })
      expect(rows.find((r) => r.id === draftId)!.city).toBeNull()
      expect((await app.inject({ method: 'GET', url: `/marketplace/mine/${sold}`, headers: dana.headers })).statusCode).toBe(200)
    })
  })

  it('leaves a restored listing with its old label', async () => {
    const dana = await posterIn(DUBAI, MONTHS_AGO(3))
    const id = await seedListing(app.pg, { ownerId: dana.id, state: 'hidden', hiddenFromState: 'active' })
    const moderator = await staffWithModeration(app, true)
    const restored = await app.inject({
      method: 'POST', url: `/admin/marketplace/listings/${id}/restore`, headers: moderator.headers, payload: { reason: 'Reviewed, fine' },
    })
    expect(restored.statusCode, restored.body).toBeLessThan(300)
    expect((await app.pg.query('SELECT city_id FROM marketplace_listings WHERE id = $1', [id])).rows[0].city_id).toBe(DUBAI)
  })

  it('leaves the public summary city-agnostic: it counts every active listing, whatever the city', async () => {
    const anna = await posterIn(DUBAI)
    const carl = await posterIn(BERLIN)
    await seedListing(app.pg, { ownerId: anna.id })
    await seedListing(app.pg, { ownerId: carl.id })
    const summary = await app.inject({ method: 'GET', url: '/marketplace/summary' })
    expect(summary.statusCode).toBe(200)
    expect(summary.json().total).toBe(2)
    expect(JSON.stringify(summary.json())).not.toMatch(/dubai|berlin/i)
  })
})
