import { PROBLEMS } from '@gwc/contracts/errors'
import type { CityRequestRow, CityDecision } from '@gwc/contracts/cities'
import { withTransaction, query } from '../../../db/query.ts'
import { auditInTransaction } from '../../../ops/audit.ts'
import { cityRefColumn } from '../../cities/application/scope.ts'
import { cityProblem } from '../../cities/problems.ts'
import type { PoolClient, QueryResultRow } from 'pg'
import type { GwcApp } from '../../../app.ts'

type Status = 'pending' | 'authorised' | 'declined'

/**
 * The organisation as staff see it: the name it shows the public, falling back to its public address,
 * and never `legal_name` (contract data) or anything of its people. A queue row is a decision to make,
 * not a dossier.
 */
const ROW_COLUMNS = `
  oc.organisation_id, COALESCE(op.display_name, o.slug) AS organisation_name,
  oc.status, oc.requested_at, ${cityRefColumn('oc.city_id')}`
const ROW_JOINS = `
  FROM organisation_cities oc
  JOIN organisations o ON o.id = oc.organisation_id
  LEFT JOIN organisation_profiles op ON op.organisation_id = oc.organisation_id`

const toRow = (row: QueryResultRow): CityRequestRow => ({
  organisationId: String(row.organisation_id),
  organisationName: String(row.organisation_name),
  city: row.city,
  status: row.status,
  requestedAt: (row.requested_at as Date).toISOString(),
})

/**
 * A Super Admin decides a request (FR-027). A conditional update, `WHERE status = 'pending'`, so two
 * Super Admins deciding at once produce one decision and one refusal: the second finds no pending row,
 * reads what the first decided, and says so. Who and when are the row's (`decided_by`, `decided_at`);
 * the audit entry is written in the same transaction, so a decision can never exist without its record.
 * A decline carries no reason, because the spec asks for none.
 */
export async function decideCity(
  app: GwcApp,
  { organisationId, cityId, decision, adminId, requestId }:
    { organisationId: string; cityId: string; decision: CityDecision; adminId: string; requestId?: string },
): Promise<CityRequestRow> {
  return withTransaction(app.pg, async (client: PoolClient) => {
    const { rows: changed } = await client.query(
      `UPDATE organisation_cities
          SET status = $3::city_authorisation, decided_by = $4, decided_at = now()
        WHERE organisation_id = $1 AND city_id = $2 AND status = 'pending'
        RETURNING city_id`,
      [organisationId, cityId, decision, adminId],
    )
    if (changed.length === 0) {
      const { rows: [existing] } = await client.query(
        'SELECT status FROM organisation_cities WHERE organisation_id = $1 AND city_id = $2', [organisationId, cityId])
      if (!existing) throw cityProblem(PROBLEMS.NOT_FOUND, 'No such request.')
      throw cityProblem(PROBLEMS.CITY_REQUEST_DECIDED, 'That request has already been decided.', {
        // Not `status`: that is the problem's own HTTP status member, which an extension cannot override.
        currentStatus: String(existing.status),
      })
    }
    await auditInTransaction(client, {
      action: decision === 'authorised' ? 'merchant-city_authorised' : 'merchant-city_declined',
      outcome: 'allowed', requestId, actorId: adminId, actorKind: 'admin',
      targetType: 'organisation', targetId: organisationId, detail: { organisationId, cityId },
    })
    const { rows } = await client.query(
      `SELECT ${ROW_COLUMNS} ${ROW_JOINS} WHERE oc.organisation_id = $1 AND oc.city_id = $2`, [organisationId, cityId])
    return toRow(rows[0])
  })
}

/**
 * An opaque keyset cursor over the queue's order, `(requested_at, organisation_id, city_id)`, with the
 * time at microsecond precision (a JavaScript Date keeps milliseconds, and two requests in one would be
 * skipped or repeated at a page boundary). Unreadable is a 400, never a silent restart at page one.
 */
const CURSOR = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z)\|([0-9a-f-]{36})\|([a-z0-9-]{1,80})$/i

export function decodeQueueCursor(raw: string) {
  const match = CURSOR.exec(Buffer.from(raw, 'base64url').toString('utf8'))
  if (!match) throw cityProblem(PROBLEMS.VALIDATION_FAILED, 'The cursor is not valid.')
  return { requestedAt: match[1]!, organisationId: match[2]!, cityId: match[3]! }
}

/** The staff queue: requests by status, oldest first. `pending` is what needs a decision. */
export async function listQueue(
  app: GwcApp,
  { status, cursor, limit, signal }: { status: Status; cursor?: string; limit: number; signal?: AbortSignal },
): Promise<{ items: CityRequestRow[]; nextCursor: string | null }> {
  const after = cursor ? decodeQueueCursor(cursor) : null
  const params: unknown[] = [status]
  let paging = ''
  if (after) {
    params.push(after.requestedAt, after.organisationId, after.cityId)
    paging = `AND (oc.requested_at, oc.organisation_id, oc.city_id) > ($2::timestamptz, $3::uuid, $4::text)`
  }
  params.push(limit + 1)
  const { rows } = await query(
    app.pg,
    `SELECT ${ROW_COLUMNS}, oc.city_id,
            to_char(oc.requested_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS cursor_at
       ${ROW_JOINS}
      WHERE oc.status = $1::city_authorisation ${paging}
      ORDER BY oc.requested_at, oc.organisation_id, oc.city_id
      LIMIT $${params.length}`,
    params,
    { signal },
  )
  const page = rows.length > limit ? rows.slice(0, limit) : rows
  const last = page[page.length - 1]
  return {
    items: page.map(toRow),
    nextCursor: rows.length > limit && last
      ? Buffer.from(`${String(last.cursor_at)}|${String(last.organisation_id)}|${String(last.city_id)}`).toString('base64url')
      : null,
  }
}
