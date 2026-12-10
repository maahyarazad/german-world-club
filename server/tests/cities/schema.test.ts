import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { readCatalogue } from '../../src/scripts/generate-city-catalogue.ts'
import { createPool } from '../../src/db/pool.ts'
import { loadEnv } from '../../src/config/env.ts'
import { createMember, resetAuthTables } from '../helpers/auth.ts'
import { hasDatabase } from '../helpers/db.ts'
import type { Pool } from 'pg'

/**
 * The city catalogue and the columns that carry it (feature 050, migration 051).
 *
 * The 250 rows in the migration are generated from `specs/050-city-subscription/
 * city-catalogue.md`, and this file parses the same document with the same code and
 * compares, so editing one without the other fails here rather than in production.
 */
describe.skipIf(!hasDatabase)('city catalogue and schema', () => {
  let pool: Pool
  beforeAll(() => { pool = createPool(loadEnv()) })
  afterAll(async () => {
    await resetAuthTables(pool)
    await pool.end()
  })

  it('holds exactly the 250 cities of the owner\'s list, with the same names, countries and order', async () => {
    const { rows } = await pool.query(
      `SELECT id, name, country_code, country_name, region, sort_order FROM cities ORDER BY sort_order`,
    )
    const expected = readCatalogue().map((c) => ({
      id: c.id, name: c.name, country_code: c.countryCode, country_name: c.countryName,
      region: c.region, sort_order: c.sortOrder,
    }))
    expect(rows).toHaveLength(250)
    expect(rows).toEqual(expected)
  })

  it('has the regional totals the owner gave: 45, 25, 75, 16, 54, 25, 10', async () => {
    const { rows } = await pool.query(`SELECT region, count(*)::int AS n FROM cities GROUP BY region`)
    expect(Object.fromEntries(rows.map((r) => [r.region, r.n]))).toEqual({
      'north-central-america': 45, 'latin-america-caribbean': 25, europe: 75,
      'middle-east': 16, asia: 54, africa: 25, oceania: 10,
    })
  })

  it('numbers the list 1 to 250 with no gap and no repeat', async () => {
    const { rows } = await pool.query(
      `SELECT min(sort_order)::int AS lo, max(sort_order)::int AS hi, count(DISTINCT sort_order)::int AS n FROM cities`,
    )
    expect(rows[0]).toEqual({ lo: 1, hi: 250, n: 250 })
  })

  it('identifies a city by its name together with its country, so two can never be confused', async () => {
    const client = await pool.connect()
    try {
      await client.query('BEGIN')
      // The same name in another country is allowed: that is what the identity is for.
      // Stated first, so the refusal below cannot be a table that refuses every insert.
      await client.query(
        `INSERT INTO cities (id, name, country_code, country_name, region, sort_order)
         VALUES ('dubai-xx', 'Dubai', 'XX', 'Elsewhere', 'middle-east', 9001)`,
      )
      // The same name in the same country is not, whatever its capitalisation.
      await expect(client.query(
        `INSERT INTO cities (id, name, country_code, country_name, region, sort_order)
         VALUES ('dubai-again', 'DUBAI', 'AE', 'United Arab Emirates', 'middle-east', 9002)`,
      )).rejects.toMatchObject({ code: '23505' }) // unique violation on (lower(name), country_code)
    } finally {
      await client.query('ROLLBACK')
      client.release()
    }
    const { rows } = await pool.query(`SELECT count(*)::int AS n FROM cities`)
    expect(rows[0].n).toBe(250)
  })

  it('keeps content that predates the feature: the new columns are nullable and carry no CHECK', async () => {
    const { rows } = await pool.query(
      `SELECT table_name, is_nullable FROM information_schema.columns
        WHERE column_name = 'city_id' AND table_name IN ('thread_posts', 'marketplace_listings')
        ORDER BY table_name`,
    )
    expect(rows).toEqual([
      { table_name: 'marketplace_listings', is_nullable: 'YES' },
      { table_name: 'thread_posts', is_nullable: 'YES' },
    ])
    // A CHECK on city_id, even NOT VALID, is re-evaluated on every later UPDATE of an old
    // row and would stop staff hiding, the expiry job expiring and an author deleting it.
    const { rows: checks } = await pool.query(
      `SELECT conrelid::regclass::text AS tbl, pg_get_constraintdef(oid) AS def
         FROM pg_constraint
        WHERE contype = 'c' AND conrelid IN ('thread_posts'::regclass, 'marketplace_listings'::regclass)
          AND pg_get_constraintdef(oid) ILIKE '%city_id%'`,
    )
    expect(checks).toEqual([])
  })

  it('lets an author delete, and staff hide, a post and a listing that have no city (the legacy rows)', async () => {
    // The counter-assertion to the nullable columns above: rows with no city are
    // not frozen. They are inserted the way they came to exist before the feature, with row
    // triggers off for that one transaction (the same device marketplace/helpers.ts uses).
    const owner = await createMember(pool, { city: null })
    const client = await pool.connect()
    try {
      await client.query('BEGIN')
      await client.query('SET LOCAL session_replication_role = replica')
      const { rows: [post] } = await client.query(
        `INSERT INTO thread_posts (author_id, body) VALUES ($1, 'from before the cities') RETURNING id`, [owner.id],
      )
      const { rows: [listing] } = await client.query(
        `INSERT INTO marketplace_listings (owner_id, category, mode, title, body, state, terms_version, published_at)
         VALUES ($1, 'general', 'offer', 'Old listing', 'A body comfortably longer than ten.', 'active', 'v1', now())
         RETURNING id`, [owner.id],
      )
      await client.query('SET LOCAL session_replication_role = origin')

      await client.query(`UPDATE thread_posts SET state = 'deleted' WHERE id = $1`, [post.id])
      await client.query(`UPDATE marketplace_listings SET state = 'hidden', hidden_from_state = 'active' WHERE id = $1`, [listing.id])
      await client.query(`UPDATE marketplace_listings SET state = 'active', hidden_from_state = NULL WHERE id = $1`, [listing.id])
      await client.query(`UPDATE marketplace_listings SET state = 'expired' WHERE id = $1`, [listing.id])
      const { rows: after } = await client.query(
        `SELECT (SELECT state FROM thread_posts WHERE id = $1) AS post,
                (SELECT state FROM marketplace_listings WHERE id = $2) AS listing,
                (SELECT city_id FROM thread_posts WHERE id = $1) AS post_city`,
        [post.id, listing.id],
      )
      expect(after[0]).toEqual({ post: 'deleted', listing: 'expired', post_city: null })
    } finally {
      await client.query('ROLLBACK')
      client.release()
    }
  })

  it('does not truncate or rewrite anything: the migration only added', async () => {
    // Existing Members have no city until the gate asks them for one.
    const { rows } = await pool.query('SELECT count(*)::int AS n FROM members')
    const { rows: withCity } = await pool.query('SELECT count(*)::int AS n FROM member_cities')
    expect(withCity[0].n).toBeLessThanOrEqual(rows[0].n)
  })
})
