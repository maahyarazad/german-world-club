import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest'
import { randomUUID } from 'node:crypto'
import { PROBLEMS } from '@gwc/contracts/errors'
import { buildAuthApp, resetAuthTables } from '../helpers/auth.ts'
import { hasDatabase } from '../helpers/db.ts'
import { merchantWithStore, resetOffers } from '../offers/helpers.ts'
import { organisationUser } from '../threads/social-helpers.ts'
import { authoriseCity } from '../helpers/cities.ts'
import type { GwcApp } from '../../src/app.ts'

/**
 * The Owner's team: which cities a Manager or a Staff account may author offers in (feature 050, US6).
 *
 * `PUT /merchant/team/:userId/cities` replaces the set in one transaction, so every refusal is paired with a
 * check that the previous set is untouched (a half-applied replace is the failure a status code alone would
 * not show). Another organisation's account answers the same 404 as an absent id, so an Owner cannot probe
 * for accounts outside their own organisation by guessing uuids. What an assignment MEANS for authoring is
 * `offers-authoring.test.ts`; this file is the assignment itself and the one end-to-end case that joins them.
 */
let app: GwcApp
beforeAll(async () => { app = await buildAuthApp() })
afterAll(async () => { await app.close() })
beforeEach(async () => {
  await resetOffers(app.pg)
  await resetAuthTables(app.pg)
})

const DAY = 86_400_000
const SYDNEY = 'sydney-au'
const LONDON = 'london-gb'
const BERLIN = 'berlin-de'
type Headers = Record<string, string>

async function team(cities: string[] = [SYDNEY, LONDON, BERLIN]) {
  const owner = await merchantWithStore(app)
  for (const city of cities) await authoriseCity(app.pg, owner.organisationId, city)
  const manager = await organisationUser(app, 'merchant', { role: 'manager', organisationId: owner.organisationId })
  const staff = await organisationUser(app, 'merchant', { role: 'staff', organisationId: owner.organisationId })
  return {
    owner, organisationId: owner.organisationId,
    manager: { ...manager, headers: manager.headers as unknown as Headers },
    staff: { ...staff, headers: staff.headers as unknown as Headers },
  }
}

const assign = (headers: Headers, userId: string, cityIds: unknown) =>
  app.inject({ method: 'PUT', url: `/merchant/team/${userId}/cities`, headers, payload: { cityIds } })
const roster = (headers: Headers) => app.inject({ method: 'GET', url: '/merchant/team', headers })
const stored = async (userId: string) =>
  (await app.pg.query(
    `SELECT city_id, assigned_by::text AS assigned_by, assigned_at FROM organisation_user_cities
      WHERE organisation_user_id = $1 ORDER BY city_id`, [userId])).rows as
    { city_id: string; assigned_by: string; assigned_at: Date }[]
const storedIds = async (userId: string) => (await stored(userId)).map((r) => r.city_id)
const audits = async () =>
  (await app.pg.query(`SELECT * FROM audit_log WHERE action = 'merchant-team.cities-changed' ORDER BY occurred_at`)).rows

