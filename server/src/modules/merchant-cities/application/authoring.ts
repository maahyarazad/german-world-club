import { PROBLEMS } from '@gwc/contracts/errors'
import { cityProblem } from '../../cities/problems.ts'

type Queryable = { query: (text: string, values?: unknown[]) => Promise<{ rows: any[] }> }

/**
 * Who is authoring. `role` is the one the database has for this account on this request, never the
 * token's. Only `owner` is unrestricted: anything else, including a value this code does not know,
 * is held to the cities assigned to the account, and an account with none assigned may place nothing
 * (fail closed).
 */
export type AuthoringActor = { id: string; role: string }

/**
 * Which cities an offer may be in, decided once (feature 050, research R15). Create, update and
 * publish all call `checkOfferCities`, so the three cannot drift apart, and the refusals come in
 * the contract's order (`contracts/merchant-cities-api.md`):
 *
 *   1. a city that is not in the catalogue          422 city-unknown
 *   2. a city the organisation is not authorised for 422 city-not-authorised
 *      (pending, declined and never requested are the same answer)
 *   3. a city outside a Manager or Staff account's assigned set (an unassigned account has an empty
 *      set)                                                       403 city-not-assigned
 *   4. changing an existing offer whose CURRENT cities are not all in that set: `assertMayChange`,
 *      called by update, publish, withdraw and the media routes     403 city-not-assigned
 *   5. no city at all                               422 offer-city-required
 *
 * The application's checks give a precise answer before commit. The guarantee is the database's:
 * the deferred `offer_city_rules_check` trigger refuses a published offer in an unauthorised city at
 * COMMIT, so a bypassed route, an ad-hoc UPDATE or a race with a removal cannot leave one behind.
 *
 * The organisation's authorisation rows are read FOR SHARE, so a removal (which needs the row
 * exclusively) cannot slip between this check and the write that depends on it.
 */
export async function checkOfferCities(
  db: Queryable, organisationId: string, cityIds: readonly string[], actor: AuthoringActor,
): Promise<void> {
  if (cityIds.length === 0) {
    throw cityProblem(PROBLEMS.OFFER_CITY_REQUIRED, 'Choose at least one city for the offer.')
  }

  const { rows: known } = await db.query('SELECT id FROM cities WHERE id = ANY($1::text[])', [cityIds])
  const inCatalogue = new Set(known.map((r) => String(r.id)))
  const unknown = cityIds.filter((id) => !inCatalogue.has(id))
  if (unknown.length > 0) {
    throw cityProblem(PROBLEMS.CITY_UNKNOWN, 'Some of those cities are not in the catalogue.', { cityIds: unknown })
  }

  const { rows: held } = await db.query(
    `SELECT city_id FROM organisation_cities
      WHERE organisation_id = $1::uuid AND city_id = ANY($2::text[]) AND status = 'authorised'
      FOR SHARE`,
    [organisationId, cityIds],
  )
  const authorised = new Set(held.map((r) => String(r.city_id)))
  const notAuthorised = cityIds.filter((id) => !authorised.has(id))
  if (notAuthorised.length > 0) {
    throw cityProblem(PROBLEMS.CITY_NOT_AUTHORISED, 'The organisation is not authorised for some of those cities.', {
      cityIds: notAuthorised,
    })
  }

  const outside = await outsideAssignment(db, organisationId, actor, cityIds)
  if (outside.length > 0) {
    throw cityProblem(PROBLEMS.CITY_NOT_ASSIGNED, 'Some of those cities are not assigned to you.', { cityIds: outside })
  }
}

/**
 * The cities in `cityIds` that `actor` may NOT place an offer in because they are not assigned to them.
 * An Owner has no such restriction. The assignment is read in the same transaction as the write that
 * depends on it, so one removed a moment ago is not honoured.
 */
async function outsideAssignment(
  db: Queryable, organisationId: string, actor: AuthoringActor, cityIds: readonly string[],
): Promise<string[]> {
  if (actor.role === 'owner' || cityIds.length === 0) return []
  const { rows } = await db.query(
    `SELECT city_id FROM organisation_user_cities
      WHERE organisation_user_id = $1::uuid AND organisation_id = $2::uuid AND city_id = ANY($3::text[])`,
    [actor.id, organisationId, cityIds],
  )
  const assigned = new Set(rows.map((r) => String(r.city_id)))
  return cityIds.filter((id) => !assigned.has(id))
}

/**
 * The rule that an existing offer may only be changed by someone allowed to place it where it already is
 * (FR-035, check 4). An offer with no city yet is open to anyone, since there is nothing to be outside of.
 * Viewing is never limited this way; `canEdit` on the read says the same thing in advance.
 */
export async function assertMayChange(
  db: Queryable, organisationId: string, offerId: string, actor: AuthoringActor,
): Promise<void> {
  if (actor.role === 'owner') return
  const blocking = await outsideAssignment(db, organisationId, actor, await offerCityIds(db, offerId))
  if (blocking.length > 0) {
    throw cityProblem(PROBLEMS.CITY_NOT_ASSIGNED, 'This offer is in cities that are not assigned to you.', { cityIds: blocking })
  }
}

/**
 * `canEdit` for a list of offers, in one query: true when the actor is an Owner, or when none of the
 * offer's cities lies outside their assigned set. The same predicate as `assertMayChange`, so the screen's
 * disabled editor and the server's refusal cannot disagree.
 */
export async function editableOffers(
  db: Queryable, organisationId: string, actor: AuthoringActor, offerIds: readonly string[],
): Promise<Set<string>> {
  if (actor.role === 'owner') return new Set(offerIds)
  if (offerIds.length === 0) return new Set()
  const { rows } = await db.query(
    `SELECT DISTINCT oc.offer_id FROM offer_cities oc
      WHERE oc.offer_id = ANY($1::uuid[])
        AND NOT EXISTS (SELECT 1 FROM organisation_user_cities a
                         WHERE a.organisation_user_id = $2::uuid AND a.organisation_id = $3::uuid
                           AND a.city_id = oc.city_id)`,
    [offerIds, actor.id, organisationId],
  )
  const blocked = new Set(rows.map((r) => String(r.offer_id)))
  return new Set(offerIds.filter((id) => !blocked.has(id)))
}

/** The ids of an offer's cities, in catalogue order. */
export async function offerCityIds(db: Queryable, offerId: string): Promise<string[]> {
  const { rows } = await db.query(
    `SELECT oc.city_id FROM offer_cities oc JOIN cities c ON c.id = oc.city_id
      WHERE oc.offer_id = $1::uuid ORDER BY c.sort_order`,
    [offerId],
  )
  return rows.map((r) => String(r.city_id))
}

/**
 * Make `cityIds` the offer's whole set: rows no longer wanted go, new ones come in, the rest are
 * left alone. The caller has already run `checkOfferCities` in the same transaction.
 */
export async function replaceOfferCities(
  db: Queryable, offerId: string, organisationId: string, cityIds: readonly string[],
): Promise<void> {
  await db.query('DELETE FROM offer_cities WHERE offer_id = $1::uuid AND city_id <> ALL($2::text[])', [offerId, cityIds])
  await db.query(
    `INSERT INTO offer_cities (offer_id, city_id, organisation_id)
     SELECT $1::uuid, c, $2::uuid FROM unnest($3::text[]) AS c
     ON CONFLICT (offer_id, city_id) DO NOTHING`,
    [offerId, organisationId, cityIds],
  )
}
