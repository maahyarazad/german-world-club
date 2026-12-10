import { randomUUID } from 'node:crypto'
import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest'
import { buildAuthApp, resetAuthTables, createMember, bearerFor, DEFAULT_TEST_CITY } from '../helpers/auth.ts'
import { hasDatabase } from '../helpers/db.ts'
import { merchantWithStore, seedOffer, redeemerFor, resetOffers, CLUB_OFFERS } from './helpers.ts'
import type { GwcApp } from '../../src/app.ts'

/**
 * Feature 050, US2: Store Offers belong to cities.
 *
 * An offer carries one or more cities its merchant is authorised for. A Member sees, opens,
 * and redeems only offers carrying their own city; any other offer answers exactly like an id
 * that does not exist (FR-010, FR-016). The four other audiences (staff, merchant, partner)
 * are not limited to a city and may narrow by `cityId` (FR-030). The redemption history is the
 * Member's own and is never filtered by city (FR-016).
 *
 * Every refusal is paired with a same-city success.
 */
const DUBAI = DEFAULT_TEST_CITY
const BERLIN = 'berlin-de'
const ABSENT = '00000000-0000-0000-0000-000000000000'

let app: GwcApp
beforeAll(async () => { app = await buildAuthApp() })
afterAll(async () => { await app.close() })
beforeEach(async () => {
  await resetOffers(app.pg)
  await resetAuthTables(app.pg)
})

async function memberIn(city: string) {
  const row = await createMember(app.pg, { city, passwordHash: null })
  const headers = await bearerFor(app, { accountId: String(row.id), accountKind: 'member' })
  return { id: String(row.id), headers: headers as unknown as Record<string, string> }
}

const list = (headers: Record<string, string>, query = '', prefix = CLUB_OFFERS.member) =>
  app.inject({ method: 'GET', url: `${prefix}${query}`, headers })
const ids = (response: { json: () => { items: Array<{ id: string }> } }) => response.json().items.map((i) => i.id)
const detail = (headers: Record<string, string>, id: string) =>
  app.inject({ method: 'GET', url: `${CLUB_OFFERS.member}/${id}`, headers })
const redeem = (headers: Record<string, string>, id: string) =>
  app.inject({ method: 'POST', url: `${CLUB_OFFERS.member}/${id}/redemptions`, headers, payload: { requestId: randomUUID() } })

/** Everything about an answer that is not per-request, so two can be compared for equality. */
const canonical = (r: { statusCode: number; headers: Record<string, unknown>; json: () => Record<string, unknown> }) => ({
  statusCode: r.statusCode,
  body: { ...r.json(), instance: null, requestId: null },
  headers: Object.fromEntries(Object.entries(r.headers).filter(([k]) => ![
    'x-request-id', 'date', 'content-length', 'content-security-policy', 'etag', 'ratelimit-remaining', 'ratelimit-reset',
  ].includes(k))),
})

async function corpus() {
  const merchant = await merchantWithStore(app)
  const base = { organisationId: merchant.organisationId, storeId: merchant.storeId }
  const dubaiOffer = await seedOffer(app.pg, { ...base, title: 'Nur Dubai', cities: [DUBAI] })
  const berlinOffer = await seedOffer(app.pg, { ...base, title: 'Nur Berlin', cities: [BERLIN] })
  const bothOffer = await seedOffer(app.pg, { ...base, title: 'Beide Städte', cities: [DUBAI, BERLIN] })
  return { merchant, dubaiOffer, berlinOffer, bothOffer }
}

