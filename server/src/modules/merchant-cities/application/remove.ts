import { PROBLEMS } from '@gwc/contracts/errors'
import type { BlockingOffer } from '@gwc/contracts/cities'
import { withTransaction } from '../../../db/query.ts'
import { auditInTransaction } from '../../../ops/audit.ts'
import { forbidden } from '../../../authz/require-permission.ts'
import { cityProblem } from '../../cities/problems.ts'
import { ACTIVE_OFFER } from './request.ts'
import type { PoolClient } from 'pg'
import type { GwcApp } from '../../../app.ts'

/** The most offers a refusal names (contracts/merchant-cities-api.md); the rest are counted by being there. */
const MAX_NAMED = 20

type Db = { query: (text: string, values?: unknown[]) => Promise<{ rows: any[] }> }

/**
 * Who is removing. The Owner acts on their own organisation (read from the principal, never the request);
 * a Super Admin names the organisation in the path. Both land in the same function so the rule is one.
 */
export type RemovalActor =
  | { kind: 'merchant'; userId: string; role: string; requestId?: string }
  | { kind: 'admin'; adminId: string; requestId?: string }

/** The offers that hold a city now: published and not yet ended, a scheduled one included (research R16). */
async function activeOffers(db: Db, organisationId: string, cityId: string): Promise<BlockingOffer[]> {
  const { rows } = await db.query(
    `SELECT o.id, o.title
       FROM offers o JOIN offer_cities x ON x.offer_id = o.id
      WHERE x.organisation_id = $1 AND x.city_id = $2 AND ${ACTIVE_OFFER}
      ORDER BY o.title, o.id
      LIMIT ${MAX_NAMED}`,
    [organisationId, cityId],
  )
  return rows.map((r) => ({ id: String(r.id), title: String(r.title) }))
}

const blocked = (offers: BlockingOffer[]) =>
  cityProblem(PROBLEMS.CITY_HAS_ACTIVE_OFFERS, 'Active offers still run in this city.', { offers })

/**
 * Take a city away from an organisation (feature 050, US7, FR-033 and FR-034).
 *
 * An Owner may cancel a pending request, clear a declined one, or remove an authorised city. A Super Admin
 * removes an authorised city only: a pending request is theirs to decline, so for them any other row is as
 * absent as an unknown one. Removing an authorised city is refused while an offer that is active still runs
 * there, and the refusal names those offers so the Owner knows what to withdraw.
 *
 * The ordering is what keeps a publish and a removal from both winning. The row is locked FOR UPDATE first;
 * a publish reads the organisation's cities FOR SHARE before it writes, so whichever holds the row first
 * makes the other wait and then see its result: a removal that waits meets the new published offer and
 * refuses, a publish that waits finds the city gone and is refused as not authorised. The BEFORE DELETE
 * guard on the table is the guarantee behind this precise answer: if it ever fires the same refusal is built
 * from a fresh read, so a bypassed lock or an ad-hoc DELETE still cannot leave a published offer in a city
 * its organisation no longer holds.
 *
 * Assignments for the city end by the table's `ON DELETE CASCADE`, and the number is counted first for the
 * audit entry. Inactive offers keep their `offer_cities` rows: the label says where they ran.
 */
export async function removeCity(
  app: GwcApp,
  { organisationId, cityId, actor }: { organisationId: string; cityId: string; actor: RemovalActor },
): Promise<void> {
  if (actor.kind === 'merchant' && actor.role !== 'owner') {
    throw forbidden(PROBLEMS.INSUFFICIENT_PERMISSION, 'Only the owner of the organisation can remove a city.')
  }
  try {
    await withTransaction(app.pg, async (client: PoolClient) => {
      const { rows: [row] } = await client.query(
        'SELECT status FROM organisation_cities WHERE organisation_id = $1 AND city_id = $2 FOR UPDATE',
        [organisationId, cityId],
      )
      if (!row || (actor.kind === 'admin' && row.status !== 'authorised')) {
        throw cityProblem(PROBLEMS.NOT_FOUND, 'No such city.')
      }
      if (row.status === 'authorised') {
        const offers = await activeOffers(client, organisationId, cityId)
        if (offers.length > 0) throw blocked(offers)
      }
      const { rows: [ended] } = await client.query(
        'SELECT count(*)::int AS n FROM organisation_user_cities WHERE organisation_id = $1 AND city_id = $2',
        [organisationId, cityId],
      )
      await client.query('DELETE FROM organisation_cities WHERE organisation_id = $1 AND city_id = $2', [organisationId, cityId])
      await auditInTransaction(client, {
        action: 'merchant-city_removed', outcome: 'allowed', requestId: actor.requestId,
        actorId: actor.kind === 'merchant' ? actor.userId : actor.adminId,
        actorKind: actor.kind, targetType: 'organisation', targetId: organisationId,
        detail: { organisationId, cityId, assignmentsEnded: Number(ended.n) },
      })
    })
  } catch (error) {
    // restrict_violation from the table's removal guard: an offer became active between the read and the delete.
    if ((error as { code?: string }).code === '23001'
        && (error as { constraint?: string }).constraint === 'organisation_cities_no_active_offers') {
      throw blocked(await activeOffers(app.pg, organisationId, cityId))
    }
    throw error
  }
}
