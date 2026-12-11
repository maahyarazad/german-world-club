# Implementation Plan: City Subscription

**Branch**: `050-city-subscription` (no git branch created yet; the spec folder is the only thing that carries the name) | **Date**: 2026-12-10 | **Spec**: [spec.md](./spec.md)

**Input**: Feature specification from `/specs/050-city-subscription/spec.md`, which implements `City_Subscription_Business_Logic_v3.pdf` and the 250-city list in [city-catalogue.md](./city-catalogue.md).

## Summary

A Member gets exactly one city. They choose it at first login (a third onboarding gate, after approval and profiling), and they can swap it from Profile once per calendar month. Threads, Marketplace items and Store Offers carry city labels, and every Member read is limited to the Member's current city. A Super Admin authorises the cities a Merchant organisation may serve; an Owner assigns authorised cities to Managers; an authorised city with active offers cannot be removed.

Almost all of the machinery has a natural home in code that already exists. The plan adds almost no new concepts and puts each rule where the platform already decides that kind of thing:

1. **One additive migration, `051_city_subscription.sql`.** New tables `cities` (the 250 rows), `member_cities` (a Member's one current city), `member_city_changes` (an append-only ledger), `organisation_cities` (a Merchant's standing per city), `organisation_user_cities` (Manager assignments) and `offer_cities` (an offer's cities). Two new columns: `thread_posts.city_id` and `marketplace_listings.city_id`. The database enforces the invariants (see data-model.md) and **nothing is deleted or rewritten**, so it is safe to run against any database, including one that holds data (research R13).
2. **A city gate in `10-auth`, next to the profiling gate.** A member route that does not declare `city: true` is refused `403 city-required` until the Member has a city. The same query that already loads the Member row also loads `member_cities`, so the gate costs a join on a primary key, and the city is read per request from the database, never from the token and never from the 30-second permission snapshot.
3. **The city predicate goes into the single rules that already decide visibility.** `VISIBLE_POST` (Threads), the Marketplace browse and detail queries, and `VISIBLE_OFFER`'s new companion `OFFER_IN_CITY`, plus `ELIGIBLE_DEVICE` for offer announcements. Quotes, replies, profile tabs, mentions, search and Activity inherit the rule instead of each getting a copy.
4. **A Member's own records are the one deliberate exception.** A second, explicitly named fragment (`VISIBLE_OWN_POST`) lets an author view and delete their own threads from any city. "My listings" already lists every state; it gains the city label.
5. **The swap is one `PUT /member/city`.** The monthly limit is a unique constraint on a ledger row (`UNIQUE (member_id, change_month)`), written by a trigger when the current city changes, so two devices swapping at once cannot both succeed whatever the application does. The open-Marketplace-record rule is a trigger plus a row lock that publishing also takes.
6. **The Merchant side is two small modules and an authoring rule.** Owner requests, Super Admin decisions, removal and Manager assignment live in `modules/merchant-cities/`. Who may create or edit an offer in a given city is decided once, in `checkOfferCities` (with `assertMayChange` and `editableOffers` over the same rule), used by create, update and publish.
7. **Both clients get the same three additions**: a city-selection gate (a new session state in the app, a new console status on the web), a City section in Profile with the swap and its confirmation, and city labels and pickers where offers and lists need them. The Merchant screens and the staff queue follow.

The rules are computed once on the server and carried to the clients as facts (`canChange`, `reason`, `nextWindowOn`, `openRecords`); neither client re-derives them (Constitution I). No new package, no new native module, so **no new EAS build** is needed.

Where the PDF and the platform disagree, or where the PDF is silent, the decisions are recorded in [research.md](./research.md) and summarised under "Decisions to confirm" below.

## Technical Context

**Language/Version**: TypeScript (strict) on Node 22. Server: Fastify 5 with Zod 4 route schemas (`packages/contracts`). Web: React + Vite + react-router. App: Expo SDK 57 / React Native with Expo Router.

**Primary Dependencies**: existing only. No new npm package, no new native module. The Expo list uses the `FlashList` the Marketplace already uses.

**Storage**: PostgreSQL. One migration, `051_city_subscription.sql` (next after `050_otp_password_reset_purpose.sql`): six new tables, two new columns, two enums, ten new triggers (and one existing trigger extended), new indexes, and the 250 catalogue rows. Additive only; written to be re-runnable like its predecessors.

**Testing**: vitest. Server tests in `server/tests/cities/`, `server/tests/merchant-cities/` and extensions of the existing `threads`, `marketplace`, `offers`, `redemptions`, `push`, `stores`, `authz`, `seed` and `seo` suites; SQL suites skip loudly without a database. Web in `client/tests/` (including the i18n parity and no-hard-coded-strings guards, which these screens must pass). The Expo app has **no test runner**, only `lint` and `typecheck`, so app work is covered by those plus the scenarios in [quickstart.md](./quickstart.md), and by the web tests that read the app's source (the existing pattern). `tsc --noEmit` across workspaces.

**Target Platform**: Linux server; modern browsers; iOS and Android through the existing Expo app.

**Project Type**: web service + web client + mobile app, all importing `packages/contracts` (constitution I).

**Performance Goals**: no member-facing list slower than today by more than 10% at p95 (spec SC-009), measured with `bench:feed` and `bench:search` after `seed:perf` is taught to spread 5k members and 50k posts over the catalogue. Both a spread population and the worst case, everyone in one city, are measured: the worst case is today's global feed, so it must not regress. A swap completes in well under a second.

**Constraints**: every route declares its posture or the server will not boot; a route that is a gate escape hatch (`city: true`) is accepted on member routes only. Queries in `application/` name their columns. The server emits no localised text, so every message is built by the client from facts. Interface strings go in both catalogues (`i18n-parity`). Clients log failures with `console.error`, never in state. Styles in `StyleSheet.create`. Every list shows a loader, never a false empty state.

**Scale/Scope**: 250 cities, about 5k members and 50k posts in the perf seed, at most 20 Marketplace listings per Member, a handful of Merchant organisations. Roughly: 2 new server modules, about 12 changed application files, 1 migration, 1 new contracts file plus edits to 6, about 10 new and 12 changed web files, about 10 new and 10 changed app files, 6 seed files, and about 30 test files, of which most are small.

No `NEEDS CLARIFICATION` remain. See [research.md](./research.md).

## Constitution Check

*GATE: passed before Phase 0 research; re-checked after Phase 1 design (below).*

| Principle | Verdict | How this feature meets it |
|---|---|---|
| **I. One rule set, three clients** | Pass | Every decision is made on the server: whether a swap is allowed, why not, which records block it, which cities a Merchant user may use, which offers a Member sees. The clients receive `canChange`, `reason`, `nextWindowOn` and `openRecords` and only decide what to *display*; the server re-checks every write. All new request, response and problem types go in `@gwc/contracts` (`cities.ts` plus the existing files), including the problem types and the city identifier shape. The catalogue is data served by the API, not a list copied into each client (R1). |
| **II. Declare every posture** | Pass | Every new route declares `config.auth`. The new `city: true` flag is validated by `11-rbac` (member routes only, exactly like `profiling`), so it cannot widen a staff route. Staff routes use a module grant and narrow to Super Admin in the handler (the dashboard-figures and offer main-media precedent), with no `anyStaff` exemption. Cross-city access is enforced against the loaded row and answers 404, never 403. The authz matrix test gains every new route. |
| **III. Published state matches real state** | Pass | Content outside a Member's city answers exactly like content that does not exist (same status, body and headers), on every route, including direct links and old notifications. Nothing public changes: `/marktplatz` stays aggregate-only, the landing strip and the sitemap are untouched, and `verify:seo` is part of the checks. A Member with no city is treated as signed out by the landing page, exactly as a Member who has not finished profiling is today. |
| **IV. Integrity lives in the database** | Pass | The rules that must hold under concurrency or an ad-hoc query are constraints or triggers, not application checks: one change per Member per month (`UNIQUE (member_id, change_month)`); an append-only ledger; a label that cannot change once applied; a thread label that equals its author's city and its conversation's city; a Marketplace label that equals the owner's city when the item goes live; no swap with an active listing; no removal of an authorised city under an active offer; a published offer that carries at least one city, all authorised. Retries are safe because a second change in a month cannot commit. No Member row is deleted. |
| **V. Failure explicit and bounded** | Pass | No outbound dependency is added. New routes use the existing budget classes (`member-read`, `member-write`, `admin-read`, `admin-write`); the swap is one short transaction. The Σ(outbound) < deadline gate is unaffected. |
| **VI. The server shapes what leaves it** | Pass | New queries name their columns and the `no-select-star` test covers them. The catalogue is public reference data. `openRecords` carries only the Member's own listing id, title and category. Staff lists gain a city label and no contact detail. The new response keys are declared in the route schemas (the server drops any undeclared key). Nothing in the feature handles credentials or one-time codes. |
| **Technology & security baseline** | Pass | No change to sessions, passwords, secrets or deployment settings. No new environment variable. |
| **Workflow and quality gates** | Pass | Spec first, plan now, tasks next. Each principle touched has an automated check named in [quickstart.md](./quickstart.md): the matrix and posture tests (II), the not-found corpus extended with a cross-city case (III), the SQL invariant suites (IV), the log and PII scans extended to the new routes (VI). No constitution amendment is needed. |

**Constraints from CLAUDE.md that this plan honours**: ownership refusals are 404 and indistinguishable from an absent id; `VISIBLE_POST` and `VISIBLE_OFFER` stay the one rule each, and the Threads own-post exception is a second named fragment tested against every query site; `q` stays in the Marketplace controller's `RESERVED` set and is ANDed on after the city rule; the media pipeline and `MediaItem[]` shapes are untouched; the app uses `PageLoader`/`ScreenLoader`, `AsyncButton`/`useAction`, `HeaderMenu` or `HeaderIconButton` and no `react-native-svg`; web outcomes use `useReveal`; the server and client log failures with `console.error`; the demo seed never deletes and never writes a session; `members` rows are never deleted.

**Post-design re-check**: still passes. Four tensions are recorded under Complexity Tracking. The Staff-role one was settled with the owner on 2026-12-10 (Staff works like a Manager); the Threads own-post fragment is the one that still needs their eyes.

## Project Structure

### Documentation (this feature)

```text
specs/050-city-subscription/
├── spec.md                          # the business rules (updated during planning, see below)
├── city-catalogue.md                # the 250 cities, validated
├── plan.md                          # this file
├── research.md                      # Phase 0: 23 decisions, each with the alternatives rejected
├── data-model.md                    # Phase 1: tables, constraints, triggers, state transitions
├── quickstart.md                    # Phase 1: how to prove each user story end to end
├── contracts/
│   ├── member-city-api.md           # catalogue, the Member's city, the swap, the gate, support lookup
│   ├── merchant-cities-api.md       # requests, decisions, assignments, removal, offer cities, staff queue
│   ├── content-scoping.md           # every existing endpoint the city rule changes
│   └── client-screens.md            # web and app screens, states, and the strings they need
├── checklists/requirements.md
└── tasks.md                         # Phase 2 (/speckit-tasks, not created here)
```

### Source Code (repository root)

```text
server/
├── migrations/051_city_subscription.sql                 # NEW  (tables, columns, triggers, 250 rows)
└── src/
    ├── plugins/10-auth.ts, 11-rbac.ts                   # the city gate; `city` posture flag
    ├── modules/
    │   ├── cities/                                      # NEW  catalogue + the Member's own city
    │   │   ├── routes.ts, controller.ts
    │   │   └── application/{catalogue.ts, member-city.ts, change-city.ts, open-records.ts}
    │   ├── merchant-cities/                             # NEW  Merchant standing, Manager assignment
    │   │   ├── routes.ts, controller.ts, staff-routes.ts, staff-controller.ts
    │   │   └── application/{request.ts, decide.ts, remove.ts, assign.ts, authoring.ts}
    │   ├── threads/application/{threads.ts, compose.ts}  # VISIBLE_POST + own-post fragment; label on insert
    │   ├── marketplace/                                  # browse/detail city rule; label on publish; city on own + staff lists
    │   │   └── application/{browse.ts, create.ts, manage.ts, moderate.ts}, controller.ts, staff-*.ts
    │   ├── offers/                                       # offer_cities; OFFER_IN_CITY; authoring rule at create/update/publish
    │   │   └── application/{offer.ts, browse.ts, merchant-offers.ts}, merchant-routes.ts
    │   ├── redemptions/{controller.ts, application/redeem.ts}   # city rule for Members on list, detail, redeem
    │   ├── stores/application/profile.ts                 # the store page's offers, city-scoped for Members
    │   └── push/application/{audience.ts, dispatch.ts}   # offer announcements reach only the offer's cities
    ├── seed/{members.ts, threads.ts, marketplace.ts, offers.ts, organisations.ts, tables.ts}
    └── scripts/{seed-perf.ts, bench-feed.ts, bench-search.ts}
└── tests/
    ├── cities/ merchant-cities/                          # NEW  swap, gate, concurrency, invariants
    ├── threads/ marketplace/ offers/ redemptions/ push/ stores/   # city cases added
    ├── authz/matrix.test.ts, seo/landing-viewer.test.ts, seed/    # extended
    └── helpers/auth.ts                                   # createMember gives a default city

packages/contracts/
├── package.json                                          # export "./cities"
└── src/{cities.ts (NEW), errors.ts, threads.ts, marketplace.ts, offers.ts, stores.ts, redemptions.ts}

client/src/                                               # web console (paths checked against the tree)
├── components/{CityPicker.tsx, CityBadge.tsx}            # NEW  shared by the gate, Profile, offer editor, requests
├── onboarding/CitySelection.tsx                          # NEW  the gate screen, beside Profiling.tsx
├── member/
│   ├── useMemberCity.ts                                  # NEW
│   ├── profile/{CitySection.tsx (NEW), MyProfile.tsx}    # the Profile City section
│   ├── {Marketplace.tsx, MyListings.tsx, ListingDetail.tsx}
│   └── threads/{Feed.tsx, PostCard.tsx, PostView.tsx, Composer.tsx, Activity.tsx}   # labels, empty states
├── offers/{Offers.tsx, OfferDetail.tsx, api.ts}          # city badges; non-Member city filter
├── organisation/{Cities.tsx (NEW), Offers.tsx, OfferEditor.tsx, api.ts, OrganisationHome.tsx}
├── console/
│   ├── routes.tsx, Sidebar.tsx                           # the gate status; the Super Admin entry
│   └── admin/{MerchantCities.tsx (NEW), Threads.tsx, Marketplace.tsx, MarketplaceListings.tsx, Stores.tsx}
├── lib/{capabilities.tsx, problems.ts}                   # `city-required` status; the new problem messages
└── i18n/{de.ts, en.ts}

expo-client/german-world-club/src/
├── session/session.tsx, api/{client.ts, endpoints.ts}    # the `city` state; city-required mid-session
├── hooks/use-member-city.ts                              # NEW
├── components/{city-picker.tsx, city-badge.tsx}          # NEW  (picker modelled on country-picker.tsx)
├── app/
│   ├── _layout.tsx, (city)/{_layout.tsx, index.tsx}      # NEW  the gate's route group, beside (profiling)
│   ├── (member)/profile/{index.tsx, city.tsx (NEW)}      # City row and the swap flow
│   ├── (member)/{threads,marketplace,offers}/…           # labels, empty states, "Posting in {city}"
│   └── (organisation)/{cities.tsx (NEW), index.tsx, my-offers.tsx, my-offer/[id].tsx}
└── i18n/{de.ts, en.ts}
```

**Structure Decision**: the existing three-layer split (`routes.ts` / `controller.ts` / `application/`) and the existing numbered plugins, with two new modules rather than one. `cities` is the Member's own concern (catalogue, current city, swap) and has no Merchant knowledge. `merchant-cities` owns the organisation-side standing, the Manager assignments and the staff decisions, because those change together and are the only part that touches the staff console. Everything else is an edit to a module that already owns the data. Both clients get a new `cities` area for the shared picker and gate, and edit the screens that show content.

## Delivery order

For `/speckit-tasks`. Each slice leaves the platform working and is demonstrable on its own, and the slices follow the spec's priorities.

1. **Foundation and the gate (US1)**: migration, catalogue API, `city` gate, `member_cities`, picker and gate on the web and in the app, test helper default, seed. At the end every Member has a city and nothing is filtered yet.
2. **Scoping (US2)**: labels on posts and listings, the visibility rules, offers' `offer_cities` for existing (seeded) offers, push audience. At the end the platform behaves as one community per city.
3. **Swapping (US3, US4)**: the swap endpoint, the ledger, the open-record rule, the Profile section and confirmation on both clients.
4. **Merchants (US5)**: requests, Super Admin queue, authoring rule in the offer editor on both clients.
5. **Managers and removal (US6, US7)**: assignments, the removal guard.
6. **Close-out**: perf measurement and any index change it demands, CLAUDE.md note, `verify:seo`, the not-found corpus, the whole quickstart on both faces.

## Decisions to confirm

The spec flagged four defaults: UTC calendar months (confirmed 2026-12-10); threads are not editable (confirmed 2026-12-10: view and delete only); the Merchant Staff role (settled 2026-12-10: Staff works like a Manager, see below); and the "database can be truncated" statement, which planning resolved by not needing it. Planning surfaced these:

1. **Pre-launch content is hidden, not deleted** (research R13): posts, listings and offers that exist today have no city and are shown to no Member. If the owner would rather clear them, that is a separate, guarded script, not part of this feature.
2. **A store page is not hidden by city, only its offers are** (content-scoping.md): a Member can open a store that has nothing in their city and sees the store with an empty list. The PDF scopes offers and is silent on the store page.

## Spec amendments made during planning

**Clarification session 2026-12-10** (`/speckit-clarify`): (1) **Launch order**: the new app build is released in both stores first, and the city step is switched on after (new Edge Case and Assumption; research R23); no minimum-version mechanism is added. (2) **Activity** shows only current-city content: after a swap, reactions to earlier-city posts stop appearing there (new Edge Case; research R6). (3) **Threads** stay uneditable: view and delete only (Assumptions). (4) **Staff** (the third Merchant role) is treated as a Manager: it can author offers only in the cities the Owner assigns to it (FR-025, FR-031, FR-032, Manager City Assignment, Assumptions). Until an Owner assigns it a city, an existing Staff account can author nothing, which is a visible change on launch day; the Team screen is where it is fixed. The demo seed has no Staff user today, so it gains one. (5) **UTC** confirmed as the monthly clock (Assumptions).

Three, all additive and flagged in the spec itself: FR-014 also covers a Member's own Marketplace items (without it a Member could not reach their own sold or draft items from an earlier city); the Drafts edge case also covers re-publishing an expired item; and two assumptions were added (Owner and Manager accounts are not created by this feature; no step deletes data). No requirement was removed or weakened.

**Follow-up 2026-12-10, several cities in one request** (`/speckit-tasks`, T119 to T133). FR-026 and User Story 5's first scenario now say an Owner can request one or several cities in one action, which the first build did one city at a time. The change is **additive**: a new `POST /merchant/cities/requests` (contract: `contracts/merchant-cities-api.md`), the Owner's request panel on web and in the app becomes the same searchable multi-select the Team section uses, and **no migration, table, decision route or staff queue change**. The single `POST /merchant/cities` stays, because app builds already in the field use it and "Request again" on a declined row is one city and wants its 409. The batch route validates the whole request against the catalogue but not against the organisation's standing: a city already pending or authorised is reported in `skipped` instead of failing the rest. The Super Admin still decides each city on its own.

## Complexity Tracking

> Filled only because the design carries tensions worth recording. None breaks a constitutional principle.

| Tension | Why needed | Simpler alternative rejected because |
|---|---|---|
| Threads gets a second visibility fragment (`VISIBLE_OWN_POST`) next to `VISIBLE_POST`, against CLAUDE.md's "a second copy is how a hidden post comes back through a side door". | FR-013 and FR-014: a Member must still reach their own posts from a city they left, and those must not appear in their feed. One fragment cannot be both. | Folding "or I wrote it" into `VISIBLE_POST` would put old-city posts into the Member's feed. The two fragments are built from one shared base (state, author, blocks) so only the city clause differs, and a test fails if any query in `threads/` uses neither. |
| Ten new triggers in one migration (and one extended). | Constitution IV: each rule must hold under concurrency and an ad-hoc query, and most involve more than one row. | Application checks race: two devices swapping, or a listing published during a swap, would both pass a check made before the other commits. The row lock plus the trigger makes the order irrelevant. |
| Staff works under the Manager's city rule (settled 2026-12-10). | The PDF defines only Owner and Manager, Staff can create offers today, and authoring is the one place a city right has to be given to someone. The owner chose to keep Staff's ability behind assignment. | Unrestricted Staff would make "authorised cities" optional for a whole class of users and break FR-028 for them; removing Staff's authoring (the PDF's literal reading) would take away what it does today. |
| A third state in two clients' session machines. | The gate has to stop the Member before anything else loads, and both clients already model onboarding gates as states, not as per-screen checks. | A per-screen check would let a screen load and fail on every request, which is exactly what the existing gates were built to avoid. |