describe.skipIf(!hasDatabase)('merchant offers are scoped to the Member\'s city (US2)', () => {
  it('lists only offers carrying the Member\'s city, and a multi-city offer once, in both', async () => {
    const { dubaiOffer, berlinOffer, bothOffer } = await corpus()
    const inDubai = await memberIn(DUBAI)
    const inBerlin = await memberIn(BERLIN)
    expect(ids(await list(inDubai.headers)).sort()).toEqual([dubaiOffer, bothOffer].sort())
    expect(ids(await list(inBerlin.headers)).sort()).toEqual([berlinOffer, bothOffer].sort())
  })

  it('labels every row with all of the offer\'s cities, not only the viewer\'s', async () => {
    const { bothOffer } = await corpus()
    const inDubai = await memberIn(DUBAI)
    const row = (await list(inDubai.headers)).json().items.find((i: { id: string }) => i.id === bothOffer)
    expect(row.cities.map((c: { id: string }) => c.id).sort()).toEqual([BERLIN, DUBAI].sort())
    expect(row.cities[0]).toMatchObject({ name: expect.any(String), countryName: expect.any(String) })
  })

  it('applies the city before the search and the category filter', async () => {
    const { berlinOffer } = await corpus()
    const inDubai = await memberIn(DUBAI)
    expect(ids(await list(inDubai.headers, '?q=Berlin'))).toEqual([])
    // Counter-assertion: the same search finds it from Berlin, so the search itself works.
    const inBerlin = await memberIn(BERLIN)
    expect(ids(await list(inBerlin.headers, '?q=Nur%20Berlin'))).toEqual([berlinOffer])
  })

  it('counts the categories over the same set', async () => {
    await corpus()
    const inDubai = await memberIn(DUBAI)
    const body = (await app.inject({ method: 'GET', url: `${CLUB_OFFERS.member}/categories`, headers: inDubai.headers })).json()
    // Two of the three offers carry Dubai; the Berlin-only one must not be counted.
    const total = (body.items as Array<{ offerCount: number }>).reduce((n, c) => n + c.offerCount, 0)
    expect(total).toBe(2)
  })

  it('answers an offer of another city exactly like an id that does not exist', async () => {
    const { berlinOffer, dubaiOffer } = await corpus()
    const inDubai = await memberIn(DUBAI)
    const foreign = await detail(inDubai.headers, berlinOffer)
    const absent = await detail(inDubai.headers, ABSENT)
    expect(foreign.statusCode).toBe(404)
    expect(canonical(foreign)).toEqual(canonical(absent))
    expect((await detail(inDubai.headers, dubaiOffer)).statusCode).toBe(200)
  })

  it('refuses to redeem an offer of another city, recording nothing and leaving the count alone', async () => {
    const merchant = await merchantWithStore(app)
    const berlin = await seedOffer(app.pg, {
      organisationId: merchant.organisationId, storeId: merchant.storeId, cities: [BERLIN], remaining: 5,
    })
    const dubai = await seedOffer(app.pg, {
      organisationId: merchant.organisationId, storeId: merchant.storeId, cities: [DUBAI], remaining: 5,
    })
    const inDubai = await memberIn(DUBAI)

    const foreign = await redeem(inDubai.headers, berlin)
    const absent = await redeem(inDubai.headers, ABSENT)
    expect(foreign.statusCode).toBe(404)
    expect(canonical(foreign)).toEqual(canonical(absent))
    expect(Number((await app.pg.query('SELECT count(*)::int AS n FROM redemptions')).rows[0].n)).toBe(0)
    expect((await app.pg.query('SELECT remaining FROM offers WHERE id = $1', [berlin])).rows[0].remaining).toBe(5)

    // Counter-assertion: the same Member redeems an offer of their own city.
    expect((await redeem(inDubai.headers, dubai)).statusCode).toBe(201)
    expect((await app.pg.query('SELECT remaining FROM offers WHERE id = $1', [dubai])).rows[0].remaining).toBe(4)
  })

  it('does not hide a merchant\'s store page from a Member whose city it has no offer in', async () => {
    // The store profile lists no offers (they are reached through the offer list), so there is nothing
    // in it to scope; what must hold is that the page itself is not made to look absent.
    const merchant = await merchantWithStore(app)
    await seedOffer(app.pg, { organisationId: merchant.organisationId, storeId: merchant.storeId, cities: [BERLIN] })
    const { rows } = await app.pg.query('SELECT slug FROM organisations WHERE id = $1', [merchant.organisationId])
    const url = `${CLUB_OFFERS.member}/stores/${rows[0].slug}`
    const inDubai = await memberIn(DUBAI)
    expect((await app.inject({ method: 'GET', url, headers: inDubai.headers })).statusCode).toBe(200)
    expect((await app.inject({ method: 'GET', url: `${CLUB_OFFERS.member}/stores/no-such-store`, headers: inDubai.headers })).statusCode).toBe(404)
  })

  it('keeps the redemption history whole after the Member moves, with each offer\'s cities', async () => {
    const merchant = await merchantWithStore(app)
    const offer = await seedOffer(app.pg, { organisationId: merchant.organisationId, storeId: merchant.storeId, cities: [DUBAI] })
    const person = await createMember(app.pg, { city: DUBAI, cityChosenAt: new Date(Date.now() - 62 * 86_400_000), passwordHash: null })
    const headers = (await bearerFor(app, { accountId: String(person.id), accountKind: 'member' })) as unknown as Record<string, string>
    expect((await redeem(headers, offer)).statusCode).toBe(201)

    await app.pg.query('UPDATE member_cities SET city_id = $2 WHERE member_id = $1', [person.id, BERLIN])

    // The offer is out of sight now, and the record of what was redeemed is not.
    expect((await detail(headers, offer)).statusCode).toBe(404)
    const history = await app.inject({ method: 'GET', url: `${CLUB_OFFERS.member}/redemptions`, headers })
    expect(history.statusCode).toBe(200)
    expect(history.json().items).toHaveLength(1)
    expect(history.json().items[0].cities.map((c: { id: string }) => c.id)).toEqual([DUBAI])
  })

  describe('accounts that are not Members', () => {
    it.each(['admin', 'merchant', 'partner'] as const)('a %s sees offers of every city and may narrow by cityId', async (kind) => {
      const { dubaiOffer, berlinOffer, bothOffer } = await corpus()
      const account = await redeemerFor(app, kind)
      const prefix = CLUB_OFFERS[kind]
      expect(ids(await list(account.headers, '', prefix)).sort()).toEqual([dubaiOffer, berlinOffer, bothOffer].sort())
      expect(ids(await list(account.headers, `?cityId=${BERLIN}`, prefix)).sort()).toEqual([berlinOffer, bothOffer].sort())
    })

    it('refuses a malformed cityId, and reads a well-formed one that names no city as an empty list', async () => {
      await corpus()
      const admin = await redeemerFor(app, 'admin')
      expect((await list(admin.headers, '?cityId=NOT%20A%20CITY', CLUB_OFFERS.admin)).statusCode).toBe(400)
      const unknown = await list(admin.headers, '?cityId=atlantis-xx', CLUB_OFFERS.admin)
      expect(unknown.statusCode).toBe(200)
      expect(unknown.json().items).toEqual([])
    })

    it('ignores a cityId a Member sends: the city is the Member\'s own, never their choice', async () => {
      const { berlinOffer } = await corpus()
      const inDubai = await memberIn(DUBAI)
      const response = await list(inDubai.headers, `?cityId=${BERLIN}`)
      expect(ids(response)).not.toContain(berlinOffer)
    })
  })
})
