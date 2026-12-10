import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest'
import { PROBLEMS } from '@gwc/contracts/errors'
import { buildAuthApp, resetAuthTables, createMember, bearerFor } from '../helpers/auth.ts'
import { resetMarketplace, seedListing, patchListing, TERMS } from '../marketplace/helpers.ts'
import { hasDatabase } from '../helpers/db.ts'
import type { GwcApp } from '../../src/app.ts'

/**
 * Open Marketplace records block a swap (feature 050, US4): an `active` listing is one, and nothing
 * else is. The Member is shown exactly which, closing them opens the door at once, and a listing
 * going live at the same moment as a swap can never end up labelled with a city its owner has left.
 */
let app: GwcApp
beforeAll(async () => { app = await buildAuthApp() })
afterAll(async () => { await app.close() })
beforeEach(async () => {
  await resetAuthTables(app.pg)
  await resetMarketplace(app.pg)
})

const now = new Date()
const lastMonth = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 15))
const NEXT_WINDOW = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1)).toISOString().slice(0, 10)

/** A Member in Dubai whose change this month is unspent, with the Marketplace terms accepted. */
async function resident() {
  const row = await createMember(app.pg, { city: 'dubai-ae', cityChosenAt: lastMonth })
  await app.pg.query('INSERT INTO marketplace_terms_acceptances (member_id, version) VALUES ($1, $2) ON CONFLICT DO NOTHING', [row.id, TERMS])
  const headers = (await bearerFor(app, { accountId: String(row.id), accountKind: 'member' })) as unknown as Record<string, string>
  return { id: String(row.id), headers }
}
const swapTo = (headers: Record<string, string>, to = 'sydney-au') =>
  app.inject({ method: 'PUT', url: '/member/city', headers, payload: { cityId: to, confirm: { fromCityId: 'dubai-ae', nextWindowOn: NEXT_WINDOW } } })
const mine = async (headers: Record<string, string>) => (await app.inject({ method: 'GET', url: '/member/city', headers })).json()
const close = (headers: Record<string, string>, id: string, state = 'withdrawn') =>
  app.inject({ method: 'POST', url: `/marketplace/listings/${id}/state`, headers, payload: { state } })
const listing = async (id: string) =>
  (await app.pg.query(`SELECT state, city_id FROM marketplace_listings WHERE id = $1`, [id])).rows[0] as { state: string; city_id: string | null }

