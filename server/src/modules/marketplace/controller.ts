import { PROBLEMS } from '@gwc/contracts/errors'
import { CATEGORY_DEFS } from '@gwc/contracts/marketplace'
import { query } from '../../db/query.ts'
import {
  createListing, currentTermsVersion, TermsNotAcceptedError, DetailsInvalidError,
  QuotaExceededError, ListingModeNotAllowedError,
} from './application/create.ts'
import { browseListings, findVisibleListing, UnknownFilterError } from './application/browse.ts'
import { attachMedia, detachMedia, mediaForListings } from './application/media.ts'
import {
  inquire, ListingNotFoundError, ListingNotInquirableError, SelfInquiryError,
} from '../messaging/application/inquire.ts'
import { notifyAfterCommit } from '../messaging/application/converse.ts'
import { getMarketplaceSummary } from './application/summary.ts'
import {
  editListing, transitionState, myListings, ownListing,
  ListingNotFoundError as ManageNotFoundError, InvalidTransitionError,
  DetailsInvalidError as ManageDetailsInvalidError,
} from './application/manage.ts'
import {
  reportListing, ListingNotFoundError as ReportListingNotFoundError,
  AlreadyReportedError, ReasonRequiredError,
} from './application/moderate.ts'
import { ownerFlags } from './application/editable.ts'
import type { GwcReply, GwcRequest } from '../../types/handlers.ts'
import type { GwcApp } from '../../app.ts'
import type { CreateListingRequest } from '@gwc/contracts/marketplace'
import type { MediaItem } from './application/media.ts'

/**
 * Request and reply shaping for the marketplace. Every rule lives in
 * `application/`; this pulls plain data off `request` and puts plain data on
 * `reply` (feature 006's split).
 */
