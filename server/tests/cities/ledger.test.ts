import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest'
import { PROBLEMS } from '@gwc/contracts/errors'
import { buildAuthApp, resetAuthTables, createMember, bearerFor } from '../helpers/auth.ts'
import { staff, ABSENT } from '../threads/social-helpers.ts'
import { hasDatabase } from '../helpers/db.ts'
import type { GwcApp } from '../../src/app.ts'

/**
 * The city history (feature 050, FR-037 and SC-010): every selection and swap is a ledger row that
 * nobody can edit, the monthly limit is a constraint on it, a Member's city can be replaced but never
 * removed, and support can read the history without reading anything else about the Member.
 *
 * Most of this is the database's, so most of it is asserted with raw SQL: an application check can
 * be bypassed by the next writer, and these are the rules that must hold for every writer.
 */
let app: GwcApp
beforeAll(async () => { app = await buildAuthApp() })
afterAll(async () => { await app.close() })
beforeEach(async () => { await resetAuthTables(app.pg) })

/** The constraint name Postgres reports, or the message when it is a trigger that raised. */
async function refusal(sql: string, params: unknown[] = []) {
  try {
    await app.pg.query(sql, params)
  } catch (error) {
    const e = error as { constraint?: string; message: string }
    return e.constraint ?? e.message
  }
  return null
}
const insertChange = (memberId: string, from: string | null, to: string, at: string, extra = '') =>
  app.pg.query(
    `INSERT INTO member_city_changes (member_id, from_city_id, to_city_id, changed_at${extra ? ', change_month' : ''})
     VALUES ($1, $2, $3, $4::timestamptz${extra ? `, ${extra}` : ''})`, [memberId, from, to, at])

describe.skipIf(!hasDatabase)('the city ledger', () => {
  it('cannot be updated or deleted by anyone', async () => {
    const m = await createMember(app.pg, { city: 'dubai-ae' })
    expect(await refusal(`UPDATE member_city_changes SET to_city_id = 'london-gb' WHERE member_id = $1`, [m.id])).toMatch(/append-only/)
    expect(await refusal(`DELETE FROM member_city_changes WHERE member_id = $1`, [m.id])).toMatch(/append-only/)
    // The counter-assertion: the refusal is about the ledger, not about the database being read-only.
    const { rows } = await app.pg.query(`SELECT to_city_id FROM member_city_changes WHERE member_id = $1`, [m.id])
    expect(rows).toEqual([{ to_city_id: 'dubai-ae' }])
  })

  it('refuses a second row in the same UTC month, whatever wrote it', async () => {
    const m = await createMember(app.pg, { city: 'dubai-ae' })           // this month's row
    expect(await refusal(
      `INSERT INTO member_city_changes (member_id, from_city_id, to_city_id, changed_at)
       VALUES ($1, 'dubai-ae', 'london-gb', now())`, [m.id])).toBe('member_city_changes_one_per_month')
  })

  it('allows one row in each different month (the counter-assertion for the limit above)', async () => {
    const m = await createMember(app.pg, { city: 'dubai-ae', cityChosenAt: new Date('2025-01-10T12:00:00Z') })
    await insertChange(String(m.id), 'dubai-ae', 'london-gb', '2025-02-10T12:00:00Z')
    await insertChange(String(m.id), 'london-gb', 'rome-it', '2025-03-10T12:00:00Z')
    const { rows } = await app.pg.query(`SELECT count(*)::int AS n FROM member_city_changes WHERE member_id = $1`, [m.id])
    expect(rows[0].n).toBe(3)
  })

  it('files a row under the UTC month of its own timestamp, never a month the writer names', async () => {
    const m = await createMember(app.pg, { city: null })
    // 23:30 on 31 January in New York is already February in UTC.
    await insertChange(String(m.id), null, 'dubai-ae', '2025-01-31T23:30:00-05:00', `'1999-01-01'::date`)
    const { rows } = await app.pg.query(`SELECT to_char(change_month, 'YYYY-MM-DD') AS month FROM member_city_changes WHERE member_id = $1`, [m.id])
    expect(rows).toEqual([{ month: '2025-02-01' }])
  })

  it('refuses a row that does not move anyone', async () => {
    const m = await createMember(app.pg, { city: null })
    expect(await refusal(
      `INSERT INTO member_city_changes (member_id, from_city_id, to_city_id, changed_at)
       VALUES ($1, 'dubai-ae', 'dubai-ae', now())`, [m.id])).toBe('member_city_changes_moved')
  })

  it('an ad-hoc UPDATE of the city still leaves a ledger row, and is held to the monthly limit', async () => {
    const m = await createMember(app.pg, { city: 'dubai-ae', cityChosenAt: new Date('2025-01-10T12:00:00Z') })
    await app.pg.query(`UPDATE member_cities SET city_id = 'sydney-au' WHERE member_id = $1`, [m.id])
    const { rows } = await app.pg.query(
      `SELECT from_city_id, to_city_id FROM member_city_changes WHERE member_id = $1 ORDER BY changed_at, id`, [m.id])
    expect(rows).toEqual([
      { from_city_id: null, to_city_id: 'dubai-ae' },
      { from_city_id: 'dubai-ae', to_city_id: 'sydney-au' },
    ])
    expect(await refusal(`UPDATE member_cities SET city_id = 'rome-it' WHERE member_id = $1`, [m.id])).toBe('member_city_changes_one_per_month')
  })

  it('keeps the Member\'s city for good: it can be replaced but not removed, and the row is not handed to another Member', async () => {
    const a = await createMember(app.pg, { city: 'dubai-ae' })
    const b = await createMember(app.pg, { city: null })
    expect(await refusal(`DELETE FROM member_cities WHERE member_id = $1`, [a.id])).toBe('member_cities_no_delete')
    expect(await refusal(`UPDATE member_cities SET member_id = $2 WHERE member_id = $1`, [a.id, b.id])).toBe('member_cities_member_fixed')
    const { rows } = await app.pg.query(`SELECT city_id FROM member_cities WHERE member_id = $1`, [a.id])
    expect(rows).toEqual([{ city_id: 'dubai-ae' }])
  })
})

