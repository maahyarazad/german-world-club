# Contract: Merchant cities

Covers an organisation's standing per city, the Super Admin's decisions, Manager assignments, removal, and the cities an offer carries. Types in `@gwc/contracts/cities` (organisation side) and `@gwc/contracts/offers` (the offer shape); problem types in `errors.ts`.

An organisation's *Owner*, *Manager* and (third role) *Staff* are the existing `organisation_role` values. **A Staff account has Manager authority throughout** (spec clarification, 2026-12-10): every rule below that says Manager applies to both the `manager` and `staff` roles, and the Team screen lists both. Role is read from the signed-in `organisation_users` row at request time, never from the token.

## Shared types

```ts
type CityAuthorisation = 'pending' | 'authorised' | 'declined';

interface OrganisationCity {
  city: CityRef;
  status: CityAuthorisation;
  requestedAt: string;
  decidedAt: string | null;          // null while pending
  activeOfferCount: number;          // offers that currently hold the city (0 unless authorised)
  assignedManagerIds: string[];      // Owner only (managers and staff); empty for others
}

interface TeamMember {               // Owner only
  id: string;
  displayName: string | null;
  role: 'owner' | 'manager' | 'staff';
  cityIds: CityId[];                 // assigned cities (managers); empty otherwise
}

interface CityRequestRow {           // staff queue
  organisationId: string;
  organisationName: string;          // the public/display name, never legal_name
  city: CityRef;
  requestedAt: string;
}
```

A decision's *who* is never returned to a Merchant. `decidedBy` stays in the table and the audit log.

## Merchant routes (audience `merchant`)

Role rules are enforced by the handler against the loaded `organisation_users` row. A wrong role is the same `403 insufficient-permission` the platform already gives for a role refusal on its other merchant routes. An Owner of another organisation never sees this organisation's rows: scope comes from the principal, never from the request (CLAUDE.md, reports).

| Method and path | Who | Purpose | Success |
|---|---|---|---|
| `GET /merchant/city-catalogue` | any merchant user | The 250 cities, for the request picker. Same body as the Member's. | 200 `{ cities: City[] }` |
| `GET /merchant/cities` | any merchant user | The organisation's standing per city. | 200 `{ cities: OrganisationCity[] }` ordered by status then name. An Owner sees every status. A Manager or Staff user sees only the `authorised` cities assigned to them, with no `assignedManagerIds`. |
| `POST /merchant/cities` | Owner | Request a city. Body `{ cityId }`. Creates a `pending` row, or moves a `declined` one back to `pending`. | 201 `OrganisationCity` (200 when it moved a declined row) |
| `POST /merchant/cities/requests` | Owner | Request several cities at once (follow-up, FR-026). Body `{ cityIds }`: at least 1 and at most 250, no repeats. Each city gets a `pending` row, or a `declined` one is moved back to `pending`; a city that is already `pending` or `authorised` is skipped and reported. | 201 `RequestCitiesResult` when at least one row was created or moved, 200 when every city was skipped |
| `DELETE /merchant/cities/:cityId` | Owner | Remove a city: cancels a pending request, clears a declined one, or removes an authorised one **if no active offer holds it**. | 204 |
| `GET /merchant/team` | Owner | The organisation's users and their assigned cities. | 200 `{ team: TeamMember[] }` |
| `PUT /merchant/team/:userId/cities` | Owner | Replace a Manager's or Staff account's assigned cities. Body `{ cityIds: CityId[] }` (at most 250, no repeats). Idempotent. | 200 `TeamMember` |

> **Why `currentStatus` and not `status`** (found while implementing): `status` is the problem's own HTTP status
> member, and an extension member cannot override a standard one, so a field named `status` would be dropped
> from the response without an error. Any extension added to a problem must avoid `type`, `title`, `status`,
> `detail` and `instance`.

### `POST /merchant/cities` refusals

| Condition | Status | `type` |
|---|---|---|
| `cityId` not in the catalogue | 422 | `city-unknown` |
| The city is already `pending` or `authorised` for this organisation | 409 | `city-already-requested` (extension `currentStatus`) |
| Caller is not an Owner | 403 | `insufficient-permission` |

A pending or authorised duplicate cannot exist, by primary key. A race between two requests surfaces as the unique violation and answers the same 409.

### `POST /merchant/cities/requests` (several cities at once)

The existing single `POST /merchant/cities` is unchanged: app builds already in the field use it, and the web page keeps it for
the per-row "Request again" on a declined city. The web portal and the new app build use this one for the Owner's selection.