export function createMarketplaceController(app: GwcApp) {
  return {
    create: async (request: GwcRequest, reply: GwcReply) => {
      const principal = request.principal!
      try {
        // The route's Zod schema validates this shape today. After feature
        // 007 Phase 6 removes that schema the cast is an assertion the runtime
        // does not check — which is why validateDetails() and the CHECK
        // constraints in 019_marketplace.sql do the real work.
        const body = request.body as CreateListingRequest
        const listing = await createListing(app, {
          ...body,
          memberId: String(principal.id),
          requestId: request.id,
          signal: request.deadlineSignal,
        })
        return reply.code(201).send(toListingResponse(listing))
      } catch (err) {
        if (modeNotAllowed(err, request, reply)) return reply
        if (err instanceof TermsNotAcceptedError) {
          return reply.code(400).send({
            ...PROBLEMS.VALIDATION_FAILED,
            detail: `The current marketplace terms (${err.currentVersion}) must be accepted before posting.`,
            instance: request.url,
          })
        }
        if (err instanceof QuotaExceededError) {
          // 422, never 429. A 429 means "retry later and it will work"; a
          // quota means retrying changes nothing until the member withdraws
          // something, and a client shown 429 would retry forever.
          return reply.code(PROBLEMS.QUOTA_EXCEEDED.status).send({
            ...PROBLEMS.QUOTA_EXCEEDED,
            detail: `Listing quota reached: ${err.used} of ${err.limit} in use.`,
            instance: request.url,
          })
        }
        if (err instanceof DetailsInvalidError) {
          return reply.code(400).send({
            ...PROBLEMS.VALIDATION_FAILED,
            detail: err.problems.map((p) => `${p.field} ${p.reason}`).join('; '),
            // Structured, so a client can mark the refused fields without
            // parsing `detail` — clients branch on data, never on prose.
            problems: err.problems.map((p) => ({ field: p.field, reason: p.reason })),
            instance: request.url,
          })
        }
        throw err
      }
    },

    browse: async (request: GwcRequest, reply: GwcReply) => {
      const q = (request.query ?? {}) as Record<string, string>
      const limit = boundedLimit(q.limit)

      try {
        const cursor = q.cursor ? decodeCursor(q.cursor) : null
        const detail = Object.fromEntries(
          Object.entries(q).filter(([k]) => !RESERVED.has(k)),
        )

        const { rows, hasMore } = await browseListings(app, {
          viewerId: String(request.principal!.id),
          category: q.category as never,
          mode: q.mode,
          limit,
          cursor,
          detail,
          q: q.q,
          signal: request.deadlineSignal,
        })

        // One query for the whole page, not one per listing: the index shows
        // a thumbnail for every row, and N+1 here is the difference between a
        // browse page and a browse outage.
        const media = await mediaForListings(app, rows.map((r) => String(r.id)),
          { signal: request.deadlineSignal })

        const last = rows[rows.length - 1]
        return reply.send({
          items: rows.map((r) => toListingResponse(r, media.get(String(r.id)) ?? [])),
          nextCursor: hasMore && last ? encodeCursor(last.created_at, String(last.id)) : null,
        })
      } catch (err) {
        if (err instanceof UnknownFilterError) {
          return reply.code(400).send({
            ...PROBLEMS.VALIDATION_FAILED, detail: err.message, instance: request.url,
          })
        }
        throw err
      }
    },

    findOne: async (request: GwcRequest, reply: GwcReply) => {
      const { id } = request.params as { id: string }
      const { row, state } = await findVisibleListing(app, id, {
        viewerId: String(request.principal!.id), signal: request.deadlineSignal,
      })

      if (row) {
        const media = await mediaForListings(app, [String(row.id)],
          { signal: request.deadlineSignal })
        return reply.send(toListingResponse(row, media.get(String(row.id)) ?? []))
      }

      // §12 rule 13: never a 200 carrying fallback content. `gone` for a
      // listing that existed and stopped being visible, `not found` for one
      // that never did — the distinction a member can act on.
      const problem = state ? PROBLEMS.GONE : PROBLEMS.NOT_FOUND
      return reply.code(problem.status).send({ ...problem, instance: request.url })
    },

    inquire: async (request: GwcRequest, reply: GwcReply) => {
      const principal = request.principal!
      const { id } = request.params as { id: string }
      const { body } = request.body as { body: string }

      try {
        const result = await inquire(app, {
          listingId: id,
          inquirerId: String(principal.id),
          body,
          signal: request.deadlineSignal,
        })

        // Persisted. Only now is anyone told (Technology Baseline ordering).
        await notifyAfterCommit(app, {
          conversationId: result.conversationId,
          messageId: String(result.message.id),
          senderId: String(principal.id),
        })

        return reply.code(201).send({
          conversationId: result.conversationId,
          created: result.created,
          message: {
            id: result.message.id,
            conversationId: result.message.conversation_id,
            senderId: result.message.sender_id,
            body: result.message.body,
            createdAt: result.message.created_at,
          },
        })
      } catch (err) {
        if (err instanceof ListingNotFoundError) {
          return reply.code(PROBLEMS.NOT_FOUND.status).send({
            ...PROBLEMS.NOT_FOUND, instance: request.url,
          })
        }
        if (err instanceof ListingNotInquirableError) {
          // 410, not 404: the listing existed and stopped accepting enquiries.
          // Existing conversations about it stay readable (FR-027), so "gone"
          // describes the enquiry route, not the correspondence.
          return reply.code(PROBLEMS.GONE.status).send({
            ...PROBLEMS.GONE, detail: err.message, instance: request.url,
          })
        }
        if (err instanceof SelfInquiryError) {
          return reply.code(400).send({
            ...PROBLEMS.VALIDATION_FAILED, detail: err.message, instance: request.url,
          })
        }
        throw err
      }
    },

    // ---- Managing your own listings (US3) -----------------------------------
    //
    // Every refusal here is 404, never 403 — see manage.ts's module doc. The
    // three "not yours" shapes (edit, state, expiry) all funnel through the
    // same mapping so a future fourth cannot forget it.

    edit: async (request: GwcRequest, reply: GwcReply) => {
      const principal = request.principal!
      const { id } = request.params as { id: string }
      const body = request.body as Record<string, unknown>

      try {
        const listing = await editListing(app, {
          listingId: id,
          ownerId: String(principal.id),
          version: String(body.version),
          published: body.published as boolean | undefined,
          title: body.title as string | undefined,
          body: body.body as string | undefined,
          category: body.category as never,
          details: body.details as never,
          features: body.features as string[] | undefined,
          contactMethod: body.contactMethod as string | undefined,
          // The key goes in only when the request carried it, and `null` is
          // kept as `null`: SENDING null clears the expiry (FR-030), leaving
          // the key out leaves it alone, and `editListing` tells them apart
          // with `'expiresAt' in input`.
          ...('expiresAt' in body ? { expiresAt: body.expiresAt as string | null } : {}),
          signal: request.deadlineSignal,
        })

        return reply.send(toOwnerResponse(listing))
      } catch (err) {
        return manageErrorOrThrow(err, request, reply)
      }
    },

    setState: async (request: GwcRequest, reply: GwcReply) => {
      const principal = request.principal!
      const { id } = request.params as { id: string }
      const { state } = request.body as { state: string }

      try {
        const result = await transitionState(app, {
          listingId: id,
          ownerId: String(principal.id),
          to: state,
          signal: request.deadlineSignal,
        })
        return reply.send({ id: result.id, state: result.state, stateChangedAt: result.state_changed_at })
      } catch (err) {
        return manageErrorOrThrow(err, request, reply)
      }
    },

    mine: async (request: GwcRequest, reply: GwcReply) => {
      const principal = request.principal!
      const rows = await myListings(app, { ownerId: String(principal.id), signal: request.deadlineSignal })
      // The leading photo for each row (feature 047), ready derivatives only.
      const media = await mediaForListings(app, rows.map((r) => String(r.id)), { signal: request.deadlineSignal })
      return reply.send({ items: rows.map((r) => toOwnerResponse(r, media.get(String(r.id)) ?? [])) })
    },

    /** The owner's whole listing in any state: what the edit form prefills from. */
    mineOne: async (request: GwcRequest, reply: GwcReply) => {
      const principal = request.principal!
      const { id } = request.params as { id: string }
      try {
        const { row, features, media } = await ownListing(app, {
          listingId: id, ownerId: String(principal.id), signal: request.deadlineSignal,
        })
        return reply.send({ ...toOwnerResponse(row, media), features })
      } catch (err) {
        return manageErrorOrThrow(err, request, reply)
      }
    },

    // ---- Reporting (US4) -----------------------------------------------------

    report: async (request: GwcRequest, reply: GwcReply) => {
      const principal = request.principal!
      const { id } = request.params as { id: string }
      const { reason } = request.body as { reason: string }

      try {
        const created = await reportListing(app, {
          listingId: id,
          reporterId: String(principal.id),
          reason,
          signal: request.deadlineSignal,
        })
        return reply.code(201).send({ id: created.id, state: created.state })
      } catch (err) {
        if (err instanceof ReportListingNotFoundError) {
          return reply.code(PROBLEMS.NOT_FOUND.status).send({ ...PROBLEMS.NOT_FOUND, instance: request.url })
        }
        if (err instanceof AlreadyReportedError || err instanceof ReasonRequiredError) {
          return reply.code(400).send({
            ...PROBLEMS.VALIDATION_FAILED, detail: err.message, instance: request.url,
          })
        }
        throw err
      }
    },

    // ---- Media -------------------------------------------------------------
    //
    // Attaching is a LINK, not an upload: the bytes went through `modules/media`
    // already, which is what inspected them, stripped their metadata and
    // derived them. Nothing about that pipeline is reimplemented here.

    attachMedia: async (request: GwcRequest, reply: GwcReply) => {
      const principal = request.principal!
      const { id } = request.params as { id: string }
      const { assetId } = request.body as { assetId: string }

      const linked = await attachMedia(app, {
        listingId: id,
        ownerId: String(principal.id),
        assetId,
        signal: request.deadlineSignal,
      })
      return reply.code(201).send(linked)
    },

    detachMedia: async (request: GwcRequest, reply: GwcReply) => {
      const principal = request.principal!
      const { id, assetId } = request.params as { id: string; assetId: string }

      const result = await detachMedia(app, {
        listingId: id,
        ownerId: String(principal.id),
        assetId,
        signal: request.deadlineSignal,
      })
      return reply.send(result)
    },

    terms: async (request: GwcRequest, reply: GwcReply) => {
      const principal = request.principal!
      const version = currentTermsVersion(app)
      const { rows } = await query(
        app.pg,
        `SELECT version FROM marketplace_terms_acceptances
          WHERE member_id = $1 ORDER BY accepted_at DESC LIMIT 1`,
        [principal.id],
        { signal: request.deadlineSignal },
      )
      return reply.send({ version, acceptedVersion: rows[0]?.version ?? null })
    },

    acceptTerms: async (request: GwcRequest, reply: GwcReply) => {
      const principal = request.principal!
      const version = currentTermsVersion(app)
      // Append-only: accepting v2 keeps the v1 row, which is the record of what
      // they agreed to when they posted their earlier listings.
      await query(
        app.pg,
        `INSERT INTO marketplace_terms_acceptances (member_id, version)
         VALUES ($1, $2) ON CONFLICT DO NOTHING`,
        [principal.id, version],
        { signal: request.deadlineSignal },
      )
      return reply.send({ version, acceptedVersion: version })
    },

    /**
     * The field definitions plus the LIVE feature catalogue.
     *
     * The client's only source for the ~40 vehicle features. Hard-coding them
     * in the console would be a second home for a rule, and a retired feature
     * would keep being offered.
     *
     * No labels: the server emits no localised text, so the client keys its
     * own i18n off `key`.
     */
    categories: async (request: GwcRequest, reply: GwcReply) => {
      const { rows } = await query(
        app.pg,
        `SELECT key, grouping, position FROM vehicle_features
          WHERE retired_at IS NULL ORDER BY grouping, position, key`,
        [],
        { signal: request.deadlineSignal },
      )
      return reply.send({
        categories: Object.values(CATEGORY_DEFS),
        vehicleFeatures: rows.map((r) => ({
          key: String(r.key), group: String(r.grouping), position: Number(r.position),
        })),
      })
    },

    /**
     * Public aggregate counts (US7, FR-034, FR-035).
     *
     * The only handler in this file with `audience: 'public'`. It calls the
     * same `getMarketplaceSummary` the discovery page renders from, so the
     * JSON endpoint and the page can never disagree about what "the
     * marketplace" currently holds.
     */
    summary: async (request: GwcRequest, reply: GwcReply) => {
      const summary = await getMarketplaceSummary(app, { signal: request.deadlineSignal })
      return reply.send(summary)
    },
  }
}

