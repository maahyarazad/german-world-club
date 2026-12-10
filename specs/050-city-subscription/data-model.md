# Data Model: City Subscription

Phase 1 for [plan.md](./plan.md). The schema is one migration, `server/migrations/051_city_subscription.sql`, additive and re-runnable like the files before it (`IF NOT EXISTS`, `DO $$ … EXCEPTION WHEN duplicate_object`, `CREATE OR REPLACE FUNCTION`, `DROP TRIGGER IF EXISTS` then `CREATE TRIGGER`). It deletes and rewrites nothing (research R13).

Fragments below are the constraint, not the whole statement. Column lists are complete.

## Overview

```text
cities ◄──────────────┬───────────────────────────────────────────────┐
  (250 rows)          │                                               │
                      │                                               │
members ──1:1── member_cities ──1:n── member_city_changes (ledger)    │
   │                  │ city_id                                       │
   │                  ▼                                               │
   ├── thread_posts.city_id ──────────────────────────────────────────┤
   └── marketplace_listings.city_id ──────────────────────────────────┤
                                                                      │
organisations ──n:m── organisation_cities (status) ◄────────────────┐ │
   │                      ▲                                         │ │
   ├── organisation_users │ (owner | manager | staff)               │ │
   │        └──n:m── organisation_user_cities (Manager assignment) ─┘ │
   └── offers ──n:m── offer_cities ───────────────────────────────────┘
```

## Enums

| Enum | Values | Notes |
|---|---|---|
| `city_region` | `north-central-america`, `latin-america-caribbean`, `europe`, `middle-east`, `asia`, `africa`, `oceania` | The owner's seven groupings (45, 25, 75, 16, 54, 25, 10). Display names are interface strings, not data. |
| `city_authorisation` | `pending`, `authorised`, `declined` | A Merchant organisation's standing with a city. British spelling to match the spec; the enum is internal and the API uses the same words. |

## New tables

### `cities` (reference data)

| Column | Type | Notes |
|---|---|---|
| `id` | `text` PRIMARY KEY | Slug: `<ascii-name>-<iso2>` (research R2). `CHECK (id ~ '^[a-z0-9]+(-[a-z0-9]+)*$')` |
| `name` | `text` NOT NULL | As supplied: `São Paulo`, `Washington, D.C.`, `Bali (Denpasar)`. |
| `country_code` | `char(2)` NOT NULL | ISO 3166-1 alpha-2. `CHECK (country_code ~ '^[A-Z]{2}$')` |
| `country_name` | `text` NOT NULL | As supplied: `United States`, `Türkiye`, `China (Hong Kong SAR)`. |
| `region` | `city_region` NOT NULL | |
| `sort_order` | `smallint` NOT NULL UNIQUE | The owner's numbering, 1 to 250. |

- `UNIQUE (lower(name), country_code)` is FR-002.
- Populated by the migration (250 rows, `ON CONFLICT DO NOTHING`). Never written by application code and never truncated by tests (like `gwc_cities`).
- The migration's test asserts: 250 rows; regional counts 45 / 25 / 75 / 16 / 54 / 25 / 10; `sort_order` is exactly 1..250.

### `member_cities`: a Member's one current city

| Column | Type | Notes |
|---|---|---|
| `member_id` | `uuid` PRIMARY KEY REFERENCES `members(id)` ON DELETE RESTRICT | One row per Member, so "exactly one city" is the primary key. |
| `city_id` | `text` NOT NULL REFERENCES `cities(id)` ON DELETE RESTRICT | |
| `chosen_at` | `timestamptz` NOT NULL DEFAULT `now()` | When this city became current. The seeder may set it; the application never does. |

No row means "no city yet", which is the gate's condition.

### `member_city_changes`: the append-only ledger

| Column | Type | Notes |
|---|---|---|
| `id` | `uuid` PRIMARY KEY DEFAULT `gen_random_uuid()` | |
| `member_id` | `uuid` NOT NULL REFERENCES `members(id)` ON DELETE RESTRICT | |
| `from_city_id` | `text` REFERENCES `cities(id)` | NULL for a first selection. |
| `to_city_id` | `text` NOT NULL REFERENCES `cities(id)` | |
| `changed_at` | `timestamptz` NOT NULL | Copied from `member_cities.chosen_at`. |
| `change_month` | `date` NOT NULL | The first day of `changed_at`'s month in UTC. **Filled by the insert trigger**, so a writer can never supply a month that disagrees with `changed_at`, and it does not depend on `AT TIME ZONE` being immutable (the generated-column alternative was dropped; see research R4). |

