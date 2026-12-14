/**
 * Member marketplace — the shapes the server and every client share
 * (BUSINESS_DESCRIPTION.md §7, feature 008).
 *
 * The category field definitions live here rather than in either client
 * because the console's compose form and the server's validation must be the
 * same definition (Principle I). A client MAY shape its form from this; it is
 * never the enforcement point. The server reads the same definitions in
 * `server/src/modules/marketplace/categories.ts`.
 */

import type { MediaItem } from './media.ts'
import type { CityRef } from './cities.ts'

// ---------------------------------------------------------------------------
// Enumerations the server branches on
// ---------------------------------------------------------------------------

export const MARKETPLACE_CATEGORIES = Object.freeze(
  ['vehicle', 'property', 'job', 'general'] as const,
)
export type MarketplaceCategory = (typeof MARKETPLACE_CATEGORIES)[number]

/** Every listing is one or the other (FR-007). */
export const MARKETPLACE_MODES = Object.freeze(['offer', 'request'] as const)
export type MarketplaceMode = (typeof MARKETPLACE_MODES)[number]

/**
 * `sold` and `filled` are both terminal successes and both exist because they
 * are not the same event — a vehicle sells, a job is filled. `hidden` is
 * reachable only by moderation, and is separate from `withdrawn` so the owner
 * can see it was hidden rather than find it silently gone.
 */
export const MARKETPLACE_STATES = Object.freeze(
  ['draft', 'active', 'sold', 'filled', 'withdrawn', 'expired', 'hidden'] as const,
)
export type MarketplaceState = (typeof MARKETPLACE_STATES)[number]

/** A contact *preference*. The value it resolves to is never stored on a listing. */
export const CONTACT_METHODS = Object.freeze(
  ['platform_message', 'email_relay', 'phone'] as const,
)
export type ContactMethod = (typeof CONTACT_METHODS)[number]

export const GENERAL_KINDS = Object.freeze(['product', 'service'] as const)
export type GeneralKind = (typeof GENERAL_KINDS)[number]

export const REPORT_STATES = Object.freeze(['open', 'upheld', 'dismissed'] as const)
export type ReportState = (typeof REPORT_STATES)[number]

/**
 * States a listing is visible in the member index in.
 *
 * A `draft` and a `hidden` (disabled by staff) listing are deliberately NOT
 * here: every browse, detail, count and notification path filters on this, so
 * "unpublished" and "disabled" are invisible with no second flag to forget
 * (feature 037, research R1).
 */
export const VISIBLE_STATES = Object.freeze(['active'] as const)

/**
 * States an owner may edit (feature 037). Sold, filled and withdrawn are
 * terminal — a new listing is posted instead — and `hidden` belongs to staff.
 * The server decides with this and tells clients through `canEdit`; a client
 * never re-derives it.
 */
export const EDITABLE_STATES = Object.freeze(['draft', 'active', 'expired'] as const)

/** States staff may disable (feature 037, clarification of FR-011). */
export const DISABLEABLE_STATES = Object.freeze(['draft', 'active'] as const)

/**
 * Photos and/or videos on one listing. The authority is the
 * `listing_media_position_bounded` CHECK (position 0–19) in 019_marketplace.sql;
 * this constant only lets the server and both clients refuse early with the
 * same number instead of three copies of it.
 */
export const LISTING_MEDIA_MAX = 20

/** Only the owner may reach these, and only from `active`. */
export const OWNER_TERMINAL_STATES = Object.freeze(
  ['sold', 'filled', 'withdrawn'] as const,
)

// ---------------------------------------------------------------------------
// Category field definitions — one definition, two readers
// ---------------------------------------------------------------------------

export type FieldKind =
  | 'text' | 'integer' | 'decimal' | 'money' | 'enum' | 'date' | 'boolean'

export type FieldDef = {
  key: string
  kind: FieldKind
  required: boolean
  /** Enumerations the SERVER branches on. Display labels are client-side i18n. */
  options?: readonly string[]
  min?: number
  max?: number
  /**
   * Whether the index may filter on it.
   *
   * Declared here rather than only in the UI because a filter with no index
   * behind it is a sequential scan that looks fine until the corpus grows.
   * `tests/marketplace/definitions.test.ts` asserts every filterable field has
   * a backing index in 019_marketplace.sql.
   */
  filterable?: boolean
}

