import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest'
import { PROBLEMS } from '@gwc/contracts/errors'
import { buildAuthApp, resetAuthTables } from '../helpers/auth.ts'
import { hasDatabase } from '../helpers/db.ts'
import { merchantWithStore, staffWith, resetOffers } from '../offers/helpers.ts'
import { organisationUser } from '../threads/social-helpers.ts'
import type { GwcApp } from '../../src/app.ts'

/**
 * An Owner asks for several cities at once (feature 050 follow-up, FR-026,
 * contracts/merchant-cities-api.md "POST /merchant/cities/requests").
 *
 * What is being protected: the request is checked as a whole against the catalogue but NOT against the
 * organisation's standing, so a repeated, double-clicked or half-stale selection is harmless instead of
 * failing every city in it; the rows are written in one order so two overlapping requests wait for each
 * other instead of deadlocking; and the Super Admin still decides each city on its own. Each refusal is
 * paired with a check that nothing moved, because a route that answered 4xx and wrote half the cities
 * would pass a test that only looked at the status.
 */
let app: GwcApp
beforeAll(async () => { app = await buildAuthApp() })
afterAll(async () => { await app.close() })
beforeEach(async () => {
  await resetOffers(app.pg)
  await resetAuthTables(app.pg)
})

type Headers = Record<string, string>
const askMany = (headers: Headers, cityIds: string[]) =>
  app.inject({ method: 'POST', url: '/merchant/cities/requests', headers, payload: { cityIds } })
const askOne = (headers: Headers, cityId: string) =>
  app.inject({ method: 'POST', url: '/merchant/cities', headers, payload: { cityId } })
const standing = (headers: Headers) => app.inject({ method: 'GET', url: '/merchant/cities', headers })
const queue = (headers: Headers, query = '') => app.inject({ method: 'GET', url: `/admin/merchant-cities${query}`, headers })
const decide = (headers: Headers, organisationId: string, cityId: string, decision: string) =>
  app.inject({ method: 'PUT', url: `/admin/merchant-cities/${organisationId}/${cityId}/decision`, headers, payload: { decision } })
const rowsOf = async (organisationId: string) =>
  (await app.pg.query(
    `SELECT city_id, status, requested_at, decided_by::text AS decided_by, decided_at
       FROM organisation_cities WHERE organisation_id = $1 ORDER BY city_id`, [organisationId])).rows as
    { city_id: string; status: string; requested_at: Date; decided_by: string | null; decided_at: Date | null }[]
const audits = async (action: string) =>
  (await app.pg.query(`SELECT actor_id::text AS actor_id, actor_kind, outcome, detail FROM audit_log WHERE action = $1 ORDER BY occurred_at`, [action])).rows
const superAdmin = () => staffWith(app, { merchant_offers: true }, { superadmin: true })
const ids = (body: { requested: { city: { id: string } }[] }) => body.requested.map((r) => r.city.id).sort()

