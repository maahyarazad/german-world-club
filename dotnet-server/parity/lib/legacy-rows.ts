import { scratchPool } from './db.ts'
import { LEGACY_ROWS } from './corpus.ts'

/** Inserts the legacy rows the hook-order cases need into the scratch database; returns how many were NEW. Idempotent. */
export async function ensureLegacyRows(): Promise<number> {
  const pool = scratchPool()
  let inserted = 0
  for (const row of LEGACY_ROWS) {
    const result = await pool.query(
      `INSERT INTO legacy_redirects (legacy_path, target_path, status, note) VALUES ($1, $2, $3, 'parity corpus') ON CONFLICT (legacy_path) DO NOTHING`,
      [row.path, row.target, row.status],
    )
    inserted += result.rowCount ?? 0
  }
  return inserted
}
