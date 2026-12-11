import { z } from 'zod'

/**
 * City subscription (feature 050, specs/050-city-subscription/).
 *
 * The server decides everything here: whether a Member may change city, why not,
 * and when they next can; which cities a Merchant may use; which items a Member
 * sees. The clients receive those as facts (`canChange`, `reason`,
 * `nextWindowOn`, `openRecords`) and only decide what to *display*
 * (Constitution I). So this file declares shapes and never a rule: there is
 * deliberately no helper here that computes a date or a permission, because a
 * client that could compute them would one day disagree with the server.
 *
 * The 250 cities themselves are data served by the API (`GET
 * /member/city-catalogue`), not a list copied into each client, so a catalogue
 * change is a migration and not an app-store release.
 */

/** The owner's seven groupings. Display names are interface strings, not data. */
export const CITY_REGIONS = Object.freeze([
  'north-central-america',
  'latin-america-caribbean',
  'europe',
  'middle-east',
  'asia',
  'africa',
  'oceania',
] as const)
export type CityRegion = (typeof CITY_REGIONS)[number]

/**
 * A city id is a readable slug, `<ascii-name>-<iso2>`: `dubai-ae`,
 * `sao-paulo-br`. Name plus country is the identity (FR-002); the position in
 * the owner's list is `sortOrder` and may change without touching any id.
 */
export const CITY_ID = /^[a-z0-9]+(?:-[a-z0-9]+)*$/
export const citySlugSchema = z.string().min(3).max(80).regex(CITY_ID)
export type CityId = z.infer<typeof citySlugSchema>

/** `YYYY-MM-DD`, always UTC (spec Assumptions: the monthly boundary is UTC). */
export const utcDateSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/)

export const citySchema = z.object({
  id: citySlugSchema,
  /** As supplied: `São Paulo`, `Bali (Denpasar)`. Never translated. */
  name: z.string(),
  countryCode: z.string().length(2),
  /** As supplied: `Türkiye`, `China (Hong Kong SAR)`. Never translated. */
  countryName: z.string(),
  region: z.enum(CITY_REGIONS),
  /** The owner's numbering, 1 to 250. */
  sortOrder: z.number().int().min(1).max(250),
})
export type City = z.infer<typeof citySchema>

/**
 * The two rules a city picker needs, shared so the web console and the app cannot drift
 * (a search that folds accents on one phone and not in the browser is the kind of
 * disagreement this package exists to prevent). They are display helpers: they decide
 * what to show of a list the server already authorised, never what is allowed.
 *
 * Search matches the city or its country, case-insensitive, with accents NOT folded, the
 * same rule as the club's other text searches: `sao` finds nothing and `são` finds São Paulo.
 */
export function matchesCity(city: { name: string; countryName: string }, query: string): boolean {
  const needle = query.trim().toLowerCase()
  if (needle === '') return true
  return city.name.toLowerCase().includes(needle) || city.countryName.toLowerCase().includes(needle)
}

/** The regions that have a city, in the owner's order, each with its cities in list order. */
export function groupCitiesByRegion<T extends { region: CityRegion; sortOrder: number }>(
  cities: readonly T[],
): Array<{ region: CityRegion; cities: T[] }> {
  const byRegion = new Map<CityRegion, T[]>()
  for (const city of cities) {
    const bucket = byRegion.get(city.region)
    if (bucket) bucket.push(city)
    else byRegion.set(city.region, [city])
  }
  return CITY_REGIONS.flatMap((region) => {
    const inRegion = byRegion.get(region)
    return inRegion ? [{ region, cities: [...inRegion].sort((a, b) => a.sortOrder - b.sortOrder) }] : []
  })
}

/** What an item carries: enough to draw a label and nothing else. */
export const cityRefSchema = z.object({
  id: citySlugSchema,
  name: z.string(),
  countryName: z.string(),
})
export type CityRef = z.infer<typeof cityRefSchema>

export const cityCatalogueSchema = z.object({ cities: z.array(citySchema) })
export type CityCatalogue = z.infer<typeof cityCatalogueSchema>

