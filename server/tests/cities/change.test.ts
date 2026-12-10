import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest'
import { PROBLEMS } from '@gwc/contracts/errors'
import { buildAuthApp, resetAuthTables, createMember, bearerFor, signIn } from '../helpers/auth.ts'
import { resetMarketplace, seedListing, poster } from '../marketplace/helpers.ts'
import { hasDatabase } from '../helpers/db.ts'
import type { GwcApp } from '../../src/app.ts'

/**
 * Swapping to another city (feature 050, US3): PUT /member/city with a `fromCityId`.
 *
 * One swap per UTC month, never while a listing is active, and only on a confirmation that
 * still describes reality. The refusals are asserted in the contract's order, each with the
 * counter-assertion that a valid request still succeeds afterwards: a refusal that left the
 * door shut would pass every "is refused" test written against a server that always refused.
 */
let app: GwcApp
beforeAll(async () => { app = await buildAuthApp() })
afterAll(async () => { await app.close() })
beforeEach(async () => {
  await resetAuthTables(app.pg)
  await resetMarketplace(app.pg)
})

const firstOfMonth = (offset = 0, now = new Date()) =>
  new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + offset, 1))
const day = (d: Date) => d.toISOString().slice(0, 10)
/** What a swap made now blocks the next one until: the first of next month, UTC. */
const NEXT_WINDOW = day(firstOfMonth(1))

/** A Member who chose Dubai last month, so this month's change is still unspent. */
async function resident(opts: { city?: string; chosenThisMonth?: boolean } = {}) {
  const row = await createMember(app.pg, {
    city: opts.city ?? 'dubai-ae',
    cityChosenAt: opts.chosenThisMonth ? undefined : new Date(Date.UTC(firstOfMonth(-1).getUTCFullYear(), firstOfMonth(-1).getUTCMonth(), 15)),
  })
  const headers = (await bearerFor(app, { accountId: String(row.id), accountKind: 'member' })) as unknown as Record<string, string>
  return { id: String(row.id), email: String(row.email), headers }
}
type Resident = Awaited<ReturnType<typeof resident>>

const put = (headers: Record<string, string>, payload: unknown) =>
  app.inject({ method: 'PUT', url: '/member/city', headers, payload: payload as object })
const swap = (to: string, from = 'dubai-ae', extra: Record<string, unknown> = {}) =>
  ({ cityId: to, confirm: { fromCityId: from, nextWindowOn: NEXT_WINDOW, ...extra } })
const mine = (headers: Record<string, string>) => app.inject({ method: 'GET', url: '/member/city', headers })
const ledger = async (memberId: string) =>
  (await app.pg.query(
    `SELECT from_city_id, to_city_id FROM member_city_changes WHERE member_id = $1 ORDER BY changed_at, id`, [memberId])).rows
const currentCity = async (memberId: string) =>
  String((await app.pg.query('SELECT city_id FROM member_cities WHERE member_id = $1', [memberId])).rows[0].city_id)
const closeListing = (id: string) =>
  app.pg.query(`UPDATE marketplace_listings SET state = 'withdrawn', state_changed_at = now() WHERE id = $1`, [id])

