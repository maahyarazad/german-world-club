import type { Pool } from 'pg'

/**
 * Which finished videos still lack a delivered file (feature 051, US5 and US7).
 *
 * A video made before the MP4 and the HLS rendition existed is `ready` with a WebM and a poster only.
 * It keeps working, which is why this is a backfill the owner runs when they choose and not a
 * migration: a transcode is minutes of CPU. `processVideoJob` is what makes the missing files, and it
 * is safe to run again.
 *
 * Framework-free and in `application/` so a suite can call it without running the script.
 */
export type BackfillScope = 'mp4' | 'hls' | 'all'

/** `mp4`: no MP4 yet. `hls`: no playlist yet. `all`: either. */
const WHERE = `
  a.kind = 'video' AND a.state = 'ready'
  AND (
    ($1::text IN ('mp4', 'all') AND NOT EXISTS (
      SELECT 1 FROM asset_variants v WHERE v.asset_id = a.id AND v.variant = 'video' AND v.format = 'mp4'))
    OR
    ($1::text IN ('hls', 'all') AND NOT EXISTS (
      SELECT 1 FROM asset_variants v WHERE v.asset_id = a.id AND v.variant = 'video' AND v.format = 'm3u8'))
  )`

export async function findAssetsMissingDerivatives(
  pg: Pick<Pool, 'query'>,
  { only = 'all', limit = 50 }: { only?: BackfillScope; limit?: number } = {},
): Promise<{ total: number; ids: string[] }> {
  const { rows: counted } = await pg.query(`SELECT count(*)::int AS n FROM assets a WHERE ${WHERE}`, [only])
  const { rows } = await pg.query(
    `SELECT a.id::text AS id FROM assets a WHERE ${WHERE} ORDER BY a.created_at, a.id LIMIT $2`,
    [only, limit],
  )
  return { total: Number(counted[0].n), ids: rows.map((r) => String(r.id)) }
}
