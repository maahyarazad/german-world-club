import { z } from 'zod'

/**
 * Media ingest and delivery contracts (media-pipeline.md).
 *
 * Shared by the API, the web client and the mobile app. Constitution Principle
 * I: one definition, imported everywhere, so a field renamed here is a type
 * error in every consumer rather than a runtime surprise in one of them.
 */

export const ASSET_KINDS = Object.freeze(['image', 'video'])
export const ASSET_STATES = Object.freeze(['processing', 'ready', 'failed'])
export const VARIANTS = Object.freeze(['thumb', 'small', 'medium', 'large', 'poster', 'video'])
export const FORMATS = Object.freeze(['webp', 'png', 'jpeg', 'webm', 'mp4', 'm3u8', 'm4s'])

/**
 * What the upload pipeline accepts, by the type its BYTES have — one definition
 * for the server's validation and every client's picker (Principle I).
 *
 * It used to be written out twice, once in the server's validator and once in
 * the web picker, and the app had none: it sent whatever the phone handed it,
 * so an iPhone's HEIC reached the server and was refused. A client that offers a
 * type the server refuses is the divergence the shared package exists to
 * prevent. HEIC/HEIF are absent on purpose: decoding them needs an HEVC decoder
 * the server's image library does not have, so an iPhone's photo is converted
 * to JPEG on the phone instead (specs/037-marketplace-listing-management,
 * research R12). Do not add them here without a server that can decode them.
 */
export const ACCEPTED_MEDIA_TYPES = Object.freeze({
  'image/jpeg': 'image',
  'image/png': 'image',
  'image/webp': 'image',
  'image/avif': 'image',
  'video/mp4': 'video',
  'video/webm': 'video',
  'video/quicktime': 'video',
} as const)

export type AcceptedMediaType = keyof typeof ACCEPTED_MEDIA_TYPES

/** Whether a media type (as detected from bytes, or as a client reports it) is one the club accepts. */
export function isAcceptedMediaType(mime: string | null | undefined): mime is AcceptedMediaType {
  return typeof mime === 'string' && Object.hasOwn(ACCEPTED_MEDIA_TYPES, mime.toLowerCase())
}

/**
 * What an image file is, read from its first bytes — never from its name.
 *
 * The server decides this way (`file-type` on the upload's bytes, Principle VI),
 * and a client that wants to tell a person about a bad file BEFORE sending it
 * should judge the same way: a label can be wrong in both directions (a JPEG
 * the phone's picker called `.heic`, a HEIC renamed `.jpg`). Only the still-image
 * families a phone produces are recognised; anything else is `null`, which means
 * "do not know", never "unsupported".
 *
 * `image/heic` is every HEVC-coded HEIF (an iPhone photo), `image/heif` the
 * generic still-image brands; neither is accepted (see ACCEPTED_MEDIA_TYPES).
 *
 * @param head at least the first 12 bytes of the file
 */
export function sniffImageType(head: Uint8Array): string | null {
  const at = (offset: number, text: string) =>
    head.length >= offset + text.length && [...text].every((c, i) => head[offset + i] === c.charCodeAt(0))

  if (head.length >= 3 && head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff) return 'image/jpeg'
  if (head.length >= 8 && head[0] === 0x89 && at(1, 'PNG') && head[4] === 0x0d && head[5] === 0x0a && head[6] === 0x1a && head[7] === 0x0a) return 'image/png'
  if (at(0, 'RIFF') && at(8, 'WEBP')) return 'image/webp'
  // ISO base media (HEIF, AVIF, MP4, MOV): a size, then `ftyp`, then the major brand.
  if (at(4, 'ftyp')) {
    const brand = String.fromCharCode(...head.subarray(8, 12))
    if (brand === 'avif' || brand === 'avis') return 'image/avif'
    if (['heic', 'heix', 'hevc', 'hevx', 'heim', 'heis'].includes(brand)) return 'image/heic'
    if (brand === 'mif1' || brand === 'msf1') return 'image/heif'
  }
  return null
}

/** Width caps, mirrored from derive-image.js so clients can build a srcset. */
export const BREAKPOINT_WIDTHS = Object.freeze({ thumb: 160, small: 400, medium: 800, large: 1600 })

/** The 25 MB streaming cap and the pixel bound, so a client can refuse early. */
export const MEDIA_MAX_BYTES = 26_214_400
export const MEDIA_MAX_PIXELS = 50_000_000

