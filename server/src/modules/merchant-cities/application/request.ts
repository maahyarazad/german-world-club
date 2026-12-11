import { PROBLEMS } from '@gwc/contracts/errors'
import type { OrganisationCity } from '@gwc/contracts/cities'
import { withTransaction, query } from '../../../db/query.ts'
import { auditInTransaction } from '../../../ops/audit.ts'
import { forbidden } from '../../../authz/require-permission.ts'
import { cityRefColumn } from '../../cities/application/scope.ts'
import type { Queryable } from '../../cities/application/scope.ts'
import { cityProblem } from '../../cities/problems.ts'
import type { PoolClient, QueryResultRow } from 'pg'
import type { GwcApp } from '../../../app.ts'

/** The organisation roles an account can have, as `organisation_users.role` stores them. */
export type OrganisationRole = 'owner' | 'manager' | 'staff'

export type MerchantActor = { userId: string; role: OrganisationRole; requestId?: string }


/**
 * An organisation's standing with its cities (feature 050, contracts/merchant-cities-api.md).
 *
 * Scope is the principal's organisation, never anything in the request, so another organisation's
 * rows cannot be named. An Owner sees every status and who each city is assigned to; a Manager or
 * a Staff account (both have Manager authority) sees only the authorised cities assigned to them,
 * and never the assignment lists. `decided_by` is not selected at all: who decided is for the audit
 * log, never for the Merchant.
 *
 * An offer is active while it is published and not yet ended, scheduled ones included (research R16):
 * the same predicate the database's removal guard uses, so the count a screen shows and the refusal
 * a removal meets cannot disagree.
 */
export const ACTIVE_OFFER = `o.state = 'published' AND now() < o.valid_until`

const STANDING_COLUMNS = (owner: boolean) => `
  oc.city_id, oc.status, oc.requested_at, oc.decided_at,
  ${cityRefColumn('oc.city_id')},
  CASE WHEN oc.status = 'authorised'
       THEN (SELECT count(DISTINCT x.offer_id)::int
               FROM offer_cities x JOIN offers o ON o.id = x.offer_id
              WHERE x.organisation_id = oc.organisation_id AND x.city_id = oc.city_id AND ${ACTIVE_OFFER})
       ELSE 0 END AS active_offer_count,
  ${owner
    ? `COALESCE((SELECT json_agg(a.organisation_user_id ORDER BY a.organisation_user_id)
                   FROM organisation_user_cities a
                  WHERE a.organisation_id = oc.organisation_id AND a.city_id = oc.city_id), '[]'::json)`
    : `'[]'::json`} AS assigned`

const toStanding = (row: QueryResultRow): OrganisationCity => ({
  city: row.city,
  status: row.status,
  requestedAt: (row.requested_at as Date).toISOString(),
  decidedAt: row.decided_at ? (row.decided_at as Date).toISOString() : null,
  activeOfferCount: Number(row.active_offer_count),
  assignedManagerIds: (row.assigned as string[]).map(String),
})

export async function listStanding(
  app: GwcApp,
  { organisationId, actor, signal }: { organisationId: string; actor: MerchantActor; signal?: AbortSignal },
): Promise<{ cities: OrganisationCity[] }> {
  const owner = actor.role === 'owner'
  const { rows } = await query(
    app.pg,
    `SELECT ${STANDING_COLUMNS(owner)}
       FROM organisation_cities oc JOIN cities c ON c.id = oc.city_id
      WHERE oc.organisation_id = $1
        ${owner ? '' : `AND oc.status = 'authorised'
                        AND EXISTS (SELECT 1 FROM organisation_user_cities a
                                     WHERE a.organisation_user_id = $2 AND a.organisation_id = oc.organisation_id
                                       AND a.city_id = oc.city_id)`}
      ORDER BY CASE oc.status WHEN 'authorised' THEN 0 WHEN 'pending' THEN 1 ELSE 2 END, c.name, c.id`,
    owner ? [organisationId] : [organisationId, actor.userId],
    { signal },
  )
  return { cities: rows.map(toStanding) }
}