```ts
type RequestCitiesBody = { cityIds: CityId[] }                    // strict; 1..250; a repeated id is a 400
type RequestCitiesResult = {
  requested: OrganisationCity[]                                  // rows this call created or moved back to pending
  skipped: { cityId: CityId; currentStatus: 'pending' | 'authorised' }[]   // already on their way: nothing written
}
```

Rules, decided once and tested in `server/tests/merchant-cities/request-many.test.ts`:

- **Validation is all-or-nothing, state is not.** An id that is not in the catalogue refuses the whole request, `422 city-unknown` with extension `cityIds` listing the unknown ones, and nothing is written. A city that is already `pending` or `authorised` is *not* an error: it is returned in `skipped` and the other cities are still requested, so a repeated or half-stale selection is harmless (a double click, a lost response, a second tab).
- **One transaction, rows written in sorted city-id order**, so two overlapping requests from the same organisation (for example `[A, B, C]` and `[C, B, A]`) cannot deadlock; the loser's overlapping cities simply come back in `skipped`.
- **Audit:** one `merchant-city_requested` entry per city created or moved back to `pending`, in the same transaction, with `organisationId` and `cityId` as for the single route, and none for a skipped city. A seeded or later history therefore still has exactly one request entry per standing.
- **Who:** Owner only, from the role the database holds on this request (`403 insufficient-permission` otherwise, nothing written). The organisation comes from the principal, never the body.
- **Decisions stay per city.** The Super Admin queue lists each requested city as its own row and decides it alone (FR-027). There is no bulk decision in this follow-up.
- Same posture as the single route (`merchant` audience, write bucket), and the response is `private, no-store` like every `/merchant/cities*` path.

### `DELETE /merchant/cities/:cityId` refusals

| Condition | Status | `type` | Extensions |
|---|---|---|---|
| The organisation has no row for that city | 404 | `not-found` (indistinguishable from any absent id) | none |
| An active offer holds the city | 409 | `city-has-active-offers` | `offers: { id, title }[]`, at most 20 (FR-033: "name the active offers that hold it") |

An offer is *active* while `state = 'published' AND now() < valid_until` (research R16). Removal also ends every Manager assignment for the city (FR-034), in the same statement by `ON DELETE CASCADE`. It is audited as `merchant-city_removed` with the number of assignments ended, and inactive offers keep their city rows as history.

### `PUT /merchant/team/:userId/cities` refusals

| Condition | Status | `type` |
|---|---|---|
| `userId` is not in the caller's organisation | 404 | `not-found` |
| The user is an Owner (who already has every authorised city) | 422 | `city-not-assignable` (extension `reason: 'owner'`) |
| Any `cityId` is not `authorised` for the organisation | 422 | `city-not-assignable` (extension `reason: 'not-authorised'`, `cityIds: [...]`) |

Cities currently on the Manager and absent from the new list are unassigned; the Manager's existing offers keep their city labels (spec edge case), and the Manager can no longer edit an offer unless every city on it is still in their set (R15).

## Offers: the cities an offer carries

Offer create and update accept and return cities; the authoring rule is decided once, in `checkOfferCities` (with `assertMayChange` and `editableOffers` over the same predicate; R15), called by create, update and publish.

| Route | Change |
|---|---|
| `POST /merchant/offers` | Body gains `cityIds: CityId[]` (1 to 250). **Required**. A client built before this feature omits it and gets `400 validation`; the Merchant clients ship in the same release. |
| `PATCH /merchant/offers/:id` | Body gains optional `cityIds`. Present means *replace the set*. `version` is required as today; a stale one is still 409 `conflict`. |
| `POST /merchant/offers/:id/publish` | Refused with `422 offer-city-required` if the offer has no city. |
| `GET /merchant/offers` (there is no `GET /merchant/offers/:id`; the editors work from the list) | Each offer gains `cities: CityRef[]`. A Manager sees every offer of the organisation, with all its cities (viewing is not city-limited), but `canEdit` is false for one they may not change. |
| `GET /merchant/categories` | Unchanged. |

Refusals on create, update and publish, in this order:

| # | Condition | Status | `type` | Extensions |
|---|---|---|---|---|
| 1 | Any `cityId` not in the catalogue | 422 | `city-unknown` | `cityIds` |
| 2 | Any `cityId` not `authorised` for the organisation (pending, declined or never requested) | 422 | `city-not-authorised` | `cityIds` |
| 3 | The caller is a Manager or Staff and any `cityId` is outside their assigned set (an unassigned account has an empty set) | 403 | `city-not-assigned` | `cityIds` |
| 4 | Editing an existing offer whose **current** cities are not all in the caller's set (Manager or Staff) | 403 | `city-not-assigned` | `cityIds` (the ones that block) |
| 5 | Publishing, or leaving the set empty | 422 | `offer-city-required` | none |

