import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest'
import { PROBLEMS } from '@gwc/contracts/errors'
import { buildAuthApp, resetAuthTables } from '../helpers/auth.ts'
import { hasDatabase } from '../helpers/db.ts'
import { merchantWithStore, resetOffers } from '../offers/helpers.ts'
import { organisationUser } from '../threads/social-helpers.ts'
import { authoriseCity } from '../helpers/cities.ts'
import type { GwcApp } from '../../src/app.ts'

/**
 * Which cities an offer may carry, and who may change it (feature 050, US5, research R15).
 *
 * One rule, `checkOfferCities`, decides create, update and publish, so each refusal is asserted on all
 * three where it applies. Every refusal is paired with a check that nothing was written, because a
 * status code alone would pass against a server that refused AND saved. Manager and Staff accounts are
 * assigned cities here by SQL, since the assignment routes are a later story's; the rule under test is
 * what an assignment (or the lack of one) means for authoring.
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

async function categoryId() {
  const { rows } = await app.pg.query(`SELECT id FROM offer_categories WHERE slug = 'restaurants'`)
  return String(rows[0].id)
}

/** An organisation authorised for the given cities, with an Owner, a Manager and a Staff account. */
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

async function assign(organisationId: string, userId: string, cityIds: string[]) {
  const { rows: [owner] } = await app.pg.query(
    `SELECT id FROM organisation_users WHERE organisation_id = $1 AND role = 'owner' LIMIT 1`, [organisationId])
  for (const cityId of cityIds) {
    await app.pg.query(
      `INSERT INTO organisation_user_cities (organisation_user_id, organisation_id, city_id, assigned_by)
       VALUES ($1, $2, $3, $4)`, [userId, organisationId, cityId, owner.id])
  }
}

const body = async (cityIds: string[], overrides: Record<string, unknown> = {}) => ({
  title: 'Zwei Kaffee', categoryId: await categoryId(), benefitKind: 'percentage', benefitValue: 20,
  regularPriceCents: 1000, memberPriceCents: 800, cityIds,
  validFrom: new Date(Date.now() - DAY).toISOString(), validUntil: new Date(Date.now() + 30 * DAY).toISOString(),
  ...overrides,
})
const create = async (headers: Headers, cityIds: string[]) =>
  app.inject({ method: 'POST', url: '/merchant/offers', headers, payload: await body(cityIds) })
const patch = (headers: Headers, id: string, version: string, payload: Record<string, unknown>) =>
  app.inject({ method: 'PATCH', url: `/merchant/offers/${id}`, headers, payload: { version, ...payload } })
const publish = (headers: Headers, id: string) => app.inject({ method: 'POST', url: `/merchant/offers/${id}/publish`, headers })
const withdraw = (headers: Headers, id: string) => app.inject({ method: 'POST', url: `/merchant/offers/${id}/withdraw`, headers })
const list = (headers: Headers) => app.inject({ method: 'GET', url: '/merchant/offers', headers })
// There is no GET /merchant/offers/:id (the editor works from the list), so a "read" is the list entry for one id.
const read = async (headers: Headers, id: string) => {
  const response = await list(headers)
  const offer = (response.json().items as Array<{ id: string }>).find((o) => o.id === id)
  return { statusCode: offer ? 200 : 404, json: () => offer as any }
}
const storedCities = async (offerId: string) =>
  (await app.pg.query('SELECT city_id FROM offer_cities WHERE offer_id = $1 ORDER BY city_id', [offerId])).rows.map((r) => String(r.city_id))
const offerCount = async () => Number((await app.pg.query('SELECT count(*) FROM offers')).rows[0].count)
const idsOf = (response: { json: () => { cityIds?: string[] } }) => response.json().cityIds

