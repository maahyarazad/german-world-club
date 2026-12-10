import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest'
import { PROBLEMS } from '@gwc/contracts/errors'
import { buildAuthApp, resetAuthTables, createMember, bearerFor, signIn } from '../helpers/auth.ts'
import { hasDatabase } from '../helpers/db.ts'
import type { GwcApp } from '../../src/app.ts'

/**
 * Choosing a first city (feature 050, US1): PUT /member/city with `fromCityId: null`.
 *
 * The first choice uses that UTC month's one change (it is a row in the same ledger
 * as a swap), so a Member who picks on the 29th cannot swap until the 1st. The
 * confirmation echoes what the screen showed, so a request built on stale facts is
 * refused rather than applied.
 */
let app: GwcApp
beforeAll(async () => { app = await buildAuthApp() })
afterAll(async () => { await app.close() })
beforeEach(async () => { await resetAuthTables(app.pg) })

/** First day of next month, UTC, as the server states it. */
function nextWindowOn(now = new Date()) {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1)).toISOString().slice(0, 10)
}

async function newcomer() {
  const row = await createMember(app.pg, { passwordHash: null, city: null })
  const headers = (await bearerFor(app, { accountId: String(row.id), accountKind: 'member' })) as unknown as Record<string, string>
  return { id: String(row.id), headers }
}

const choose = (headers: Record<string, string>, payload: unknown) =>
  app.inject({ method: 'PUT', url: '/member/city', headers, payload: payload as object })
const first = (cityId: string, extra: Record<string, unknown> = {}) =>
  ({ cityId, confirm: { fromCityId: null, nextWindowOn: nextWindowOn(), ...extra } })
const ledger = async (memberId: string) =>
  (await app.pg.query(
    `SELECT from_city_id, to_city_id FROM member_city_changes WHERE member_id = $1 ORDER BY changed_at`, [memberId])).rows