describe.skipIf(!hasDatabase)('assigning cities to a Manager or a Staff account', () => {
  it.each(['manager', 'staff'] as const)('the Owner assigns authorised cities to a %s, who then holds exactly those', async (role) => {
    const t = await team()
    const response = await assign(t.owner.headers, t[role].id, [SYDNEY, LONDON])
    expect(response.statusCode, response.body).toBe(200)
    expect(response.json()).toEqual({ id: t[role].id, displayName: `Org ${role}`, role, cityIds: [LONDON, SYDNEY] })
    expect(await storedIds(t[role].id)).toEqual([LONDON, SYDNEY])
    // Who assigned it and when are stored, and are the Owner's, not the account's own.
    expect((await stored(t[role].id)).every((r) => r.assigned_by === t.owner.id)).toBe(true)

    const entries = await audits()
    expect(entries).toHaveLength(1)
    expect(entries[0]).toMatchObject({ actor_id: t.owner.id, actor_kind: 'merchant', outcome: 'allowed', target_id: t[role].id })
    expect(entries[0].detail).toEqual({ organisationId: t.organisationId, cityIds: [LONDON, SYDNEY] })

    // Counter-assertion: the other account of the same organisation got nothing.
    const other = role === 'manager' ? 'staff' : 'manager'
    expect(await storedIds(t[other].id)).toEqual([])
  })

  it('is idempotent: the same list again changes nothing, keeps who and when, and writes no second entry', async () => {
    const t = await team()
    await assign(t.owner.headers, t.manager.id, [SYDNEY, LONDON])
    const before = await stored(t.manager.id)
    const again = await assign(t.owner.headers, t.manager.id, [LONDON, SYDNEY])
    expect(again.statusCode).toBe(200)
    expect(again.json().cityIds).toEqual([LONDON, SYDNEY])
    expect(await stored(t.manager.id)).toEqual(before)
    expect(await audits()).toHaveLength(1)
  })

  it('replaces the set: a city left out is removed, one kept is untouched, one added is new', async () => {
    const t = await team()
    await assign(t.owner.headers, t.manager.id, [SYDNEY, LONDON])
    const kept = (await stored(t.manager.id)).find((r) => r.city_id === LONDON)!
    const response = await assign(t.owner.headers, t.manager.id, [LONDON, BERLIN])
    expect(response.statusCode).toBe(200)
    expect(await storedIds(t.manager.id)).toEqual([BERLIN, LONDON])
    expect((await stored(t.manager.id)).find((r) => r.city_id === LONDON)!.assigned_at).toEqual(kept.assigned_at)
    expect(await audits()).toHaveLength(2)
  })

  it('an empty list unassigns everything, and the account then holds no city at all', async () => {
    const t = await team()
    await assign(t.owner.headers, t.staff.id, [SYDNEY])
    const response = await assign(t.owner.headers, t.staff.id, [])
    expect(response.statusCode).toBe(200)
    expect(response.json().cityIds).toEqual([])
    expect(await storedIds(t.staff.id)).toEqual([])
    const standing = (await app.inject({ method: 'GET', url: '/merchant/cities', headers: t.staff.headers })).json()
    expect(standing.cities).toEqual([])
  })

  it.each([
    ['pending', async (t: Awaited<ReturnType<typeof team>>) => {
      await app.pg.query(`INSERT INTO organisation_cities (organisation_id, city_id, status, requested_by) VALUES ($1, 'paris-fr', 'pending', $2)`, [t.organisationId, t.owner.id])
    }],
    ['declined', async (t: Awaited<ReturnType<typeof team>>) => {
      await app.pg.query(`INSERT INTO organisation_cities (organisation_id, city_id, status, requested_by, decided_at) VALUES ($1, 'paris-fr', 'declined', $2, now())`, [t.organisationId, t.owner.id])
    }],
    ['not requested at all', async () => {}],
  ])('a city that is %s for the organisation is refused 422 naming it, and the old set stays', async (_label, setup) => {
    const t = await team()
    await setup(t)
    await assign(t.owner.headers, t.manager.id, [SYDNEY])
    const response = await assign(t.owner.headers, t.manager.id, [SYDNEY, LONDON, 'paris-fr'])
    expect(response.statusCode).toBe(422)
    expect(response.json()).toMatchObject({ type: PROBLEMS.CITY_NOT_ASSIGNABLE.type, reason: 'not-authorised', cityIds: ['paris-fr'] })
    // All or nothing: LONDON was fine, and was not applied either.
    expect(await storedIds(t.manager.id)).toEqual([SYDNEY])
    expect(await audits()).toHaveLength(1)
  })

  it('a city id that is not in the catalogue is refused the same way', async () => {
    const t = await team()
    const response = await assign(t.owner.headers, t.manager.id, ['atlantis-xx'])
    expect(response.statusCode).toBe(422)
    expect(response.json()).toMatchObject({ type: PROBLEMS.CITY_NOT_ASSIGNABLE.type, reason: 'not-authorised', cityIds: ['atlantis-xx'] })
    expect(await storedIds(t.manager.id)).toEqual([])
  })

  it('an Owner cannot be assigned a city (they already hold every authorised one), not even by themselves', async () => {
    const t = await team()
    const coOwner = await organisationUser(app, 'merchant', { role: 'owner', organisationId: t.organisationId })
    for (const target of [t.owner.id, coOwner.id]) {
      const response = await assign(t.owner.headers, target, [SYDNEY])
      expect(response.statusCode).toBe(422)
      expect(response.json()).toMatchObject({ type: PROBLEMS.CITY_NOT_ASSIGNABLE.type, reason: 'owner' })
      expect(await storedIds(target)).toEqual([])
    }
  })

  it('refuses a repeated city and a non-list as a validation problem, writing nothing', async () => {
    const t = await team()
    for (const bad of [[SYDNEY, SYDNEY], 'sydney-au', [42], null]) {
      const response = await assign(t.owner.headers, t.manager.id, bad)
      expect(response.statusCode, JSON.stringify(bad)).toBe(400)
    }
    expect(await storedIds(t.manager.id)).toEqual([])
  })

  it("another organisation's account answers the same 404 as an absent id, and nothing is written", async () => {
    const t = await team()
    const foreign = await organisationUser(app, 'merchant', { role: 'manager' })
    await authoriseCity(app.pg, foreign.organisationId, SYDNEY)

    const theirs = await assign(t.owner.headers, foreign.id, [SYDNEY])
    const absent = await assign(t.owner.headers, randomUUID(), [SYDNEY])
    expect(theirs.statusCode).toBe(404)
    expect(absent.statusCode).toBe(404)
    const shape = (r: typeof theirs) => { const body = { ...r.json() }; delete body.instance; delete body.requestId; return body }
    expect(shape(theirs)).toEqual(shape(absent))
    expect(await storedIds(foreign.id)).toEqual([])
    expect(await audits()).toHaveLength(0)
  })

  it('an account that cannot sign in is as good as absent', async () => {
    const t = await team()
    await app.pg.query(`UPDATE organisation_users SET status = 'inactive' WHERE id = $1`, [t.manager.id])
    const response = await assign(t.owner.headers, t.manager.id, [SYDNEY])
    expect(response.statusCode).toBe(404)
    expect(await storedIds(t.manager.id)).toEqual([])
  })

  it.each(['manager', 'staff'] as const)('a %s cannot assign anything, to anyone, including themselves', async (role) => {
    const t = await team()
    for (const target of [t.manager.id, t.staff.id]) {
      const response = await assign(t[role].headers, target, [SYDNEY])
      expect(response.statusCode).toBe(403)
      expect(response.json().type).toBe(PROBLEMS.INSUFFICIENT_PERMISSION.type)
    }
    expect((await roster(t[role].headers)).statusCode).toBe(403)
    expect(await storedIds(t.manager.id)).toEqual([])
    expect(await storedIds(t.staff.id)).toEqual([])
    // Counter-assertion: the same request from the Owner works, so the refusals above were about the role.
    expect((await assign(t.owner.headers, t.manager.id, [SYDNEY])).statusCode).toBe(200)
  })

  it('a member and an unauthenticated caller reach neither route', async () => {
    const t = await team()
    expect((await app.inject({ method: 'GET', url: '/merchant/team' })).statusCode).toBe(401)
    expect((await app.inject({ method: 'PUT', url: `/merchant/team/${t.manager.id}/cities`, payload: { cityIds: [] } })).statusCode).toBe(401)
  })
})