export type CategoryDef = {
  category: MarketplaceCategory
  fields: readonly FieldDef[]
  /**
   * The modes a member may CREATE a listing in (feature 021). The server
   * refuses any other combination, and both compose forms offer only these —
   * one definition, so the form and the server cannot disagree about which
   * combinations exist. Listings that predate a narrowing stay as they are.
   */
  modes: readonly MarketplaceMode[]
}

const BOTH_MODES: readonly MarketplaceMode[] = Object.freeze(['offer', 'request'] as const)

/**
 * Money is always integer minor units, never a float — and it is meaningless
 * without its currency, so the two are defined together. Emitting only the
 * amount is how a price becomes ambiguous the first time a second currency
 * appears.
 */
const money = (key: string, required = false): readonly FieldDef[] => [
  { key, kind: 'money', required, min: 0, filterable: true },
]

/** The currency every money field in a category shares. */
const CURRENCY: FieldDef = {
  key: 'currency',
  kind: 'enum',
  required: false,
  options: Object.freeze(['EUR', 'AED', 'USD', 'GBP', 'CHF']),
}

/**
 * Declared before freezing so the object literal gets its contextual type.
 * `Object.freeze` on a bare literal infers `kind: string`, which does not
 * satisfy `FieldKind` — the annotation has to reach the literal, not the
 * frozen result.
 */
const DEFS: Record<MarketplaceCategory, CategoryDef> = {
    vehicle: {
      category: 'vehicle',
      modes: BOTH_MODES,
      fields: Object.freeze([
        { key: 'make', kind: 'text', required: true, max: 60, filterable: true },
        { key: 'model', kind: 'text', required: false, max: 60 },
        { key: 'year', kind: 'integer', required: false, min: 1900, max: 2100 },
        { key: 'mileage_km', kind: 'integer', required: false, min: 0 },
        ...money('price_minor'),
        CURRENCY,
        { key: 'fuel', kind: 'enum', required: false,
          options: Object.freeze(['petrol', 'diesel', 'hybrid', 'electric', 'other']) },
        { key: 'transmission', kind: 'enum', required: false,
          options: Object.freeze(['manual', 'automatic']) },
        { key: 'body_type', kind: 'text', required: false, max: 40 },
        { key: 'condition', kind: 'enum', required: false,
          options: Object.freeze(['new', 'used']) },
      ]),
    },

    property: {
      category: 'property',
      modes: BOTH_MODES,
      fields: Object.freeze([
        // NOT the same axis as `mode`: a *request* to *rent* is coherent, and
        // collapsing the two would make it unexpressible.
        { key: 'deal', kind: 'enum', required: true,
          options: Object.freeze(['rent', 'sale']), filterable: true },
        // Half-rooms are a real German convention.
        { key: 'rooms', kind: 'decimal', required: false, min: 0, filterable: true },
        { key: 'size_sqm', kind: 'decimal', required: false, min: 0 },
        ...money('price_minor'),
        CURRENCY,
        { key: 'city', kind: 'text', required: true, max: 80, filterable: true },
        { key: 'postal_code', kind: 'text', required: false, max: 12 },
        { key: 'available_from', kind: 'date', required: false },
      ]),
    },

    job: {
      category: 'job',
      // Members look for work here; they do not offer it (feature 021, the
      // business description's Marketplace section). Hiring is an employer's
      // business and employers are not members. Job offers posted before the
      // rule wind down — `042_member_marketplace_posting.sql` refuses only
      // the *creation* of one.
      modes: Object.freeze(['request'] as const),
      fields: Object.freeze([
        { key: 'employment_type', kind: 'enum', required: true,
          options: Object.freeze(['full_time', 'part_time', 'contract', 'internship']) },
        { key: 'seniority', kind: 'enum', required: false,
          options: Object.freeze(['junior', 'mid', 'senior', 'lead']), filterable: true },
        { key: 'department', kind: 'text', required: false, max: 80 },
        { key: 'city', kind: 'text', required: true, max: 80, filterable: true },
        { key: 'remote', kind: 'enum', required: false,
          options: Object.freeze(['onsite', 'hybrid', 'remote']) },
        ...money('salary_min_minor'),
        ...money('salary_max_minor'),
        CURRENCY,
      ]),
    },

    /**
     * Deliberately the loosest of the four.
     *
     * `general` exists so an arbitrary product or service has somewhere to go,
     * and over-structuring it would defeat that — a member selling a bicycle
     * repair service should not be asked for a mileage.
     */
    general: {
      category: 'general',
      modes: BOTH_MODES,
      fields: Object.freeze([
        { key: 'kind', kind: 'enum', required: true,
          options: GENERAL_KINDS, filterable: true },
        ...money('price_minor'),
        CURRENCY,
        { key: 'condition', kind: 'enum', required: false,
          options: Object.freeze(['new', 'used', 'n/a']) },
      ]),
    },
}

