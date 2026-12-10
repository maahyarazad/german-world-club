import { PROBLEMS } from '@gwc/contracts/errors'
import type { TeamMember } from '@gwc/contracts/cities'
import { withTransaction, query } from '../../../db/query.ts'
import { auditInTransaction } from '../../../ops/audit.ts'
import { forbidden } from '../../../authz/require-permission.ts'
import { cityProblem } from '../../cities/problems.ts'
import type { MerchantActor } from './request.ts'
import type { PoolClient } from 'pg'
import type { GwcApp } from '../../../app.ts'

/**
 * Which cities a Manager or a Staff account may author offers in (feature 050, US6, contracts/merchant-cities-api.md).
 *
 * Only the Owner assigns, and only to an account of their own organisation: the organisation comes from the
 * principal, never from the request, and another organisation's account answers the same 404 as an absent id.
 * An account that cannot sign in (locked, inactive, ended) is treated as absent too, so the roster and the
 * assignment agree about who exists. A Staff account has Manager authority (clarification 2026-12-10), so the
 * two roles are assigned identically; an Owner already holds every authorised city and is refused.
 *
 * What an assignment means for authoring is `authoring.ts`. This file only writes the set.
 */
const requireOwner = (actor: MerchantActor) => {
  if (actor.role !== 'owner') throw forbidden(PROBLEMS.INSUFFICIENT_PERMISSION, 'Only the owner of the organisation manages its team.')
}

const ROLE_ORDER = `CASE u.role WHEN 'owner' THEN 0 WHEN 'manager' THEN 1 ELSE 2 END`

/** Named columns only: an account's email, status and credentials never reach this page. */
export async function listTeam(
  app: GwcApp,
  { organisationId, actor, signal }: { organisationId: string; actor: MerchantActor; signal?: AbortSignal },
): Promise<{ team: TeamMember[] }> {
  requireOwner(actor)
  const { rows } = await query(
    app.pg,
    `SELECT u.id, u.display_name, u.role,
            COALESCE(array_agg(a.city_id ORDER BY a.city_id) FILTER (WHERE a.city_id IS NOT NULL), '{}') AS city_ids
       FROM organisation_users u
       LEFT JOIN organisation_user_cities a ON a.organisation_user_id = u.id
      WHERE u.organisation_id = $1 AND u.status = 'active'
      GROUP BY u.id
      ORDER BY ${ROLE_ORDER}, u.display_name NULLS LAST, u.id`,
    [organisationId],
    { signal },
  )
  return {
    team: rows.map((r) => ({ id: String(r.id), displayName: (r.display_name as string | null) ?? null, role: r.role, cityIds: r.city_ids as string[] })),
  }
}

/**
 * Replace one account's assigned cities, in one transaction (FR-030).
 *
 * The account row is locked first, so two replaces for the same account queue instead of interleaving. Every
 * requested city is then checked against the organisation's authorised cities under a share lock, so a removal
 * (US7) cannot take a city away between this check and the insert; the table's own trigger checks again, and is
 * the guarantee if this code is ever bypassed. One city that is not authorised refuses the whole list, and the
 * previous set stays exactly as it was.
 *
 * The write is a difference, not delete-and-reinsert: a city kept keeps who assigned it and when, and a list
 * identical to the stored one writes nothing and leaves no audit entry, which is what makes it idempotent.
 * Offers the account already made keep their city labels; they simply stop being editable by it unless it still
 * holds every city on them (that is `authoring.ts`, read on the next request, so it takes effect at once).
 */
export async function assignCities(
  app: GwcApp,
  { organisationId, actor, userId, cityIds }: { organisationId: string; actor: MerchantActor; userId: string; cityIds: string[] },
): Promise<TeamMember> {
  requireOwner(actor)
  return withTransaction(app.pg, async (client: PoolClient) => {
    const { rows: [user] } = await client.query(
      `SELECT id, display_name, role FROM organisation_users
        WHERE id = $1 AND organisation_id = $2 AND status = 'active' FOR UPDATE`,
      [userId, organisationId],
    )
    if (!user) throw cityProblem(PROBLEMS.NOT_FOUND, 'No such account.')
    if (user.role === 'owner') {
      throw cityProblem(PROBLEMS.CITY_NOT_ASSIGNABLE, 'An owner already holds every authorised city.', { reason: 'owner' })
    }

    const wanted = [...new Set(cityIds)].sort()
    const { rows: authorised } = await client.query(
      `SELECT city_id FROM organisation_cities
        WHERE organisation_id = $1 AND city_id = ANY($2::text[]) AND status = 'authorised' FOR SHARE`,
      [organisationId, wanted],
    )
    const ok = new Set(authorised.map((r) => String(r.city_id)))
    const refused = wanted.filter((c) => !ok.has(c))
    if (refused.length > 0) {
      throw cityProblem(PROBLEMS.CITY_NOT_ASSIGNABLE, 'Only a city authorised for the organisation can be assigned.', {
        reason: 'not-authorised', cityIds: refused,
      })
    }

    const { rows: current } = await client.query(
      'SELECT city_id FROM organisation_user_cities WHERE organisation_user_id = $1', [userId])
    const have = new Set(current.map((r) => String(r.city_id)))
    const remove = [...have].filter((c) => !wanted.includes(c))
    const add = wanted.filter((c) => !have.has(c))

    if (remove.length > 0) {
      await client.query(
        'DELETE FROM organisation_user_cities WHERE organisation_user_id = $1 AND city_id = ANY($2::text[])', [userId, remove])
    }
    if (add.length > 0) {
      await client.query(
        `INSERT INTO organisation_user_cities (organisation_user_id, organisation_id, city_id, assigned_by)
         SELECT $1, $2, c, $3 FROM unnest($4::text[]) AS c`,
        [userId, organisationId, actor.userId, add],
      )
    }
    if (remove.length > 0 || add.length > 0) {
      await auditInTransaction(client, {
        action: 'merchant-team.cities-changed', outcome: 'allowed', requestId: actor.requestId,
        actorId: actor.userId, actorKind: 'merchant', targetType: 'organisation_user', targetId: userId,
        detail: { organisationId, cityIds: wanted },
      })
    }
    return { id: String(user.id), displayName: (user.display_name as string | null) ?? null, role: user.role, cityIds: wanted }
  })
}
