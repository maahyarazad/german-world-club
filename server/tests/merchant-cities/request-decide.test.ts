import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest'
import { PROBLEMS } from '@gwc/contracts/errors'
import { buildAuthApp, resetAuthTables } from '../helpers/auth.ts'
import { hasDatabase } from '../helpers/db.ts'
import { merchantWithStore, staffWith, resetOffers } from '../offers/helpers.ts'
import { organisationUser } from '../threads/social-helpers.ts'
import type { GwcApp } from '../../src/app.ts'

/**
 * A Merchant organisation's standing per city (feature 050, US5): the Owner asks, a Super Admin decides.
 *
 * The decision is a conditional update, so two Super Admins deciding at once produce one decision and
 * one refusal; the Owner is the only role that may ask; and the staff queue carries an organisation's
 * public name and nothing from its contract. Each refusal is paired with a check that nothing moved.
 */
let app: GwcApp
beforeAll(async () => { app = await buildAuthApp() })
afterAll(async () => { await app.close() })
beforeEach(async () => {
  await resetOffers(app.pg)
  await resetAuthTables(app.pg)
})

type Headers = Record<string, string>
const ask = (headers: Headers, cityId: string) =>
  app.inject({ method: 'POST', url: '/merchant/cities', headers, payload: { cityId } })
const standing = (headers: Headers) => app.inject({ method: 'GET', url: '/merchant/cities', headers })
const queue = (headers: Headers, query = '') => app.inject({ method: 'GET', url: `/admin/merchant-cities${query}`, headers })
const decide = (headers: Headers, organisationId: string, cityId: string, decision: string) =>
  app.inject({ method: 'PUT', url: `/admin/merchant-cities/${organisationId}/${cityId}/decision`, headers, payload: { decision } })
const row = async (organisationId: string, cityId: string) =>
  (await app.pg.query(
    `SELECT status, requested_by::text AS requested_by, decided_by::text AS decided_by, decided_at
       FROM organisation_cities WHERE organisation_id = $1 AND city_id = $2`, [organisationId, cityId])).rows[0] as
    { status: string; requested_by: string; decided_by: string | null; decided_at: Date | null } | undefined
const audits = async (action: string) =>
  (await app.pg.query(`SELECT * FROM audit_log WHERE action = $1 ORDER BY occurred_at`, [action])).rows

const superAdmin = () => staffWith(app, { merchant_offers: true }, { superadmin: true })

