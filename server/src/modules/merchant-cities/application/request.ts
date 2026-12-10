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

    const { rows } = await client.query(
      `INSERT INTO organisation_cities (organisation_id, city_id, status, requested_by)
       VALUES ($1, $2, 'pending', $3)
       ON CONFLICT (organisation_id, city_id) DO UPDATE
         SET status = 'pending', requested_by = EXCLUDED.requested_by, requested_at = now(),
             decided_by = NULL, decided_at = NULL
         WHERE organisation_cities.status = 'declined'
       RETURNING (xmax = 0) AS inserted`,
      [organisationId, cityId, actor.userId],
    )
    if (rows.length === 0) {
      const { rows: [existing] } = await client.query(
        'SELECT status FROM organisation_cities WHERE organisation_id = $1 AND city_id = $2', [organisationId, cityId])
      throw cityProblem(PROBLEMS.CITY_ALREADY_REQUESTED, 'That city is already requested or authorised.', {
        // Not `status`: that is the problem's own HTTP status member, which an extension cannot override.
        currentStatus: String(existing.status),
      })
    }
    await auditInTransaction(client, {
      action: 'merchant-city_requested', outcome: 'allowed', requestId: actor.requestId,
      actorId: actor.userId, actorKind: 'merchant', targetType: 'organisation', targetId: organisationId,
      detail: { organisationId, cityId },
    })
    return { created: Boolean(rows[0].inserted), city: await loadOne(client, organisationId, cityId) }
  })
}
