import type { City } from '@gwc/contracts/cities'
import { query } from '../../../db/query.ts'
import type { GwcApp } from '../../../app.ts'

/**
 * The 250 cities, in the owner's order. Reference data inserted by migration 051:
 * the same list for every audience that picks one, so one query behind three doors.
 * Columns are named, as everywhere a query reaches a response.
 */
export async function listCities(app: GwcApp, signal?: AbortSignal): Promise<City[]> {
  const { rows } = await query(
    app.pg,
    `SELECT id, name, country_code, country_name, region, sort_order FROM cities ORDER BY sort_order`,
    [],
    { signal },
  )
  return rows.map((r) => ({
    id: String(r.id),
    name: String(r.name),
    countryCode: String(r.country_code).trim(),
    countryName: String(r.country_name),
    region: r.region,
    sortOrder: Number(r.sort_order),
  }))
}