export const CATEGORY_DEFS: Readonly<Record<MarketplaceCategory, CategoryDef>> =
  Object.freeze(DEFS)

/** Required field keys for a category — what the server refuses without. */
export const requiredFieldsFor = (category: MarketplaceCategory): readonly string[] =>
  CATEGORY_DEFS[category].fields.filter((f) => f.required).map((f) => f.key)

/** The modes a listing in this category may be created in (feature 021). */
export const modesFor = (category: MarketplaceCategory): readonly MarketplaceMode[] =>
  CATEGORY_DEFS[category].modes

/** Filterable field keys — must each have a backing index. */
export const filterableFieldsFor = (category: MarketplaceCategory): readonly string[] =>
  CATEGORY_DEFS[category].fields.filter((f) => f.filterable).map((f) => f.key)

// ---------------------------------------------------------------------------
// Wire shapes
// ---------------------------------------------------------------------------

/**
 * One media item on a listing.
 *
 * A listing may carry one photo, several photos, or a video (FR-039). `url` is
 * always a DERIVATIVE — the original is never served. A video carries its
 * `posterUrl` as well as its `video` variant (FR-040): the poster is the first
 * paint, the picture under reduced motion and what shows when the file cannot
 * be played, so a browse page never waits on a transcode. A client may play the
 * `video` variant, muted and looping (feature 051, `playableVideoOf` in
 * `@gwc/contracts/media`).
 */
export type ListingMedia = {
  assetId: string
  kind: 'image' | 'video'
  position: number
  /** The description the owner gave it; required at upload. */
  alt?: string
  url: string
  posterUrl?: string
  width?: number
  height?: number
}

/**
 * How to reach the seller.
 *
 * An affordance, never a value. The listing stores a *preference*; the server
 * resolves it against the owner's §7 privacy settings at render time and omits
 * what they do not permit. No email address or phone number appears here.
 */
export type ContactAffordance = {
  method: ContactMethod
  available: boolean
}

/** The category-specific block. Which one is present follows `category`. */
export type ListingDetails = Record<string, unknown>

export type Listing = {
  id: string
  category: MarketplaceCategory
  mode: MarketplaceMode
  title: string
  body: string
  state: MarketplaceState
  /** Display identity only — never the owner's contact details. */
  owner: { id: string; displayName: string }
  media: readonly ListingMedia[]
  details: ListingDetails
  /** Present on vehicles only; keys from the live catalogue. */
  features?: readonly string[]
  contact: ContactAffordance
  createdAt: string
  publishedAt?: string | null
  /** Null means unlimited — a choice, not a missing value (FR-028). */
  expiresAt?: string | null
  /**
   * The city it was published in (feature 050): its owner's city when it went live, set by the
   * server. `null` only for a draft that has never been published, and for a listing that
   * pre-dates the feature, which only its owner is shown.
   */
  city: CityRef | null
}

export type CreateListingRequest = {
  category: MarketplaceCategory
  mode: MarketplaceMode
  title: string
  body: string
  details: ListingDetails
  features?: readonly string[]
  contactMethod?: ContactMethod
  /** Omit or send null for unlimited. */
  expiresAt?: string | null
  termsVersion: string
  /**
   * Feature 037. Omitted means `true`: the listing is live as soon as it is
   * saved, which is what every client did before this field existed. `false`
   * saves a private draft.
   */
  publish?: boolean
}

