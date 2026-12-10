import type { QueryResultRow } from 'pg'

/** Anything with a pool's or a transaction client's `query`: a read that works inside either. */
export type Queryable = { query: (text: string, values?: unknown[]) => Promise<{ rows: QueryResultRow[] }> }

/**
 * The city rule's SQL fragments (feature 050), in one place so no module writes its own copy.
 *
 * A Member sees an item only when it carries their current city, and "their current city" is
 * read from `member_cities` on every request: never from a token, so a swap takes effect on the
 * very next request (Constitution I, and the same reasoning as authorisation in CLAUDE.md).
 *
 * The fragments take the SQL parameter that holds the viewer's member id (`$1`, `$2`, …) so a
 * query that already numbers its parameters differently can still use them. They are scalar
 * subqueries with no reference to the outer row, so PostgreSQL evaluates each once per
 * statement (an InitPlan) and the comparison against an indexed `city_id` column stays an
 * index condition.
 */

/** The viewer's current city id, or NULL when they have none (which then matches nothing). */
export const viewerCity = (viewerParam: string) =>
  `(SELECT mc.city_id FROM member_cities mc WHERE mc.member_id = ${viewerParam})`

/**
 * `column` is the viewer's city. `NULL = NULL` is not true in SQL, so an item with no city
 * (legacy content, or a draft that was never published) matches no Member, and a viewer with no
 * city sees nothing; both are the intended behaviour and neither needs a special case.
 */
export const inViewerCity = (column: string, viewerParam: string) => `${column} = ${viewerCity(viewerParam)}`

/**
 * A `CityRef` (`{ id, name, countryName }`, `@gwc/contracts/cities`) as a SQL expression over a
 * `city_id` column, `NULL` when the column is. A scalar subquery on the primary key, so it adds a
 * lookup per returned row and never changes the row count. Every list and detail that labels an
 * item selects it through here, so the wire shape has one author.
 */
export const cityRefColumn = (column: string, alias = 'city') =>
  `(SELECT jsonb_build_object('id', c.id, 'name', c.name, 'countryName', c.country_name)
      FROM cities c WHERE c.id = ${column}) AS ${alias}`

/** The same label for one id, for a write path that already holds the id (a freshly created row). */
export async function loadCityRef(
  db: Queryable,
  cityId: string | null,
): Promise<{ id: string; name: string; countryName: string } | null> {
  if (!cityId) return null
  const { rows } = await db.query(
    `SELECT c.id, c.name, c.country_name AS "countryName" FROM cities c WHERE c.id = $1`, [cityId],
  )
  return rows[0] ? { id: String(rows[0].id), name: String(rows[0].name), countryName: String(rows[0].countryName) } : null
}

/**
 * The Member's current city, read and locked `FOR SHARE` inside the transaction that is about to
 * label something with it. A swap rewrites this row, so a swap and a label serialise on it and an
 * item is never stamped with a city its owner has just left (research R7). Null when they have none.
 */
export async function lockMemberCity(
  db: Queryable,
  memberId: string,
): Promise<string | null> {
  const { rows } = await db.query('SELECT city_id FROM member_cities WHERE member_id = $1 FOR SHARE', [memberId])
  return rows[0]?.city_id ? String(rows[0].city_id) : null
}
