/**
 * What blocks a Member's city swap: their own `active` Marketplace listings (feature 050, FR-023).
 *
 * One definition, as a SQL fragment, because two places must agree on it to the row. The Member's
 * profile reads it to show the list, and the swap reads it to refuse; the database's own guard
 * (`member_cities_guard`) repeats the same predicate for every other writer. Only a live listing counts:
 * a draft, a sold, filled, withdrawn, expired or staff-disabled one is not "open", and neither is
 * anything of anyone else's.
 *
 * It is a fragment and not a function so that `readMemberCity` can keep reading the city, the month's
 * ledger row and the open records in ONE statement, one snapshot: three queries could each see a
 * different moment and tell the Member something no single instant ever held.
 *
 * Newest first, ties by id, so the list has a stable order. Only id, title and category leave the
 * server: enough to name a listing and link to it, nothing of its body, price or contact detail.
 *
 * `memberIdColumn` is the SQL expression holding the Member's id in the surrounding query.
 */
export const openRecordsSql = (memberIdColumn: string) => `
  COALESCE((SELECT json_agg(json_build_object('id', l.id, 'title', l.title, 'category', l.category)
                            ORDER BY l.created_at DESC, l.id)
              FROM marketplace_listings l
             WHERE l.owner_id = ${memberIdColumn} AND l.state = 'active'), '[]'::json)`
