import type { MediaItem } from '@gwc/contracts/media'

/**
 * A listing's photos as the server sends them.
 *
 * On the wire `media` is the media pipeline's `MediaItem[]` (variants and a
 * poster), which is what `OfferPicture` and `OfferGallery` draw. The shared
 * `Listing` type calls it `ListingMedia[]`, a simpler shape the server does not
 * send, so a listing is read through these two helpers rather than through that
 * field's declared type. Only photos that are ready ever appear.
 */
export const mediaOf = (listing: { media?: unknown }): readonly MediaItem[] =>
  Array.isArray(listing.media) ? (listing.media as MediaItem[]) : []

/** The picture a listing leads with: its first item, or null (the offers fallback is then drawn). */
export const leadMedia = (listing: { media?: unknown }): MediaItem | null => mediaOf(listing)[0] ?? null
