import { randomUUID } from 'node:crypto'
import type { Pool } from 'pg'
import { DEFAULT_TEST_CITY } from './auth.ts'

/**
 * Fixtures for the city rules (feature 050). The rules themselves are database
 * triggers, so a test that inserts a post, a live listing or a published offer
 * straight into a table has to satisfy them the way the product does: a post and
 * a live listing carry their owner's city, and a published offer carries cities
 * its organisation is authorised for, inserted in the same transaction.
 *
 * Nothing here weakens a rule to make a fixture pass. A test that wants the
 * refusal inserts the bad row itself and asserts the error.
 */

export { DEFAULT_TEST_CITY }

/** Anything with a `query`, so a test's open transaction client works too. */
type Queryable = Pick<Pool, 'query'>

/**
 * Make `cityId` authorised for a merchant organisation, whatever state it was in.
 * `requested_by` must be a user of the organisation, so an organisation that has
 * none (the push suite makes them bare) gets an owner first.
 */
export async function authoriseCity(db: Queryable, organisationId: string, cityId: string = DEFAULT_TEST_CITY) {
  let { rows: [user] } = await db.query(
    `SELECT id FROM organisation_users WHERE organisation_id = $1
      ORDER BY (role = 'owner') DESC, created_at LIMIT 1`,
    [organisationId],
  )
  if (!user) {
    ;({ rows: [user] } = await db.query(
      `INSERT INTO organisation_users (organisation_id, email, role, status, display_name)
       VALUES ($1, $2, 'owner', 'active', 'City fixture owner') RETURNING id`,
      [organisationId, `city-owner-${randomUUID().slice(0, 8)}@test.invalid`],
    ))
  }
  await db.query(
    `INSERT INTO organisation_cities (organisation_id, city_id, status, requested_by, decided_at)
     VALUES ($1, $2, 'authorised', $3, now())
     ON CONFLICT (organisation_id, city_id) DO NOTHING`,
    [organisationId, cityId, user.id],
  )
  // A row that already exists as pending moves forward; a declined one is left
  // for the test that put it there to decide about.
  await db.query(
    `UPDATE organisation_cities SET status = 'authorised', decided_at = now()
      WHERE organisation_id = $1 AND city_id = $2 AND status = 'pending'`,
    [organisationId, cityId],
  )
}

/** The cities an offer fixture carries unless it says otherwise. */
export const DEFAULT_OFFER_CITIES = [DEFAULT_TEST_CITY]

/** Put an existing offer in cities, authorising each for its organisation first. */
export async function placeOffer(db: Queryable, offerId: string, cities: string[] = DEFAULT_OFFER_CITIES) {
  const { rows: [offer] } = await db.query('SELECT organisation_id FROM offers WHERE id = $1', [offerId])
  for (const cityId of cities) {
    await authoriseCity(db, String(offer.organisation_id), cityId)
    await db.query(
      `INSERT INTO offer_cities (offer_id, city_id, organisation_id) VALUES ($1, $2, $3)
       ON CONFLICT DO NOTHING`,
      [offerId, cityId, offer.organisation_id],
    )
  }
}
