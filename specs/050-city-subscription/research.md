# Research: City Subscription

Phase 0 for [plan.md](./plan.md). Every decision below has the form **Decision / Why / Rejected**. File references are to the code as it is today (2026-12-10), read while planning; nothing here was run against a database. The one claim that depends on PostgreSQL behaviour I could not test here is marked **Unverified** and has a fallback.

There were no `NEEDS CLARIFICATION` items in the plan's Technical Context. The research below resolves the places where the PDF is silent, where it disagrees with the platform, and where the platform already has a pattern this feature must follow.

---

## The catalogue and a Member's city

### R1. The catalogue's source of truth is a database table, served by the API

**Decision.** The 250 cities are rows in a `cities` table, inserted by migration `051`. Clients get them from `GET /member/city-catalogue` (and `/merchant/city-catalogue`, `/admin/city-catalogue`: the platform's routes are prefixed by audience, so there is one door per audience over one query). `@gwc/contracts/cities` holds the *types* (`City`, `CityId`, `CityRegion`), the request and response schemas and the problem types, not the list.

**Why.** Every other table that carries a city refers to this one by foreign key (Constitution IV), so the rows must exist in the database anyway. Serving them means a client never ships a copy that can drift, and a catalogue change needs a migration, not an app-store release. The list is small (250 short rows, about 20 KB) and a Member cannot choose a city offline, since the choice is a server write. The precedent is `gwc_cities`: reference data inserted by the migration that creates it (`032_profiling.sql`).

**Rejected.** *A static list in `@gwc/contracts`* (the `ACCEPTED_MEDIA_TYPES` precedent): it would need a second copy in the migration, a drift test between the two, and an app release to add city 251. *A loader script like `load:cities` for `world_cities`*: an extra step that can be forgotten, for a list that never changes at runtime.

### R2. A city is identified by a readable slug, not a number or a uuid

**Decision.** `cities.id` is text of the form `<ascii-name>-<iso2>`: `dubai-ae`, `sao-paulo-br`, `new-york-city-us`, `bali-denpasar-id`, `hong-kong-hk`. The owner's numbering is kept as `sort_order` (unique, 1 to 250). Each row also has `name` and `country_name` exactly as supplied, `country_code` (ISO 3166-1 alpha-2), and `region` (one of seven values). Uniqueness is on `(lower(name), country_code)`.

**Why.** FR-002 wants name plus country to be the identity. A slug is that identity in one column, it appears readably in logs, audit entries and foreign keys, and it survives a re-ordering of the list. A uuid would make every query and every test fixture opaque. The number is list order and the owner may re-order it.

**Detail.** Hong Kong and Macao carry their own ISO codes (`HK`, `MO`), which matches how the list labels them ("China (Hong Kong SAR)"). Türkiye is `TR` and Czechia `CZ`. The migration's generator and its test assert 250 rows, the seven regional totals (45, 25, 75, 16, 54, 25, 10), and no duplicate `(lower(name), country_code)`.

**Rejected.** *A number as the key*: tied to list order. *City name as the key*: not unique in principle, and renaming would cascade.

### R3. A Member's current city is its own table, `member_cities`

**Decision.** One row per Member: `(member_id PRIMARY KEY, city_id, chosen_at)`. No row means "no city yet", which is exactly the gate's condition.

**Why.** The `members` table is wide and guarded (delete is refused by trigger, and many queries read it). A one-row-per-member satellite keeps the new rule's triggers off it, and `member_avatars` is the existing precedent for the same reason. The gate already `LEFT JOIN`s `membership_applications` and `member_profiling` onto the Member row (`10-auth.ts`, `loadMember`); a third `LEFT JOIN` on a primary key is the same cost. A row that exists only once a city is chosen makes "no city" unrepresentable as a placeholder value.

**Rejected.** *A `members.city_id` column*: it touches the most-queried table, a `SELECT *` on a path that reaches a response would start carrying it (Constitution VI's remaining protection is convention only), and it cannot carry the one-row lock that publishing and swapping use.

### R4. The monthly limit is a unique constraint on a ledger row

**Decision.** `member_city_changes` is an append-only ledger: `(id, member_id, from_city_id NULL for a first selection, to_city_id, changed_at, change_month)`. `change_month` is the first day of the month of `changed_at`, **in UTC**, and `UNIQUE (member_id, change_month)` is the whole rule: a second change in the same month cannot commit. A first selection is a ledger row too, which is how it "uses that month's count" (FR-006) with no special case.

**Why.** CLAUDE.md says a business quota must be exact under concurrency, survive a Redis flush and be auditable, and lives in PostgreSQL. A unique constraint is exact by construction, auditable (the row *is* the record, with a timestamp), and needs no monthly reset job: a new month is a new `change_month`, so nothing has to run on the 1st, and nothing can fail to run. The same table answers support's question (FR-037, SC-010).

**Why UTC.** One clock gives every Member the same date on every device and removes any dependence on the city's time zone (which would change at the moment of a swap and open a double-swap window around midnight). Confirmed with the owner (2026-12-10); the trade-off they accepted: a Member east of UTC may see a swap open a few hours after their local midnight.

**Decision on how `change_month` is stored.** The migration's insert trigger fills it, and it is a plain `date` column. A stored generated column would have worked only if `timestamptz AT TIME ZONE 'UTC'` is immutable on the server's version, which I could not confirm and which a trigger does not need. The trigger also means no writer can supply a month that disagrees with `changed_at`. Verified: the migration and its checks ran against a real PostgreSQL engine (an in-process build, not the project's own server), see tasks T013.

**Rejected.** *`counters.js`* (the existing quota store): it needs a reset on the 1st, can drift from reality if the reset is missed, and records no history, so a second store would be needed anyway. *Comparing `member_cities.chosen_at` to now*: no constraint, so two simultaneous swaps both pass; and it loses the history.

### R5. The ledger is written by a trigger on `member_cities`, not by the application

**Decision.** An `AFTER INSERT OR UPDATE OF city_id` trigger on `member_cities` inserts the ledger row, taking `changed_at` from `chosen_at`. The application does one statement (`INSERT … ON CONFLICT` or `UPDATE`) and the rest follows. A refusal of the month's second change surfaces as a unique violation on `member_city_changes_one_per_month`, which the application maps to `409 city-change-not-available`.

**Why.** If the application wrote the ledger, an ad-hoc `UPDATE member_cities` (or a future code path) would change the city with no record and no limit. With the trigger the city *cannot* change without a ledger row, and the limit applies to every writer. It also lets the seeder stamp a historical `chosen_at` and get the history-rule entry for free: "an entry only where a seeded fact implies one, at that fact's own timestamp".

**Rejected.** *Application writes both*: the failure mode above. *A deferred constraint trigger*: nothing needs the check to wait for commit here.

---

## Where the city rule goes in each area

### R6. Threads: the rule goes into `VISIBLE_POST`; a second fragment serves a Member's own posts

**Decision.**
- `thread_posts.city_id text REFERENCES cities(id)`, set on insert to the author's current city.
- `VISIBLE_POST` gains `AND p.city_id = (SELECT city_id FROM member_cities WHERE member_id = $1)`. `$1` is already the viewer in every Threads query (`threads.ts`, line 29), so no query's parameters change. Quotes, replies, profile tabs, mentions, reposts, search and Activity all use `VISIBLE_POST` and inherit it.
- **`VISIBLE_OWN_POST`**, built from the same base (state, author visible, blocks) with `p.author_id = $1` instead of the city clause. It is used by exactly three things: the author's own profile tabs (`loadMemberPosts` when `authorId === viewerId`, which is the route the app's Activity screen and the web profile use), the author's own post detail, and `deleteOwnPost`. That is FR-013 and FR-014. It is never used for a feed.
- **A conversation shares one city, by trigger.** A reply must have its parent's city and a quote its quoted post's city. Writing already refuses a reply or quote to something the author cannot see (`compose.ts` calls `loadVisiblePostRow` with the author as viewer, which now includes the city), so the trigger only guards against any other writer. Because of this, replies and quote embeds under a post the author is viewing from another city (their own old post) are resolved by *the post's* city, not the viewer's: the author sees the thread "as it stands in that city" (spec edge case), and nobody sees a reply whose parent they cannot open.
- **Activity** is left on `VISIBLE_POST` (settled with the owner, 2026-12-10, option A): after a swap, likes, replies and reposts on a post from the old city stop appearing in Activity. The posts stay reachable from the Member's own list. The alternative, always showing interactions with one's own posts, was offered and declined.
- **A label cannot change**: the existing `thread_posts` trigger that refuses a changed body also refuses a changed `city_id` (FR-012, and "Threads are never edited").
- **Index**: a partial index `(city_id, created_at DESC, id DESC) WHERE reply_to_id IS NULL` beside `thread_posts_top_level_idx`, because the For-you feed is "every top-level post, newest first" and would otherwise scan the whole table and filter. `bench:feed` decides whether the old index can be dropped.

**Why.** CLAUDE.md is explicit that `VISIBLE_POST` is *the* rule and a second copy is how a hidden post comes back through a side door. One predicate added in one place is the least risky change available. The own-post fragment is the one unavoidable exception, so it is named, built from the same base, and guarded by a test that fails if a query in `threads/` uses neither fragment (recorded under Complexity Tracking).

**Rejected.** *"Or I wrote it" inside `VISIBLE_POST`*: it would put old-city posts into the Member's own feed. *Filtering in the controller after the query*: breaks keyset paging and counts. *Hiding old-city posts from their author entirely*: contradicts FR-013.

### R7. A label is applied inside the writing transaction, under a lock, and checked by a trigger

**Decision.** Every write path that creates a label reads the author's current city in the same transaction, `SELECT city_id FROM member_cities WHERE member_id = $1 FOR SHARE`, and stores it:
- `createPost` (`compose.ts`): the post's `city_id`.
- `createListing` with `publish` (the default) and `editListing` when `published: true` moves a `draft` or `expired` item to `active`: the listing's `city_id`.

A drafted listing has `city_id NULL` and takes a city when it is published (spec edge case). A trigger on both tables refuses a label that disagrees with the author's current city at the moment of the write (threads: on every insert; listings: on a transition into `active` from `draft` or `expired`), and refuses any later change of `city_id` except that same transition. So a mislabel is impossible from any writer.

**Why.** The `FOR SHARE` lock is what orders a post or publication against a swap. The swap takes the same row `FOR UPDATE`, so exactly one of two outcomes occurs, never a post labelled with a city the Member has already left: either the post commits first and the swap then sees the consequences, or the swap commits first and the post is labelled with the new city.

**Rejected.** *Reading the city from the request principal for the write*: it is read at the gate, earlier than the write, so a swap between the two would mislabel. (The principal's city *is* used for reads, where that window is harmless.)

### R8. Marketplace: the same predicate in browse and detail; a swap is refused while any listing is `active`

**Decision.**
- `l.state = 'active'` is already the whole definition of "open record" (`marketplace_state` is `draft, active, sold, filled, withdrawn, expired, hidden`). Drafts, sold, filled, withdrawn, expired and staff-hidden listings do not block a swap, which is what the spec assumes. A hidden listing the owner cannot edit (`assertEditable`) must not block, or the Member would be trapped.
- Browse, search (`q`), the single-listing read and the "request a listing" flow add `AND l.city_id = $viewerCity`, where the city is the gate's `principal.cityId`. The partial keyset index is extended with `city_id` as its leading column.
- `/marktplatz` (the public aggregate summary) is unchanged and city-agnostic.
- `myListings` still returns every state and now carries `city`; staff moderation lists gain a `city` column and an optional filter.
- A staff `restore` returns a hidden listing to where it was with its old label (spec edge case); the owner can then close it.
- The swap trigger (before `UPDATE OF city_id` on `member_cities`) refuses when an `active` listing exists for the Member. Combined with R7's lock, a listing published during a swap either commits first (and blocks the swap) or waits and is labelled with the new city.

**Why.** It reuses the existing state machine and adds no state (as 037 did). `RESERVED` in the Marketplace controller must keep `q`; the city is never read from the request, so there is no new reserved name.

**Rejected.** *Auto-closing listings at swap*: the PDF says the Member must close them, and a silent close loses a sale.

### R9. Offers: a junction table, and the rule applies to Member viewers only

**Decision.**
- `offer_cities (offer_id, city_id, organisation_id)`: one row per city an offer carries. `OFFER_IN_CITY(cityParam)` is `EXISTS (SELECT 1 FROM offer_cities oc WHERE oc.offer_id = o.id AND oc.city_id = cityParam)`. It is ANDed on **after** `VISIBLE_OFFER` and never in place of it (as `q` is), and `VISIBLE_OFFER` itself is not changed, because its other callers (the push dispatcher, Merchant and staff browsing) do not all want a city.
- Applied for Member viewers on: the list, the category counts (so a category appears only while it has offers in the Member's city), the offer detail, the store page's offer list (`stores/application/profile.ts`) and redeeming. A cross-city offer answers the standard 404.
- A Member's own redemption history (`mine.ts`) is **not** filtered (FR-016).
- Merchant, partner and staff accounts, which the browse route serves "the same for every kind of account" (`browse.ts`, header comment), are not limited to a city. They may pass an optional `cityId` filter, and every offer they see carries its cities (FR-030).
- A multi-city offer is one row in the list and carries all its cities (US2, scenario 3).
- Index `(city_id, offer_id)`.

**Why.** The existing pattern is one visibility constant plus companions (`LEAD_OFFER_ASSET`, `OFFER_JOINS`). The controller already knows the principal's kind, so it passes the city only for Members.

**Rejected.** *A `city_ids text[]` column on `offers`*: a foreign key per element is impossible, the authorisation trigger could not run per element cleanly, and the index would be a GIN for what is a simple equality.

### R10. Offer announcements reach only the offer's cities

**Decision.** `ELIGIBLE_DEVICE` (`push/application/audience.ts`), the single copy of "who a notification may reach", gains a clause for notifications that carry an `offer_id`: the device's Member must currently be in one of that offer's cities. `countAudience`'s stand-in notification row gets `NULL::uuid AS offer_id` so the fragment's scope contract still holds for every caller (the confirm count, the dispatcher's materialisation, the per-batch re-check). The trigger that queues the announcement (`offers_queue_push`) is not touched: CLAUDE.md says never to queue a notification from application code, and a second path would not share the idempotency key.

**Why.** FR-015, and the spec's own principle that nothing is announced that the Member cannot open. Evaluating at dispatch time means an offer whose cities were edited before `valid_from` goes out to the right people.

**Rejected.** *Targeting in the trigger*: it fires on the publish transition and would freeze the audience before the cities can be edited; and the audience rule must stay in one place.

---

## The gate

### R11. A third gate: `city: true`, `403 city-required`, in the place the other two live

**Decision.**
- `loadMember` also selects `mc.city_id`. After the profiling check in `applyMemberGates`, a member route that has not declared `city: true` is refused `city-required` (403) when `city_id IS NULL`. Routes that declare `city: true` (the catalogue read and the Member's own city read and write) still pass the approval and profiling gates, and are the only routes that bypass this one. `onboarding: true` routes (including sign-out) bypass everything, as today.
- `11-rbac` validates the flag exactly as it validates `profiling`: member routes only, value `true`.
- On success the gate sets `principal.cityId`, from the database, per request, the same pattern as `principal.organisationId`. It is **not** read from the token and **not** added to the 30-second permission snapshot, because a swap must take effect on the next request on every device.
- A new problem type `CITY_REQUIRED` (403) in `@gwc/contracts/errors`.
- **Order matters**: a Member who is approved but has not finished profiling is refused `profiling-incomplete` first, so the city step really does come after the existing gates (spec assumption). Profiling routes return before the city check, which is the same short-circuit that already exists.
- **Landing page**: `peekViewer` runs the same gates, so a Member with no city is shown the signed-out landing page, exactly as one who has not finished profiling is today. No change needed, and the landing-viewer test's member needs a city.
- **Mid-session**: an already-signed-in client can receive `city-required` on any request (for example after the migration is deployed). The web console already maps its applicant refusals to a status and re-renders; the app's API client must do the equivalent (R19).

**Why.** This is the platform's existing mechanism, applied once more; the alternative would be a second mechanism for the same job.

**Rejected.** *A client-side check only*: Constitution I. *Folding the city into `/auth/me`'s response and gating nowhere*: the server would not refuse, so a client bug would put a Member in the platform with no city.

### R12. The swap is one `PUT`, with a stale-confirmation echo

**Decision.** `GET /member/city` returns the Member's city plus the facts a client needs to draw the screen: `canChange`, `reason` (`month-used` or `open-records`, never both), `nextWindowOn` (the first of next month, UTC, as `YYYY-MM-DD`), and `openRecords` (id, title, category, for the Member's own `active` listings). The server computes them; the clients only render them.

`PUT /member/city` takes `{ cityId, confirm: { fromCityId, nextWindowOn } }`, where `confirm` echoes what the Member was shown. In one transaction it locks the Member's city row, then refuses in this order: unknown city (422), same city (422), stale confirmation (409, with the fresh facts as extension members), open records (409, with the list), month used (409, with `nextWindowOn`). Otherwise it writes the city, and the trigger writes the ledger. For a first selection `fromCityId` is `null` and there is no open-record or month check beyond the unique constraint.

**Why.** FR-022 and the spec edge cases (month rolling over while the dialog is open; a change made on another device; a record published after the dialog opened) all reduce to "the facts the Member confirmed must still be true when the write happens". An echo makes that explicit and testable, costs no extra round trip, and needs no server-side session state. The server sends facts, not sentences, because it emits no localised text (CLAUDE.md), so the example message in the PDF is built by each client from the same three facts.

**Retry safety.** A repeated `PUT` cannot change the city twice: the second hits the stale-confirmation refusal, or the unique constraint. A client that lost the first response simply re-reads `GET /member/city`.

**Rejected.** *A two-call preview then confirm with a server token*: more state for the same guarantee. *Trusting the client's date*: Constitution I.

---

## Launch and pre-existing data

### R13. The migration is additive and deletes nothing; content from before launch is hidden, not removed

**Decision.** `051` adds columns and tables and removes nothing. `thread_posts.city_id` and `marketplace_listings.city_id` are nullable. The rule that a new post or a live listing carries a city is a trigger that fires on INSERT and on the transition into `active`, **not a CHECK**: even a `NOT VALID` check is evaluated on every later UPDATE of an old row, so it would have stopped staff hiding, the expiry job expiring and an author deleting anything that predates the feature. A row with no city is shown to no Member (the city predicate is false for NULL), is shown to staff as "no city", and in the case of an offer is simply invisible until its Merchant gives it a city and re-publishes. Existing Members have no `member_cities` row, so the gate asks each of them to choose at their next request. Nothing is truncated.

**Why.** The PDF's §8 says there is no live data, "so the database can be truncated". That is a permission, and the spec treats it as a fact to confirm rather than an instruction. Constitution 4.0.0 records that `server/.env` may point a laptop at the real database, and `migrate` runs against whatever that file names. A migration that deleted rows would be a way to destroy production data by running the usual command in the wrong terminal. Making the feature correct on a non-empty database removes the question: the owner's statement can be exactly right and the code never relies on it. It also needs no "clear the database" step in the launch runbook.

**For a developer's database.** `seed:demo` is additive and idempotent and never deletes (CLAUDE.md), so it will not label content that already exists. A local database wants `migrate:down` (development only, it refuses otherwise), then `migrate`, then `seed:dev` / `seed:demo`. [quickstart.md](./quickstart.md) says so.

**If the owner later wants the old content gone.** That is a separate, guarded script (dry run, prints the database it is about to change, refuses without an explicit flag). It is deliberately not part of this feature.

**Rejected.** *A migration that `TRUNCATE`s content tables*: above. *Back-filling old content with a made-up city*: it would invent a fact the platform has no basis for and would put old posts in front of the wrong Members. *`NOT NULL` columns*: the migration would fail on any database that has a post.

### R23. Rollout: app builds already in the field do not know `city-required`

**Decision (confirmed with the owner, 2026-12-10: option A).** Release the new app build first, and deploy the server (which switches the city step on) only after that build is available in both stores. Do not engineer around old builds. The server cannot make an old build understand a new refusal, and every workaround adds machinery this feature does not otherwise need: a server flag would be a new environment variable (the plan promises none), a version header would need a version policy the platform does not have, and exempting old clients from the gate would break the rule it exists to enforce (FR-004: no member area without a city). The plan asks the owner to choose the order (app release first, then the server), and `quickstart.md` includes a mid-session check (a Member already signed in when the rule arrives is stopped cleanly by the new build, R19).

**Why.** What an old build does today with an unknown 403 is generic failure handling. That is safe (nothing leaks, nothing is written) but it is a bad day for every Member who has not updated, which is why the order matters and why it is flagged rather than buried.

**Rejected.** *Gating only on the web at first*: FR-004 and FR-035 say both faces, and it would put the app in a different state from the web.

---

## Merchants

### R14. A Merchant's standing in a city is one row with a status

**Decision.** `organisation_cities (organisation_id, city_id, status pending|authorised|declined, requested_by, requested_at, decided_by, decided_at)`, primary key `(organisation_id, city_id)`. Transitions: an Owner creates a `pending` row; a Super Admin moves it to `authorised` or `declined`; a `declined` row may be requested again (back to `pending`); an `authorised` row is deleted by the removal rule (R16). Decided rows carry who decided and when (FR-027), enforced by a `CHECK`. The deletion is also written to the audit log, so the history is not lost with the row.

**Why.** "Pending or unauthorised cities cannot receive offers" is exactly a status. Keeping it in one row per pair makes duplicates impossible (spec edge case) and gives the Owner's screen a single read.

**Rejected.** *A separate requests table plus an authorisations table*: two sources of truth for one fact, and a join on every authoring check.

### R15. Who may author an offer in a city is one function

**Decision.** The authoring rule in `merchant-cities/application/authoring.ts` (implemented as `checkOfferCities`, `assertMayChange` and `editableOffers` over one predicate, rather than a function returning a set, so the screen's `canEdit` and the server's refusal cannot disagree) is the set of city ids the account may use: for an **Owner**, every `authorised` city of the organisation; for a **Manager**, the cities in `organisation_user_cities` that are still authorised; for a **Manager** or a **Staff** account (the third role, which has Manager authority by the 2026-12-10 clarification), the cities in `organisation_user_cities` that are still authorised, which is empty until an Owner assigns one. Create, update and publish call it inside their transaction and refuse a city outside the set. For an offer that already carries several cities, a Manager or Staff account may change it only if **every** city currently on it is in their set (spec edge case), so they can never change an offer's reach in a city that is not theirs. An offer must carry at least one city.

**Why.** Constitution II: a rule that depends on the target is enforced against the loaded target inside the transaction. One function means the three write paths cannot disagree. It also gives the editor's picker its list.

**Settled with the owner (2026-12-10).** Staff keeps its ability to author offers but only behind an assignment, like a Manager. Existing Staff accounts can author nothing until an Owner assigns them a city. The function is the only place the rule is written, so it is the only place to change if this is revisited.

**Rejected.** *Checking in each route*: three copies. *Putting the role into the database as a constraint*: the actor is not a column of the offer row.

### R16. "Active offer" and the removal rule

**Decision.** An offer is *active* when `state = 'published'` and `now() < valid_until`. That includes one scheduled for a future `valid_from`, because it is about to be live. Drafts, `pending`/`rejected`, withdrawn and ended offers are inactive. Removing an `authorised` row is refused (409 `city-has-active-offers`, naming the offers) while an active offer carries the city; the check is a `BEFORE DELETE` trigger on `organisation_cities`, so a Super Admin, an Owner and an ad-hoc `DELETE` all meet it. Removal cascades to the Manager assignments for that city (FR-034).

A second rule closes the other side: a **deferred constraint trigger** on `offers` requires that a published offer carries at least one city and that every city it carries is `authorised` for its organisation, evaluated at commit. Publishing takes `FOR SHARE` on the organisation's city rows, removal's delete takes them exclusively, so a publish and a removal cannot interleave into a published offer in a removed city.

Inactive offers keep their `offer_cities` rows (history, and the Merchant's list still shows where an old offer ran). They are not blocked by, and not cleaned up by, a removal.

**Why.** It is the PDF's rule ("only after all offers in it are inactive"), made impossible to break rather than checked once. A foreign key would be the obvious tool but would also block removal because of *inactive* offers, which is wrong.

**Rejected.** *A `RESTRICT` foreign key from `offer_cities` to `organisation_cities`*: blocks on inactive offers. *Application-only check*: races with a concurrent publish.

### R17. The staff surface

**Decision.** A Super Admin queue of pending requests and the decision, removal and Owner-removal routes live in `merchant-cities/staff-routes.ts`. Their posture is module `merchant_offers` with flag `edit` (an existing module), and the handler narrows to Super Admin and audits a denial, exactly as the dashboard figures and the staff offer main-media do ("the posture vocabulary has no 'superadmin only'"). The authz matrix gets them with no `anyStaff` exemption. Support's lookup of a Member's city history is a read on the existing `members` module (`GET /admin/members/:id/city-changes`, alongside `…/designations`), returning the ledger rows and nothing else.

**Why.** Reuses two existing patterns, adds no new posture, and gives SC-010 an actual screen or call rather than a database query.

**Rejected.** *A new `cities` permission module*: the permission matrix is a business artefact (BUSINESS_DESCRIPTION §11); adding a module is a product decision, and nothing here needs finer grants than `merchant_offers` already has.

### R18. Non-Member accounts have no city

**Decision.** A Merchant, partner or staff account has no `member_cities` row, is never gated on a city, and sees content of every city with its city labels. Lists they can see (offers; staff Threads, Marketplace and offers lists) accept an optional `cityId` filter and return a `city` / `cities` field on each item.

**Why.** FR-025 and FR-030, and "the one-city and monthly swap rules apply to Members only".

---

## Clients, tests, seeds

### R19. Clients: the gate is a state, the picker is shared per client, the sentences are built client-side

**Decision.**
- **Web**: `lib/capabilities.tsx` maps `city-required` to a new `CITY_REQUIRED` status (beside `APPLICANT`), and the console renders `CityGate` in place of the member area, then refreshes. The picker (`CityPicker`) lists the catalogue grouped by region with a text filter on city and country; it is used by the gate, the Profile swap, the offer editor and the Merchant city request. Region names are interface strings in both catalogues; **city names are shown as supplied** (spec assumption). The confirmation sentence is assembled from `fromCity`, `toCity` and `nextWindowOn`, with the date formatted by the existing locale helper.
- **App**: `session.tsx` gains a `city` state, resolved after profiling (`route()` calls the city status when profiling is complete), and `app/_layout.tsx` gets a `(city)` route group behind a `Stack.Protected` guard, like `(profiling)`. `api/client.ts` handles a `city-required` refusal mid-session by moving the state to `city`, so a Member already signed in when the rule arrives is stopped cleanly. The picker is a `FlashList` with a search field above it (the offers-search rule: the box lives *outside* the loading swap so it does not unmount per keystroke). No new native module.
- **Both**: the Profile City section reads `GET /member/city` and renders `canChange`, `reason`, `nextWindowOn` and `openRecords`; it never recomputes them. A blocked swap lists the records, each linking to where it can be closed. Outcomes use `useReveal` (web) and failures go to `console.error`, not state.

**Why.** It follows how both clients already model onboarding gates, and keeps the rule where Constitution I wants it.

### R20. Tests and fixtures

**Decision.**
- `createMember` in `tests/helpers/auth.ts` assigns a default city (`dubai-ae`) unless told `city: null`. **17 other test files insert members directly** (19 statements in all: offers, redemptions, referrals, marketplace, admin-dashboard, push, profiling, seo, devices); each that goes on to call a member route needs a city, and the plan's first task audits them.
- The per-suite reset lists gain the new tables; `cities` is reference data and, like `gwc_cities`, is not truncated.
- New SQL invariant suites assert each trigger from a second connection (a `UNIQUE` violation, an append-only refusal, an immutable label, a refused removal), and a concurrency suite fires ten simultaneous swaps from one Member and expects exactly one success (SC-005), and a publish racing a swap.
- Existing suites gain cross-city cases with a counter-assertion: a Member in another city gets the same 404 as for a missing id (status, body and headers, as in `ownership.test.ts`), and a Member in the *same* city sees the item (so the test cannot pass against a server that filters nothing).
- The authz matrix and posture tests, `no-select-star`, the PII scans and the seed manifest test are extended; `verify:seo` is run and must not change.

### R21. Seeds and the perf seed

**Decision.** `seed:dev` gives its member accounts a city. `seed:demo` assigns every demo Member a city and labels every demo post, listing and offer. It follows the history rule: a `member_cities` row plus its single ledger entry, stamped at the Member's own selection time (an earlier date for most, so the demo can show a swap being available), and a listing's city is its owner's. `offer_cities`, `organisation_cities` and `organisation_user_cities` are domain state and are seeded for the demo Merchants, with a Manager assigned to one city. The demo seed has no Staff-role user today (only owners and managers), so it gains one, assigned to one city, to exercise the Staff rule. The seed sets nothing for the Members who exist for the gate itself (one demo Member is left with no city so the gate can be shown). `seed:perf` spreads its 5k Members and 50k posts across the catalogue with a skewed distribution, and a flag puts them all in one city for the worst case. `tables.ts` lists the six new tables (`cities` as reference data like `gwc_cities`; `member_city_changes` under the history tables), and the manifest test then covers them.

### R22. Audit and logging

**Decision.** City selection and swaps, Merchant requests and decisions, removals and Manager assignments are written to `audit_log`. The allowlist in `ops/audit.ts` (`SAFE_DETAIL_KEYS`) is an allowlist, so the new detail keys (`cityFrom`, `cityTo`, `cityId`, `organisationId`) are added deliberately, or they would be silently stripped. Audit entries are written inside the transaction (`auditInTransaction`; the implementation chose this over after-commit so a change and its entry cannot come apart). A city is not personal data, so there is nothing new to redact, but search text and member identifiers stay masked as before.

---

## Things deliberately not decided here

- **The sentence shown to the Member.** The PDF's example text is the wording to build from the three facts; the German wording is for the owner to approve.
- **Whether `thread_posts_top_level_idx` can be dropped** once the city index exists: decided by `bench:feed`.
- **Whether the staff queue gets a count badge** in the sidebar: a nicety, not in the spec.