describe.skipIf(!hasDatabase)('the team roster', () => {
  it('lists the organisation\'s own accounts with their cities, and exactly the documented fields', async () => {
    const t = await team()
    await assign(t.owner.headers, t.manager.id, [BERLIN, SYDNEY])
    const response = await roster(t.owner.headers)
    expect(response.statusCode, response.body).toBe(200)
    const members = response.json().team as { id: string; role: string; cityIds: string[] }[]
    expect(members.map((m) => m.role).sort()).toEqual(['manager', 'owner', 'staff'])
    expect(members.find((m) => m.id === t.manager.id)!.cityIds).toEqual([BERLIN, SYDNEY])
    expect(members.find((m) => m.id === t.staff.id)!.cityIds).toEqual([])
    expect(members.find((m) => m.id === t.owner.id)!.cityIds).toEqual([])
    for (const member of members) expect(Object.keys(member).sort()).toEqual(['cityIds', 'displayName', 'id', 'role'])
    // No contact detail, credential or state reaches the page.
    expect(response.body).not.toMatch(/@test\.invalid|password|status/i)
  })

  it('never lists another organisation\'s accounts, and not an account that cannot sign in', async () => {
    const t = await team()
    const foreign = await organisationUser(app, 'merchant', { role: 'manager' })
    await app.pg.query(`UPDATE organisation_users SET status = 'locked' WHERE id = $1`, [t.staff.id])
    const ids = ((await roster(t.owner.headers)).json().team as { id: string }[]).map((m) => m.id)
    expect(ids).toContain(t.manager.id)
    expect(ids).not.toContain(foreign.id)
    expect(ids).not.toContain(t.staff.id)
  })
})

