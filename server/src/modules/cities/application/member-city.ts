import type { MemberCity } from '@gwc/contracts/cities'
import { openRecordsSql } from './open-records.ts'

/** Anything with `query`: the pool, or the client of a transaction that has just written. */
type Db = { query(sql: string, params?: unknown[]): Promise<{ rows: Array<Record<string, unknown>> }> }

/**
 * A Member's city, and everything a screen needs to say whether it can change.
 *
 * One statement, so the four facts (the city, whether this UTC month's change is
 * spent, the active listings that would block a swap, and the date the next window
 * opens) come from a single snapshot and cannot disagree with each other. Month
 * arithmetic is done by the database in UTC, the same clock the ledger's
 * `change_month` and its unique constraint use, so "this month" has one meaning.
 *
 * `open-records` outranks `month-used` when both hold: the Member can act on the
 * first (close the listings) and not on the second.
 */
export async function readMemberCity(db: Db, memberId: string): Promise<MemberCity> {
  const { rows } = await db.query(
    `SELECT mc.city_id, mc.chosen_at, c.name AS city_name, c.country_name,
            to_char((date_trunc('month', now() AT TIME ZONE 'UTC') + interval '1 month')::date, 'YYYY-MM-DD') AS next_window_on,
            EXISTS (SELECT 1 FROM member_city_changes h
                     WHERE h.member_id = m.member_id
                       AND h.change_month = date_trunc('month', now() AT TIME ZONE 'UTC')::date) AS month_used,
            ${openRecordsSql('m.member_id')} AS open_records
       FROM (SELECT $1::uuid AS member_id) m
       LEFT JOIN member_cities mc ON mc.member_id = m.member_id
       LEFT JOIN cities c ON c.id = mc.city_id`,
    [memberId],
  )
  const row = rows[0]!
  const openRecords = row.open_records as MemberCity['openRecords']

  if (row.city_id === null) {
    return {
      city: null, chosenAt: null, canChange: true, reason: null,
      nextWindowOn: String(row.next_window_on), openRecords: [],
    }
  }
  const reason = openRecords.length > 0 ? 'open-records' : row.month_used ? 'month-used' : null
  return {
    city: { id: String(row.city_id), name: String(row.city_name), countryName: String(row.country_name) },
    chosenAt: (row.chosen_at as Date).toISOString(),
    canChange: reason === null,
    reason,
    nextWindowOn: String(row.next_window_on),
    openRecords,
  }
}