/** One city's standing, read inside the transaction that just wrote it. */
async function loadOne(db: Queryable, organisationId: string, cityId: string): Promise<OrganisationCity> {
  const { rows } = await db.query(
    `SELECT ${STANDING_COLUMNS(true)}
       FROM organisation_cities oc JOIN cities c ON c.id = oc.city_id
      WHERE oc.organisation_id = $1 AND oc.city_id = $2`,
    [organisationId, cityId],
  )
  // The row was written a moment ago in this transaction, so it is there.
  return toStanding(rows[0]!)
}

/** Several cities' standings, read inside the transaction that just wrote them, in the order the list shows them. */
async function loadMany(db: Queryable, organisationId: string, cityIds: readonly string[]): Promise<OrganisationCity[]> {
  if (cityIds.length === 0) return []
  const { rows } = await db.query(
    `SELECT ${STANDING_COLUMNS(true)}
       FROM organisation_cities oc JOIN cities c ON c.id = oc.city_id
      WHERE oc.organisation_id = $1 AND oc.city_id = ANY($2::text[])
      ORDER BY CASE oc.status WHEN 'authorised' THEN 0 WHEN 'pending' THEN 1 ELSE 2 END, c.name, c.id`,
    [organisationId, [...cityIds]],
  )
  return rows.map(toStanding)
}

/**
 * The one statement that writes a request, shared by the single and the several-city routes so the two
 * cannot drift: a new `pending` row, or a `declined` one moved back to `pending` (its old decision
 * cleared; a pending row has no decider and no decision time, which the table also enforces).
 *
 * It writes nothing, and returns null, when the row is already `pending` or `authorised`: the
 * conflict's `WHERE` is the whole rule. Two requests racing for one city therefore cannot both
 * succeed: the second waits for the first row, meets the primary key and finds nothing to move.
 */
async function writeRequest(
  client: PoolClient,
  { organisationId, cityId, userId }: { organisationId: string; cityId: string; userId: string },
): Promise<{ inserted: boolean } | null> {
  const { rows } = await client.query(
    `INSERT INTO organisation_cities (organisation_id, city_id, status, requested_by)
     VALUES ($1, $2, 'pending', $3)
     ON CONFLICT (organisation_id, city_id) DO UPDATE
       SET status = 'pending', requested_by = EXCLUDED.requested_by, requested_at = now(),
           decided_by = NULL, decided_at = NULL
       WHERE organisation_cities.status = 'declined'
     RETURNING (xmax = 0) AS inserted`,
    [organisationId, cityId, userId],
  )
  return rows.length === 0 ? null : { inserted: Boolean(rows[0].inserted) }
}

/** One audit entry per city actually requested, in the request's transaction, the same shape on both routes. */
const auditRequested = (client: PoolClient, actor: MerchantActor, organisationId: string, cityId: string) =>
  auditInTransaction(client, {
    action: 'merchant-city_requested', outcome: 'allowed', requestId: actor.requestId,
    actorId: actor.userId, actorKind: 'merchant', targetType: 'organisation', targetId: organisationId,
    detail: { organisationId, cityId },
  })

/**
 * The Owner asks for a city (FR-026): a new `pending` row, or a `declined` one moved back to `pending`.
 *
 * One statement does both, so two requests racing for one city cannot both succeed: the second meets the
 * primary key and, because the row is no longer `declined`, writes nothing and is told the status it is
 * in. Asking again clears the old decision (a pending row has no decider and no decision time, which the
 * table also enforces). `created` is whether a row was inserted, which the route answers as 201 and 200.
 *
 * Only an Owner may ask. The role is the one read from the database on this request, never the token's.
 */
export async function requestCity(
  app: GwcApp,
  { organisationId, actor, cityId }: { organisationId: string; actor: MerchantActor; cityId: string },
): Promise<{ created: boolean; city: OrganisationCity }> {
  if (actor.role !== 'owner') {
    throw forbidden(PROBLEMS.INSUFFICIENT_PERMISSION, 'Only the owner of the organisation can request a city.')
  }
  return withTransaction(app.pg, async (client: PoolClient) => {
    const { rows: known } = await client.query('SELECT 1 FROM cities WHERE id = $1', [cityId])
    if (known.length === 0) throw cityProblem(PROBLEMS.CITY_UNKNOWN, 'That city is not in the catalogue.')

    const written = await writeRequest(client, { organisationId, cityId, userId: actor.userId })
    if (written === null) {
      const { rows: [existing] } = await client.query(
        'SELECT status FROM organisation_cities WHERE organisation_id = $1 AND city_id = $2', [organisationId, cityId])
      throw cityProblem(PROBLEMS.CITY_ALREADY_REQUESTED, 'That city is already requested or authorised.', {
        // Not `status`: that is the problem's own HTTP status member, which an extension cannot override.
        currentStatus: String(existing.status),
      })
    }
    await auditRequested(client, actor, organisationId, cityId)
    return { created: written.inserted, city: await loadOne(client, organisationId, cityId) }
  })
}

