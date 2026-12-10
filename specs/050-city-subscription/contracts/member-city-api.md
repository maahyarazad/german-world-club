# Contract: the Member's city

Covers the catalogue, a Member's current city, choosing and swapping it, and the gate. Types, request and response schemas and problem types live in `packages/contracts/src/cities.ts` (new, exported as `@gwc/contracts/cities`) and `errors.ts`; the web client and the app import them, and the server serialises through them (it drops any key the schema does not declare).

Conventions used by every route here: RFC 9457 problem+json, where a problem's `type` is `https://german-world-club.com/problems/<slug>` and this document writes the slug (a few existing slugs are reused: `validation-failed`, `not-found`, `conflict`, `insufficient-permission`); clients branch on `type`, never on `detail`; the server sends facts, never sentences; every route declares its posture; a failure on the server side is `INTERNAL` with the request id.

## Shared types (`@gwc/contracts/cities`)

```ts
type CityId = string;                         // slug, e.g. "dubai-ae" (data-model: cities.id)
type CityRegion =
  | 'north-central-america' | 'latin-america-caribbean' | 'europe'
  | 'middle-east' | 'asia' | 'africa' | 'oceania';

interface City {
  id: CityId;
  name: string;            // as listed: "São Paulo", "Bali (Denpasar)"
  countryCode: string;     // ISO 3166-1 alpha-2
  countryName: string;     // as listed: "Türkiye"
  region: CityRegion;
  sortOrder: number;       // the owner's numbering, 1..250
}

interface CityRef {        // what an item carries: enough to draw a label, nothing else
  id: CityId;
  name: string;
  countryName: string;
}

type CityChangeBlockReason = 'month-used' | 'open-records';

interface OpenRecord {     // a Member's own active Marketplace listing
  id: string;
  title: string;
  category: string;        // MarketplaceCategory
}

interface MemberCity {
  city: CityRef | null;                 // null: no city yet (only ever seen on a `city: true` route)
  chosenAt: string | null;              // ISO 8601
  canChange: boolean;                   // true when city is null
  reason: CityChangeBlockReason | null; // null when canChange
  nextWindowOn: string;                 // 'YYYY-MM-DD', first of next month, UTC. Always present.
  openRecords: OpenRecord[];            // non-empty only when reason = 'open-records'
}
```

`nextWindowOn` is present even when `canChange` is true, because it is the date a swap made *now* would block the next one until, and the confirmation needs it (FR-019).

`reason` is `open-records` when both causes hold (the Member can act on one and not the other).

## Routes

All three are audience `member` with `config.auth.city: true`: they pass the approval and profiling gates and are the only routes that pass the city gate without a city.

### `GET /member/city-catalogue`

The 250 cities, ordered by `sortOrder`.

- **200** `{ cities: City[] }`. Cacheable by the client for the session; `Cache-Control: private, max-age=3600`. The list changes only by migration.
- Budget class `member-read`.

### `GET /member/city`

- **200** `MemberCity`.
- Reads the Member's row, the current month's ledger row and their active listings in one transaction, so the three facts agree with each other.
- Budget class `member-read`.

### `PUT /member/city`

Chooses a first city or swaps to another.

Request:

```ts
interface ChangeCityRequest {
  cityId: CityId;
  confirm: {
    fromCityId: CityId | null;   // what the Member was shown as their current city
    nextWindowOn: string;        // what the Member was shown as the date of the next swap
  };
}
```

`confirm` is required, `.strict()`. A first selection sends `fromCityId: null`. It is an echo of what the screen displayed, so the server can refuse a confirmation that no longer describes reality (research R12).

Order of refusals, within one transaction that locks the Member's city row (`FOR UPDATE`; a first selection takes the Member row's advisory lock instead, because there is no city row to lock):

| # | Condition | Status | Problem `type` | Extensions |
|---|---|---|---|---|
| 1 | Body fails validation | 400 | `validation-failed` | the existing shape |
| 2 | `cityId` is not in the catalogue | 422 | `city-unknown` | none |
| 3 | `cityId` equals the current city | 422 | `city-unchanged` | none |
| 4 | `confirm.fromCityId` is not the current city, or `confirm.nextWindowOn` is not today's | 409 | `city-confirmation-stale` | `current: MemberCity` (fresh facts, so the client can re-draw without another call) |
| 5 | The Member has an active listing | 409 | `city-open-records` | `openRecords: OpenRecord[]` |
| 6 | A change was already made this UTC month | 409 | `city-change-not-available` | `nextWindowOn` |