/**
 * What a merchant may upload (feature 035, research R15). A photo at or above
 * 1 MiB and a video at or above 5 MiB are refused. Shared so the web and the
 * app can say so before sending; the server is still the one that decides.
 */
export const MERCHANT_IMAGE_MAX_BYTES = 1_048_576
export const MERCHANT_VIDEO_MAX_BYTES = 5_242_880

/** A store's gallery holds at most this many photos or videos. */
export const MAX_STORE_MEDIA = 10

/**
 * The store cover is a wide image across the top, like a LinkedIn or Facebook
 * cover: landscape 16:9, give or take `tolerance` (a fraction of the ratio), so
 * 1280x720 and 1600x900 pass and a phone's 4:3 or a square does not.
 */
export const STORE_COVER_ASPECT = Object.freeze({ width: 16, height: 9, tolerance: 0.02 })

/** Whether a width and height make a wide cover. One rule for the server and both clients. */
export function isWideCover(width: number, height: number): boolean {
  if (!(width > 0) || !(height > 0)) return false
  const target = STORE_COVER_ASPECT.width / STORE_COVER_ASPECT.height
  return Math.abs(width / height - target) <= target * STORE_COVER_ASPECT.tolerance
}

/**
 * §10.1 calls out galleries needing alt text, so `alt` is required at ingest
 * rather than nullable-and-backfilled. An image with no alt text is one that
 * cannot be published, and discovering that at publish time means going back to
 * whoever uploaded it weeks earlier.
 */
export const altSchema = z.string().trim().min(1).max(300)

export const variantSchema = z.object({
  variant: z.enum(VARIANTS),
  format: z.enum(FORMATS),
  width: z.number().int().positive(),
  height: z.number().int().positive(),
  bytes: z.number().int().positive(),
  url: z.string(),
})

export const assetSchema = z.object({
  id: z.string().uuid(),
  kind: z.enum(ASSET_KINDS),
  mime: z.string(),
  // Present even while a video is `processing`, because §10.9's layout-shift
  // requirement needs dimensions at first render and cannot wait for a
  // transcode (FR-055).
  width: z.number().int().positive(),
  height: z.number().int().positive(),
  durationMs: z.number().int().positive().nullable().optional(),
  alt: altSchema,
  state: z.enum(ASSET_STATES),
  failureReason: z.string().nullable().optional(),
  bytes: z.number().int().positive(),
  createdAt: z.string(),
  variants: z.array(variantSchema),
})

/**
 * A delivered media item, as it appears inside another resource — a thread
 * post, an avatar, an organisation logo (feature 010).
 *
 * Derivatives only: nothing here can name the original, and there is no
 * `storage_key` or checksum to build one from. Dimensions are the SOURCE's, so
 * a client can reserve the right box before any variant loads (§10.9).
 *
 * `posterUrl` is kept apart from `variants`, the marketplace's rule (FR-040), so
 * a client cannot pick the still up by accident as the file to play. The poster
 * is the first paint, the picture under reduced motion and what shows when the
 * file cannot be played, so a card never waits on a download to have something
 * to draw. A client MAY play the `video` variant, muted and looping (feature
 * 051); `playableVideoOf` below is the one rule for which file that is.
 */
export const mediaItemSchema = z.object({
  assetId: z.string().uuid(),
  kind: z.enum(ASSET_KINDS),
  alt: z.string(),
  width: z.number().int().positive(),
  height: z.number().int().positive(),
  durationMs: z.number().int().positive().nullable(),
  variants: z.array(z.object({
    variant: z.enum(VARIANTS),
    format: z.enum(FORMATS),
    width: z.number().int().positive(),
    height: z.number().int().positive(),
    url: z.string(),
  })),
  posterUrl: z.string().nullable(),
})

export type MediaItem = z.infer<typeof mediaItemSchema>

type DeliveredVariant = MediaItem['variants'][number]
type VideoFormat = DeliveredVariant['format']