describe.skipIf(!hasDatabase)('GET /admin/members/:id/city-changes', () => {
  const history = (headers: Record<string, string>, id: string, query = '') =>
    app.inject({ method: 'GET', url: `/admin/members/${id}/city-changes${query}`, headers })

  async function movedMember() {
    const m = await createMember(app.pg, { city: 'dubai-ae', cityChosenAt: new Date('2025-01-10T12:00:00Z'), displayName: 'Private Person' })
    await insertChange(String(m.id), 'dubai-ae', 'london-gb', '2025-02-10T12:00:00Z')
    await insertChange(String(m.id), 'london-gb', 'rome-it', '2025-03-10T12:00:00Z')
    return m
  }

  it('lists where the Member was and when they moved, newest first', async () => {
    const m = await movedMember()
    const reader = await staff(app, { members: { read: true } })
    const response = await history(reader.headers, String(m.id))
    expect(response.statusCode, response.body).toBe(200)
    const { changes, nextCursor } = response.json()
    expect(nextCursor).toBeNull()
    expect(changes.map((c: { from: { id: string } | null; to: { id: string } }) => [c.from?.id ?? null, c.to.id])).toEqual([
      ['london-gb', 'rome-it'],
      ['dubai-ae', 'london-gb'],
      [null, 'dubai-ae'],
    ])
    expect(changes[0]).toMatchObject({ to: { id: 'rome-it', name: 'Rome', countryName: 'Italy' }, changedAt: '2025-03-10T12:00:00.000Z' })
    expect(changes[2].from).toBeNull()
  })

  it('returns nothing else of the Member: no name, contact detail or id beyond the ledger row', async () => {
    const m = await movedMember()
    const reader = await staff(app, { members: { read: true } })
    const response = await history(reader.headers, String(m.id))
    const body = response.body
    expect(body).not.toContain('Private Person')
    expect(body).not.toContain(String(m.email))
    expect(body).not.toContain(String(m.id))
    const { changes } = response.json()
    for (const change of changes) {
      expect(Object.keys(change).sort()).toEqual(['changedAt', 'from', 'id', 'to'])
      if (change.from) expect(Object.keys(change.from).sort()).toEqual(['countryName', 'id', 'name'])
    }
  })

  it('pages with a cursor, with no row skipped or repeated', async () => {
    const m = await movedMember()
    const reader = await staff(app, { members: { read: true } })
    const one = (await history(reader.headers, String(m.id), '?limit=2')).json()
    expect(one.changes).toHaveLength(2)
    expect(one.nextCursor).toEqual(expect.any(String))
    const two = (await history(reader.headers, String(m.id), `?limit=2&cursor=${one.nextCursor}`)).json()
    expect(two.changes).toHaveLength(1)
    expect(two.nextCursor).toBeNull()
    const ids = [...one.changes, ...two.changes].map((c: { id: string }) => c.id)
    expect(new Set(ids).size).toBe(3)
  })

  it('refuses a cursor it cannot read, rather than starting again at page one', async () => {
    const m = await movedMember()
    const reader = await staff(app, { members: { read: true } })
    const response = await history(reader.headers, String(m.id), '?cursor=not-a-cursor')
    expect(response.statusCode).toBe(400)
  })

  it('answers the standard 404 for a Member that does not exist', async () => {
    const reader = await staff(app, { members: { read: true } })
    const response = await history(reader.headers, ABSENT)
    expect(response.statusCode).toBe(404)
    expect(response.json().type).toBe(PROBLEMS.NOT_FOUND.type)
  })

  it('needs the members module\'s read flag: staff without it, and a Member, are refused', async () => {
    const m = await movedMember()
    const noGrant = await staff(app, {})
    expect((await history(noGrant.headers, String(m.id))).statusCode).toBe(403)
    const wrongFlag = await staff(app, { members: { read: false, write: true } })
    expect((await history(wrongFlag.headers, String(m.id))).statusCode).toBe(403)
    const memberHeaders = (await bearerFor(app, { accountId: String(m.id), accountKind: 'member' })) as unknown as Record<string, string>
    expect([401, 403]).toContain((await history(memberHeaders, String(m.id))).statusCode)
    expect((await app.inject({ method: 'GET', url: `/admin/members/${m.id}/city-changes` })).statusCode).toBe(401)
  })
})