- `CONSTRAINT member_city_changes_one_per_month UNIQUE (member_id, change_month)`: **the monthly limit**, and the reason a first selection uses that month's change.
- `CHECK (from_city_id IS DISTINCT FROM to_city_id)`.
- Index `(member_id, changed_at DESC)` for support's history read.
- Under the seed's history rule: one row per seeded Member, stamped at `chosen_at`, and nothing else.

### `organisation_cities`: a Merchant organisation's standing per city

| Column | Type | Notes |
|---|---|---|
| `organisation_id` | `uuid` NOT NULL | |
| `kind` | `organisation_kind` NOT NULL DEFAULT `'merchant'` | `CHECK (kind = 'merchant')`, with `FOREIGN KEY (organisation_id, kind) REFERENCES organisations (id, kind)`: the idiom `offers` already uses, so a partner can never hold a city. |
| `city_id` | `text` NOT NULL REFERENCES `cities(id)` | |
| `status` | `city_authorisation` NOT NULL DEFAULT `'pending'` | |
| `requested_by` | `uuid` NOT NULL REFERENCES `organisation_users(id)` | An Owner. |
| `requested_at` | `timestamptz` NOT NULL DEFAULT `now()` | |
| `decided_by` | `uuid` REFERENCES `admin_users(id)` | A Super Admin. |
| `decided_at` | `timestamptz` | |

- PRIMARY KEY `(organisation_id, city_id)`: a city is requested at most once per organisation; a declined one is requested again by moving the same row back to `pending` (and clearing the decision).
- `CHECK ((status = 'pending') = (decided_at IS NULL AND decided_by IS NULL))`: a decision always names who and when, and a pending row has none.
- Index `(status, requested_at)` for the staff queue.

### `organisation_user_cities`: Manager and Staff assignments

| Column | Type | Notes |
|---|---|---|
| `organisation_user_id` | `uuid` NOT NULL | |
| `organisation_id` | `uuid` NOT NULL | Denormalised so both foreign keys can be composite. |
| `city_id` | `text` NOT NULL | |
| `assigned_by` | `uuid` NOT NULL REFERENCES `organisation_users(id)` | An Owner. |
| `assigned_at` | `timestamptz` NOT NULL DEFAULT `now()` | |

- PRIMARY KEY `(organisation_user_id, city_id)`.
- FOREIGN KEY `(organisation_id, city_id)` REFERENCES `organisation_cities(organisation_id, city_id)` **ON DELETE CASCADE**: removing a city ends every assignment for it (FR-034). Needs the primary key above, which exists.
- FOREIGN KEY `(organisation_user_id, organisation_id)` REFERENCES `organisation_users(id, organisation_id)`: needs `UNIQUE (id, organisation_id)` on `organisation_users`, which the migration adds (harmless, `id` is already unique).
- A trigger (below) requires the user's role to be `manager` and the city's status to be `authorised`.

### `offer_cities`: the cities an offer carries

| Column | Type | Notes |
|---|---|---|
| `offer_id` | `uuid` NOT NULL REFERENCES `offers(id)` ON DELETE CASCADE | |
| `city_id` | `text` NOT NULL REFERENCES `cities(id)` | |
| `organisation_id` | `uuid` NOT NULL | The offer's organisation, so the authorisation can be checked without a join. |

- PRIMARY KEY `(offer_id, city_id)`.
- `FOREIGN KEY (offer_id, organisation_id) REFERENCES offers (id, organisation_id)` (needs `UNIQUE (id, organisation_id)` on `offers`, below) makes the denormalised column impossible to get wrong, with no trigger.
- Index `(city_id, offer_id)`: what a Member's list reads.
- **No foreign key to `organisation_cities`**: a `RESTRICT` key would also block removal because of *inactive* offers, which is wrong (research R16). The check is the deferred trigger below. Inactive offers keep their rows as history.

## Changes to existing tables