// ---------------------------------------------------------------------------
// Paging
// ---------------------------------------------------------------------------

/** Bounds from contracts/marketplace-api.md. */
export const DEFAULT_LIMIT = 20
export const MAX_LIMIT = 50

/**
 * Coerce, default and bound `limit` — here, in the handler, not only in the
 * route's Zod schema.
 *
 * Feature 007 Phase 6 deletes that schema. `specs/007-typescript-migration/
 * data-model.md` §4b traced the existing campaignQuery.limit from
 * request.query into a SQL LIMIT and found that removing its schema without
 * replacing the coercion produces three regressions at once: the string "50"
 * instead of 50, `undefined` instead of the default when the parameter is
 * absent, and no upper bound at all, so `?limit=1000000` is served.
 *
 * This is the second such parameter in the codebase. All three are asserted in
 * tests/marketplace/limit.test.ts.
 */
export function boundedLimit(raw: unknown): number {
  const n = Number(raw)
  if (!Number.isFinite(n) || n < 1) return DEFAULT_LIMIT
  return Math.min(Math.floor(n), MAX_LIMIT)
}

/**
 * An opaque keyset cursor over `(created_at, id)`.
 *
 * Opaque so its shape is not a promise to clients. Unparseable is a 400, never
 * a silent reset to page one — silently restarting is how a client loops
 * forever without noticing.
 */