Checks 3 to 6 are skipped for a first selection except 4 (`fromCityId` must be `null`, else it is stale) and 6 is enforced by the unique constraint alone, which can only fire if a change landed between the gate and the write.

- **200** `MemberCity` (the fresh state, `canChange: false`, `reason: 'month-used'`), and the new city applies from the next request, on every device.
- A refused attempt changes nothing and uses up nothing (FR-020, FR-021, FR-024).
- Idempotent in effect: repeating the same request after success meets refusal 3 (`city-unchanged`: it already is their city, which a client that lost the first answer can read as success) and changes nothing. A *different* request built on the old screen meets refusal 4.
- Effects: `audit_log` entry `city_chosen` or `city_changed` (detail keys `cityFrom`, `cityTo`), written in the same transaction as the change, so a change never exists without its entry; `app.permissions` is **not** touched (the city is not part of the permission snapshot). Nothing is sent to the Member.
- Budget class `member-write`. Rate limit: the standard member write bucket. A quota is not a rate limit: refusal 6 is a state, not a 429.

**Concurrency (SC-005).** Ten simultaneous `PUT`s from one Member: one takes the row lock and succeeds; the rest queue on the lock, then meet refusal 4 (their `fromCityId` is stale) or, if they raced past that, the unique constraint, and answer 409. Exactly one change is recorded.

## The gate: `city-required`

| | |
|---|---|
| Problem | `403`, type `city-required` (`CITY_REQUIRED` in `@gwc/contracts/errors`), no extension members |
| When | A signed-in, approved, **profiled** Member with no `member_cities` row calls any member route that does not declare `city: true` or `onboarding: true` |
| Order | After `approval-pending` / `application-denied` / `profiling-incomplete`: those win, so the city step really comes third |
| Not applied to | Merchant, partner and staff accounts (no city); `/auth/*`; sign-out; the three routes above; every `onboarding: true` route |
| Public pages | `peekViewer` runs the same gates, so a Member with no city is shown the signed-out landing page, exactly as one who has not finished profiling is today |

A client that receives `city-required` on any request moves to its city-selection state (web: the `CITY_REQUIRED` status; app: the `city` session state). This is also how an already-signed-in Member is stopped when the feature is deployed.

## Support lookup (staff)

### `GET /admin/members/:id/city-changes`

Module `members`, flag `read`. Returns the ledger so support can say where a Member was on any date (FR-037, SC-010).

- **200** `{ changes: { id, from: CityRef | null, to: CityRef, changedAt }[] }`, newest first, cursor-paged like the other staff lists (`?cursor`).
- Nothing else of the Member is returned: no contact detail, no legal name. Another absent Member id answers the standard 404.
- Staff are not themselves gated on a city, and no other staff route returns a Member's current city: the Members list gets no city column in this feature (content-scoping.md).

## Problem types added to `@gwc/contracts/errors`

| Constant | `type` | Status |
|---|---|---|
| `CITY_REQUIRED` | `city-required` | 403 |
| `CITY_UNKNOWN` | `city-unknown` | 422 |
| `CITY_UNCHANGED` | `city-unchanged` | 422 |
| `CITY_CONFIRMATION_STALE` | `city-confirmation-stale` | 409 |
| `CITY_OPEN_RECORDS` | `city-open-records` | 409 |
| `CITY_CHANGE_NOT_AVAILABLE` | `city-change-not-available` | 409 |

The extension members (`current`, `openRecords`, `nextWindowOn`) are declared in the contracts and travel in `error.extensions`, which cannot override a standard member (the `unsupported-media-type` precedent).

## Checks that prove it

`tests/cities/` (new): catalogue shape and counts; the gate's order against the other gates and its exemptions; first selection; every refusal above, each with a counter-assertion that a valid request still succeeds; the ledger row for each change; ten concurrent swaps; a listing published concurrently with a swap; `tests/authz/matrix.test.ts` for the posture of the four routes; `tests/ops/no-pii-in-social.test.ts` and the open-record body scan for fields beyond id, title and category.