| Table | Change | Notes |
|---|---|---|
| `thread_posts` | `ADD COLUMN city_id text REFERENCES cities(id)` | Nullable. Existing rows keep NULL and are shown to no Member (R13). **No CHECK**: the rule that a new post carries its author's city is the insert trigger below, because a CHECK, even `NOT VALID`, is evaluated on every later UPDATE of a legacy row and would stop an author deleting, or staff hiding, a post that predates the feature. The existing state guard is extended so `city_id` cannot change (FR-012). Index `(city_id, created_at DESC, id DESC) WHERE reply_to_id IS NULL`. |
| `marketplace_listings` | `ADD COLUMN city_id text REFERENCES cities(id)` | Nullable (a draft that was never published, and legacy rows). **No CHECK**, for the reason above: the insert and going-live trigger requires a label on every non-draft insert and on every transition into `active`. Indexes `(city_id, created_at DESC, id DESC) WHERE state = 'active'` and `(city_id, category, created_at DESC, id DESC) WHERE state = 'active'`. |
| `organisation_users` | `ADD CONSTRAINT … UNIQUE (id, organisation_id)` | For the composite key on `organisation_user_cities`. `id` is already unique, so this cannot fail. |
| `offers` | `ADD CONSTRAINT … UNIQUE (id, organisation_id)` | For the composite key on `offer_cities`. Same reasoning. |

Why triggers and not `CHECK … NOT VALID`: the migration must be correct on a database that already holds content, and a `NOT VALID` check still rejects any later UPDATE of an old row that leaves it unlabelled (the expiry job, a staff hide, an author deleting). The triggers fire only on INSERT and on the transition into `active`, so legacy rows stay fully usable and simply stay invisible. A later labelling of old content, if the owner ever wants it, is a separate act.

## Triggers

Ten new, one extended. Every one exists because the rule involves more than one row or must survive an ad-hoc query (Constitution IV). Refusals use `RAISE EXCEPTION … USING ERRCODE, CONSTRAINT = '<name>'`, and the application recognises the cause by the constraint name (`error.constraint`), as `thread_posts_has_content` already does.

| # | Table and event | Rule | Application sees |
|---|---|---|---|
| 1 | `member_cities` AFTER INSERT OR UPDATE OF `city_id` | Insert the ledger row (`from` = old city or NULL, `to` = new, `changed_at` = `chosen_at`). A second change in a month violates `member_city_changes_one_per_month`. | `409 city-change-not-available` |
| 2 | `member_cities` BEFORE UPDATE OR DELETE | DELETE is refused (a Member cannot remove their city, FR-003). An UPDATE of `city_id` is refused if the Member has any listing in state `active`. `member_id` cannot change. | `409 city-open-records` (with the list, read by the application) |
| 3 | `member_city_changes` BEFORE UPDATE OR DELETE | Refused: the ledger is append-only. | never, absent a bug |
| 4 | `thread_posts` BEFORE INSERT | `city_id` is required and must equal the author's current city; a reply must equal its parent's city and a quote its quoted post's (a conversation shares one city). | never, the application writes it right; a defect, not a user error |
| 5 | `marketplace_listings` BEFORE INSERT OR UPDATE | A non-draft insert needs a `city_id`. On going live (insert as `active`, or `draft` or `expired` becoming `active`): `city_id` must equal the owner's current city. In any other update `city_id` cannot change, so a staff restore (`hidden` to `active`) keeps the old label. A `draft` may carry NULL. | as above |
| 6 | `organisation_cities` BEFORE DELETE | Refused while an *active* offer (`state = 'published' AND now() < valid_until`) of that organisation carries the city. Applies to a Super Admin, an Owner and an ad-hoc `DELETE` alike. A row that is not `authorised` is not guarded. | `409 city-has-active-offers` (with the offers, read by the application) |
| 7 | `offers` CONSTRAINT TRIGGER, DEFERRABLE INITIALLY DEFERRED, AFTER INSERT OR UPDATE OF `state` | At commit, a `published` offer has at least one `offer_cities` row and every one is `authorised` for the offer's organisation. | `409 offer-city-required` / `422 city-not-authorised` |
| 8 | `offer_cities` CONSTRAINT TRIGGER, DEFERRED, AFTER INSERT OR DELETE | The same check for the offer an `offer_cities` row belongs to, so adding or removing a city on a published offer is judged too (trigger 7 alone would not fire, because editing cities does not touch `offers.state`). | as above |
| 9 | `organisation_user_cities` BEFORE INSERT | The user's role must be `manager` or `staff` (an Owner already has every authorised city), and the `organisation_cities` row must be `authorised` (taken `FOR SHARE`). | `422 city-not-assignable` |
| 10 | `organisation_cities` BEFORE UPDATE | Status moves only `pending` to `authorised` or `declined`, and `declined` back to `pending`. An authorised city leaves only by removal (trigger 6). | `409 city-request-decided` |
| ext | `thread_posts` existing immutability trigger | Also refuses a changed `city_id`. | never |

