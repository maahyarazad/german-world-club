# Quickstart: validating City Subscription

How to prove, once the feature is built, that each story works end to end on **both** the web console and the app, and that the rules hold when a screen is bypassed. It is a run guide, not a test plan: the automated suites it names are written during implementation (`/speckit-tasks`), and details of the contract are in [contracts/](./contracts/), the schema in [data-model.md](./data-model.md).

Story and requirement numbers refer to [spec.md](./spec.md).

## 0. Prerequisites

- Node 22, `npm install` at the repository root.
- A **local** PostgreSQL. Check `server/.env` before anything else: `DATABASE_URL` must name your own machine. CLAUDE.md records that a laptop `.env` has pointed at the production database before, and `migrate`, the seeds and the tests all act on whatever it names. This feature's migration deletes nothing, but the seeds and tests insert rows.
- A phone or simulator on a development build of the app (no new native module is added, so the existing build is enough), and a browser for the console.
- For the Merchant steps: the Owner, Manager and Staff accounts exist **only** from the seed (the demo seed gains a Staff user for this feature; it has none today), since creating them is out of scope for this feature (spec Assumptions).

## 1. Set up a development database

```bash
# A database that already holds data from before this feature: the migration is additive.
npm run -w server migrate

# Or start clean (development only; the command refuses elsewhere):
npm run -w server migrate:down
npm run -w server migrate
npm run -w server seed:dev
npm run -w server seed:demo        # prints the credentials table; every demo Member gets a city, except one
```

Expected after `migrate`: 250 rows in `cities`; the regional counts are 45, 25, 75, 16, 54, 25 and 10; nothing was deleted or changed in `members`, `thread_posts`, `marketplace_listings` or `offers`. After `seed:demo`: every demo Member has a `member_cities` row and exactly one `member_city_changes` row except the one deliberately left without a city; every demo post, listing and offer carries a city (SC-011). Content that already existed before the migration has no city and no Member can see it (research R13): that is expected on a database that was not reset.

## 2. Automated checks

```bash
npm run typecheck                    # contracts, server, client, app
npm run -w server test               # SQL suites skip loudly without a database
npm run -w client test
npm run -w client test:i18n          # catalogues must agree in both directions
npm run -w client test:tokens
npm run lint
npm run -w server verify:seo         # must be unchanged: nothing public moves
```

Each story's block below names the suite that covers its server side. The app has **no test runner**, so everything in it is covered by `typecheck`, `lint`, the web tests that read its source, and the manual runs below on a phone or simulator.

## 3. Scenarios

Run each on the **web and the app** with the same accounts and compare: same cities, same dates, same messages (SC-008). Use `seed:demo`'s credentials table. "Alice" is a Member in Dubai, "Bruno" a Member in Sydney, "Chen" a Member with no city, "Owner" and "Manager" are the demo Merchant accounts, and "SA" is the super administrator.

### Story 1: first-login city selection (P1, FR-001 to FR-007; `tests/cities/gate.test.ts`)

1. Sign in as Chen on the web. **Expect** the city selection screen and nothing else: no navigation into Threads, Marketplace or Offers; a typed member URL shows the same screen; only sign-out works.
2. Reload and sign in again. **Expect** the same screen (FR-004: on every sign-in until a city exists).
3. Search "tür". **Expect** the four Türkiye cities: Istanbul and Ankara under Europe, Bodrum and Izmir under Middle East (matched on the country, case-insensitively). Search "istanbul": **Expect** that one city. Search "tur": **Expect** no Türkiye city, because accents are not folded anywhere in the platform.
4. Choose a city. **Expect** a confirmation that says the choice uses this month's city change (FR-005). Confirm. **Expect** Threads, in that city.
5. On a phone, sign in as Chen. **Expect** the app to skip the selection and show the same city (FR-007: it belongs to the Member, not a device).
6. Repeat 1 and 2 in the app with a fresh Member. **Expect** the `(city)` screen, Android back not leaving it.
7. **Bypass**: `curl` a member route (for example `GET /threads/feed`) with Chen's session before choosing. **Expect** `403` with problem type `city-required`. After choosing, the same call is `200`.
8. **Order**: a Member who is approved but not yet profiled is told `profiling-incomplete` first, never `city-required`.
9. **Ledger**: the first selection created one `member_city_changes` row with a null `from_city_id`, and a swap now is refused for this month (Story 3, scenario 3).
10. **Mid-session (research R19, R23)**: sign in as Alice on the web and in the app. In the development database, remove her city row with triggers off (`SET session_replication_role = replica; DELETE FROM member_cities WHERE …`, the trick the marketplace tests use; the delete trigger refuses it otherwise). Then perform any action in the already-open console and app. **Expect** each to move to the city selection without a crash, and to continue normally after a city is chosen.