export function encodeCursor(createdAt: string | Date, id: string): string {
  return Buffer.from(`${new Date(createdAt).toISOString()}|${id}`).toString('base64url')
}

export function decodeCursor(raw: string): { createdAt: string; id: string } {
  const [createdAt, id] = Buffer.from(raw, 'base64url').toString('utf8').split('|')
  if (!createdAt || !id || Number.isNaN(Date.parse(createdAt))) {
    throw new UnknownFilterError('cursor')
  }
  return { createdAt, id }
}

/** Query keys that are not category-specific filters. */
// `q` (feature 042) is the text search, not a category-specific filter: left out of this set it would be
// read as a filter on a field the category does not have and answer 400 "'q' is not a filter".
const RESERVED = new Set(['category', 'mode', 'limit', 'cursor', 'q'])

/**
 * T066 — resolve the stored contact *preference* into what a reader may act on.
 *
 * A listing stores a preference and **never a value** (research.md R9).
 * Copying an email address onto a listing row would make the row a second,
 * stale, unprotected home for it, and a member tightening their settings later
 * would not retroactively protect listings already posted. So resolution
 * happens here, at render time, where the answer is always live.
 *
 * What it resolves *against* is the honest limit of this feature: §7's privacy
 * settings are not modelled — `members` has no such columns — so there is
 * nothing that could authorise releasing an address or a number, and both
 * resolve to unavailable. `platform_message` is available because US5 built the
 * messaging behind it.
 *
 * This is deliberately not a stub that emits a value "for now". An endpoint
 * that leaked a contact value before the settings existed to restrict it is the
 * exact failure R9 and FR-026 exist to prevent, and it would be invisible until
 * someone complained. When the settings land, this function gains a lookup and
 * its callers do not change.
 */