describe.skipIf(!hasDatabase)('requesting a city', () => {
  it('an Owner asks for a city and it starts pending, with who asked and when', async () => {
    const owner = await merchantWithStore(app)
    const response = await ask(owner.headers, 'sydney-au')
    expect(response.statusCode, response.body).toBe(201)
    expect(response.json()).toMatchObject({
      city: { id: 'sydney-au', name: 'Sydney', countryName: 'Australia' },
      status: 'pending', decidedAt: null, activeOfferCount: 0, assignedManagerIds: [],
    })
    expect(await row(owner.organisationId, 'sydney-au')).toMatchObject({ status: 'pending', requested_by: owner.id, decided_by: null, decided_at: null })
    const entries = await audits('merchant-city_requested')
    expect(entries).toHaveLength(1)
    expect(entries[0]).toMatchObject({ actor_id: owner.id, actor_kind: 'merchant', outcome: 'allowed' })
    expect(entries[0].detail).toEqual({ organisationId: owner.organisationId, cityId: 'sydney-au' })
  })

  it('answers exactly the documented fields, and never who decided', async () => {
    const owner = await merchantWithStore(app)
    await ask(owner.headers, 'sydney-au')
    const admin = await superAdmin()
    await decide(admin.headers, owner.organisationId, 'sydney-au', 'authorised')
    const body = (await standing(owner.headers)).json()
    expect(Object.keys(body.cities[0]).sort()).toEqual(['activeOfferCount', 'assignedManagerIds', 'city', 'decidedAt', 'requestedAt', 'status'])
    expect(JSON.stringify(body)).not.toContain(admin.id)
  })

  it('a city that is not in the catalogue is 422 city-unknown, and nothing is stored', async () => {
    const owner = await merchantWithStore(app)
    const response = await ask(owner.headers, 'atlantis-xx')
    expect(response.statusCode).toBe(422)
    expect(response.json().type).toBe(PROBLEMS.CITY_UNKNOWN.type)
    expect(await row(owner.organisationId, 'atlantis-xx')).toBeUndefined()
  })

  it('asking again while pending or authorised is 409 city-already-requested, naming the current status', async () => {
    const owner = await merchantWithStore(app)
    await ask(owner.headers, 'sydney-au')
    const pending = await ask(owner.headers, 'sydney-au')
    expect(pending.statusCode).toBe(409)
    expect(pending.json()).toMatchObject({ type: PROBLEMS.CITY_ALREADY_REQUESTED.type, currentStatus: 'pending' })

    await decide((await superAdmin()).headers, owner.organisationId, 'sydney-au', 'authorised')
    const authorised = await ask(owner.headers, 'sydney-au')
    expect(authorised.statusCode).toBe(409)
    expect(authorised.json()).toMatchObject({ type: PROBLEMS.CITY_ALREADY_REQUESTED.type, currentStatus: 'authorised' })
    // The refusals changed nothing, and another city is still open to ask for (the counter-assertion).
    expect((await row(owner.organisationId, 'sydney-au'))?.status).toBe('authorised')
    expect((await ask(owner.headers, 'london-gb')).statusCode).toBe(201)
  })

  it('a declined city can be asked for again: 200, pending once more, and back in the queue', async () => {
    const owner = await merchantWithStore(app)
    const admin = await superAdmin()
    await ask(owner.headers, 'sydney-au')
    await decide(admin.headers, owner.organisationId, 'sydney-au', 'declined')
    expect((await row(owner.organisationId, 'sydney-au'))?.status).toBe('declined')

    const again = await ask(owner.headers, 'sydney-au')
    expect(again.statusCode, again.body).toBe(200)
    expect(again.json()).toMatchObject({ status: 'pending', decidedAt: null })
    // The old decision is gone from the row: a pending row has no decider and no decision time.
    expect(await row(owner.organisationId, 'sydney-au')).toMatchObject({ status: 'pending', decided_by: null, decided_at: null })
    const items = (await queue(admin.headers)).json().items
    expect(items.map((i: { city: { id: string } }) => i.city.id)).toEqual(['sydney-au'])
    expect(await audits('merchant-city_requested')).toHaveLength(2)
  })

  it('two simultaneous requests for one city give one 201 and one 409', async () => {
    const owner = await merchantWithStore(app)
    const responses = await Promise.all([ask(owner.headers, 'sydney-au'), ask(owner.headers, 'sydney-au')])
    expect(responses.map((r) => r.statusCode).sort()).toEqual([201, 409])
    const rows = await app.pg.query(`SELECT 1 FROM organisation_cities WHERE organisation_id = $1`, [owner.organisationId])
    expect(rows.rows).toHaveLength(1)
  })

  it('only an Owner may ask: a Manager and a Staff account are refused 403, and nothing is stored', async () => {
    const owner = await merchantWithStore(app)
    for (const role of ['manager', 'staff'] as const) {
      const other = await organisationUser(app, 'merchant', { role, organisationId: owner.organisationId })
      const response = await ask(other.headers as unknown as Headers, 'sydney-au')
      expect(response.statusCode, role).toBe(403)
      expect(response.json().type).toBe(PROBLEMS.INSUFFICIENT_PERMISSION.type)
    }
    expect(await row(owner.organisationId, 'sydney-au')).toBeUndefined()
    // The counter-assertion: the Owner of that organisation can.
    expect((await ask(owner.headers, 'sydney-au')).statusCode).toBe(201)
  })

  it('is a merchant route: a partner organisation and a Member are refused', async () => {
    const partner = await organisationUser(app, 'partner')
    expect((await ask(partner.headers as unknown as Headers, 'sydney-au')).statusCode).toBeGreaterThanOrEqual(401)
    expect((await app.inject({ method: 'POST', url: '/merchant/cities', payload: { cityId: 'sydney-au' } })).statusCode).toBe(401)
  })

  it('a body that is not exactly { cityId } is 400', async () => {
    const owner = await merchantWithStore(app)
    for (const payload of [{}, { cityId: 'sydney-au', organisationId: owner.organisationId }, { cityId: 'Sydney, Australia' }]) {
      const response = await app.inject({ method: 'POST', url: '/merchant/cities', headers: owner.headers, payload })
      expect(response.statusCode, JSON.stringify(payload)).toBe(400)
    }
  })
})