Check 2 is also the database's (the deferred trigger), so a bypassed route, an ad-hoc `UPDATE` or a race with a removal cannot leave a published offer in an unauthorised city (FR-028). The application's checks exist to give a precise answer before commit; the trigger is the guarantee.

The staff offer routes that edit a merchant's offer (`PUT /admin/offers/:id/main-media`) are unchanged: they do not change cities.

## Staff routes (audience `staff`)

Posture: module `merchant_offers`, flag `edit` for decisions and removal, `read` for the queue, each narrowed in the handler to Super Admin, as `GET /admin/dashboard/figures` and the offer main-media door already do (the posture vocabulary has no "superadmin only"). A non-superadmin with the grant is refused `403 insufficient-permission` and the refusal is audited. None is `anyStaff`.

| Method and path | Purpose | Success |
|---|---|---|
| `GET /admin/city-catalogue` | The catalogue, for staff list filters. | 200 `{ cities: City[] }` |
| `GET /admin/merchant-cities?status=pending&cursor=` | The queue. `status` is `pending` (default), `authorised` or `declined`. Keyset paged oldest first. | 200 `{ items: CityRequestRow[], nextCursor }` |
| `PUT /admin/merchant-cities/:organisationId/:cityId/decision` | Body `{ decision: 'authorised' \| 'declined' }`. | 200 `CityRequestRow` with the new status |
| `DELETE /admin/merchant-cities/:organisationId/:cityId` | Remove an authorised city. | 204 |

Refusals:

| Route | Condition | Status | `type` |
|---|---|---|---|
| decision | No such row | 404 | `not-found` |
| decision | The row is not `pending` | 409 | `city-request-decided` (extension `currentStatus`) |
| removal | No such row, **or the row is not `authorised`** (a pending request is declined through the decision route; a declined one is the Owner's to clear) | 404 | `not-found` |
| removal | An active offer holds the city | 409 | `city-has-active-offers` (same extension as the Owner's) |

A decision is a conditional update (`WHERE status = 'pending'`), so two Super Admins deciding at once produce one decision and one `409`. It records `decided_by` and `decided_at` (FR-027), and is audited as `merchant-city_authorised` / `merchant-city_declined` with `organisationId` and `cityId`. A decline carries no reason in this feature (the spec asks for none).

There is no staff route to *request* a city on an organisation's behalf, and no staff route to assign Managers or Staff: both are the Owner's, by design (FR-026, FR-031).

## Audit and logging

New entries: `merchant-city_requested`, `.authorised`, `.declined`, `.removed`, `merchant-team.cities-changed`. The detail keys `organisationId`, `cityId`, `cityIds`, `assignmentsEnded` are added to `SAFE_DETAIL_KEYS` in the same change (an allowlist silently strips anything else). Entries are written **inside the transaction** (`auditInTransaction`), unlike the module's other audits: an assignment or a removal that committed without its entry, or the reverse, is the worse outcome for a record of who may author where. No log line carries a person's name.

## Problem types added to `@gwc/contracts/errors`

| Constant | `type` | Status |
|---|---|---|
| `CITY_ALREADY_REQUESTED` | `city-already-requested` | 409 |
| `CITY_REQUEST_DECIDED` | `city-request-decided` | 409 |
| `CITY_HAS_ACTIVE_OFFERS` | `city-has-active-offers` | 409 |
| `CITY_NOT_ASSIGNABLE` | `city-not-assignable` | 422 |
| `CITY_NOT_AUTHORISED` | `city-not-authorised` | 422 |
| `CITY_NOT_ASSIGNED` | `city-not-assigned` | 403 |
| `OFFER_CITY_REQUIRED` | `offer-city-required` | 422 |

`city-unknown` is shared with the Member's contract.

## Checks that prove it

`tests/merchant-cities/` (new): request, re-request after decline, duplicate; decision and two simultaneous decisions; each removal outcome including the offers named; assignment replace and its refusals; the authoring matrix (Owner; Manager and Staff each in and out of their set, and with no assignment at all; an offer spanning an assigned and an unassigned city); a published offer cannot be left in an unauthorised city by a direct SQL write; a publish racing a removal. Posture and matrix tests for every route. The no-PII scan for the staff queue (organisation display name only).
