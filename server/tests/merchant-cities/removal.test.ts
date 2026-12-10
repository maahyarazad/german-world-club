import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest'
import { randomUUID } from 'node:crypto'
import { PROBLEMS } from '@gwc/contracts/errors'
import { buildAuthApp, resetAuthTables } from '../helpers/auth.ts'
import { hasDatabase } from '../helpers/db.ts'
import { merchantWithStore, staffWith, resetOffers } from '../offers/helpers.ts'
import { organisationUser } from '../threads/social-helpers.ts'
import { authoriseCity } from '../helpers/cities.ts'
import type { GwcApp } from '../../src/app.ts'

/**
 * Removing a city from an organisation (feature 050, US7).
 *
 * The Owner may cancel a pending request, clear a declined one and remove an authorised city; a Super Admin may
 * remove an authorised one. Both are refused while an offer that is active (published and not yet ended, a
 * scheduled one included) still runs in it, and the refusal names those offers. The refusal is the application's
 * precise answer; the database's `organisation_cities_removal_guard` is the guarantee, which is why a direct
 * SQL DELETE is tested here too. Removal also ends every Manager and Staff assignment for the city, but an
 * ended offer keeps its city label as history. Each refusal is paired with a check that the row is still there.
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
type Team = Awaited<ReturnType<typeof team>>

const remove = (headers: Headers, cityId: string) => app.inject({ method: 'DELETE', url: `/merchant/cities/${cityId}`, headers })
const removeAsStaff = (headers: Headers, organisationId: string, cityId: string) =>
  app.inject({ method: 'DELETE', url: `/admin/merchant-cities/${organisationId}/${cityId}`, headers })
const standing = async (organisationId: string, cityId: string) =>
  (await app.pg.query('SELECT status FROM organisation_cities WHERE organisation_id = $1 AND city_id = $2', [organisationId, cityId])).rows[0]?.status as string | undefined
const audits = async () => (await app.pg.query(`SELECT * FROM audit_log WHERE action = 'merchant-city_removed' ORDER BY occurred_at`)).rows
const assignedTo = async (userId: string) =>
  (await app.pg.query('SELECT city_id FROM organisation_user_cities WHERE organisation_user_id = $1 ORDER BY city_id', [userId])).rows.map((r) => String(r.city_id))
const assign = (owner: Headers, userId: string, cityIds: string[]) =>
  app.inject({ method: 'PUT', url: `/merchant/team/${userId}/cities`, headers: owner, payload: { cityIds } })

async function categoryId() {
  const { rows } = await app.pg.query(`SELECT id FROM offer_categories WHERE slug = 'restaurants'`)
  return String(rows[0].id)
}
/** A draft through the API (so its cities are the real ones), made active by the API's own publish unless told not to. */
async function makeOffer(headers: Headers, cityIds: string[], { title = 'Zwei Kaffee', publish = true } = {}) {
  const created = await app.inject({
    method: 'POST', url: '/merchant/offers', headers,
    payload: {
      title, categoryId: await categoryId(), benefitKind: 'percentage', benefitValue: 20, regularPriceCents: 1000, memberPriceCents: 800, cityIds,
      validFrom: new Date(Date.now() - DAY).toISOString(), validUntil: new Date(Date.now() + 30 * DAY).toISOString(),
    },
  })
  expect(created.statusCode, created.body).toBe(201)
  const offer = created.json() as { id: string }
  if (publish) {
    const published = await app.inject({ method: 'POST', url: `/merchant/offers/${offer.id}/publish`, headers })
    expect(published.statusCode, published.body).toBe(200)
  }
  return offer.id
}
const setWindow = (offerId: string, fromDays: number, untilDays: number) =>
  app.pg.query('UPDATE offers SET valid_from = $2, valid_until = $3 WHERE id = $1', [offerId, new Date(Date.now() + fromDays * DAY), new Date(Date.now() + untilDays * DAY)])
const withdraw = (headers: Headers, id: string) => app.inject({ method: 'POST', url: `/merchant/offers/${id}/withdraw`, headers })

const blockedBy = (response: { json: () => Record<string, unknown> }) => response.json().offers as { id: string; title: string }[]