describe.skipIf(!hasDatabase)('what an organisation sees of its own standing', () => {
  it('lists each status, ordered by status then city name, and only its own rows', async () => {
    const owner = await merchantWithStore(app)
    const other = await merchantWithStore(app, { displayName: 'Other Café' })
    const admin = await superAdmin()
    for (const city of ['sydney-au', 'berlin-de', 'london-gb']) await ask(owner.headers, city)
    await ask(other.headers, 'rome-it')
    await decide(admin.headers, owner.organisationId, 'london-gb', 'authorised')
    await decide(admin.headers, owner.organisationId, 'berlin-de', 'declined')

    const body = (await standing(owner.headers)).json()
    expect(body.cities.map((c: { city: { id: string }; status: string }) => [c.status, c.city.id])).toEqual([
      ['authorised', 'london-gb'], ['pending', 'sydney-au'], ['declined', 'berlin-de'],
    ])
    expect(JSON.stringify(body)).not.toContain('rome-it')
  })

  it('shows a Manager only the authorised cities assigned to them, which is none before any assignment', async () => {
    const owner = await merchantWithStore(app)
    await ask(owner.headers, 'sydney-au')
    await decide((await superAdmin()).headers, owner.organisationId, 'sydney-au', 'authorised')
    await ask(owner.headers, 'london-gb')
    const manager = await organisationUser(app, 'merchant', { role: 'manager', organisationId: owner.organisationId })
    const body = (await standing(manager.headers as unknown as Headers)).json()
    expect(body.cities).toEqual([])
    // Counter-assertion: the Owner of the same organisation sees both.
    expect((await standing(owner.headers)).json().cities).toHaveLength(2)
  })
})