describe.skipIf(!hasDatabase)('swapping city', () => {
  describe('a Member whose month is unspent', () => {
    it('is told they can change, and the exact date the next change opens', async () => {
      const m = await resident()
      const body = (await mine(m.headers)).json()
      expect(body).toMatchObject({ city: { id: 'dubai-ae' }, canChange: true, reason: null, nextWindowOn: NEXT_WINDOW, openRecords: [] })
    })

    it('swaps, records the move, and from then on is blocked until the first of next month', async () => {
      const m = await resident()
      const response = await put(m.headers, swap('sydney-au'))
      expect(response.statusCode, response.body).toBe(200)
      expect(response.json()).toMatchObject({
        city: { id: 'sydney-au', name: 'Sydney', countryName: 'Australia' },
        canChange: false, reason: 'month-used', nextWindowOn: NEXT_WINDOW, openRecords: [],
      })
      expect(await currentCity(m.id)).toBe('sydney-au')
      // The first selection (last month) and this swap.
      expect(await ledger(m.id)).toEqual([
        { from_city_id: null, to_city_id: 'dubai-ae' },
        { from_city_id: 'dubai-ae', to_city_id: 'sydney-au' },
      ])
    })

    it('writes an audit entry with the old and new city, and nothing else about the Member', async () => {
      const m = await resident()
      await put(m.headers, swap('sydney-au'))
      const { rows } = await app.pg.query(
        `SELECT detail, actor_id::text AS actor_id FROM audit_log WHERE action = 'city_changed' AND actor_id = $1`, [m.id])
      expect(rows).toHaveLength(1)
      expect(rows[0].detail).toEqual({ cityFrom: 'dubai-ae', cityTo: 'sydney-au' })
    })

    it('a second swap in the same month is refused with the date the next one opens (the counter-assertion for the swap above)', async () => {
      const m = await resident()
      expect((await put(m.headers, swap('sydney-au'))).statusCode).toBe(200)
      const again = await put(m.headers, swap('london-gb', 'sydney-au'))
      expect(again.statusCode).toBe(409)
      expect(again.json()).toMatchObject({ type: PROBLEMS.CITY_CHANGE_NOT_AVAILABLE.type, nextWindowOn: NEXT_WINDOW })
      expect(await currentCity(m.id)).toBe('sydney-au')
      expect(await ledger(m.id)).toHaveLength(2)
    })
  })

  describe('a Member who has already used this month', () => {
    it('is told so on the profile read, with the date', async () => {
      const m = await resident({ chosenThisMonth: true })
      expect((await mine(m.headers)).json()).toMatchObject({ canChange: false, reason: 'month-used', nextWindowOn: NEXT_WINDOW })
    })

    it('is refused 409 city-change-not-available, with the date and nothing else', async () => {
      const m = await resident({ chosenThisMonth: true })
      const response = await put(m.headers, swap('sydney-au'))
      expect(response.statusCode).toBe(409)
      const body = response.json()
      expect(body.type).toBe(PROBLEMS.CITY_CHANGE_NOT_AVAILABLE.type)
      expect(body.nextWindowOn).toBe(NEXT_WINDOW)
      expect(body.openRecords).toBeUndefined()
      expect(await currentCity(m.id)).toBe('dubai-ae')
      expect(await ledger(m.id)).toHaveLength(1)
    })
  })

  describe('refusals come in the contract\'s order, and each changes nothing and uses nothing', () => {
    const untouched = async (m: Resident, city = 'dubai-ae', entries = 1) => {
      expect(await currentCity(m.id)).toBe(city)
      expect(await ledger(m.id)).toHaveLength(entries)
    }

    it('1. a city outside the catalogue is 422 city-unknown, even when everything else is also wrong', async () => {
      const m = await resident({ chosenThisMonth: true })
      await seedListing(app.pg, { ownerId: m.id })
      const response = await put(m.headers, swap('atlantis-xx', 'london-gb', { nextWindowOn: '1999-01-01' }))
      expect(response.statusCode).toBe(422)
      expect(response.json().type).toBe(PROBLEMS.CITY_UNKNOWN.type)
      await untouched(m)
    })

    it('2. the city they are already in is 422 city-unchanged, ahead of a stale confirmation', async () => {
      const m = await resident()
      const response = await put(m.headers, swap('dubai-ae', 'london-gb', { nextWindowOn: '1999-01-01' }))
      expect(response.statusCode).toBe(422)
      expect(response.json().type).toBe(PROBLEMS.CITY_UNCHANGED.type)
      await untouched(m)
    })

    it('3. a confirmation naming another current city is stale, and carries the fresh facts', async () => {
      const m = await resident()
      const response = await put(m.headers, swap('sydney-au', 'london-gb'))
      expect(response.statusCode).toBe(409)
      const body = response.json()
      expect(body.type).toBe(PROBLEMS.CITY_CONFIRMATION_STALE.type)
      expect(body.current).toMatchObject({ city: { id: 'dubai-ae' }, canChange: true, nextWindowOn: NEXT_WINDOW })
      await untouched(m)
    })

    it('3. a confirmation for last month\'s date is stale too: the screen was left open over midnight on the 1st', async () => {
      // The server's clock is the database's, so a JavaScript fake clock cannot move it. What a month
      // rollover changes is what the screen was shown, so the test sends that: the date a screen opened
      // in the previous month would hold, while the server now says the next window is a month later.
      const m = await resident()
      const response = await put(m.headers, swap('sydney-au', 'dubai-ae', { nextWindowOn: day(firstOfMonth(0)) }))
      expect(response.statusCode).toBe(409)
      expect(response.json()).toMatchObject({ type: PROBLEMS.CITY_CONFIRMATION_STALE.type, current: { nextWindowOn: NEXT_WINDOW } })
      await untouched(m)
    })

    it('3. a stale refusal outranks the active-listing and the used-month refusals', async () => {
      const m = await resident({ chosenThisMonth: true })
      await seedListing(app.pg, { ownerId: m.id })
      const response = await put(m.headers, swap('sydney-au', 'london-gb'))
      expect(response.json().type).toBe(PROBLEMS.CITY_CONFIRMATION_STALE.type)
    })

    it('4. an active listing is 409 city-open-records, naming it by id, title and category only', async () => {
      const m = await resident()
      const id = await seedListing(app.pg, { ownerId: m.id, title: 'A sofa', category: 'general' })
      const response = await put(m.headers, swap('sydney-au'))
      expect(response.statusCode).toBe(409)
      const body = response.json()
      expect(body.type).toBe(PROBLEMS.CITY_OPEN_RECORDS.type)
      expect(body.openRecords).toEqual([{ id, title: 'A sofa', category: 'general' }])
      await untouched(m)
    })

    it('4. open listings outrank a used month, because the Member can act on the first', async () => {
      const m = await resident({ chosenThisMonth: true })
      await seedListing(app.pg, { ownerId: m.id })
      expect((await put(m.headers, swap('sydney-au'))).json().type).toBe(PROBLEMS.CITY_OPEN_RECORDS.type)
      expect((await mine(m.headers)).json()).toMatchObject({ canChange: false, reason: 'open-records' })
    })

    it('4. a draft, a sold, a withdrawn and a hidden listing do not block (only an active one does)', async () => {
      const m = await resident()
      for (const state of ['draft', 'sold', 'withdrawn', 'hidden']) await seedListing(app.pg, { ownerId: m.id, state })
      expect((await mine(m.headers)).json()).toMatchObject({ canChange: true, openRecords: [] })
      expect((await put(m.headers, swap('sydney-au'))).statusCode).toBe(200)
    })

    it('after the listing is closed the very next attempt goes through, and the refusal used nothing', async () => {
      const m = await resident()
      const id = await seedListing(app.pg, { ownerId: m.id })
      expect((await put(m.headers, swap('sydney-au'))).statusCode).toBe(409)
      await closeListing(id)
      expect((await mine(m.headers)).json()).toMatchObject({ canChange: true, reason: null, openRecords: [] })
      expect((await put(m.headers, swap('sydney-au'))).statusCode).toBe(200)
      expect(await currentCity(m.id)).toBe('sydney-au')
    })

    it('a stale refusal uses nothing either: the redrawn confirmation then succeeds this same month', async () => {
      const m = await resident()
      const stale = await put(m.headers, swap('sydney-au', 'london-gb'))
      expect(stale.statusCode).toBe(409)
      const { current } = stale.json()
      const retry = await put(m.headers, { cityId: 'sydney-au', confirm: { fromCityId: current.city.id, nextWindowOn: current.nextWindowOn } })
      expect(retry.statusCode, retry.body).toBe(200)
    })

    it('a body that is not exactly the documented shape is 400', async () => {
      const m = await resident()
      for (const payload of [
        { cityId: 'sydney-au' },
        { cityId: 'sydney-au', confirm: { fromCityId: 'dubai-ae' } },
        { ...swap('sydney-au'), memberId: m.id },
        { cityId: 'sydney-au', confirm: { fromCityId: 'dubai-ae', nextWindowOn: 'next month' } },
      ]) {
        const response = await put(m.headers, payload)
        expect(response.statusCode, JSON.stringify(payload)).toBe(400)
      }
      await untouched(m)
    })
  })

  it('repeating a swap that succeeded changes nothing: it is already their city', async () => {
    const m = await resident()
    expect((await put(m.headers, swap('sydney-au'))).statusCode).toBe(200)
    const again = await put(m.headers, swap('sydney-au'))
    expect(again.statusCode).toBe(422)
    expect(again.json().type).toBe(PROBLEMS.CITY_UNCHANGED.type)
    expect(await ledger(m.id)).toHaveLength(2)
  })

  it('answers with exactly the documented fields (the server drops any key the schema does not declare)', async () => {
    const m = await resident()
    const body = (await put(m.headers, swap('sydney-au'))).json()
    expect(Object.keys(body).sort()).toEqual(['canChange', 'chosenAt', 'city', 'nextWindowOn', 'openRecords', 'reason'])
  })

  it('applies on every device at its next request, with no new token, and changes what that device is shown', async () => {
    const owner = await poster(app)                       // lives in Dubai, the default
    const listingId = await seedListing(app.pg, { ownerId: owner.id, title: 'Only for Dubai' })

    const row = await createMember(app.pg, { city: 'dubai-ae', cityChosenAt: firstOfMonth(-1) })
    const web = await signIn(app, row.email, undefined, {}, { 'user-agent': 'Mozilla/5.0 (Macintosh) Chrome/124.0 Safari/537.36' })
    const phone = await signIn(app, row.email, undefined, { deviceId: 'phone-two', deviceLabel: 'iPhone 15' })
    const onWeb = { cookie: web.cookies.map((c: { name: string; value: string }) => `${c.name}=${c.value}`).join('; ') }
    const onPhone = { authorization: `Bearer ${phone.body.accessToken}` }
    const listing = (headers: Record<string, string>) =>
      app.inject({ method: 'GET', url: `/marketplace/listings/${listingId}`, headers })

    expect((await listing(onWeb)).statusCode).toBe(200)
    expect((await put(onPhone, swap('sydney-au'))).statusCode).toBe(200)

    // The browser was never told. Its next request reads the new city, and the Dubai listing is gone from it.
    expect((await mine(onWeb)).json().city.id).toBe('sydney-au')
    expect((await listing(onWeb)).statusCode).toBe(404)
    expect((await listing(onPhone)).statusCode).toBe(404)
  })

  it('refuses a request with no sign-in', async () => {
    expect((await app.inject({ method: 'PUT', url: '/member/city', payload: swap('sydney-au') })).statusCode).toBe(401)
  })
})