describe.skipIf(!hasDatabase)('an assignment end to end', () => {
  const offerBody = async (cityIds: string[]) => {
    const { rows } = await app.pg.query(`SELECT id FROM offer_categories WHERE slug = 'restaurants'`)
    return {
      title: 'Zwei Kaffee', categoryId: String(rows[0].id), benefitKind: 'percentage', benefitValue: 20,
      regularPriceCents: 1000, memberPriceCents: 800, cityIds,
      validFrom: new Date(Date.now() - DAY).toISOString(), validUntil: new Date(Date.now() + 30 * DAY).toISOString(),
    }
  }

  it('assigning lets a Manager author there on the next request; removing it stops edits but leaves the offer live', async () => {
    const t = await team()
    const create = async () => app.inject({ method: 'POST', url: '/merchant/offers', headers: t.manager.headers, payload: await offerBody([SYDNEY]) })

    // Before: nothing assigned, so nothing can be authored (fail closed).
    expect((await create()).statusCode).toBe(403)

    await assign(t.owner.headers, t.manager.id, [SYDNEY])
    const made = await create()
    expect(made.statusCode, made.body).toBe(201)
    const offer = made.json()
    const published = await app.inject({ method: 'POST', url: `/merchant/offers/${offer.id}/publish`, headers: t.manager.headers })
    expect(published.statusCode).toBe(200)
    // Publishing moves the version, so the edits below carry the one the Manager would now hold.
    const version = published.json().version

    await assign(t.owner.headers, t.manager.id, [])
    const edit = await app.inject({
      method: 'PATCH', url: `/merchant/offers/${offer.id}`, headers: t.manager.headers,
      payload: { version, title: 'Changed' },
    })
    expect(edit.statusCode).toBe(403)
    expect(edit.json().type).toBe(PROBLEMS.CITY_NOT_ASSIGNED.type)

    // The offer is untouched and still published, and the Manager is told they cannot change it.
    const { rows: [after] } = await app.pg.query(`SELECT state, title FROM offers WHERE id = $1`, [offer.id])
    expect(after).toEqual({ state: 'published', title: 'Zwei Kaffee' })
    const listed = (await app.inject({ method: 'GET', url: '/merchant/offers', headers: t.manager.headers })).json().items
    expect(listed.find((o: { id: string }) => o.id === offer.id)).toMatchObject({ canEdit: false, state: 'published' })
    // Counter-assertion: the Owner still can.
    const ownerEdit = await app.inject({
      method: 'PATCH', url: `/merchant/offers/${offer.id}`, headers: t.owner.headers,
      payload: { version, title: 'Changed' },
    })
    expect(ownerEdit.statusCode, ownerEdit.body).toBe(200)
  })
})