describe.skipIf(!hasDatabase)('deciding', () => {
  it('a Super Admin authorises: the standing changes, and who and when are recorded', async () => {
    const owner = await merchantWithStore(app)
    const admin = await superAdmin()
    await ask(owner.headers, 'sydney-au')
    const response = await decide(admin.headers, owner.organisationId, 'sydney-au', 'authorised')
    expect(response.statusCode, response.body).toBe(200)
    expect(response.json()).toMatchObject({
      organisationId: owner.organisationId, organisationName: 'Café Test',
      city: { id: 'sydney-au' }, status: 'authorised',
    })
    const stored = await row(owner.organisationId, 'sydney-au')
    expect(stored).toMatchObject({ status: 'authorised', decided_by: admin.id })
    expect(stored?.decided_at).toBeInstanceOf(Date)

    const entries = await audits('merchant-city_authorised')
    expect(entries).toHaveLength(1)
    expect(entries[0]).toMatchObject({ actor_id: admin.id, actor_kind: 'admin', outcome: 'allowed' })
    expect(entries[0].detail).toEqual({ organisationId: owner.organisationId, cityId: 'sydney-au' })
  })

  it('a decline is recorded the same way and carries no reason', async () => {
    const owner = await merchantWithStore(app)
    const admin = await superAdmin()
    await ask(owner.headers, 'sydney-au')
    expect((await decide(admin.headers, owner.organisationId, 'sydney-au', 'declined')).json().status).toBe('declined')
    expect(await row(owner.organisationId, 'sydney-au')).toMatchObject({ status: 'declined', decided_by: admin.id })
    expect(await audits('merchant-city_declined')).toHaveLength(1)
  })

  it('a decision is final: deciding again is 409 city-request-decided with the current status, and changes nothing', async () => {
    const owner = await merchantWithStore(app)
    const admin = await superAdmin()
    await ask(owner.headers, 'sydney-au')
    await decide(admin.headers, owner.organisationId, 'sydney-au', 'authorised')
    const again = await decide(admin.headers, owner.organisationId, 'sydney-au', 'declined')
    expect(again.statusCode).toBe(409)
    expect(again.json()).toMatchObject({ type: PROBLEMS.CITY_REQUEST_DECIDED.type, currentStatus: 'authorised' })
    expect((await row(owner.organisationId, 'sydney-au'))?.status).toBe('authorised')
    expect(await audits('merchant-city_declined')).toHaveLength(0)
  })

  it('two simultaneous decisions give one decision and one 409, and one audit entry', async () => {
    const owner = await merchantWithStore(app)
    const a = await superAdmin()
    const b = await superAdmin()
    await ask(owner.headers, 'sydney-au')
    const responses = await Promise.all([
      decide(a.headers, owner.organisationId, 'sydney-au', 'authorised'),
      decide(b.headers, owner.organisationId, 'sydney-au', 'declined'),
    ])
    expect(responses.map((r) => r.statusCode).sort()).toEqual([200, 409])
    const winner = responses.find((r) => r.statusCode === 200)!.json().status
    expect((await row(owner.organisationId, 'sydney-au'))?.status).toBe(winner)
    expect((await audits('merchant-city_authorised')).length + (await audits('merchant-city_declined')).length).toBe(1)
  })

  it('a request that does not exist is 404, and a body that is not a decision is 400', async () => {
    const owner = await merchantWithStore(app)
    const admin = await superAdmin()
    expect((await decide(admin.headers, owner.organisationId, 'sydney-au', 'authorised')).statusCode).toBe(404)
    await ask(owner.headers, 'sydney-au')
    expect((await decide(admin.headers, owner.organisationId, 'sydney-au', 'pending')).statusCode).toBe(400)
    expect((await decide(admin.headers, owner.organisationId, 'sydney-au', 'maybe')).statusCode).toBe(400)
    expect((await row(owner.organisationId, 'sydney-au'))?.status).toBe('pending')
  })

  it('staff who hold the grant but are not a Super Admin are refused, and it is audited', async () => {
    const owner = await merchantWithStore(app)
    await ask(owner.headers, 'sydney-au')
    const staff = await staffWith(app, { merchant_offers: true })
    const response = await decide(staff.headers, owner.organisationId, 'sydney-au', 'authorised')
    expect(response.statusCode).toBe(403)
    expect(response.json().type).toBe(PROBLEMS.INSUFFICIENT_PERMISSION.type)
    expect((await row(owner.organisationId, 'sydney-au'))?.status).toBe('pending')
    const denials = await audits('permission_denied')
    expect(denials).toHaveLength(1)
    expect(denials[0]).toMatchObject({ actor_id: staff.id, outcome: 'denied', required_permission: 'superadmin' })
    // The queue is refused to them as well.
    expect((await queue(staff.headers)).statusCode).toBe(403)
  })

  it('staff with no grant, a Merchant and an anonymous caller are refused', async () => {
    const owner = await merchantWithStore(app)
    await ask(owner.headers, 'sydney-au')
    const none = await staffWith(app, {}, { superadmin: false })
    expect((await decide(none.headers, owner.organisationId, 'sydney-au', 'authorised')).statusCode).toBe(403)
    expect((await decide(owner.headers, owner.organisationId, 'sydney-au', 'authorised')).statusCode).toBeGreaterThanOrEqual(401)
    expect((await app.inject({ method: 'GET', url: '/admin/merchant-cities' })).statusCode).toBe(401)
    expect((await row(owner.organisationId, 'sydney-au'))?.status).toBe('pending')
  })
})