describe.skipIf(!hasDatabase)('the Owner', () => {
  it('may place an offer in any city the organisation is authorised for, in more than one at once', async () => {
    const t = await team()
    const response = await create(t.owner.headers, [SYDNEY, LONDON])
    expect(response.statusCode, response.body).toBe(201)
    expect(await storedCities(response.json().id)).toEqual([LONDON, SYDNEY])
  })

  it('is refused an unknown city first (422), then an unauthorised one (422), and nothing is stored', async () => {
    const t = await team([SYDNEY])
    await app.pg.query(
      `INSERT INTO organisation_cities (organisation_id, city_id, status, requested_by) VALUES ($1, $2, 'pending', $3)`,
      [t.organisationId, LONDON, t.owner.id])
    const both = await create(t.owner.headers, ['atlantis-xx', LONDON])
    expect(both.statusCode).toBe(422)
    expect(both.json().type).toBe(PROBLEMS.CITY_UNKNOWN.type)
    expect(idsOf(both)).toEqual(['atlantis-xx'])

    // Pending, declined and never requested all answer the same: not authorised.
    const pending = await create(t.owner.headers, [SYDNEY, LONDON])
    const never = await create(t.owner.headers, [BERLIN])
    for (const response of [pending, never]) {
      expect(response.statusCode).toBe(422)
      expect(response.json().type).toBe(PROBLEMS.CITY_NOT_AUTHORISED.type)
    }
    expect(idsOf(pending)).toEqual([LONDON])
    expect(idsOf(never)).toEqual([BERLIN])
    expect(await offerCount()).toBe(0)
    // Counter-assertion: the one authorised city still works.
    expect((await create(t.owner.headers, [SYDNEY])).statusCode).toBe(201)
  })

  it('replaces the set on update, and an update that omits cityIds leaves it alone', async () => {
    const t = await team()
    const made = (await create(t.owner.headers, [SYDNEY])).json()
    const same = await patch(t.owner.headers, made.id, made.version, { title: 'Umbenannt' })
    expect(same.statusCode, same.body).toBe(200)
    expect(await storedCities(made.id)).toEqual([SYDNEY])

    const moved = await patch(t.owner.headers, made.id, same.json().version, { cityIds: [LONDON, BERLIN] })
    expect(moved.statusCode, moved.body).toBe(200)
    expect(await storedCities(made.id)).toEqual([BERLIN, LONDON])
    expect(moved.json().cities.map((c: { id: string }) => c.id).sort()).toEqual([BERLIN, LONDON])
  })

  it('is told canEdit: true on every offer, whatever its cities', async () => {
    const t = await team()
    const made = (await create(t.owner.headers, [SYDNEY, LONDON])).json()
    expect(made.canEdit).toBe(true)
    expect((await read(t.owner.headers, made.id)).json().canEdit).toBe(true)
    expect((await list(t.owner.headers)).json().items.every((o: { canEdit: boolean }) => o.canEdit)).toBe(true)
  })
})