// ---------------------------------------------------------------------------
// A Member's own city
// ---------------------------------------------------------------------------

export const CITY_CHANGE_BLOCK_REASONS = Object.freeze(['month-used', 'open-records'] as const)
export type CityChangeBlockReason = (typeof CITY_CHANGE_BLOCK_REASONS)[number]

/** A Member's own active Marketplace listing: the thing that blocks a swap. */
export const openRecordSchema = z.object({
  id: z.string().uuid(),
  title: z.string(),
  category: z.string(),
})
export type OpenRecord = z.infer<typeof openRecordSchema>

export const memberCitySchema = z.object({
  /** `null`: no city yet. Only ever seen on a `city: true` route. */
  city: cityRefSchema.nullable(),
  chosenAt: z.string().nullable(),
  /** True when `city` is null. */
  canChange: z.boolean(),
  /** `null` when `canChange`. `open-records` outranks `month-used`: the Member can act on one and not the other. */
  reason: z.enum(CITY_CHANGE_BLOCK_REASONS).nullable(),
  /** First of next month, UTC. Always present: the confirmation needs it (FR-019). */
  nextWindowOn: utcDateSchema,
  openRecords: z.array(openRecordSchema),
})
export type MemberCity = z.infer<typeof memberCitySchema>

/**
 * `confirm` echoes what the Member was shown, so the server can refuse a
 * confirmation that no longer describes reality: the month rolled over, the
 * city was changed on another device, a listing was published meanwhile
 * (research R12). A first selection sends `fromCityId: null`.
 */
export const changeCityRequestSchema = z
  .object({
    cityId: citySlugSchema,
    confirm: z
      .object({
        fromCityId: citySlugSchema.nullable(),
        nextWindowOn: utcDateSchema,
      })
      .strict(),
  })
  .strict()
export type ChangeCityRequest = z.infer<typeof changeCityRequestSchema>

/** What a `city-confirmation-stale` refusal carries, so the client can redraw without another call. */
export type CityConfirmationStaleExtensions = { current: MemberCity }
export type CityOpenRecordsExtensions = { openRecords: OpenRecord[] }
export type CityChangeNotAvailableExtensions = { nextWindowOn: string }

/** A support lookup row: where a Member was, and when they moved (FR-037). */
export const cityChangeRowSchema = z.object({
  id: z.string().uuid(),
  from: cityRefSchema.nullable(),
  to: cityRefSchema,
  changedAt: z.string(),
})
export const cityChangeListSchema = z.object({
  changes: z.array(cityChangeRowSchema),
  nextCursor: z.string().nullable(),
})
export type CityChangeRow = z.infer<typeof cityChangeRowSchema>

// ---------------------------------------------------------------------------
// Merchant organisations
// ---------------------------------------------------------------------------

export const CITY_AUTHORISATIONS = Object.freeze(['pending', 'authorised', 'declined'] as const)
export type CityAuthorisation = (typeof CITY_AUTHORISATIONS)[number]

/** An organisation's standing with one city. `decidedBy` is never exposed to a Merchant. */
export const organisationCitySchema = z.object({
  city: cityRefSchema,
  status: z.enum(CITY_AUTHORISATIONS),
  requestedAt: z.string(),
  decidedAt: z.string().nullable(),
  /** Offers that currently hold the city (0 unless authorised). */
  activeOfferCount: z.number().int().min(0),
  /** Owner only: managers and staff accounts the city is assigned to. Empty for everyone else. */
  assignedManagerIds: z.array(z.string().uuid()),
})
export type OrganisationCity = z.infer<typeof organisationCitySchema>
export const organisationCityListSchema = z.object({ cities: z.array(organisationCitySchema) })

export const ORGANISATION_ROLES = Object.freeze(['owner', 'manager', 'staff'] as const)
export type OrganisationRole = (typeof ORGANISATION_ROLES)[number]

