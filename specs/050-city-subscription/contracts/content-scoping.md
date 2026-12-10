# Contract: content scoping

Every existing endpoint the city rule changes, and how. The rule for a **Member** is the same everywhere: an item is visible only if it carries the Member's current city (`principal.cityId`, read from the database at the gate on each request). Anything else answers exactly like an absent id, with the same status, body and headers, so it also holds for a direct link, an old notification and a guessed uuid (FR-010).

Accounts that are not Members (merchant, partner, staff) have no city, are never limited to one, and may narrow by an optional `cityId` (FR-030). Nothing in this document changes what a non-Member can reach, except that items carry a city label.

New response keys are declared in each route's Zod schema, or the server drops them (CLAUDE.md, feature 037).

## Wire shapes that change (`@gwc/contracts`)

| Type | Change |
|---|---|
| `ThreadPost` (`threads.ts`) | `+ city: CityRef \| null` (null only for a post that pre-dates the feature, which only its author reaches). For a quoted post that is no longer visible, nothing changes: still the tombstone `{ unavailable: true }`. |
| `ListingSummary`, `ListingDetail` (`marketplace.ts`) | `+ city: CityRef \| null`. `null` only for a draft that has never been published. |
| `OfferSummary`, `OfferDetail` (`offers.ts`) | `+ cities: CityRef[]` (at least one for a published offer). |
| `StaffListingRow` and the staff Threads row | `+ city: CityRef \| null` (`null` for content that pre-dates this feature, see below). |
| `Redemption` (history row) | `+ cities: CityRef[]` of the offer, informational; the history itself is not filtered (FR-016). |

`CityRef` is `{ id, name, countryName }` from [member-city-api.md](./member-city-api.md).

## Threads (member, `/threads/*`)

All read routes already go through `VISIBLE_POST`, which gains the city clause (research R6). The own-post fragment `VISIBLE_OWN_POST` is used in exactly the three places marked **own**.

| Route | Behaviour for a Member in city C |
|---|---|
| `GET /threads/feed` | Only posts labelled C, both tabs. |
| `GET /threads/members/:id/posts` | Another Member's profile tabs show only their posts labelled C (so a profile can be empty of posts that exist elsewhere). **Own** (`:id` is the viewer): every post of theirs, any city, each with its label. |
| `GET /threads/posts/:id` | A post labelled C: as today, with its replies labelled C. **Own**: the author may open their own post from any city; its replies and quotes are those of *that post's* city ("the thread as it stands in that city"), and are read-only in the sense that a reply or quote cannot be written from outside the post's city. Anyone else, any other city: the standard 404. |
| `GET /threads/posts/:id/quotes`, `…/likes` | Same rule as the post they hang from; filtered per item. |
| `POST /threads/posts` | The label is the author's current city, applied in the transaction under `FOR SHARE` (R7). The body has **no** city field: a client sending one gets `400 validation-failed` (the schema is strict). A reply or quote of a post the author cannot see in their own city is refused as today (the 404 from `loadVisiblePostRow`). |
| `DELETE /threads/posts/:id` | **Own**: the author may delete from any city (FR-013). Anyone else: 404. |
| `POST /threads/posts/:id/report` | Only for a post visible to the reporter (so city-scoped). |
| `GET /threads/activity`, `…/unread` | Computed through `VISIBLE_POST`: interactions on posts of a city the Member has left stop appearing (settled with the owner, 2026-12-10; research R6). |
| `PUT/DELETE /threads/follows/:id` | Unchanged: following is a relation between Members and is not city-bound. A follow of a Member in another city simply shows none of their posts. |
| Mentions, search | Resolve only against visible posts. |

There is **no route** to edit a post, and none is added.

`tests/threads/` gains: a Member in C never sees, quotes, replies to, likes or reports a post of D, through any of the routes above (each with the standard-404 comparison and a same-city counter-assertion); an author who has moved from D to C sees their D posts only through the three **own** doors; a conversation never mixes cities; and a source scan fails if a query in `threads/application/` uses neither `VISIBLE_POST` nor `VISIBLE_OWN_POST`.

## Marketplace (member, `/marketplace/*`)