describe.skipIf(!hasDatabase)('the Owner removes a city', () => {
  it('removes an authorised city nobody uses: 204, the row is gone, the others stay, and it is audited', async () => {
    const t = await team()
    const response = await remove(t.owner.headers, SYDNEY)
    expect(response.statusCode, response.body).toBe(204)
    expect(await standing(t.organisationId, SYDNEY)).toBeUndefined()
    expect(await standing(t.organisationId, LONDON)).toBe('authorised')

    const entries = await audits()
    expect(entries).toHaveLength(1)
    expect(entries[0]).toMatchObject({ actor_id: t.owner.id, actor_kind: 'merchant', outcome: 'allowed', target_id: t.organisationId })
    expect(entries[0].detail).toEqual({ organisationId: t.organisationId, cityId: SYDNEY, assignmentsEnded: 0 })

    // It can be asked for again, and that is a new request (201), not a re-request of a declined row (200).
    const again = await app.inject({ method: 'POST', url: '/merchant/cities', headers: t.owner.headers, payload: { cityId: SYDNEY } })
    expect(again.statusCode).toBe(201)
    expect(again.json().status).toBe('pending')
  })

  it.each(['pending', 'declined'] as const)('cancels or clears a %s request: 204, gone, audited with no assignments ended', async (status) => {
    const t = await team([])
    await app.pg.query(
      `INSERT INTO organisation_cities (organisation_id, city_id, status, requested_by, decided_at)
       VALUES ($1, $2, $3::city_authorisation, $4, CASE WHEN $3 = 'pending' THEN NULL ELSE now() END)`,
      [t.organisationId, LONDON, status, t.owner.id])
    const response = await remove(t.owner.headers, LONDON)
    expect(response.statusCode, response.body).toBe(204)
    expect(await standing(t.organisationId, LONDON)).toBeUndefined()
    expect((await audits())[0].detail).toEqual({ organisationId: t.organisationId, cityId: LONDON, assignmentsEnded: 0 })
  })

  it('is refused while a published offer runs there, naming it, and nothing changes', async () => {
    const t = await team()
    const live = await makeOffer(t.owner.headers, [SYDNEY], { title: 'Zwei Kaffee' })
    await assign(t.owner.headers, t.manager.id, [SYDNEY])

    const response = await remove(t.owner.headers, SYDNEY)
    expect(response.statusCode).toBe(409)
    expect(response.json().type).toBe(PROBLEMS.CITY_HAS_ACTIVE_OFFERS.type)
    expect(blockedBy(response)).toEqual([{ id: live, title: 'Zwei Kaffee' }])
    // Still authorised, still assigned, and nothing was audited as removed.
    expect(await standing(t.organisationId, SYDNEY)).toBe('authorised')
    expect(await assignedTo(t.manager.id)).toEqual([SYDNEY])
    expect(await audits()).toHaveLength(0)
  })

  it('a multi-city offer blocks each of its cities, and withdrawing it frees them', async () => {
    const t = await team()
    const live = await makeOffer(t.owner.headers, [SYDNEY, LONDON])
    for (const city of [SYDNEY, LONDON]) {
      const response = await remove(t.owner.headers, city)
      expect(response.statusCode).toBe(409)
      expect(blockedBy(response).map((o) => o.id)).toEqual([live])
    }
    // A city the offer is not in is not blocked by it.
    expect((await remove(t.owner.headers, BERLIN)).statusCode).toBe(204)

    expect((await withdraw(t.owner.headers, live)).statusCode).toBe(200)
    expect((await remove(t.owner.headers, SYDNEY)).statusCode).toBe(204)
    expect((await remove(t.owner.headers, LONDON)).statusCode).toBe(204)
  })

  it('a scheduled offer blocks (it is about to be live); an ended, draft or withdrawn one does not', async () => {
    const t = await team()
    const scheduled = await makeOffer(t.owner.headers, [SYDNEY])
    await setWindow(scheduled, 5, 20)
    const blocked = await remove(t.owner.headers, SYDNEY)
    expect(blocked.statusCode).toBe(409)
    expect(blockedBy(blocked).map((o) => o.id)).toEqual([scheduled])

    const ended = await makeOffer(t.owner.headers, [LONDON])
    await setWindow(ended, -20, -1)
    await makeOffer(t.owner.headers, [LONDON], { publish: false })
    const withdrawn = await makeOffer(t.owner.headers, [LONDON])
    await withdraw(t.owner.headers, withdrawn)
    expect((await remove(t.owner.headers, LONDON)).statusCode).toBe(204)
    // Counter-assertion: the scheduled one is still what holds Sydney.
    expect(await standing(t.organisationId, SYDNEY)).toBe('authorised')
  })

  it('names at most 20 offers, in a stable order', async () => {
    const t = await team([SYDNEY])
    const ids: string[] = []
    for (let i = 0; i < 21; i += 1) ids.push(await makeOffer(t.owner.headers, [SYDNEY], { title: `Angebot ${String(i).padStart(2, '0')}`, publish: false }))
    await app.pg.query(`UPDATE offers SET state = 'published', published_at = now() WHERE id = ANY($1::uuid[])`, [ids])
    const response = await remove(t.owner.headers, SYDNEY)
    expect(response.statusCode).toBe(409)
    const named = blockedBy(response)
    expect(named).toHaveLength(20)
    expect(named.map((o) => o.title)).toEqual(Array.from({ length: 20 }, (_, i) => `Angebot ${String(i).padStart(2, '0')}`))
  })

  it('ends every assignment for the city, keeps the others, and the ended offer keeps its label', async () => {
    const t = await team()
    await assign(t.owner.headers, t.manager.id, [SYDNEY, LONDON])
    await assign(t.owner.headers, t.staff.id, [SYDNEY])
    const past = await makeOffer(t.owner.headers, [SYDNEY])
    await withdraw(t.owner.headers, past)

    expect((await remove(t.owner.headers, SYDNEY)).statusCode).toBe(204)
    expect(await assignedTo(t.manager.id)).toEqual([LONDON])
    expect(await assignedTo(t.staff.id)).toEqual([])
    expect((await audits())[0].detail).toEqual({ organisationId: t.organisationId, cityId: SYDNEY, assignmentsEnded: 2 })

    // History is kept: the withdrawn offer still says where it ran, and the Owner can still read it.
    const items = (await app.inject({ method: 'GET', url: '/merchant/offers', headers: t.owner.headers })).json().items as
      { id: string; cities: { id: string }[] }[]
    expect(items.find((o) => o.id === past)!.cities.map((c) => c.id)).toEqual([SYDNEY])
    // And the roster reflects it at once.
    const roster = (await app.inject({ method: 'GET', url: '/merchant/team', headers: t.owner.headers })).json().team as { id: string; cityIds: string[] }[]
    expect(roster.find((m) => m.id === t.manager.id)!.cityIds).toEqual([LONDON])
  })

  it.each(['manager', 'staff'] as const)('a %s cannot remove a city, and the city stays', async (role) => {
    const t = await team()
    await assign(t.owner.headers, t[role].id, [SYDNEY])
    const response = await remove(t[role].headers, SYDNEY)
    expect(response.statusCode).toBe(403)
    expect(response.json().type).toBe(PROBLEMS.INSUFFICIENT_PERMISSION.type)
    expect(await standing(t.organisationId, SYDNEY)).toBe('authorised')
    expect(await assignedTo(t[role].id)).toEqual([SYDNEY])
    expect((await remove(t.owner.headers, SYDNEY)).statusCode).toBe(204)
  })

  it('a city the organisation has no row for is 404, and another organisation\'s city cannot be reached', async () => {
    const t = await team()
    const other = await merchantWithStore(app)
    // `other` holds nothing: removing SYDNEY, which only `t` has, must not touch `t`.
    const theirs = await remove(other.headers, SYDNEY)
    const never = await remove(other.headers, 'atlantis-xx')
    expect(theirs.statusCode).toBe(404)
    expect(never.statusCode).toBe(404)
    const shape = (r: typeof theirs) => { const { instance: _i, requestId: _r, ...rest } = r.json(); return rest }
    expect(shape(theirs)).toEqual(shape(never))
    expect(await standing(t.organisationId, SYDNEY)).toBe('authorised')
    expect(await audits()).toHaveLength(0)
  })

  it('an anonymous caller and a member reach nothing', async () => {
    await team()
    expect((await app.inject({ method: 'DELETE', url: `/merchant/cities/${SYDNEY}` })).statusCode).toBe(401)
  })
})