describe.skipIf(!hasDatabase)('the staff queue', () => {
  it('lists pending requests oldest first, with the public name and the city', async () => {
    const first = await merchantWithStore(app, { displayName: 'First Café' })
    const second = await merchantWithStore(app, { displayName: 'Second Café' })
    await ask(first.headers, 'sydney-au')
    await ask(second.headers, 'london-gb')
    await ask(first.headers, 'berlin-de')
    const admin = await superAdmin()
    const { items, nextCursor } = (await queue(admin.headers)).json()
    expect(nextCursor).toBeNull()
    expect(items.map((i: { organisationName: string; city: { id: string } }) => [i.organisationName, i.city.id])).toEqual([
      ['First Café', 'sydney-au'], ['Second Café', 'london-gb'], ['First Café', 'berlin-de'],
    ])
    expect(items.every((i: { status: string }) => i.status === 'pending')).toBe(true)
  })

  it('holds no contact detail and no contract data: no legal name, fee tier, email or user id', async () => {
    const owner = await merchantWithStore(app)
    await ask(owner.headers, 'sydney-au')
    const admin = await superAdmin()
    const response = await queue(admin.headers)
    const body = response.body
    const { rows: [org] } = await app.pg.query(`SELECT legal_name FROM organisations WHERE id = $1`, [owner.organisationId])
    const { rows: [user] } = await app.pg.query(`SELECT email FROM organisation_users WHERE id = $1`, [owner.id])
    expect(body).not.toContain(String(org.legal_name))
    expect(body).not.toContain('gold-secret-tier')
    expect(body).not.toContain(String(user.email))
    expect(body).not.toContain(owner.id)
    expect(Object.keys(response.json().items[0]).sort()).toEqual(['city', 'organisationId', 'organisationName', 'requestedAt', 'status'])
  })

  it('filters by status, and a decided request leaves the default queue', async () => {
    const owner = await merchantWithStore(app)
    const admin = await superAdmin()
    await ask(owner.headers, 'sydney-au')
    await ask(owner.headers, 'london-gb')
    await decide(admin.headers, owner.organisationId, 'sydney-au', 'authorised')
    await decide(admin.headers, owner.organisationId, 'london-gb', 'declined')
    expect((await queue(admin.headers)).json().items).toEqual([])
    expect((await queue(admin.headers, '?status=authorised')).json().items.map((i: { city: { id: string } }) => i.city.id)).toEqual(['sydney-au'])
    expect((await queue(admin.headers, '?status=declined')).json().items.map((i: { city: { id: string } }) => i.city.id)).toEqual(['london-gb'])
    expect((await queue(admin.headers, '?status=bogus')).statusCode).toBe(400)
  })

  it('pages with a cursor and skips nothing', async () => {
    const owner = await merchantWithStore(app)
    for (const city of ['sydney-au', 'london-gb', 'berlin-de']) await ask(owner.headers, city)
    const admin = await superAdmin()
    const one = (await queue(admin.headers, '?limit=2')).json()
    expect(one.items).toHaveLength(2)
    expect(one.nextCursor).toEqual(expect.any(String))
    const two = (await queue(admin.headers, `?limit=2&cursor=${one.nextCursor}`)).json()
    expect(two.items).toHaveLength(1)
    expect(two.nextCursor).toBeNull()
    expect(new Set([...one.items, ...two.items].map((i: { city: { id: string } }) => i.city.id)).size).toBe(3)
    expect((await queue(admin.headers, '?cursor=not-a-cursor')).statusCode).toBe(400)
  })
})
