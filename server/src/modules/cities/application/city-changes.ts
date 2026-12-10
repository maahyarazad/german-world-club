import { PROBLEMS } from '@gwc/contracts/errors'
import type { CityChangeRow } from '@gwc/contracts/cities'
import { query } from '../../../db/query.ts'
import { cityProblem } from '../problems.ts'
import { cityRefColumn } from './scope.ts'
import type { GwcApp } from '../../../app.ts'

export const DEFAULT_PAGE = 50
export const MAX_PAGE = 100

/**
 * An opaque keyset cursor over `(changed_at, id)`, with the timestamp at microsecond precision.
 *
 * A JavaScript Date keeps milliseconds, so two rows written within one would be skipped or repeated at a
 * page boundary (a swap and a first selection are a month apart, but a seeder or an import is not).
 * Unreadable is a 400, never a silent restart at page one: restarting is how a client loops without noticing.
 */
const CURSOR = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z)\|([0-9a-f-]{36})$/i

export function decodeChangeCursor(raw: string): { changedAt: string; id: string } {
  const match = CURSOR.exec(Buffer.from(raw, 'base64url').toString('utf8'))
  if (!match) throw cityProblem(PROBLEMS.VALIDATION_FAILED, 'The cursor is not valid.')
  return { changedAt: match[1]!, id: match[2]! }
}

/**
 * Where a Member was and when they moved, newest first (feature 050, FR-037 and SC-010).
 *
 * This is the support answer to "which city was this Member in on that date", so it is read from the ledger and
 * nothing else: no name, no contact detail, not even the Member's own id in the body. An absent Member is the
 * standard 404; a Member with no history is an empty list, which is a different fact.
 */
export async function listCityChanges(
  app: GwcApp,
  { memberId, cursor, limit, signal }:
    { memberId: string; cursor?: string; limit: number; signal?: AbortSignal },
): Promise<{ changes: CityChangeRow[]; nextCursor: string | null }> {
  const after = cursor ? decodeChangeCursor(cursor) : null

  const { rows: exists } = await query(app.pg, `SELECT 1 FROM members WHERE id = $1`, [memberId], { signal })
  if (exists.length === 0) throw cityProblem(PROBLEMS.NOT_FOUND, 'No such member.')

  const params: unknown[] = [memberId]
  let paging = ''
  if (after) {
    params.push(after.changedAt, after.id)
    paging = `AND (h.changed_at, h.id) < ($2::timestamptz, $3::uuid)`
  }
  params.push(limit + 1)

  const { rows } = await query(
    app.pg,
    `SELECT h.id, h.changed_at,
            to_char(h.changed_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS cursor_at,
            ${cityRefColumn('h.from_city_id', '"from"')},
            ${cityRefColumn('h.to_city_id', '"to"')}
       FROM member_city_changes h
      WHERE h.member_id = $1 ${paging}
      ORDER BY h.changed_at DESC, h.id DESC
      LIMIT $${params.length}`,
    params,
    { signal },
  )

  const page = rows.length > limit ? rows.slice(0, limit) : rows
  const last = page[page.length - 1]
  return {
    changes: page.map((row) => ({
      id: String(row.id),
      from: row.from ?? null,
      to: row.to,
      changedAt: (row.changed_at as Date).toISOString(),
    })),
    nextCursor: rows.length > limit && last
      ? Buffer.from(`${String(last.cursor_at)}|${String(last.id)}`).toString('base64url')
      : null,
  }
}