describe.skipIf(!hasDatabase)('open records and a swap', () => {
  it('two active listings and one draft block a swap, and exactly the two are listed, newest first', async () => {
    const m = await resident()
    const older = await seedListing(app.pg, { ownerId: m.id, title: 'Older sofa' })
    const newer = await seedListing(app.pg, { ownerId: m.id, title: 'Newer table', category: 'general' })
    await seedListing(app.pg, { ownerId: m.id, title: 'Unfinished draft', state: 'draft' })
    await app.pg.query(`UPDATE marketplace_listings SET created_at = now() - interval '1 hour' WHERE id = $1`, [older])

    const facts = await mine(m.headers)
    expect(facts).toMatchObject({ canChange: false, reason: 'open-records' })
    expect(facts.openRecords).toEqual([
      { id: newer, title: 'Newer table', category: 'general' },
      { id: older, title: 'Older sofa', category: 'general' },
    ])

    const refused = await swapTo(m.headers)
    expect(refused.statusCode).toBe(409)
    expect(refused.json().type).toBe(PROBLEMS.CITY_OPEN_RECORDS.type)
    expect(refused.json().openRecords.map((r: { id: string }) => r.id)).toEqual([newer, older])
  })

  it('lists only the Member\'s own listings, and only id, title and category of them', async () => {
    const m = await resident()
    const other = await resident()
    await seedListing(app.pg, { ownerId: other.id, title: 'Somebody else\'s listing' })
    const own = await seedListing(app.pg, { ownerId: m.id, title: 'My own listing' })
    const { openRecords } = await mine(m.headers)
    expect(openRecords).toEqual([{ id: own, title: 'My own listing', category: 'general' }])
    expect(Object.keys(openRecords[0]).sort()).toEqual(['category', 'id', 'title'])
  })

  it('closing them one at a time unblocks at once, with no wait, and the refusal used nothing', async () => {
    const m = await resident()
    const a = await seedListing(app.pg, { ownerId: m.id, title: 'First listing' })
    const b = await seedListing(app.pg, { ownerId: m.id, title: 'Second listing' })
    expect((await swapTo(m.headers)).statusCode).toBe(409)

    expect((await close(m.headers, a, 'sold')).statusCode).toBe(200)
    // One is still open: still blocked, and the list shrank.
    expect(await mine(m.headers)).toMatchObject({ canChange: false, reason: 'open-records', openRecords: [{ id: b }] })
    expect((await swapTo(m.headers)).statusCode).toBe(409)

    expect((await close(m.headers, b, 'withdrawn')).statusCode).toBe(200)
    expect(await mine(m.headers)).toMatchObject({ canChange: true, reason: null, openRecords: [] })
    // Two refusals earlier used nothing: the very next attempt goes through.
    const swapped = await swapTo(m.headers)
    expect(swapped.statusCode, swapped.body).toBe(200)
    expect(swapped.json().city.id).toBe('sydney-au')
  })

  it('un-publishing a listing (back to a draft) unblocks too, and republishing it blocks again', async () => {
    const m = await resident()
    const id = await seedListing(app.pg, { ownerId: m.id })
    expect((await patchListing(app, m.headers, id, { published: false })).statusCode).toBe(200)
    expect(await mine(m.headers)).toMatchObject({ canChange: true, openRecords: [] })
    expect((await patchListing(app, m.headers, id, { published: true })).statusCode).toBe(200)
    expect(await mine(m.headers)).toMatchObject({ canChange: false, reason: 'open-records' })
  })

  it('refuses a swap that slips past the application check, at the database, for every writer', async () => {
    const m = await resident()
    await seedListing(app.pg, { ownerId: m.id })
    try {
      await app.pg.query(`UPDATE member_cities SET city_id = 'sydney-au' WHERE member_id = $1`, [m.id])
      expect.unreachable('the swap should have been refused')
    } catch (error) {
      expect((error as { constraint?: string }).constraint).toBe('member_cities_no_open_records')
    }
    expect((await app.pg.query(`SELECT city_id FROM member_cities WHERE member_id = $1`, [m.id])).rows[0].city_id).toBe('dubai-ae')
  })

  it('an expired listing does not block, and republished after a swap it takes the current city', async () => {
    const m = await resident()
    const id = await seedListing(app.pg, { ownerId: m.id, state: 'expired' })
    expect(await listing(id)).toEqual({ state: 'expired', city_id: 'dubai-ae' })
    expect((await swapTo(m.headers)).statusCode).toBe(200)

    const future = new Date(Date.now() + 14 * 86_400_000).toISOString()
    const republished = await patchListing(app, m.headers, id, { published: true, expiresAt: future })
    expect(republished.statusCode, republished.body).toBe(200)
    expect(await listing(id)).toEqual({ state: 'active', city_id: 'sydney-au' })
  })

  it('a draft published after a swap takes the new city, never the one it was written in', async () => {
    const m = await resident()
    const id = await seedListing(app.pg, { ownerId: m.id, state: 'draft' })
    expect((await listing(id)).city_id).toBeNull()
    expect((await swapTo(m.headers)).statusCode).toBe(200)
    expect((await patchListing(app, m.headers, id, { published: true })).statusCode).toBe(200)
    expect(await listing(id)).toEqual({ state: 'active', city_id: 'sydney-au' })
  })

  it('a publish and a swap at the same moment end in one of the two valid outcomes, never a mislabelled listing', async () => {
    // Either the listing goes live first (so the swap meets an open record and is refused, and the listing is
    // Dubai's) or the swap lands first (so the listing goes live in Sydney). Anything else is a bug: a live
    // listing in a city its owner is not in. The rule is a trigger plus a FOR SHARE lock on the city row,
    // so the two serialise; the loop gives the scheduler several chances to interleave them badly.
    const outcomes = new Set<string>()
    for (let round = 0; round < 12; round += 1) {
      await resetAuthTables(app.pg)
      await resetMarketplace(app.pg)
      const m = await resident()
      const draft = await seedListing(app.pg, { ownerId: m.id, state: 'draft' })

      const [swap, publish] = await Promise.all([
        swapTo(m.headers),
        patchListing(app, m.headers, draft, { published: true }),
      ])
      expect([200, 409], swap.body).toContain(swap.statusCode)
      expect(publish.statusCode, publish.body).toBe(200)

      const row = await listing(draft)
      const owner = String((await app.pg.query(`SELECT city_id FROM member_cities WHERE member_id = $1`, [m.id])).rows[0].city_id)
      expect(row.state).toBe('active')
      expect(row.city_id).toBe(owner)
      if (swap.statusCode === 200) expect(owner).toBe('sydney-au')
      else expect(swap.json().type).toBe(PROBLEMS.CITY_OPEN_RECORDS.type)
      outcomes.add(`${swap.statusCode}:${row.city_id}`)
    }
    // Every observed outcome was a valid one; which ones appear depends on timing and is not asserted.
    for (const outcome of outcomes) expect(['200:sydney-au', '409:dubai-ae']).toContain(outcome)
  })
})