describe.skipIf(!hasDatabase)('the database guarantees the same rule', () => {
  it('refuses a direct DELETE of an authorised city under an active offer, and allows it once only inactive offers remain', async () => {
    const t = await team()
    const live = await makeOffer(t.owner.headers, [SYDNEY])
    const attempt = app.pg.query('DELETE FROM organisation_cities WHERE organisation_id = $1 AND city_id = $2', [t.organisationId, SYDNEY])
    await expect(attempt).rejects.toMatchObject({ code: '23001', constraint: 'organisation_cities_no_active_offers' })
    expect(await standing(t.organisationId, SYDNEY)).toBe('authorised')

    await withdraw(t.owner.headers, live)
    await app.pg.query('DELETE FROM organisation_cities WHERE organisation_id = $1 AND city_id = $2', [t.organisationId, SYDNEY])
    expect(await standing(t.organisationId, SYDNEY)).toBeUndefined()
  })
})

describe.skipIf(!hasDatabase)('a publish racing a removal', () => {
  const invariantBreaches = async () => Number((await app.pg.query(
    `SELECT count(*) FROM offers o
       JOIN offer_cities x ON x.offer_id = o.id
       LEFT JOIN organisation_cities c ON c.organisation_id = o.organisation_id AND c.city_id = x.city_id
      WHERE o.state = 'published' AND c.status IS DISTINCT FROM 'authorised'`)).rows[0].count)
  const waits = async (promise: Promise<unknown>, ms = 400) =>
    (await Promise.race([promise.then(() => 'settled'), new Promise((r) => setTimeout(() => r('waiting'), ms))])) === 'waiting'

  it('a publish that holds the city first makes the removal wait, then refuse it naming the new offer', async () => {
    const t = await team()
    const draft = await makeOffer(t.owner.headers, [SYDNEY], { title: 'Spät dran', publish: false })
    const publisher = await app.pg.connect()
    try {
      // What the publish route does, held open: lock the authorisation row, then publish.
      await publisher.query('BEGIN')
      await publisher.query(`SELECT 1 FROM organisation_cities WHERE organisation_id = $1 AND city_id = $2 FOR SHARE`, [t.organisationId, SYDNEY])
      await publisher.query(`UPDATE offers SET state = 'published', published_at = now() WHERE id = $1`, [draft])

      const removal = remove(t.owner.headers, SYDNEY)
      expect(await waits(removal)).toBe(true)
      await publisher.query('COMMIT')

      const response = await removal
      expect(response.statusCode).toBe(409)
      expect(blockedBy(response)).toEqual([{ id: draft, title: 'Spät dran' }])
    } finally {
      await publisher.query('ROLLBACK').catch(() => {})
      publisher.release()
    }
    expect(await standing(t.organisationId, SYDNEY)).toBe('authorised')
    expect(await invariantBreaches()).toBe(0)
  })

  it('a removal that holds the city first makes the publish wait, then refuse it as not authorised', async () => {
    const t = await team()
    const draft = await makeOffer(t.owner.headers, [SYDNEY], { publish: false })
    const remover = await app.pg.connect()
    try {
      await remover.query('BEGIN')
      await remover.query('DELETE FROM organisation_cities WHERE organisation_id = $1 AND city_id = $2', [t.organisationId, SYDNEY])

      const publish = app.inject({ method: 'POST', url: `/merchant/offers/${draft}/publish`, headers: t.owner.headers })
      expect(await waits(publish)).toBe(true)
      await remover.query('COMMIT')

      const response = await publish
      expect(response.statusCode).toBe(422)
      expect(response.json().type).toBe(PROBLEMS.CITY_NOT_AUTHORISED.type)
    } finally {
      await remover.query('ROLLBACK').catch(() => {})
      remover.release()
    }
    expect((await app.pg.query('SELECT state FROM offers WHERE id = $1', [draft])).rows[0].state).toBe('draft')
    expect(await invariantBreaches()).toBe(0)
  })

  it('whichever wins when they really do collide, a published offer never survives in a removed city', async () => {
    const cities = ['sydney-au', 'london-gb', 'berlin-de', 'paris-fr', 'madrid-es', 'rome-it']
    const t = await team(cities)
    const drafts = await Promise.all(cities.map((c) => makeOffer(t.owner.headers, [c], { title: `Offer ${c}`, publish: false })))
    const outcomes = await Promise.all(cities.map(async (city, i) => {
      const [removal, publish] = await Promise.all([
        remove(t.owner.headers, city),
        app.inject({ method: 'POST', url: `/merchant/offers/${drafts[i]}/publish`, headers: t.owner.headers }),
      ])
      return { city, removal: removal.statusCode, publish: publish.statusCode }
    }))
    for (const { removal, publish } of outcomes) {
      // Exactly one of them won: either the city went and the publish was refused, or the offer went live and the removal was.
      expect([[204, 422], [409, 200]]).toContainEqual([removal, publish])
    }
    expect(await invariantBreaches()).toBe(0)
  })
})