Not triggers, on purpose: the Owner/Manager/Staff authoring rule (it depends on the *actor*, which is not a column; research R15). Who decided a city request is written by the staff handler and the audit log keeps the actor; `decided_by` is `ON DELETE SET NULL` like onboarding's `reviewed_by`, so only *when* is pinned by a CHECK.

### Lock ordering

Two orderings matter and are fixed here so they cannot be got wrong later.

1. **A write that takes a label, and a swap.** The writer takes `member_cities … FOR SHARE` (reading the city); a swap `UPDATE`s that row (exclusive). They serialise on one row. A writer that arrives first commits, and the swap then sees it (trigger 2 for a listing). A swap that arrives first commits, and the writer, after waiting, reads the new city.
2. **A publish and a city removal.** Publishing takes the organisation's `organisation_cities` rows for the offer's cities `FOR SHARE`; removal's `DELETE` is exclusive. The deferred triggers 7 and 8 re-check at commit.

## State transitions

**A Member's city.** `no row` → (first selection) → `city A` → (swap, at most once per UTC calendar month, never while a listing is `active`) → `city B` → … There is no transition to "no row": delete is refused.

**A Merchant organisation's standing in a city.**

```text
 (none) ──Owner requests──► pending ──Super Admin──► authorised ──removal (guarded)──► (none)
                              │ ▲                        
                              │ └──Owner requests again──┐
                              ▼                          │
                           declined ─────────────────────┘
 pending / declined ──Owner removes (not guarded)──► (none)
```

**A Marketplace item's label.**

```text
 draft (city NULL) ──publish──► active (city = owner's city at that moment) ──sold/filled/withdrawn/expired/hidden──► keeps its city
 expired ──publish again──► active (city = owner's CURRENT city, may differ)      hidden ──staff restore──► previous state, OLD city
 active ──unpublish──► draft (keeps its old city until published again, which replaces it)
```

**An offer.** `draft` → `published` requires one or more cities, all `authorised`; `published` offers that are ended or withdrawn are inactive and no longer block a removal.

## Derived values

None of these is stored.

| Value | Definition |
|---|---|
| `nextWindowOn` | The first day of the month after `now()` in UTC, as `YYYY-MM-DD`. Always defined. It is the date shown in the confirmation, and the date a `month-used` Member's next swap opens. |
| `reason` | `open-records` if an `active` listing exists, else `month-used` if a ledger row exists for the current `change_month`, else none. When both hold, `open-records` is reported (the Member can act on it; the month cannot be acted on). |
| `canChange` | A Member with no city: always true. Otherwise `reason` is none. |
| `openRecords` | The Member's own listings in state `active`: id, title, category. At most 20, because 20 is the listing quota. |
| An offer's *active* | `state = 'published' AND now() < valid_until` (includes one scheduled for the future). |

## Seed and test manifests

- `seed/tables.ts`: `cities` as reference data beside `gwc_cities` (populated by the migration, not the seeder); `member_cities`, `organisation_cities`, `organisation_user_cities`, `offer_cities` as seeded domain state; `member_city_changes` under the history tables with the consistent-history rule (one entry per seeded `member_cities` row, at its `chosen_at`). `tests/seed/table-manifest.test.js` compares the manifest to the live schema, so a missing one fails the build.
- `tests/seed/no-live-credentials.test.ts` is unaffected: no new table holds a credential.
- The suites' reset lists gain the five non-reference tables; `TRUNCATE members … CASCADE` already reaches `member_cities` and `member_city_changes` through their foreign keys.
- Seeded content: every demo post, listing and offer gets a city, and a seeded listing's city is its owner's (trigger 5 checks this, so the seeder cannot mislabel by mistake). One demo Member is left without a city so the gate can be demonstrated.

## Migration notes

- Adding a nullable column without a default and creating the small new tables are instant. Two indexes are created on `thread_posts` and `marketplace_listings` (about 50k rows in the perf seed; a third on `offer_cities` is on a brand-new table); the runner gives each file a transaction, so `CREATE INDEX CONCURRENTLY` is not available and a plain `CREATE INDEX` takes a short write lock. Acceptable at this size and during a launch with no live traffic; recorded so nobody is surprised.
- Header comment, per convention, ends with a **Rollback** section: drop the new triggers, tables and columns in reverse order. It is valid because nothing else refers to them. In development `migrate:down` already drops everything.
- The 250 `INSERT`s are generated from [city-catalogue.md](./city-catalogue.md) by a script kept next to the migration's test, which also asserts the migration and the catalogue agree, so the two cannot drift. The country-code mapping is explicit in that script (100 country labels, with Hong Kong and Macao carrying their own codes).