/**
 * Where one city of a several-city request ended up: written (created or moved back to `pending`), or left
 * alone because it was already on its way.
 *
 * A skipped city's status is read under `FOR SHARE`, in the same pass, so a Super Admin cannot decline it
 * between our "nothing to write" and our read of it (which would put `declined` into an answer that only
 * has room for `pending` and `authorised`). If the decline did land first the row is ours to move, so we
 * ask again; three tries is far more than a person deciding one row can force.
 */
async function requestOne(
  client: PoolClient,
  args: { organisationId: string; cityId: string; userId: string },
): Promise<{ written: true } | { written: false; currentStatus: 'pending' | 'authorised' }> {
  for (let attempt = 0; attempt < 3; attempt++) {
    if (await writeRequest(client, args)) return { written: true }
    const { rows } = await client.query(
      'SELECT status FROM organisation_cities WHERE organisation_id = $1 AND city_id = $2 FOR SHARE',
      [args.organisationId, args.cityId])
    const status = rows[0] ? String(rows[0].status) : null
    if (status === 'pending' || status === 'authorised') return { written: false, currentStatus: status }
  }
  throw cityProblem(PROBLEMS.CITY_ALREADY_REQUESTED, 'That city changed while the request was being made. Please try again.')
}

/**
 * The Owner asks for several cities at once (FR-026, contracts/merchant-cities-api.md).
 *
 * The request is checked as a whole against the catalogue, because an id that does not exist is a bug in
 * the client and nothing should be written for it. It is NOT checked against the organisation's standing:
 * a city that is already `pending` or `authorised` is reported in `skipped` and the others are still
 * requested, so a double click, a lost response or a second tab changes nothing and fails nothing.
 *
 * Everything runs in one transaction with the rows written in sorted city order, so two overlapping
 * requests (`[A, B, C]` and `[C, B, A]`) take the same row locks in the same order: the second waits for
 * the first and finds every city already requested, instead of the two waiting on each other. One audit
 * entry per city actually requested, none for a skipped one, in the same transaction.
 *
 * Only an Owner may ask; the role is the one read from the database on this request, never the token's.
 */
export async function requestCities(
  app: GwcApp,
  { organisationId, actor, cityIds }: { organisationId: string; actor: MerchantActor; cityIds: readonly string[] },
): Promise<{ requested: OrganisationCity[]; skipped: { cityId: string; currentStatus: 'pending' | 'authorised' }[] }> {
  if (actor.role !== 'owner') {
    throw forbidden(PROBLEMS.INSUFFICIENT_PERMISSION, 'Only the owner of the organisation can request a city.')
  }
  const ordered = [...new Set(cityIds)].sort()
  return withTransaction(app.pg, async (client: PoolClient) => {
    const { rows: known } = await client.query('SELECT id FROM cities WHERE id = ANY($1::text[])', [ordered])
    const inCatalogue = new Set(known.map((r) => String(r.id)))
    const unknown = ordered.filter((id) => !inCatalogue.has(id))
    if (unknown.length > 0) {
      throw cityProblem(PROBLEMS.CITY_UNKNOWN, 'One or more cities are not in the catalogue.', { cityIds: unknown })
    }

    const requested: string[] = []
    const skipped: { cityId: string; currentStatus: 'pending' | 'authorised' }[] = []
    for (const cityId of ordered) {
      const outcome = await requestOne(client, { organisationId, cityId, userId: actor.userId })
      if (outcome.written) {
        requested.push(cityId)
        await auditRequested(client, actor, organisationId, cityId)
      } else {
        skipped.push({ cityId, currentStatus: outcome.currentStatus })
      }
    }
    return { requested: await loadMany(client, organisationId, requested), skipped }
  })
}