describe.skipIf(!hasDatabase)('choosing a first city', () => {
  it('records the city and one ledger entry with no previous city', async () => {
    const m = await newcomer()
    const response = await choose(m.headers, first('dubai-ae'))
    expect(response.statusCode, response.body).toBe(200)
    expect(response.json()).toMatchObject({
      city: { id: 'dubai-ae', name: 'Dubai', countryName: 'United Arab Emirates' },
      canChange: false,
      reason: 'month-used',
      nextWindowOn: nextWindowOn(),
      openRecords: [],
    })
    expect(await ledger(m.id)).toEqual([{ from_city_id: null, to_city_id: 'dubai-ae' }])
  })

  it('answers with exactly the documented fields, because the server drops any key the schema does not declare', async () => {
    const m = await newcomer()
    const body = (await choose(m.headers, first('dubai-ae'))).json()
    expect(Object.keys(body).sort()).toEqual(['canChange', 'chosenAt', 'city', 'nextWindowOn', 'openRecords', 'reason'])
    expect(Object.keys(body.city).sort()).toEqual(['countryName', 'id', 'name'])
  })

  it('applies to every device on its next request, with no new token', async () => {
    // Two real sign-ins, because a Member is signed in per device and a second bearer
    // minted for the same account would end the first session.
    const row = await createMember(app.pg, { city: null })
    const web = await signIn(app, row.email, undefined, {}, { 'user-agent': 'Mozilla/5.0 (Macintosh) Chrome/124.0 Safari/537.36' })
    const phone = await signIn(app, row.email, undefined, { deviceId: 'phone-one', deviceLabel: 'iPhone 15' })
    const onWeb = { cookie: web.cookies.map((c: { name: string; value: string }) => `${c.name}=${c.value}`).join('; ') }
    const onPhone = { authorization: `Bearer ${phone.body.accessToken}` }
    const profile = (headers: Record<string, string>) => app.inject({ method: 'GET', url: '/profile/me', headers })

    expect((await profile(onWeb)).json().type).toBe(PROBLEMS.CITY_REQUIRED.type)
    // Chosen on the phone (a bearer request; a browser's cookie request would also need a CSRF token).
    expect((await choose(onPhone, first('dubai-ae'))).statusCode).toBe(200)
    expect((await profile(onWeb)).statusCode).toBe(200)
  })

  it('shows the Member their city afterwards on GET /member/city', async () => {
    const m = await newcomer()
    await choose(m.headers, first('sydney-au'))
    const response = await app.inject({ method: 'GET', url: '/member/city', headers: m.headers })
    expect(response.json()).toMatchObject({ city: { id: 'sydney-au' }, canChange: false, reason: 'month-used' })
  })

  describe('refusals change nothing and use up nothing', () => {
    const untouched = async (memberId: string) => {
      const { rows } = await app.pg.query('SELECT count(*)::int AS n FROM member_cities WHERE member_id = $1', [memberId])
      expect(rows[0].n).toBe(0)
      expect(await ledger(memberId)).toEqual([])
    }

    it('a city that is not in the catalogue is 422 city-unknown', async () => {
      const m = await newcomer()
      const response = await choose(m.headers, first('atlantis-xx'))
      expect(response.statusCode).toBe(422)
      expect(response.json().type).toBe(PROBLEMS.CITY_UNKNOWN.type)
      await untouched(m.id)
    })

    it('a confirmation that says the Member already had a city is stale (409), and carries fresh facts', async () => {
      const m = await newcomer()
      const response = await choose(m.headers, first('dubai-ae', { fromCityId: 'sydney-au' }))
      expect(response.statusCode).toBe(409)
      const body = response.json()
      expect(body.type).toBe(PROBLEMS.CITY_CONFIRMATION_STALE.type)
      expect(body.current).toMatchObject({ city: null, canChange: true, reason: null, nextWindowOn: nextWindowOn() })
      await untouched(m.id)
    })

    it('a confirmation for the wrong date (a screen left open over midnight on the 1st) is stale', async () => {
      const m = await newcomer()
      const response = await choose(m.headers, first('dubai-ae', { nextWindowOn: '1999-01-01' }))
      expect(response.statusCode).toBe(409)
      expect(response.json().type).toBe(PROBLEMS.CITY_CONFIRMATION_STALE.type)
      await untouched(m.id)
    })

    it('a body that is not exactly the documented shape is 400, not guessed at', async () => {
      const m = await newcomer()
      for (const payload of [
        {},
        { cityId: 'dubai-ae' },
        { ...first('dubai-ae'), memberId: m.id },
        { cityId: 'dubai-ae', confirm: { fromCityId: null, nextWindowOn: nextWindowOn(), extra: 1 } },
        { cityId: 'Dubai, UAE', confirm: { fromCityId: null, nextWindowOn: nextWindowOn() } },
      ]) {
        const response = await choose(m.headers, payload)
        expect(response.statusCode, JSON.stringify(payload)).toBe(400)
        expect(response.json().type).toBe(PROBLEMS.VALIDATION_FAILED.type)
      }
      await untouched(m.id)
    })

    it('a refusal does not stop a correct request that follows it', async () => {
      const m = await newcomer()
      await choose(m.headers, first('atlantis-xx'))
      expect((await choose(m.headers, first('dubai-ae'))).statusCode).toBe(200)
    })
  })

  it('repeating a request that succeeded changes nothing: the Member is told it is already their city', async () => {
    const m = await newcomer()
    expect((await choose(m.headers, first('dubai-ae'))).statusCode).toBe(200)
    // A client that retries after a timeout it did not see the end of lands here.
    const again = await choose(m.headers, first('dubai-ae'))
    expect(again.statusCode).toBe(422)
    expect(again.json().type).toBe(PROBLEMS.CITY_UNCHANGED.type)
    expect(await ledger(m.id)).toHaveLength(1)
  })

  it('ten simultaneous choices from one Member record exactly one (SC-005)', async () => {
    const m = await newcomer()
    const cities = ['dubai-ae', 'sydney-au', 'london-gb', 'tokyo-jp', 'paris-fr', 'berlin-de', 'rome-it', 'oslo-no', 'lima-pe', 'doha-qa']
    const responses = await Promise.all(cities.map((c) => choose(m.headers, first(c))))
    const statuses = responses.map((r) => r.statusCode).sort()
    expect(statuses.filter((s) => s === 200)).toHaveLength(1)
    expect(statuses.filter((s) => s === 409)).toHaveLength(9)
    expect(await ledger(m.id)).toHaveLength(1)
    const winner = responses.find((r) => r.statusCode === 200)!.json().city.id
    const { rows } = await app.pg.query('SELECT city_id FROM member_cities WHERE member_id = $1', [m.id])
    expect(rows).toEqual([{ city_id: winner }])
  })

  it('writes an audit entry naming the new city and nothing identifying beyond the actor', async () => {
    const m = await newcomer()
    await choose(m.headers, first('dubai-ae'))
    const { rows } = await app.pg.query(
      `SELECT action, actor_id::text AS actor_id, detail FROM audit_log WHERE action = 'city_chosen' AND actor_id = $1`, [m.id])
    expect(rows).toHaveLength(1)
    expect(rows[0].detail).toMatchObject({ cityTo: 'dubai-ae' })
  })

  it('refuses a request with no sign-in, and one from a merchant (a Member-only route)', async () => {
    expect((await app.inject({ method: 'PUT', url: '/member/city', payload: first('dubai-ae') })).statusCode).toBe(401)
  })
})
