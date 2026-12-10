import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { withSeededDatabase } from './helpers.ts'
import { hasDatabase } from '../helpers/db.ts'
import type { SeededDatabase } from './helpers.ts'

/**
 * Feature 050's demo data: a city for everybody but one Member, and every city fact implies exactly the history
 * the consistent-history rule allows (CLAUDE.md, "The demo seed has three standing rules").
 *
 * The database already refuses most inconsistencies (a post in another city than its author, a published offer in
 * an unauthorised city), so what this proves is that the SEEDER respects them without switching a trigger off, and
 * that it wrote the history a seeded fact implies and nothing else: one first-selection entry per seeded city, at
 * its own `chosen_at`; one request and one decision entry per standing, by the right kind of account.
 */
describe.skipIf(!hasDatabase)('the demo seed: cities', () => {
  let db: SeededDatabase

  beforeAll(async () => { db = await withSeededDatabase('gwc_seed_cities') }, 300_000)
  afterAll(async () => { await db?.drop() })

  const one = async (sql: string) => (await db.pool.query(sql)).rows[0]
  const all = async (sql: string) => (await db.pool.query(sql)).rows

  it('gives every demo Member a city except exactly one, so the first-choice screen can be seen', async () => {
    const without = await all(`
      SELECT m.email FROM members m
       WHERE m.email LIKE '%@%demo.invalid'
         AND NOT EXISTS (SELECT 1 FROM member_cities c WHERE c.member_id = m.id)`)
    expect(without).toHaveLength(1)
    // Counter-assertion: the others really do have one.
    expect((await one(`SELECT count(*)::int AS n FROM member_cities`)).n).toBeGreaterThan(10)
  })

  it('writes one first-selection ledger entry per seeded city, at its own time, and no swaps', async () => {
    const row = await one(`
      SELECT (SELECT count(*) FROM member_cities)::int AS cities,
             (SELECT count(*) FROM member_city_changes)::int AS entries,
             (SELECT count(*) FROM member_city_changes WHERE from_city_id IS NOT NULL)::int AS swaps,
             (SELECT count(*) FROM member_city_changes l JOIN member_cities c ON c.member_id = l.member_id
               WHERE l.changed_at <> c.chosen_at OR l.to_city_id <> c.city_id)::int AS mismatched`)
    expect(row.entries).toBe(row.cities)
    expect(row.swaps).toBe(0)
    expect(row.mismatched).toBe(0)
  })

  it('puts every post and every live listing in its owner\'s city, and no draft has one', async () => {
    const row = await one(`
      SELECT (SELECT count(*) FROM thread_posts p JOIN member_cities c ON c.member_id = p.author_id
               WHERE p.city_id <> c.city_id)::int AS posts_elsewhere,
             (SELECT count(*) FROM marketplace_listings l JOIN member_cities c ON c.member_id = l.owner_id
               WHERE l.city_id IS NOT NULL AND l.city_id <> c.city_id)::int AS listings_elsewhere,
             (SELECT count(*) FROM marketplace_listings WHERE state = 'draft' AND city_id IS NOT NULL)::int AS drafts_with_city`)
    expect(row).toEqual({ posts_elsewhere: 0, listings_elsewhere: 0, drafts_with_city: 0 })
    expect((await one(`SELECT count(*)::int AS n FROM thread_posts`)).n).toBeGreaterThan(0)
  })

  it('authorises each demo merchant for cities and puts every published offer only in those', async () => {
    const row = await one(`
      SELECT (SELECT count(*) FROM organisation_cities WHERE status = 'authorised')::int AS authorised,
             (SELECT count(*) FROM offers o WHERE o.state = 'published'
                AND NOT EXISTS (SELECT 1 FROM offer_cities x WHERE x.offer_id = o.id))::int AS published_without_city,
             (SELECT count(*) FROM offers o JOIN offer_cities x ON x.offer_id = o.id
               LEFT JOIN organisation_cities c ON c.organisation_id = o.organisation_id AND c.city_id = x.city_id
              WHERE o.state = 'published' AND c.status IS DISTINCT FROM 'authorised')::int AS published_unauthorised`)
    expect(row.authorised).toBeGreaterThan(0)
    expect(row.published_without_city).toBe(0)
    expect(row.published_unauthorised).toBe(0)
  })

  it('shows all three standings, so a demo can use each screen, and none for a suspended organisation', async () => {
    const statuses = (await all(`SELECT DISTINCT status::text FROM organisation_cities ORDER BY 1`)).map((r) => r.status)
    expect(statuses).toEqual(['authorised', 'declined', 'pending'])
    const suspended = await one(`
      SELECT count(*)::int AS n FROM organisation_cities c JOIN organisations o ON o.id = c.organisation_id
       WHERE o.status = 'suspended' AND c.status <> 'authorised'`)
    expect(suspended.n).toBe(0)
  })

  it('writes the request and decision entries a standing implies: by the Owner, then by a staff account, at the row\'s own times', async () => {
    const row = await one(`
      SELECT (SELECT count(*) FROM organisation_cities c
               WHERE NOT EXISTS (SELECT 1 FROM audit_log a WHERE a.action = 'merchant-city_requested'
                                    AND a.target_id = c.organisation_id AND a.detail->>'cityId' = c.city_id
                                    AND a.occurred_at = c.requested_at AND a.actor_kind = 'merchant'))::int AS unrequested,
             (SELECT count(*) FROM organisation_cities c
               WHERE c.status <> 'pending'
                 AND NOT EXISTS (SELECT 1 FROM audit_log a
                                  WHERE a.action = 'merchant-city_' || c.status::text
                                    AND a.target_id = c.organisation_id AND a.detail->>'cityId' = c.city_id
                                    AND a.occurred_at = c.decided_at AND a.actor_kind = 'admin'))::int AS undecided,
             (SELECT count(*) FROM audit_log WHERE action LIKE 'merchant-city\\_%' ESCAPE '\\'
                 AND action NOT IN ('merchant-city_requested', 'merchant-city_authorised', 'merchant-city_declined'))::int AS invented`)
    expect(row).toEqual({ unrequested: 0, undecided: 0, invented: 0 })
  })

  it('assigns a Manager and a Staff account only authorised cities, by their Owner, with the entry that implies', async () => {
    const assigned = await all(`
      SELECT u.role::text AS role, a.city_id,
             (a.assigned_by = (SELECT o.id FROM organisation_users o
                                WHERE o.organisation_id = a.organisation_id AND o.role = 'owner' ORDER BY o.created_at LIMIT 1)) AS by_owner,
             (c.status = 'authorised') AS authorised,
             (a.assigned_at >= c.decided_at) AS after_decision,
             EXISTS (SELECT 1 FROM audit_log l WHERE l.action = 'merchant-team.cities-changed' AND l.target_id = u.id
                        AND l.occurred_at = a.assigned_at AND l.detail->'cityIds' @> to_jsonb(a.city_id)) AS has_entry
        FROM organisation_user_cities a
        JOIN organisation_users u ON u.id = a.organisation_user_id
        JOIN organisation_cities c ON c.organisation_id = a.organisation_id AND c.city_id = a.city_id`)
    expect(assigned.map((r) => r.role).sort()).toEqual(['manager', 'staff'])
    for (const r of assigned) {
      expect(r, `${r.role} in ${r.city_id}`).toMatchObject({ by_owner: true, authorised: true, after_decision: true, has_entry: true })
    }
  })

  it('publishes the demo Staff account\'s credentials, like every other role', async () => {
    expect(db.stdout).toMatch(/demo\.staff\.alpine@merchant\.demo\.invalid/)
  })
})
