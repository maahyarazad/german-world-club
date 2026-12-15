-- Three more delivered formats for a video's own files (feature 051, US5 and US7):
--   mp4   an H.264 + AAC MP4 with its index at the front, for the app (iOS's AVPlayer cannot decode the
--         VP9 WebM, and H.264/AAC is hardware-decoded on both platforms),
--   m3u8  an HLS playlist, and
--   m4s   the one fragmented-MP4 file that playlist addresses by byte range, for the web's hls.js.
--
-- `asset_variants.format` carries an inline CHECK from 003 (`webp`, `png`, `jpeg`, `webm`), which refuses
-- a row for any of them. The rule is widened, not removed: an unknown format is still refused.
--
-- Nothing else changes. The primary key `(asset_id, variant, format)` already lets one asset hold a
-- `video`/`webm`, a `video`/`mp4`, a `video`/`m3u8` and a `video`/`m4s` row, and the `variant` enum already
-- has `video`: adding an enum value would not be usable in the transaction that adds it, which is why the
-- two HLS files are formats of the existing `video` variant rather than a new variant.
--
-- Additive and instant: a CHECK that only gains allowed values cannot fail against existing rows.
-- The constraint is found by what it checks rather than by the name Postgres gave an inline CHECK
-- (`asset_variants_format_check`), so this does not depend on that naming rule; the new one is given
-- that name explicitly.
--
-- Rollback (valid once no `mp4`, `m3u8` or `m4s` row remains; `DELETE FROM asset_variants WHERE format IN
-- ('mp4', 'm3u8', 'm4s')` first, which loses only derivatives the worker can make again):
--   ALTER TABLE asset_variants DROP CONSTRAINT asset_variants_format_check;
--   ALTER TABLE asset_variants ADD CONSTRAINT asset_variants_format_check
--     CHECK (format IN ('webp', 'png', 'jpeg', 'webm'));

DO $$
DECLARE
  existing text;
BEGIN
  FOR existing IN
    SELECT conname
      FROM pg_constraint
     WHERE conrelid = 'asset_variants'::regclass
       AND contype = 'c'
       AND pg_get_constraintdef(oid) LIKE '%webm%'
  LOOP
    EXECUTE format('ALTER TABLE asset_variants DROP CONSTRAINT %I', existing);
  END LOOP;
END
$$;

ALTER TABLE asset_variants ADD CONSTRAINT asset_variants_format_check
  CHECK (format IN ('webp', 'png', 'jpeg', 'webm', 'mp4', 'm3u8', 'm4s'));