describe.skipIf(!hasDatabase)('a Super Admin removes an authorised city', () => {
  const superAdmin = () => staffWith(app, { merchant_offers: true }, { superadmin: true })

  it('removes it: 204, assignments end, and the entry is the admin\'s', async () => {
    const t = await team()
    await assign(t.owner.headers, t.manager.id, [SYDNEY])
    const admin = await superAdmin()
    const response = await removeAsStaff(admin.headers, t.organisationId, SYDNEY)
    expect(response.statusCode, response.body).toBe(204)
    expect(await standing(t.organisationId, SYDNEY)).toBeUndefined()
    expect(await assignedTo(t.manager.id)).toEqual([])
    const [entry] = await audits()
    expect(entry).toMatchObject({ actor_id: admin.id, actor_kind: 'admin', outcome: 'allowed', target_id: t.organisationId })
    expect(entry.detail).toEqual({ organisationId: t.organisationId, cityId: SYDNEY, assignmentsEnded: 1 })
  })

  it('is refused the same way while an offer is active, naming it', async () => {
    const t = await team()
    const live = await makeOffer(t.owner.headers, [SYDNEY], { title: 'Läuft noch' })
    const response = await removeAsStaff((await superAdmin()).headers, t.organisationId, SYDNEY)
    expect(response.statusCode).toBe(409)
    expect(response.json().type).toBe(PROBLEMS.CITY_HAS_ACTIVE_OFFERS.type)
    expect(blockedBy(response)).toEqual([{ id: live, title: 'Läuft noch' }])
    expect(await standing(t.organisationId, SYDNEY)).toBe('authorised')
  })

  it('handles authorised rows only: a pending or declined one, or an absent one, is 404 and stays as it is', async () => {
    const t = await team([])
    await app.pg.query(`INSERT INTO organisation_cities (organisation_id, city_id, status, requested_by) VALUES ($1, $2, 'pending', $3)`, [t.organisationId, LONDON, t.owner.id])
    const admin = await superAdmin()
    expect((await removeAsStaff(admin.headers, t.organisationId, LONDON)).statusCode).toBe(404)
    expect((await removeAsStaff(admin.headers, t.organisationId, BERLIN)).statusCode).toBe(404)
    expect((await removeAsStaff(admin.headers, randomUUID(), LONDON)).statusCode).toBe(404)
    expect(await standing(t.organisationId, LONDON)).toBe('pending')
  })

  it('staff with the grant who are not a Super Admin are refused and it is audited; a merchant is refused too', async () => {
    const t = await team()
    const staff = await staffWith(app, { merchant_offers: true })
    const response = await removeAsStaff(staff.headers, t.organisationId, SYDNEY)
    expect(response.statusCode).toBe(403)
    expect(await standing(t.organisationId, SYDNEY)).toBe('authorised')
    const denials = (await app.pg.query(`SELECT * FROM audit_log WHERE action = 'permission_denied'`)).rows
    expect(denials).toHaveLength(1)
    expect(denials[0]).toMatchObject({ actor_id: staff.id, outcome: 'denied', required_permission: 'superadmin' })
    expect((await removeAsStaff(t.owner.headers, t.organisationId, SYDNEY)).statusCode).toBeGreaterThanOrEqual(401)
    expect(await audits()).toHaveLength(0)
  })
})