### Story 2: content follows the city (P1, FR-008 to FR-016; `tests/threads/city-scope.test.ts`, `tests/marketplace/city-scope.test.ts`, `tests/offers/city-scope.test.ts`, `tests/push/audience.test.ts`)

Use at least three cities with content in each.

1. Alice posts a thread. **Expect** it labelled Dubai, without her choosing anything; the composer says "Posting in Dubai" and has no city control.
2. Bruno (Sydney) opens the feed, search, Alice's profile, and the link to her post. **Expect** none of her post, and the link answering exactly like a deleted post: same screen, and `curl` returns a body, status and headers identical to those for a random uuid.
3. Alice lists a Marketplace item. **Expect** Bruno cannot browse, search, open or request it. Then a Merchant publishes one offer that carries both Dubai and Sydney. **Expect** one row with both cities in the offers list, visible to Alice and to Bruno.
4. Redeem an offer from a city the Member is not in via `curl`. **Expect** the standard 404, and the Member's earlier redemption history unchanged (FR-016).
5. Publish an offer for Dubai only. **Expect** a push to Alice's device and none to Bruno's; the confirm count in the staff push screen equals the devices reached (`GET /push/audience`).
6. As staff, open Threads, Marketplace and offers lists. **Expect** a city on every row and a city filter. As a Merchant, narrow the offers list to one city.
7. A city with nothing in it: choose a city with no content. **Expect** "Nothing here yet for {city}", not an error, and never another city's items.

### Story 3: the monthly swap (P2, FR-017 to FR-022; `tests/cities/change.test.ts`, `tests/cities/concurrency.test.ts`)

1. As Alice (a first selection earlier than this month, so a swap is available), open Profile > City. **Expect** her city and a **Change city** button.
2. Choose Sydney. **Expect** the confirmation: from Dubai, to Sydney, the four things that switch, and the **exact date** of the 1st of next month (SC-004). Cancel. **Expect** nothing used: the button is still enabled.
3. Choose Sydney again and confirm. **Expect** every list now to be Sydney's, on this device and, on the next request, on every other device. Profile shows the used state and the date.
4. Try again. **Expect** the button disabled with the date. Via `curl`, `PUT /member/city` answers `409 city-change-not-available` with `nextWindowOn`.
5. **Same city**: via `curl`, choose the current city as the target. **Expect** `422 city-unchanged`, and the month's change is not used.
6. **Concurrency (SC-005)**: from a script, send ten simultaneous `PUT /member/city` as one Member with valid confirmations. **Expect** exactly one `200`, the rest `409`, one new ledger row, one city.
7. **Stale confirmation**: open the dialog on the web, swap from the app, confirm on the web. **Expect** `409 city-confirmation-stale` and the dialog re-drawn from the response, nothing applied twice.
8. **Month rollover** (automated only: it needs a fake clock): open the dialog on the last day of a UTC month, advance past midnight, confirm. **Expect** the stale refusal with the new date, not a swap against the old one.
9. **Labels never move (FR-012, SC-003)**: after the swap, Alice's earlier Dubai post and listing still say Dubai, and a new post says Sydney.
10. **Own posts (FR-013, FR-014)**: Alice still sees and can delete her Dubai thread from Sydney, through Activity and her profile, and sees no edit control. Bruno, still in Sydney, cannot see it.

### Story 4: open Marketplace records block a swap (P2, FR-023, FR-024; `tests/cities/open-records.test.ts`)

1. Give Alice two active listings and one draft. Try to swap. **Expect** the swap blocked, **both active** listings listed (not the draft), each linking to where it is closed, and the month's change **not** used (SC-006).
2. Close one. **Expect** the list shrinks to one. Close the other. **Expect** the button enabled at once, with no wait for a new month, and the swap to succeed.
3. **Race**: publish a listing while a swap is in flight (script, two connections). **Expect** one of: the publish commits first and the swap is refused with that listing in the list, or the swap commits first and the listing is labelled with the new city. Never a listing labelled with a city the Member has left.
4. **Re-publish after expiry**: an expired listing from Dubai, re-published from Sydney, is labelled Sydney. A staff-hidden listing, restored, keeps its old label.

### Story 5: Merchant city authorisation (P2, FR-025 to FR-030; `tests/merchant-cities/*.test.ts`)

