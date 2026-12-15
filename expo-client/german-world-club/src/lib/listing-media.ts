import type { MediaItem } from '@gwc/contracts/media';

/**
 * A listing's photos and videos as the server sends them (feature 051, US6).
 *
 * On the wire a listing's `media` is the media pipeline's `MediaItem[]` (variants and a
 * poster), which is what `OfferPicture` and `MediaCarousel` draw. The shared `Listing` type
 * in `@gwc/contracts` still names the older `ListingMedia[]`, so a listing is read through
 * these two helpers instead of through that field's declared type: this is the one place the
 * drift is crossed. The web has the same helper in `client/src/member/listing-media.ts`.
 *
 * Pure TypeScript with no react-native import on purpose, so the web client's test runner
 * (the app has none of its own) can import it.
 */
export const listingMediaOf = (listing: { media?: unknown }): readonly MediaItem[] =>
  Array.isArray(listing.media) ? (listing.media as MediaItem[]) : [];

/** The picture a listing leads with: its first item, or null (the club's fallback is then drawn). */
export const leadMediaOf = (listing: { media?: unknown }): MediaItem | null =>
  listingMediaOf(listing)[0] ?? null;