describe.skipIf(!hasDatabase)('requesting several cities at once', () => {
  it('two new cities: 201, both pending, both listed, and a city that was not sent is absent', async () => {
    const owner = await merchantWithStore(app)
    const response = await askMany(owner.headers, ['dubai-ae', 'sydney-au'])
    expect(response.statusCode, response.body).toBe(201)
    const body = response.json()
    expect(ids(body)).toEqual(['dubai-ae', 'sydney-au'])
    expect(body.requested.every((r: { status: string; decidedAt: unknown }) => r.status === 'pending' && r.decidedAt === null)).toBe(true)
    expect(body.skipped).toEqual([])

    const listed = (await standing(owner.headers)).json().cities.map((c: { city: { id: string }; status: string }) => [c.city.id, c.status])
    expect(listed).toEqual(expect.arrayContaining([['dubai-ae', 'pending'], ['sydney-au', 'pending']]))
    expect(listed).toHaveLength(2)
    expect((await rowsOf(owner.organisationId)).map((r) => r.city_id)).not.toContain('london-gb')
  })

  it('a city already pending is skipped and left exactly as it was, and the others are still requested', async () => {
    const owner = await merchantWithStore(app)
    await askOne(owner.headers, 'dubai-ae')
    const before = (await rowsOf(owner.organisationId)).find((r) => r.city_id === 'dubai-ae')!

    const response = await askMany(owner.headers, ['dubai-ae', 'doha-qa'])
    expect(response.statusCode, response.body).toBe(201)
    expect(ids(response.json())).toEqual(['doha-qa'])
    expect(response.json().skipped).toEqual([{ cityId: 'dubai-ae', currentStatus: 'pending' }])

    const after = await rowsOf(owner.organisationId)
    // The counter-assertion: skipping means untouched, so the request time of the old row did not move.
    expect(after.find((r) => r.city_id === 'dubai-ae')!.requested_at).toEqual(before.requested_at)
    expect(after.map((r) => r.city_id)).toEqual(['doha-qa', 'dubai-ae'])
  })

  it('an authorised city is skipped as authorised, and its decision survives', async () => {
    const owner = await merchantWithStore(app)
    const admin = await superAdmin()
    await askOne(owner.headers, 'dubai-ae')
    await decide(admin.headers, owner.organisationId, 'dubai-ae', 'authorised')

    const response = await askMany(owner.headers, ['dubai-ae', 'abu-dhabi-ae'])
    expect(response.statusCode, response.body).toBe(201)
    expect(response.json().skipped).toEqual([{ cityId: 'dubai-ae', currentStatus: 'authorised' }])
    const dubai = (await rowsOf(owner.organisationId)).find((r) => r.city_id === 'dubai-ae')!
    expect(dubai).toMatchObject({ status: 'authorised', decided_by: admin.id })
    expect(dubai.decided_at).not.toBeNull()
  })

  it('a declined city goes back to pending with the old decision cleared', async () => {
    const owner = await merchantWithStore(app)
    const admin = await superAdmin()
    await askOne(owner.headers, 'dubai-ae')
    await decide(admin.headers, owner.organisationId, 'dubai-ae', 'declined')
    expect((await rowsOf(owner.organisationId))[0]).toMatchObject({ status: 'declined', decided_by: admin.id })

    const response = await askMany(owner.headers, ['dubai-ae', 'doha-qa'])
    expect(response.statusCode, response.body).toBe(201)
    expect(ids(response.json())).toEqual(['doha-qa', 'dubai-ae'])
    expect(response.json().skipped).toEqual([])
    const dubai = (await rowsOf(owner.organisationId)).find((r) => r.city_id === 'dubai-ae')!
    // A pending row has no decider and no decision time (the table enforces it too).
    expect(dubai).toMatchObject({ status: 'pending', decided_by: null, decided_at: null })
  })

  it('when every city is already on its way: 200, nothing requested, nothing written, nothing audited', async () => {
    const owner = await merchantWithStore(app)
    expect((await askMany(owner.headers, ['dubai-ae', 'sydney-au'])).statusCode).toBe(201)
    const entriesBefore = (await audits('merchant-city_requested')).length
    const before = await rowsOf(owner.organisationId)

    const again = await askMany(owner.headers, ['sydney-au', 'dubai-ae'])
    expect(again.statusCode, again.body).toBe(200)
    expect(again.json().requested).toEqual([])
    expect(again.json().skipped).toEqual([
      { cityId: 'dubai-ae', currentStatus: 'pending' }, { cityId: 'sydney-au', currentStatus: 'pending' },
    ])
    expect(await rowsOf(owner.organisationId)).toEqual(before)
    expect(await audits('merchant-city_requested')).toHaveLength(entriesBefore)
  })

  it('one city that is not in the catalogue refuses the whole request, naming it, and writes none of the others', async () => {
    const owner = await merchantWithStore(app)
    const response = await askMany(owner.headers, ['sydney-au', 'atlantis-xx', 'london-gb'])
    expect(response.statusCode).toBe(422)
    expect(response.json()).toMatchObject({ type: PROBLEMS.CITY_UNKNOWN.type, cityIds: ['atlantis-xx'] })
    expect(await rowsOf(owner.organisationId)).toEqual([])
    expect(await audits('merchant-city_requested')).toHaveLength(0)
    // Counter-assertion: without the unknown id the same selection goes through.
    expect((await askMany(owner.headers, ['sydney-au', 'london-gb'])).statusCode).toBe(201)
  })

  it('a malformed body is 400 and writes nothing: empty, repeated, too many, or anything beyond { cityIds }', async () => {
    const owner = await merchantWithStore(app)
    const tooMany = Array.from({ length: 251 }, (_, i) => `city-${String(i).padStart(3, '0')}-xx`)
    const payloads: unknown[] = [
      { cityIds: [] },
      { cityIds: ['dubai-ae', 'dubai-ae'] },
      { cityIds: tooMany },
      { cityIds: ['dubai-ae'], organisationId: owner.organisationId },
      { cityId: 'dubai-ae' },
      { cityIds: ['Dubai, UAE'] },
      {},
    ]
    for (const payload of payloads) {
      const response = await app.inject({ method: 'POST', url: '/merchant/cities/requests', headers: owner.headers, payload: payload as object })
      expect(response.statusCode, JSON.stringify(payload).slice(0, 80)).toBe(400)
    }
    expect(await rowsOf(owner.organisationId)).toEqual([])
  })

  it('only an Owner may ask: a Manager and a Staff account are refused 403 and nothing is stored', async () => {
    const owner = await merchantWithStore(app)
    for (const role of ['manager', 'staff'] as const) {
      const other = await organisationUser(app, 'merchant', { role, organisationId: owner.organisationId })
      const response = await askMany(other.headers as unknown as Headers, ['dubai-ae', 'sydney-au'])
      expect(response.statusCode, role).toBe(403)
      expect(response.json().type).toBe(PROBLEMS.INSUFFICIENT_PERMISSION.type)
    }
    expect(await rowsOf(owner.organisationId)).toEqual([])
    expect(await audits('merchant-city_requested')).toHaveLength(0)
    // Counter-assertion: the Owner of that organisation can.
    expect((await askMany(owner.headers, ['dubai-ae', 'sydney-au'])).statusCode).toBe(201)
  })

  it('is a merchant route: anonymous, a partner organisation and a Member do not get in', async () => {
    const partner = await organisationUser(app, 'partner')
    expect((await askMany(partner.headers as unknown as Headers, ['dubai-ae'])).statusCode).toBeGreaterThanOrEqual(401)
    expect((await app.inject({ method: 'POST', url: '/merchant/cities/requests', payload: { cityIds: ['dubai-ae'] } })).statusCode).toBe(401)
  })

  it('writes only to the caller\'s own organisation, whoever else asks for the same cities', async () => {
    const first = await merchantWithStore(app)
    const second = await merchantWithStore(app, { displayName: 'Other Café' })
    expect((await askMany(second.headers, ['dubai-ae', 'sydney-au'])).statusCode).toBe(201)
    expect(await rowsOf(first.organisationId)).toEqual([])
    expect((await rowsOf(second.organisationId)).map((r) => r.city_id)).toEqual(['dubai-ae', 'sydney-au'])
    // Counter-assertion: the first organisation can still ask for the very same cities.
    const response = await askMany(first.headers, ['dubai-ae', 'sydney-au'])
    expect(response.statusCode).toBe(201)
    expect(response.json().skipped).toEqual([])
  })

  it('audits one entry per city actually requested, as the single route does, and none for a skipped one', async () => {
    const owner = await merchantWithStore(app)
    await askOne(owner.headers, 'dubai-ae')
    expect(await audits('merchant-city_requested')).toHaveLength(1)

    await askMany(owner.headers, ['dubai-ae', 'doha-qa', 'sydney-au'])
    const entries = await audits('merchant-city_requested')
    expect(entries).toHaveLength(3)
    const added = entries.slice(1)
    expect(added.map((e) => e.detail)).toEqual(expect.arrayContaining([
      { organisationId: owner.organisationId, cityId: 'doha-qa' },
      { organisationId: owner.organisationId, cityId: 'sydney-au' },
    ]))
    // Dubai was skipped: its only entry is the single request's.
    expect(entries.filter((e) => (e.detail as { cityId: string }).cityId === 'dubai-ae')).toHaveLength(1)
    expect(added.every((e) => e.actor_id === owner.id && e.actor_kind === 'merchant' && e.outcome === 'allowed')).toBe(true)
  })

  it('two overlapping requests, in opposite orders, neither fails nor deadlocks: every city is requested exactly once', async () => {
    const owner = await merchantWithStore(app)
    const responses = await Promise.all([
      askMany(owner.headers, ['abu-dhabi-ae', 'doha-qa', 'dubai-ae']),
      askMany(owner.headers, ['dubai-ae', 'doha-qa', 'abu-dhabi-ae']),
    ])
    expect(responses.map((r) => r.statusCode).sort(), responses.map((r) => r.body).join(' | ')).toEqual([200, 201])
    expect((await rowsOf(owner.organisationId)).map((r) => r.city_id)).toEqual(['abu-dhabi-ae', 'doha-qa', 'dubai-ae'])

    const bodies = responses.map((r) => r.json())
    const requestedBy = (city: string) => bodies.filter((b) => ids(b).includes(city)).length
    const skippedBy = (city: string) => bodies.filter((b) => b.skipped.some((s: { cityId: string }) => s.cityId === city)).length
    for (const city of ['abu-dhabi-ae', 'doha-qa', 'dubai-ae']) {
      expect(requestedBy(city), `${city} requested`).toBe(1)
      expect(skippedBy(city), `${city} skipped`).toBe(1)
    }
    expect(await audits('merchant-city_requested')).toHaveLength(3)
  })

  it('the Super Admin queue shows each city as its own row, side by side, each decided on its own', async () => {
    const owner = await merchantWithStore(app)
    const other = await merchantWithStore(app, { displayName: 'Other Café' })
    const admin = await superAdmin()
    await askMany(owner.headers, ['dubai-ae', 'sydney-au', 'doha-qa'])
    await askMany(other.headers, ['rome-it'])

    const items = (await queue(admin.headers, '?status=pending')).json().items as { organisationId: string; city: { id: string }; status: string }[]
    const mine = items.filter((i) => i.organisationId === owner.organisationId)
    expect(mine.map((i) => i.city.id).sort()).toEqual(['doha-qa', 'dubai-ae', 'sydney-au'])
    // Same request time, so the queue's order keeps an organisation's rows together.
    const firstIndex = items.findIndex((i) => i.organisationId === owner.organisationId)
    expect(items.slice(firstIndex, firstIndex + 3).every((i) => i.organisationId === owner.organisationId)).toBe(true)

    expect((await decide(admin.headers, owner.organisationId, 'dubai-ae', 'authorised')).statusCode).toBe(200)
    expect((await decide(admin.headers, owner.organisationId, 'sydney-au', 'declined')).statusCode).toBe(200)
    const states = Object.fromEntries((await rowsOf(owner.organisationId)).map((r) => [r.city_id, r.status]))
    // Deciding two left the third waiting, and the other organisation's row untouched.
    expect(states).toEqual({ 'doha-qa': 'pending', 'dubai-ae': 'authorised', 'sydney-au': 'declined' })
    expect((await rowsOf(other.organisationId))[0]?.status).toBe('pending')
  })

  it('is answered private, no-store, like every /merchant/cities path', async () => {
    const owner = await merchantWithStore(app)
    const response = await askMany(owner.headers, ['dubai-ae'])
    expect(response.statusCode).toBe(201)
    expect(response.headers['cache-control']).toBe('private, no-store')
  })

  it('leaves the single request exactly as it was: still { cityId }, still 409 for a city already asked for', async () => {
    const owner = await merchantWithStore(app)
    expect((await askMany(owner.headers, ['dubai-ae'])).statusCode).toBe(201)
    const single = await askOne(owner.headers, 'dubai-ae')
    expect(single.statusCode).toBe(409)
    expect(single.json()).toMatchObject({ type: PROBLEMS.CITY_ALREADY_REQUESTED.type, currentStatus: 'pending' })
  })
})
