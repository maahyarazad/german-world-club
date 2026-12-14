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

/**
 * The picture in a "My listings" row: the offers' 16:9 frame capped at 150 px tall.
 * 150 px of height at 16:9 is 266.67 px of width, so the frame is held to 266 px wide
 * and its height can never pass 150 px.
 *
 * Only that list uses it now (feature 051). The Marketplace browse list is the offers'
 * grid and draws the full 16:9 frame at the card's width (`OFFER_GRID`), so a picture
 * there is NOT capped: do not put this on a browse card.
 */
export const LISTING_ROW_PICTURE = 'max-w-[266px]'