describe.skipIf(!hasDatabase)('a Manager or Staff account', () => {
  it.each(['manager', 'staff'] as const)('%s: may place an offer in a city assigned to them and no other', async (role) => {
    const t = await team()
    await assign(t.organisationId, t[role].id, [SYDNEY])
    const ok = await create(t[role].headers, [SYDNEY])
    expect(ok.statusCode, ok.body).toBe(201)
    expect(await storedCities(ok.json().id)).toEqual([SYDNEY])

    // LONDON is authorised for the organisation but not assigned to this account: 403, not 422.
    const outside = await create(t[role].headers, [LONDON])
    expect(outside.statusCode).toBe(403)
    expect(outside.json().type).toBe(PROBLEMS.CITY_NOT_ASSIGNED.type)
    expect(idsOf(outside)).toEqual([LONDON])
    // One city outside the set refuses the whole request, including the assigned one beside it.
    const spanning = await create(t[role].headers, [SYDNEY, LONDON])
    expect(spanning.statusCode).toBe(403)
    expect(idsOf(spanning)).toEqual([LONDON])
    expect(await offerCount()).toBe(1)
  })

  it.each(['manager', 'staff'] as const)('%s: with no assignment at all, may create nothing (fail closed)', async (role) => {
    const t = await team()
    const response = await create(t[role].headers, [SYDNEY])
    expect(response.statusCode).toBe(403)
    expect(response.json().type).toBe(PROBLEMS.CITY_NOT_ASSIGNED.type)
    expect(await offerCount()).toBe(0)
  })

  it('an unauthorised city is 422 before it is 403: the organisation lacks it, so the assignment is moot', async () => {
    const t = await team([SYDNEY])
    const response = await create(t.manager.headers, [LONDON])
    expect(response.statusCode).toBe(422)
    expect(response.json().type).toBe(PROBLEMS.CITY_NOT_AUTHORISED.type)
  })

  it('an unknown city is 422 city-unknown for them too', async () => {
    const t = await team()
    await assign(t.organisationId, t.manager.id, [SYDNEY])
    const response = await create(t.manager.headers, ['atlantis-xx'])
    expect(response.statusCode).toBe(422)
    expect(response.json().type).toBe(PROBLEMS.CITY_UNKNOWN.type)
  })

  it('may edit an offer whose every city is in their set, and may move it within the set', async () => {
    const t = await team()
    await assign(t.organisationId, t.manager.id, [SYDNEY, LONDON])
    const made = (await create(t.manager.headers, [SYDNEY])).json()
    const edited = await patch(t.manager.headers, made.id, made.version, { cityIds: [SYDNEY, LONDON], title: 'Neu' })
    expect(edited.statusCode, edited.body).toBe(200)
    expect(await storedCities(made.id)).toEqual([LONDON, SYDNEY])
    expect((await publish(t.manager.headers, made.id)).statusCode).toBe(200)
    expect((await withdraw(t.manager.headers, made.id)).statusCode).toBe(200)
  })

  it('may not move an offer into a city outside their set, and nothing changes', async () => {
    const t = await team()
    await assign(t.organisationId, t.manager.id, [SYDNEY])
    const made = (await create(t.manager.headers, [SYDNEY])).json()
    const response = await patch(t.manager.headers, made.id, made.version, { cityIds: [SYDNEY, BERLIN], title: 'Nope' })
    expect(response.statusCode).toBe(403)
    expect(response.json().type).toBe(PROBLEMS.CITY_NOT_ASSIGNED.type)
    expect(idsOf(response)).toEqual([BERLIN])
    expect(await storedCities(made.id)).toEqual([SYDNEY])
    expect((await read(t.owner.headers, made.id)).json().title).toBe('Zwei Kaffee')
  })

  describe('an offer that spans an assigned and an unassigned city (made by the Owner)', () => {
    it.each(['manager', 'staff'] as const)('%s: can see it whole, is told canEdit: false, and cannot change it', async (role) => {
      const t = await team()
      await assign(t.organisationId, t[role].id, [SYDNEY])
      const made = (await create(t.owner.headers, [SYDNEY, LONDON])).json()

      const seen = await read(t[role].headers, made.id)
      expect(seen.statusCode).toBe(200)
      // Viewing is not city-limited: every city of the offer is shown, assigned or not.
      expect(seen.json().cities.map((c: { id: string }) => c.id).sort()).toEqual([LONDON, SYDNEY])
      expect(seen.json().canEdit).toBe(false)
      expect((await list(t[role].headers)).json().items.find((o: { id: string }) => o.id === made.id).canEdit).toBe(false)

      // Rule 4: even an edit that touches no city is refused, and says which cities block it.
      const edit = await patch(t[role].headers, made.id, made.version, { title: 'Nope' })
      expect(edit.statusCode).toBe(403)
      expect(edit.json().type).toBe(PROBLEMS.CITY_NOT_ASSIGNED.type)
      expect(idsOf(edit)).toEqual([LONDON])
      expect((await publish(t[role].headers, made.id)).statusCode).toBe(403)
      expect((await withdraw(t[role].headers, made.id)).statusCode).toBe(403)

      // Nothing moved, and the counter-assertion: the Owner can still change it.
      expect(await storedCities(made.id)).toEqual([LONDON, SYDNEY])
      const after = (await read(t.owner.headers, made.id)).json()
      expect(after.title).toBe('Zwei Kaffee')
      expect(after.state).toBe('draft')
      expect((await patch(t.owner.headers, made.id, after.version, { title: 'Owner edit' })).statusCode).toBe(200)
    })

    it('canEdit is true for an offer wholly inside their set, and for one with no city yet', async () => {
      const t = await team()
      await assign(t.organisationId, t.manager.id, [SYDNEY])
      const inside = (await create(t.owner.headers, [SYDNEY])).json()
      const { rows: [o] } = await app.pg.query(
        `INSERT INTO offers (organisation_id, store_id, category_id, title, benefit_kind, valid_from, valid_until, state)
         SELECT $1, s.id, $2, 'Legacy draft', 'freebie', now() - interval '1 day', now() + interval '30 days', 'draft'
           FROM stores s WHERE s.organisation_id = $1 RETURNING id`, [t.organisationId, await categoryId()])
      const items = (await list(t.manager.headers)).json().items as Array<{ id: string; canEdit: boolean }>
      expect(items.find((i) => i.id === inside.id)?.canEdit).toBe(true)
      expect(items.find((i) => i.id === String(o.id))?.canEdit).toBe(true)
    })
  })

  it('never has their own authority read from the token: unassigning takes effect on the next request', async () => {
    const t = await team()
    await assign(t.organisationId, t.manager.id, [SYDNEY])
    expect((await create(t.manager.headers, [SYDNEY])).statusCode).toBe(201)
    await app.pg.query('DELETE FROM organisation_user_cities WHERE organisation_user_id = $1', [t.manager.id])
    expect((await create(t.manager.headers, [SYDNEY])).statusCode).toBe(403)
  })
})