/** Owner only. A Staff account has Manager authority throughout (clarification 2026-12-10). */
export const teamMemberSchema = z.object({
  id: z.string().uuid(),
  displayName: z.string().nullable(),
  role: z.enum(ORGANISATION_ROLES),
  /** Assigned cities (managers and staff); empty for an owner. */
  cityIds: z.array(citySlugSchema),
})
export type TeamMember = z.infer<typeof teamMemberSchema>
export const teamListSchema = z.object({ team: z.array(teamMemberSchema) })

export const requestCityBodySchema = z.object({ cityId: citySlugSchema }).strict()

/**
 * An Owner asks for several cities in one action (feature 050 follow-up, FR-026).
 *
 * At least one: unlike `assignCitiesBodySchema`, where an empty list means "none", asking for nothing is a
 * mistake worth naming. A repeated id is refused rather than ignored, so a client that doubles one is seen.
 * It is the single request's body with a list, kept as its own route: app builds already in the field send
 * `requestCityBodySchema` and must keep working.
 */
export const requestCitiesBodySchema = z
  .object({
    cityIds: z
      .array(citySlugSchema)
      .min(1)
      .max(250)
      .refine((ids) => new Set(ids).size === ids.length, { message: 'cityIds must not repeat' }),
  })
  .strict()
export type RequestCitiesBody = z.infer<typeof requestCitiesBodySchema>

/**
 * What a several-city request did: the rows it created or moved back to `pending` (`requested`), and the
 * cities it left alone because they were already on their way (`skipped`). A `declined` city is never
 * skipped; asking again is what moves it back to `pending`.
 *
 * `currentStatus`, not `status`: this is the word the single route's 409 carries as a problem extension,
 * where `status` would be dropped because it is the problem's own HTTP status member (CLAUDE.md), and
 * the two answers say the same thing in the same word.
 */
export const requestCitiesResultSchema = z.object({
  requested: z.array(organisationCitySchema),
  skipped: z.array(z.object({ cityId: citySlugSchema, currentStatus: z.enum(['pending', 'authorised']) })),
})
export type RequestCitiesResult = z.infer<typeof requestCitiesResultSchema>

/** `cityIds` replaces the set; at most one per city, so a repeated id is refused rather than ignored. */
export const assignCitiesBodySchema = z
  .object({
    cityIds: z
      .array(citySlugSchema)
      .max(250)
      .refine((ids) => new Set(ids).size === ids.length, { message: 'cityIds must not repeat' }),
  })
  .strict()

/** The cities an offer carries: at least one (a published offer cannot have none), no repeats. */
export const offerCityIdsSchema = z
  .array(citySlugSchema)
  .min(1)
  .max(250)
  .refine((ids) => new Set(ids).size === ids.length, { message: 'cityIds must not repeat' })

/** Staff queue row. `organisationName` is the display name, never the legal name. */
export const cityRequestRowSchema = z.object({
  organisationId: z.string().uuid(),
  organisationName: z.string(),
  city: cityRefSchema,
  status: z.enum(CITY_AUTHORISATIONS),
  requestedAt: z.string(),
})
export type CityRequestRow = z.infer<typeof cityRequestRowSchema>
export const cityRequestListSchema = z.object({
  items: z.array(cityRequestRowSchema),
  nextCursor: z.string().nullable(),
})

export const cityDecisionBodySchema = z.object({ decision: z.enum(['authorised', 'declined']) }).strict()
export type CityDecision = z.infer<typeof cityDecisionBodySchema>['decision']

/**
 * What `city-already-requested` and `city-request-decided` carry: the standing the row is in now. Named
 * `currentStatus`, never `status`, because `status` is the problem's own HTTP status member and an
 * extension cannot override a standard member (it would be silently dropped).
 */
export type CityRequestStatusExtensions = { currentStatus: CityAuthorisation }

/** An active offer named by a refused removal (at most 20). */
export const blockingOfferSchema = z.object({ id: z.string().uuid(), title: z.string() })
export type BlockingOffer = z.infer<typeof blockingOfferSchema>
export type CityHasActiveOffersExtensions = { offers: BlockingOffer[] }