1. As Owner, request Dubai and Sydney. **Expect** both `Pending`. Create an offer in Dubai. **Expect** `422 city-not-authorised`; the editor does not offer it.
2. As SA, open **City requests**. **Expect** both rows. Authorise Dubai, decline Sydney. **Expect** the decision recorded with who and when (`organisation_cities.decided_by`, `decided_at`) and an audit entry.
3. As Owner. **Expect** Dubai `Authorised`, Sydney `Declined` with **Request again**. Create an offer in Dubai: succeeds. Create one in Sydney, via `curl` too: refused. Request Sydney again, SA authorises, create an offer in **both**: one offer, two cities, visible to Members in either.
4. **Two Super Admins** decide the same request at once. **Expect** one decision and one `409 city-request-decided`.
5. **A direct write**: with SQL, set a published offer's city to one that is not authorised, or insert an offer city for a pending row. **Expect** the commit refused by the database (research R16), which is the guarantee behind FR-028.
6. **Several cities in one request** (FR-026 follow-up; `tests/merchant-cities/request-many.test.ts`, `client/tests/merchant-cities.test.tsx`). As Owner, on **Your cities** (web) or the same screen in the app, press **Request cities**, tick Dubai, Abu Dhabi and Sydney in the searchable list and press **Send request** once. **Expect** one request, the panel closes, the notice names all three, and all three show `Pending`. As SA, open **City requests**: **Expect** three separate rows for the organisation, next to each other; authorise one, decline one, leave one. **Expect** each decided alone and the third still pending. As Owner, request Dubai (already decided) together with Doha: **Expect** Doha requested, Dubai reported as "already requested or authorised, left as they were", nothing duplicated, and the page re-read. Send the same selection a second time: **Expect** no new rows and a notice that says so. A Manager or Staff account has no **Request cities** button, and `curl`ing `POST /merchant/cities/requests` as one is `403`.

### Story 6: Managers (P3, FR-031, FR-032)

1. As Owner, in **Team**, assign Dubai to the Manager. **Expect** only authorised cities offered.
2. As Manager. **Expect** the Cities screen read-only, listing Dubai; the offer editor offering Dubai only. Create a Dubai offer: succeeds. Via `curl`, create one in Sydney: `403 city-not-assigned`.
3. A two-city (Dubai and Sydney) offer made by the Owner: the Manager sees it, but it opens read-only and `PATCH` is refused (`city-not-assigned`, with Sydney named), because Sydney is not theirs.
4. **Staff (clarification 2026-12-10)**: sign in as the demo Merchant's Staff user. **Expect** that before any assignment the offer editor offers no city and a create is refused `403 city-not-assigned`; after the Owner assigns Dubai in **Team**, the same Staff user can create and edit Dubai offers and is refused for Sydney, exactly like the Manager. The Owner never appears as assignable (`422 city-not-assignable`, reason `owner`).
5. The Owner removes the Manager's Dubai assignment. **Expect** the Manager can no longer edit the Dubai offer, which keeps its label and stays live.

### Story 7: removal guard (P3, FR-033, FR-034)

1. With an active, published Dubai offer, the Owner removes Dubai. **Expect** `409 city-has-active-offers` and the **offers named**. The same for SA via `DELETE /admin/merchant-cities/…`.
2. Withdraw the offer (or let it end). Remove Dubai. **Expect** success, the Manager's Dubai assignment ended too, the ended offer keeping its label as history.
3. **Race**: publish a Dubai offer while the city is being removed (script). **Expect** either the publish succeeds and the removal is refused, or the removal commits and the publish is refused. Never a published offer in a removed city.

### Support (FR-037, SC-010)

`GET /admin/members/:id/city-changes` as a staff account with `members.read`. **Expect** each selection and swap with the cities and times, newest first, and nothing else about the Member.

## 4. Performance (SC-009)

```bash
npm run -w server seed:perf         # taught to spread 5k members and 50k posts over the catalogue (skewed)
npm run -w server bench:feed        # p95 of the Threads hot paths against their budgets
npm run -w server bench:search
```

Run it twice: spread over the catalogue, and with every Member in one city (the worst case: today's global feed). Record both against the figures from `main` before the change. **Pass**: no list more than 10% slower at p95. If the feed regresses, the first suspect is the new city index on `thread_posts`, and `EXPLAIN` on the feed query should show an index scan on `city_id` first, not a sequential scan.

## 5. Pre-merge sweep

- `git grep -nE "SELECT \*"` over the new `application/` files returns nothing (the `no-select-star` test also checks).
- The authz matrix test lists every new route with its posture; none is `anyStaff`; the `city: true` routes are all `audience: 'member'`.
- A grep for a city name or code in the clients' source finds none outside tests and the catalogue's own data (nothing hard-coded, SC-008).
- `verify:seo` output identical to before the change.
- CLAUDE.md gets a short section for this feature (the gate, `VISIBLE_POST` and its own-post fragment, the ledger rule, the authoring function), in the style of the others.