describe.skipIf(!hasDatabase)('publishing', () => {
  it('an offer with no city cannot be published (422 offer-city-required), and stays a draft', async () => {
    const t = await team()
    const { rows: [o] } = await app.pg.query(
      `INSERT INTO offers (organisation_id, store_id, category_id, title, benefit_kind, valid_from, valid_until, state)
       SELECT $1, s.id, $2, 'No city', 'freebie', now() - interval '1 day', now() + interval '30 days', 'draft'
         FROM stores s WHERE s.organisation_id = $1 RETURNING id`, [t.organisationId, await categoryId()])
    const response = await publish(t.owner.headers, String(o.id))
    expect(response.statusCode).toBe(422)
    expect(response.json().type).toBe(PROBLEMS.OFFER_CITY_REQUIRED.type)
    expect((await read(t.owner.headers, String(o.id))).json().state).toBe('draft')
  })

  it('a city that stopped being authorised since the draft was saved refuses the publish, naming it', async () => {
    const t = await team()
    const made = (await create(t.owner.headers, [SYDNEY, LONDON])).json()
    // An authorised city can only leave by removal (the database allows no authorised -> declined), and a
    // draft is not an active offer, so the removal is allowed and leaves the draft holding a city it lost.
    await app.pg.query(`DELETE FROM organisation_cities WHERE organisation_id = $1 AND city_id = $2`, [t.organisationId, LONDON])
    const response = await publish(t.owner.headers, made.id)
    expect(response.statusCode).toBe(422)
    expect(response.json().type).toBe(PROBLEMS.CITY_NOT_AUTHORISED.type)
    expect(idsOf(response)).toEqual([LONDON])
    expect((await read(t.owner.headers, made.id)).json().state).toBe('draft')
  })
})

describe.skipIf(!hasDatabase)('the database is the guarantee, not the route', () => {
  it('a published offer cannot be left in an unauthorised city by a direct SQL write', async () => {
    const t = await team([SYDNEY])
    const made = (await create(t.owner.headers, [SYDNEY])).json()
    expect((await publish(t.owner.headers, made.id)).statusCode).toBe(200)
    // The deferred trigger fires at COMMIT, so the failing write is the commit, not the INSERT.
    const client = await app.pg.connect()
    try {
      await client.query('BEGIN')
      await client.query(`INSERT INTO offer_cities (offer_id, city_id, organisation_id) VALUES ($1, $2, $3)`, [made.id, LONDON, t.organisationId])
      await expect(client.query('COMMIT')).rejects.toMatchObject({ constraint: 'offers_published_city_authorised' })
    } finally {
      await client.query('ROLLBACK').catch(() => {})
      client.release()
    }
    expect(await storedCities(made.id)).toEqual([SYDNEY])
  })

  it('a published offer cannot lose its last city, and a draft can', async () => {
    const t = await team([SYDNEY])
    const made = (await create(t.owner.headers, [SYDNEY])).json()
    await app.pg.query('DELETE FROM offer_cities WHERE offer_id = $1', [made.id])
    expect(await storedCities(made.id)).toEqual([])
    await app.pg.query(`INSERT INTO offer_cities (offer_id, city_id, organisation_id) VALUES ($1, $2, $3)`, [made.id, SYDNEY, t.organisationId])
    expect((await publish(t.owner.headers, made.id)).statusCode).toBe(200)
    await expect(app.pg.query('DELETE FROM offer_cities WHERE offer_id = $1', [made.id])).rejects.toMatchObject({
      constraint: 'offers_published_has_city',
    })
  })
})