/**
 * The delivered video files a client may play progressively, in the order it prefers them.
 *
 * A video is delivered as a VP9 WebM and as an H.264 + AAC MP4 (feature 051, US5). The web keeps the
 * WebM first (smaller; every current desktop browser decodes it) and takes the MP4 only when there is
 * no WebM. The app prefers the MP4: iOS's AVPlayer cannot decode VP9 in WebM, and H.264/AAC is
 * hardware-decoded on both platforms. The HLS files (`m3u8`, `m4s`) are in neither list on purpose: a
 * playlist is not a file to put in `src`, and `hlsPlaylistOf` is the rule for a stream.
 */
export const DEFAULT_VIDEO_FORMATS = Object.freeze(['webm', 'mp4'] as const)
export const APP_VIDEO_FORMATS = Object.freeze(['mp4', 'webm'] as const)

/**
 * The file a client plays for a video: its `video` variant in the first of `prefer` that exists, or
 * `null` when there is nothing to play (an image, or a video the server has not delivered a derivative
 * of, or one that has only formats `prefer` does not name).
 *
 * The one rule for "which file is the video" (feature 051). The web gallery, the app and any later
 * surface import this instead of each writing `variants.find(...)`: a rule held in two places is a
 * defect (Constitution I), which is why the choice between WebM and MP4 is a parameter of it and not
 * a second `find`. It deliberately never answers with `posterUrl` or an image variant. The poster is a
 * still, kept out of `variants` so it cannot be mistaken for a playable file, and a client that finds
 * `null` here draws that still instead.
 */
export function playableVideoOf(
  item: Pick<MediaItem, 'kind' | 'variants'>,
  prefer: readonly VideoFormat[] = DEFAULT_VIDEO_FORMATS,
): DeliveredVariant | null {
  if (item.kind !== 'video') return null
  for (const format of prefer) {
    const found = item.variants.find((v) => v.variant === 'video' && v.format === format)
    if (found) return found
  }
  return null
}

/**
 * The HLS playlist of a video, or `null` (an image, or a video made before it had one).
 *
 * The one rule for "is there a stream" (feature 051, US7). The playlist names its media file by a
 * relative name, so a client hands hls.js (or Safari) this url and nothing else: the `m4s` entry of
 * `variants` is never something to play on its own.
 */
export function hlsPlaylistOf(item: Pick<MediaItem, 'kind' | 'variants'>): DeliveredVariant | null {
  if (item.kind !== 'video') return null
  return item.variants.find((v) => v.variant === 'video' && v.format === 'm3u8') ?? null
}

/**
 * The picture variants of an item: everything that is not the video's own files.
 *
 * "Is this variant a picture?" is decided by the variant's NAME, never by its format. Clients used to
 * write `format !== 'webm'` for it, which stopped being true the moment a video also had an `mp4` (and
 * later an `m3u8`): that filter would have handed the MP4 to an `<img>` or an `expo-image` as a picture.
 */
export function imageVariantsOf(item: Pick<MediaItem, 'variants'>): MediaItem['variants'] {
  return item.variants.filter((v) => v.variant !== 'video')
}

/** How a picture sits in a box that is not its own shape: filled and cropped, or shown whole. */
export type VideoFit = 'cover' | 'contain'

/**
 * The shape a client will actually draw: the size of the file it plays, else the item's own size.
 *
 * For a video, `MediaItem.width` and `height` are NOT to be trusted for layout. A phone records a
 * portrait clip as a landscape frame plus a rotation flag, and the upload used to read only the frame
 * (feature 051, plan D21: measured 640x360 stored, 360x640 delivered, because ffmpeg rotates on decode).
 * Every video already stored has the frame's size, so the one place that is right for old and new rows
 * alike is the delivered file's own variant. An image, or a video with no file yet, has only the item's.
 */
export function aspectOf(
  item: Pick<MediaItem, 'kind' | 'variants' | 'width' | 'height'>,
): { width: number; height: number } {
  const file = playableVideoOf(item)
  return file ? { width: file.width, height: file.height } : { width: item.width, height: item.height }
}

/**
 * A video that is taller than it is wide, by its delivered file. A square is not portrait: it is the one
 * comparison to change if the club wants squares shown whole too (spec, Assumptions). A photo is never
 * a portrait VIDEO, however tall: the request was about videos, and photos keep their crop.
 */
export function isPortraitVideo(item: Pick<MediaItem, 'kind' | 'variants' | 'width' | 'height'>): boolean {
  if (item.kind !== 'video') return false
  const { width, height } = aspectOf(item)
  return height > width
}