function resolveContact(preference: unknown) {
  const method = String(preference ?? 'platform_message')
  return {
    method,
    // Whether a reader can act on it now, so a client renders "Message seller"
    // rather than a dead button.
    available: method === 'platform_message',
    // Never a value. There is no field here to hold one.
    via: method === 'platform_message' ? 'inquire' : null,
  }
}

/**
 * A category that does not allow the mode — a job offer (feature 021) — is its
 * own 422 problem, distinct from permission-required and from field errors.
 * The database trigger's violation maps to the same answer, so a path that
 * skipped the application check still tells the member why. Sends and returns
 * true when it answered.
 */
function modeNotAllowed(err: unknown, request: GwcRequest, reply: GwcReply): boolean {
  const fromTrigger = typeof err === 'object' && err !== null
    && (err as { code?: string }).code === '23514'
    && (err as { constraint?: string }).constraint === 'marketplace_no_new_job_offer'
  if (!(err instanceof ListingModeNotAllowedError) && !fromTrigger) return false
  reply.code(PROBLEMS.MARKETPLACE_MODE_NOT_ALLOWED.status).send({
    ...PROBLEMS.MARKETPLACE_MODE_NOT_ALLOWED,
    detail: err instanceof ListingModeNotAllowedError
      ? err.message
      : 'Members cannot offer a job; post a job request instead.',
    instance: request.url,
  })
  return true
}

/**
 * The mapping every US3 handler shares: not-yours-or-absent is 404, an invalid
 * transition is 400, and a details failure is 400 with the field named.
 */
function manageErrorOrThrow(err: unknown, request: GwcRequest, reply: GwcReply) {
  if (modeNotAllowed(err, request, reply)) return reply
  if (err instanceof ManageNotFoundError) {
    return reply.code(PROBLEMS.NOT_FOUND.status).send({ ...PROBLEMS.NOT_FOUND, instance: request.url })
  }
  if (err instanceof InvalidTransitionError) {
    return reply.code(400).send({
      ...PROBLEMS.VALIDATION_FAILED, detail: err.message, instance: request.url,
    })
  }
  if (err instanceof ManageDetailsInvalidError) {
    return reply.code(400).send({
      ...PROBLEMS.VALIDATION_FAILED,
      detail: err.problems.map((p) => `${p.field} ${p.reason}`).join('; '),
      instance: request.url,
    })
  }
  throw err
}

/**
 * A listing as its OWNER sees it: the usual shape plus the `version` to send
 * back on the next edit and the flags that say what to offer (feature 037).
 * The flags come from `ownerFlags` — one rule, decided on the server. Nothing
 * here says who disabled a listing or why: the owner learns only `moderated`.
 */
function toOwnerResponse(row: Record<string, unknown>, media: MediaItem[] = []) {
  return {
    ...toListingResponse(row, media),
    version: row.version,
    stateChangedAt: row.state_changed_at,
    ...ownerFlags(String(row.state)),
  }
}

/** Columns named explicitly; never SELECT *. See contracts/marketplace-api.md. */
function toListingResponse(row: Record<string, unknown>, media: MediaItem[] = []) {
  return {
    id: row.id,
    category: row.category,
    mode: row.mode,
    title: row.title,
    body: row.body,
    state: row.state,
    contact: resolveContact(row.contact_method),
    // Retained alongside `contact` because clients already branch on it; it is
    // the preference, which is public, not a value.
    contactMethod: row.contact_method,
    createdAt: row.created_at,
    publishedAt: row.published_at ?? null,
    // Null means unlimited — a choice, not a missing value (FR-028).
    expiresAt: row.expires_at ?? null,
    // The city it was published in (feature 050); null for a draft that never was.
    city: row.city ?? null,
    ...(row.owner_id
      ? { owner: { id: row.owner_id, displayName: row.owner_display_name ?? null } }
      : {}),
    ...(row.details ? { details: row.details } : {}),
    media,
  }
}