/**
 * Editing your own listing (feature 037). Every field is optional except
 * `version`: PATCH changes what is sent. `version` is the one last read — a
 * stale one is refused with 409 `conflict`, so two devices cannot silently
 * overwrite each other.
 */
export type UpdateListingRequest = {
  version: string
  /** `true` publishes, `false` unpublishes (back to a draft), absent leaves the state alone. */
  published?: boolean
  title?: string
  body?: string
  category?: MarketplaceCategory
  details?: ListingDetails
  features?: readonly string[]
  contactMethod?: ContactMethod
  /** `null` clears it back to unlimited; absent leaves it untouched. */
  expiresAt?: string | null
}

/** What the owner needs to draw the edit screen, decided by the server. */
export type OwnerFlags = {
  /** state is draft, active or expired. */
  canEdit: boolean
  /** state is draft or expired (an active listing is already published). */
  canPublish: boolean
  /** Staff disabled it. The owner is never told why or by whom. */
  moderated: boolean
}

/** One of your own listings in the management list. */
export type OwnListingSummary = OwnerFlags & {
  id: string
  category: MarketplaceCategory
  mode: MarketplaceMode
  title: string
  state: MarketplaceState
  version: string
  createdAt: string
  publishedAt?: string | null
  expiresAt?: string | null
  stateChangedAt: string
  /** Kept for life: a listing you posted in another city still says so. `null` for a draft. */
  city: CityRef | null
}

/**
 * Your own listing in full, in any state. `GET /marketplace/mine/:id`.
 *
 * Its `media` is the server's `MediaItem` (variants and a poster), which is what
 * every client already renders; the older `ListingMedia` above describes a flat
 * `url` the server does not send.
 */
export type OwnListing = Omit<Listing, 'media'> & OwnerFlags & {
  version: string
  media: readonly MediaItem[]
}

// ---------------------------------------------------------------------------
// Staff listing browser (feature 037)
// ---------------------------------------------------------------------------

export type StaffListingQuery = {
  state?: MarketplaceState
  category?: MarketplaceCategory
  ownerId?: string
  /** A case-insensitive piece of the title. */
  q?: string
  /** Narrow to one city (feature 050). Staff are never limited to one. */
  cityId?: string
  cursor?: string
  /** Defaults to 25 and is bounded at 50 in the handler. */
  limit?: number
}

/** One row of the staff page. Never a contact detail, never the body text. */
export type StaffListingRow = {
  id: string
  title: string
  category: MarketplaceCategory
  mode: MarketplaceMode
  state: MarketplaceState
  /** For a disabled listing, the state it returns to. Null on legacy rows (means active). */
  hiddenFromState: 'draft' | 'active' | null
  owner: { id: string; displayName: string | null }
  createdAt: string
  publishedAt: string | null
  expiresAt: string | null
  stateChangedAt: string
  openReports: number
  /** `null` for a draft and for a listing that pre-dates the feature. */
  city: CityRef | null
}

export type StaffListingPage = {
  items: readonly StaffListingRow[]
  nextCursor: string | null
}

export type ListingQuery = {
  category?: MarketplaceCategory
  mode?: MarketplaceMode
  cursor?: string
  /** Coerced, defaulted to 20 and bounded at 50 IN THE HANDLER, not only here. */
  limit?: number
  /**
   * A text search in the listings' titles and descriptions (feature 042): 2 to 80 characters, at
   * most 6 words, case-insensitive, on part of a word, every word required. Empty means none.
   */
  q?: string
  [filter: string]: unknown
}

export type ListingPage = {
  items: readonly Listing[]
  nextCursor: string | null
}

export type VehicleFeature = {
  key: string
  group: string
  position: number
}

export type CategoriesResponse = {
  categories: readonly CategoryDef[]
  vehicleFeatures: readonly VehicleFeature[]
}

export type ReportRequest = { reason: string }

export type TermsResponse = { version: string; acceptedVersion: string | null }

/** Aggregate counts for the public discovery page. No listing ever appears. */
export type MarketplaceSummary = {
  total: number
  byCategory: Readonly<Record<MarketplaceCategory, number>>
}