| Route | Behaviour |
|---|---|
| `GET /marketplace/listings` (incl. `q`, filters, keyset cursor) | Only `active` listings labelled C. `q` stays in the controller's `RESERVED` set and is ANDed on after the city rule. |
| `GET /marketplace/listings/:id` | Labelled C, or **own** (any state, any city: the owner reaches their own sold, expired, withdrawn and draft items, FR-014). Anyone else: the standard 404. A listing that has no city is the exception to "another city answers like absent": a never-published draft carries none to compare and answers `410` as it always did, the same for every viewer, and a live listing with none (it pre-dates the feature) answers 404 to everyone but its owner. |
| `GET /marketplace/mine`, `GET /marketplace/mine/:id` | Every state, every city, each with its label. |
| `POST /marketplace/listings` | `publish: true` (the default) labels the listing with the owner's current city; `publish: false` leaves it a draft with no city. No city field in the body. |
| `PATCH /marketplace/listings/:id` | Owner only, as today. `published: true` on a `draft` or `expired` item labels it with the owner's **current** city (it may differ from the old one). Any other edit leaves the label alone. A label can never be sent by the client. |
| `POST /marketplace/listings/:id/state` | Closing (sold, filled, withdrawn) is how an open record stops blocking a swap. Unchanged otherwise. |
| `POST /marketplace/listings/:id/inquire` | Only for a listing visible in the Member's city. The conversation inherits both parties' shared city by construction (the inquirer can only see listings of their own city; the owner's listing is labelled with the owner's city at publication, which can differ from the owner's *current* city only if the owner has since swapped, which an `active` listing prevents). |
| `GET /marketplace/categories` | Unchanged. It returns the static category definitions (fields, modes), with no listing data and no counts, so there is nothing in it to scope. (An earlier draft of this contract said it counted listings; it does not, found while implementing US2.) |
| `POST …/media`, `DELETE …/media/:assetId` | Owner only, unchanged. |
| `GET /marketplace/summary` and the public `/marktplatz` | Unchanged and city-agnostic: aggregate counts only, no id, title, photo, price or owner. `verify:seo` is part of the checks. |
| `GET /marketplace/terms`, `POST …/terms/accept` | Unchanged. |

Staff (`/admin/marketplace/*`): the listings page and reports gain `city` on every row and an optional `cityId` filter (FR-030). Hide, restore, remove and resolve keep their reason and audit. A restored listing returns to its previous state **with its old label**.

## Offers and redemptions (member, `/member/offers/*`)

The prefix is shared by four mounts (`/member/offers`, `/merchant/club-offers`, `/partner/club-offers`, `/admin/club-offers`), "the same for every kind of account". The city rule applies only on `/member/offers`; the others get the optional `cityId` filter.

| Route | Behaviour for a Member in city C |
|---|---|
| `GET /member/offers` | Visible offers (`VISIBLE_OFFER`) that carry C (`OFFER_IN_CITY`). A multi-city offer is one row with all its cities. |
| `GET /member/offers/categories` | Categories counted over the same set. |
| `GET /member/offers/:id` | An offer carrying C, else the standard 404. |
| `GET /member/offers/stores/:slug` | Unchanged. The store profile lists no offers (they are reached through the offer list, which is scoped), so there is nothing in it to filter, and the store page is not city-bound: it resolves for every Member. (An earlier draft said the store's offers are those carrying C; the route has no offer list. Found while implementing US2.) |
| `POST /member/offers/:id/redemptions` | Only for an offer shown to the Member under the rule above; otherwise the standard 404 (FR-016). `requestId` idempotency and the offer-row lock are unchanged. |
| `GET /member/offers/redemptions` | The Member's own history: **not** city-filtered (FR-016); each row shows the offer's cities. |
| `/merchant/club-offers`, `/partner/club-offers`, `/admin/club-offers` | Unchanged in what they return; every offer carries `cities`; `?cityId=` narrows. |

`merchant-offers.ts` (`/merchant/offers/*`) and its cities are in [merchant-cities-api.md](./merchant-cities-api.md).

## Push

| Surface | Behaviour |
|---|---|
| Offer announcement (the `offers_queue_push` trigger, unchanged) | Reaches only devices whose Member currently has one of the offer's cities, through `ELIGIBLE_DEVICE` (R10). Evaluated at dispatch, so an offer whose cities changed before `valid_from` goes to the right people. |
| `GET /push/audience`, `POST /push/campaigns/preview` (the confirm count), materialisation and the per-batch re-check | Use the same fragment, so the count staff confirm equals who receives it. |
| A staff-composed push with no offer | Unchanged: not city-bound (the spec has no staff city targeting). |
| Tapping an old notification after a swap | The deep link resolves through the routes above: the offer is the standard 404 from the new city. The app shows its usual "not available" state and nothing else about it. |

## Messaging (`/messages/*`)

Unchanged in code. A conversation about a listing is created only through `inquire` (city-scoped above), so both participants shared a city when it began. After either swaps, the conversation stays readable by both (spec Assumptions: conversations are unaffected by a swap); the *listing card* in the thread follows the listing's own visibility, so a listing from a city the reader has left shows as unavailable, not as its content.

## Members, profiles and everything else

| Surface | Behaviour |
|---|---|
| `/profile/*`, `/auth/me`, `/member/devices/*` | Unchanged. `/auth/me` is **not** extended: the app and the console learn the city only from `GET /member/city` and the gate, so the city has one source. |
| `/admin/members/*` | Gains `GET /admin/members/:id/city-changes` ([member-city-api.md](./member-city-api.md)). The members list gets no city column in this feature. |
| Public pages, `/marktplatz`, landing strip, sitemap, `/r/<code>` | Unchanged. A Member with no city is the signed-out landing page (the gate runs in `peekViewer`). |
| Events (`/member/events`) | **Not city-scoped.** The spec scopes Threads, Marketplace and Store Offers only. |

## Content from before launch (research R13)

Posts and listings that predate the migration have `city_id IS NULL`, so no Member's city matches them: they are visible to **no Member** (every city predicate is false for NULL), and to staff as `city: null`. Offers that predate it have no `offer_cities` row and are likewise invisible to Members until their Merchant gives them cities and publishes again; the deferred trigger means such an offer cannot be re-published without them. Nothing is deleted.

## Checks that prove it

- **Indistinguishable 404**: the existing ownership suites (`tests/marketplace/ownership.test.ts`, `tests/offers/ownership.test.ts`, which compare status, body and headers against an absent id) gain a cross-city case for each of: a post, a listing, an offer, a store's offer, a redemption attempt; Threads gets the same comparison in a new `tests/threads/city-scope.test.ts`.
- **One test per door** in the tables above, each pairing the refusal with a same-city success.
- `tests/push/audience.test.ts`: the count, the materialised set and the re-check agree for an offer in two cities with Members in three.
- `tests/seo/*` and `npm run -w server verify:seo`: byte-for-byte unchanged public output.
- `bench:feed`, `bench:search` before and after, both for a spread population and the worst case (everyone in one city), against SC-009.
