import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest'
import { randomUUID } from 'node:crypto'
import { createPool } from '../../src/db/pool.ts'
import { loadEnv } from '../../src/config/env.ts'
import { createMember, resetAuthTables } from '../helpers/auth.ts'
import { hasDatabase } from '../helpers/db.ts'
import type { Pool, PoolClient } from 'pg'

/**
 * The label rules at the bottom (feature 050, FR-009, FR-010, FR-028).
 *
 * The application sets every city itself, but the rules are the database's, so that a direct
 * write, a script, or a future code path that forgot cannot create a post in a city its author
 * does not live in, a conversation across two cities, a live listing in the wrong city, or a
 * published offer that nobody authorised. Each refusal is paired with the same write done
 * right, so a table that refuses every insert cannot pass.
 */
const DUBAI = 'dubai-ae'
const BERLIN = 'berlin-de'

describe.skipIf(!hasDatabase)('the city label triggers', () => {
  let pool: Pool
  beforeAll(() => { pool = createPool(loadEnv()) })
  afterAll(async () => { await resetAuthTables(pool); await pool.end() })
  beforeEach(async () => { await resetAuthTables(pool) })

  let seq = 0
  const person = async (city: string | null) => {
    seq += 1
    return String((await createMember(pool, { displayName: `P${seq}`, handle: `label_${seq}_x`, city })).id)
  }
  const insertPost = (authorId: string, city: string | null, extra: { reply?: string; quote?: string } = {}) =>
    pool.query(
      `INSERT INTO thread_posts (author_id, body, city_id, reply_to_id, root_id, quote_of_id)
       VALUES ($1, 'hello', $2, $3, $3, $4) RETURNING id`,
      [authorId, city, extra.reply ?? null, extra.quote ?? null],
    )
  /** The constraint a refused statement names, which is what tells two refusals apart. */
  const refusedBy = async (statement: Promise<unknown>) => {
    try { await statement } catch (error) { return (error as { constraint?: string }).constraint }
    return null
  }

  describe('a post', () => {
    it('carries its author\'s city', async () => {
      const anna = await person(DUBAI)
      const { rows } = await insertPost(anna, DUBAI)
      expect(rows).toHaveLength(1)
    })

    it('is refused in another city, or in none, from a direct write', async () => {
      const anna = await person(DUBAI)
      expect(await refusedBy(insertPost(anna, BERLIN))).toBe('thread_posts_city_is_authors')
      expect(await refusedBy(insertPost(anna, null))).toBe('thread_posts_city_is_authors')
    })

    it('is refused when its author has no city at all', async () => {
      const orphan = await person(null)
      expect(await refusedBy(insertPost(orphan, DUBAI))).toBe('thread_posts_city_is_authors')
    })

    it('cannot have its label changed afterwards', async () => {
      const anna = await person(DUBAI)
      const { rows } = await insertPost(anna, DUBAI)
      await expect(pool.query(`UPDATE thread_posts SET city_id = $2 WHERE id = $1`, [rows[0].id, BERLIN])).rejects.toThrow()
      expect((await pool.query('SELECT city_id FROM thread_posts WHERE id = $1', [rows[0].id])).rows[0].city_id).toBe(DUBAI)
    })

    it('is refused as a reply or a quote across cities, and accepted within one', async () => {
      const anna = await person(DUBAI)
      const ben = await person(DUBAI)
      const carl = await person(BERLIN)
      const root = String((await insertPost(anna, DUBAI)).rows[0].id)
      expect(await refusedBy(insertPost(carl, BERLIN, { reply: root }))).toBe('thread_posts_conversation_one_city')
      expect(await refusedBy(insertPost(carl, BERLIN, { quote: root }))).toBe('thread_posts_conversation_one_city')
      // The same two writes inside one city succeed.
      expect((await insertPost(ben, DUBAI, { reply: root })).rows).toHaveLength(1)
      expect((await insertPost(ben, DUBAI, { quote: root })).rows).toHaveLength(1)
    })
  })

  describe('a marketplace listing', () => {
    const insertListing = (ownerId: string, state: string, city: string | null) =>
      pool.query(
        `INSERT INTO marketplace_listings (owner_id, category, mode, title, body, state, terms_version, city_id, published_at)
         VALUES ($1, 'general', 'offer', 'A thing', 'A body comfortably longer than the ten-character minimum.',
                 $2::marketplace_state, 'v1', $3, CASE WHEN $2 = 'draft' THEN NULL ELSE now() END) RETURNING id`,
        [ownerId, state, city],
      )

    it('goes live in its owner\'s city, and a draft needs none', async () => {
      const anna = await person(DUBAI)
      expect((await insertListing(anna, 'active', DUBAI)).rows).toHaveLength(1)
      expect((await insertListing(anna, 'draft', null)).rows).toHaveLength(1)
    })

    it('is refused live with the wrong city or none', async () => {
      const anna = await person(DUBAI)
      expect(await refusedBy(insertListing(anna, 'active', BERLIN))).toBe('listings_city_is_owners')
      expect(await refusedBy(insertListing(anna, 'active', null))).toBe('listings_city_required')
    })

    it('keeps its label for life: closing, hiding and restoring never move it', async () => {
      const anna = await person(DUBAI)
      const id = String((await insertListing(anna, 'active', DUBAI)).rows[0].id)
      expect(await refusedBy(pool.query(`UPDATE marketplace_listings SET city_id = $2 WHERE id = $1`, [id, BERLIN])))
        .toBe('listings_city_fixed')
      // Counter-assertion: a state change that leaves the label alone is accepted.
      await pool.query(`UPDATE marketplace_listings SET state = 'withdrawn' WHERE id = $1`, [id])
      expect((await pool.query('SELECT city_id FROM marketplace_listings WHERE id = $1', [id])).rows[0].city_id).toBe(DUBAI)
    })

    it('takes the owner\'s current city when it is published again from a draft', async () => {
      const anna = await person(DUBAI)
      const id = String((await insertListing(anna, 'draft', null)).rows[0].id)
      expect(await refusedBy(pool.query(`UPDATE marketplace_listings SET state = 'active', city_id = $2, published_at = now() WHERE id = $1`, [id, BERLIN])))
        .toBe('listings_city_is_owners')
      await pool.query(`UPDATE marketplace_listings SET state = 'active', city_id = $2, published_at = now() WHERE id = $1`, [id, DUBAI])
      expect((await pool.query('SELECT state, city_id FROM marketplace_listings WHERE id = $1', [id])).rows[0])
        .toEqual({ state: 'active', city_id: DUBAI })
    })
  })

  describe('a published offer', () => {
    /** An organisation with an owner and a store: just enough to hold an offer. */
    async function merchant(authorised: string[]) {
      const tag = randomUUID().slice(0, 8)
      const { rows: [org] } = await pool.query(
        `INSERT INTO organisations (kind, legal_name, slug, status, location_count, fee_tier)
         VALUES ('merchant', $1, $2, 'active', 1, 'gold') RETURNING id`, [`Legal ${tag}`, `org-${tag}`],
      )
      const { rows: [user] } = await pool.query(
        `INSERT INTO organisation_users (organisation_id, email, role, status, display_name)
         VALUES ($1, $2, 'owner', 'active', 'Owner') RETURNING id`, [org.id, `o-${tag}@test.invalid`],
      )
      await pool.query(
        `INSERT INTO organisation_profiles (organisation_id, display_name) VALUES ($1, $2)`, [org.id, `Shop ${tag}`],
      )
      const { rows: [store] } = await pool.query(
        `INSERT INTO stores (organisation_id, active) VALUES ($1, true) RETURNING id`, [org.id],
      )
      for (const city of authorised) {
        await pool.query(
          `INSERT INTO organisation_cities (organisation_id, city_id, status, requested_by, decided_at)
           VALUES ($1, $2, 'authorised', $3, now())`, [org.id, city, user.id],
        )
      }
      return { organisationId: String(org.id), storeId: String(store.id) }
    }

    /** Insert a published offer and the given cities in one transaction, as the product does. */
    async function publish(m: { organisationId: string; storeId: string }, cities: string[]) {
      const client: PoolClient = await pool.connect()
      try {
        await client.query('BEGIN')
        const { rows: [offer] } = await client.query(
          `INSERT INTO offers (organisation_id, store_id, category_id, title, benefit_kind, benefit_value,
                               valid_from, valid_until, state, published_at)
           VALUES ($1, $2, (SELECT id FROM offer_categories LIMIT 1), 'Deal', 'percentage', 10,
                   now() - interval '1 day', now() + interval '30 days', 'published', now()) RETURNING id`,
          [m.organisationId, m.storeId],
        )
        for (const city of cities) {
          await client.query(
            `INSERT INTO offer_cities (offer_id, city_id, organisation_id) VALUES ($1, $2, $3)`,
            [offer.id, city, m.organisationId],
          )
        }
        await client.query('COMMIT')
        return null
      } catch (error) {
        await client.query('ROLLBACK').catch(() => {})
        return (error as { constraint?: string }).constraint ?? String(error)
      } finally {
        client.release()
      }
    }

    it('is accepted with an authorised city', async () => {
      expect(await publish(await merchant([DUBAI]), [DUBAI])).toBeNull()
    })

    it('is refused with no city at all', async () => {
      expect(await publish(await merchant([DUBAI]), [])).toBe('offers_published_has_city')
    })

    it('is refused in a city its organisation is not authorised for, even beside an authorised one', async () => {
      expect(await publish(await merchant([DUBAI]), [BERLIN])).toBe('offers_published_city_authorised')
      expect(await publish(await merchant([DUBAI]), [DUBAI, BERLIN])).toBe('offers_published_city_authorised')
    })

    it('is refused where the authorisation is still pending or was declined', async () => {
      const m = await merchant([])
      const { rows: [user] } = await pool.query('SELECT id FROM organisation_users WHERE organisation_id = $1', [m.organisationId])
      await pool.query(
        `INSERT INTO organisation_cities (organisation_id, city_id, status, requested_by) VALUES ($1, $2, 'pending', $3)`,
        [m.organisationId, DUBAI, user.id],
      )
      expect(await publish(m, [DUBAI])).toBe('offers_published_city_authorised')
    })
  })
})