/**
 * How a client fits a media item into the club's 16:9 frame (marketplace, offers): a portrait video is
 * shown whole (`contain`, CSS `object-fit: contain`; the app's `contentFit`), everything else fills it
 * (`cover`). The one rule, so no client writes its own comparison (feature 051, User Story 10).
 */
export function videoFitOf(item: Pick<MediaItem, 'kind' | 'variants' | 'width' | 'height'>): VideoFit {
  return isPortraitVideo(item) ? 'contain' : 'cover'
}

/**
 * The largest box of `shape`'s ratio that fits inside `limit`, in whole units, never over the limit.
 *
 * Threads limits a video's height by making it NARROWER, not by cutting it (User Story 9): the web turns
 * this into a `max-width`, the app into the box it lays out, so both do the same arithmetic. A limit side
 * may be `Infinity` (the web has no width to give, only a height to hold), but not both: with nothing to
 * hold, the answer would be `NaN`, which is a mistake to hear about and not a size to draw.
 */
export function boxWithin(
  shape: { width: number; height: number },
  limit: { width: number; height: number },
): { width: number; height: number } {
  if (!(shape.width > 0) || !(shape.height > 0)) throw new RangeError('boxWithin needs a shape with a positive width and height')
  const scale = Math.min(limit.width / shape.width, limit.height / shape.height)
  if (!Number.isFinite(scale) || scale <= 0) throw new RangeError('boxWithin needs at least one finite, positive limit')
  // The epsilon: 0.375 * 1280 is exact, but a ratio such as 0.7 * 10 is 7.000000000000001 or 6.999999999999999.
  return { width: Math.floor(shape.width * scale + 1e-9), height: Math.floor(shape.height * scale + 1e-9) }
}

/** 201 for an image (every variant present), 202 for a queued video. */
export const uploadAcceptedSchema = assetSchema

export const uploadRequestSchema = z.object({
  alt: altSchema,
  kind: z.enum(ASSET_KINDS).optional(),
})

export const assetIdParamSchema = z.object({ id: z.string().uuid() })

/**
 * The strict shape of a delivery URL. For clients *constructing* one — a
 * checksum that does not match this can never address a stored variant.
 */
export const deliveryParamSchema = z.object({
  checksum: z.string().regex(/^[0-9a-f]{64}$/, 'a content-addressed sha256 hex digest'),
  variant: z.enum(VARIANTS),
  ext: z.enum(['webp', 'png', 'jpg', 'jpeg', 'webm', 'mp4', 'm3u8', 'm4s']),
})

/**
 * The shape the *server* validates against, deliberately permissive.
 *
 * A malformed checksum is not a malformed request — it is a URL that names
 * nothing, and §10.6 requires those to answer an honest 404. Validating with
 * the strict schema above would return 400 to a crawler following a stale link,
 * which is both wrong and a soft-404 in the other direction: a 400 is not a
 * signal to drop the URL from an index, and the URL is never coming back.
 */
export const deliveryLookupParamSchema = z.object({
  checksum: z.string(),
  variant: z.string(),
  ext: z.string(),
})

export const deleteResultSchema = z.object({
  id: z.string().uuid(),
  deleted: z.literal(true),
  /**
   * False when another asset shares the checksum: content-addressed storage
   * means the bytes are still in use, and removing them would break the other
   * asset's URLs.
   */
  bytesRemoved: z.boolean(),
})

/** Immutable because the path is content-addressed — see media-pipeline.md §2. */
export const DELIVERY_CACHE_CONTROL = 'public, max-age=31536000, immutable'

// ---------------------------------------------------------------------------
// Types (feature 007). Derived from the schemas above so there is still exactly
// one definition per shape while both exist. T086 removes the schemas and these
// become the definition.
// ---------------------------------------------------------------------------

export type Alt = z.infer<typeof altSchema>
export type Variant = z.infer<typeof variantSchema>
export type Asset = z.infer<typeof assetSchema>
export type UploadAccepted = z.infer<typeof uploadAcceptedSchema>
export type UploadRequest = z.infer<typeof uploadRequestSchema>
export type AssetIdParam = z.infer<typeof assetIdParamSchema>
export type DeliveryParam = z.infer<typeof deliveryParamSchema>
export type DeliveryLookupParam = z.infer<typeof deliveryLookupParamSchema>
export type DeleteResult = z.infer<typeof deleteResultSchema>
