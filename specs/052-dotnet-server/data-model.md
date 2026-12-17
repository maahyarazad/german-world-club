# Data Model: The platform API on ASP.NET Core 10

**Feature**: 052-dotnet-server | **Date**: 2026-12-16

This feature changes **no table, column, index, trigger, Redis key or file layout**. So this document has two
halves: (A) the surface the two servers share, which is frozen while both exist, and (B) the new in-process
types of `dotnet-server`, which are the only things this feature models.

The authoritative schema is `server/migrations/*.sql` (53 files, `001`–`052`, plus `delete-member.sql` and a
`local/` folder). It is not copied here: a copy is a second place the schema lives.

---

## A. The shared surface (frozen while both servers exist)

### A1. Rules that govern every shared table

1. **Expand, then contract.** Any migration added while both servers run must leave the Node server working:
   add nullable columns, add tables, add indexes; never rename, drop or tighten in the same release.
2. **The port never disables a trigger.** `members` and `organisations` refuse `DELETE`; `audit_log` is
   append-only by revoked grants; `thread_posts` bodies and `thread_post_media` are immutable; `referrals`,
   `xp_entries`, `member_city_changes` refuse `UPDATE`/`DELETE`; `server_faults` has a 30-day delete floor.
   `session_replication_role = replica` is allowed in **test helpers only** (as in `tests/marketplace/helpers.ts`).
3. **A response is a projection, never an entity.** A query that reaches a response ends in a projection into its own record, and no `SELECT *` appears in raw SQL (tests scan for both; `contracts/data-access.md` §8). EF Core entities carry every column of their table, hashes included, and never leave a handler.
4. **The database connects as the same role** `DATABASE_URL` names today, so the revoked grants on `audit_log`
   apply to the .NET server unchanged.
5. **Same transaction boundaries.** Where Node does check-then-write under a row lock (`FOR UPDATE`, `FOR SHARE`,
   `SKIP LOCKED`, advisory locks in `admins/update.ts`, `cities`, `merchant-cities`, `redemptions`), the slice
   does the same in the same order; the lock order is part of the deadlock-avoidance design and is copied, not redesigned.

### A2. Tables where *behaviour*, not only shape, is shared

| Table(s) | Shared protocol the .NET server must honour |
|----------|--------------------------------------------|
| `sessions`, `refresh_tokens` | One active session per `member_devices` row (partial unique index); staff and organisation accounts keep one per account. Refresh token = 32 random bytes, base64url on the wire, **SHA-256 stored**; single use; presenting a consumed token revokes the whole lineage. `revoked_reason` values are constrained by `sessions_revoked_reason_check`: a new reason needs a migration in the same change. |
| `otp_challenges` | Digest = `SHA-256("<challengeId>:<code>")` (bytes). Five-attempt ceiling, 5-minute expiry, bound to `device_id` (web = the literal `'web'`). Purposes: `login`, `device_approval`, `mobile_verification`, `email_verification`, `password_reset`. A reset challenge is invisible to every endpoint that does not redeem resets. Comparisons are constant-time. |
| `member_devices` | A browser is an entry because it holds `gwc_bid`, stored only as its SHA-256. `known_at` is set by an SMS proof or an approved application and cleared by "end this device", a status change (by trigger) and not by sign-out or the 30-day idle expiry. |
| `members.password_hash`, `admin_users`, `organisation_users` | Argon2id PHC strings. A row whose hash does not start `$argon2` is `RESET_REQUIRED`. Verification honours the parameters inside the string. |
| `job_definitions`, `job_runs` | `job_definitions(name, schedule, description, enabled, last_run_at, updated_at)`: seeded `ON CONFLICT (name) DO UPDATE` **without touching `enabled`**; `enabled` read on every tick. `job_runs`: row inserted at start (`job_name`), updated at end (`finished_at`, `outcome` ∈ `success|failure`, `items_processed`, `error` ≤ 500 chars); a crash leaves `finished_at` NULL on purpose. |
| `mail_outbox`, `message_mail_schedule` | Rows claimed by moving `next_attempt_at` forward under `FOR UPDATE SKIP LOCKED`; `message_mail_schedule.last_scheduled_for` compared for **equality** with `mail_outbox.next_attempt_at` to decide "still waiting"; delivered rows have their variables cleared (reset tokens). The onboarding email code is **never** queued. |
| `push_notifications`, `push_deliveries`, `push_devices` | `UNIQUE (notification, device)`; claim `pending → sending` in one statement; only a provable refusal returns to `pending`; a `sending` row past its lease becomes `failed (outcome unknown)` and is never resent; the offers trigger (`offers_queue_push`) is the only producer of offer notifications (`idempotency_key = 'offer:'||id`). Application code never queues one. |
| `assets`, `asset_variants`, `media` counters | Content-addressed by checksum of the original; `ready` only with derivatives; a `ready` asset never leaves `ready` under a backfill; stored bytes charged in the transaction that records a file; MP4 is all-or-nothing for a new upload. |
| `counters` (`db/counters.ts`) | Quotas under a row lock; **not** the rate limiter. |
| `audit_log` | Written by the same actions with the same `SAFE_DETAIL_KEYS` allow-list; `actor_kind` is the `account_kind` enum (staff = `'admin'`). City-change entries are written inside the transaction (`auditInTransaction`). |
| `server_faults`, `server_fault_suppressions` | Keyed by the server-minted request id; written from an allow-listed shape (route pattern, never a URL), never awaited, per-instance cap `SERVER_FAULTS_PER_MINUTE`. |
| `schema_migrations(filename, applied_at)` | The .NET server **reads** it. At boot it refuses to start if a file it was built against is missing; `/health/ready` reports `pending`. It does not apply migrations in phases A–D. |

### A3. Redis

| Key | Written by | Value / TTL | Read by |
|-----|-----------|-------------|---------|
| `denylist:sid:<sessionId>` | sign-out, revocation | `'1'`, `SETEX` 86 400 s (`DENYLIST_TTL_SECONDS` = access-token lifetime, **derived**, never a second number) | every authenticated request |
| rate-limit counters | each server | **separate per server** (Node's plugin keys are not reproduced) | its own limiter |
| (sitemap cache) | each process | in memory, not Redis | n/a |

Without Redis the Node denylist falls back to an in-memory map and production refuses to boot; the .NET server
does the same. The session row's `revoked_at` is checked on every request in any case.

### A4. Files

`FILE_STORAGE_PATH` (or `MEDIA_LOCAL_PATH`) holds originals and derivatives, content-addressed; `asset_variants`
rows describe each file (`variant`, `format` ∈ `webp png jpeg webm mp4 m3u8 m4s`, width, height, bytes). The
.NET server reads files Node wrote and writes files Node can read. The exact directory layout is in
`modules/media/local_storage.ts` and is copied in the media slice; no new layout is introduced. The original
is never served. S3 storage (`MEDIA_S3_*`) is a later slice and is the only storage code not yet planned in detail.

---

## B. New in-process types (`Gwc.Server`)

### B1. `AccessPosture` (endpoint metadata, required)

| Field | Type | Rule |
|-------|------|------|
| `Audience` | `Public \| Member \| Staff \| Merchant \| Partner` | required |
| `Module`, `Flag` | `Modules.*`, `Flags.*` (generated) | **Staff only**, both required unless `AnyStaff` |
| `AnyStaff` | `bool` | staff only; forbids `Module`/`Flag`; the capabilities route's exemption |
| `Onboarding`, `Profiling`, `City` | `bool` | member only; each lifts one gate; `false` is not a declaration (the type has no `false` constructor) |
| `Requires` | `string?` | member flag name (`granted[requires] === true`) |
| `ContentType` | `string?` | optional, from `.DeclaresContentType`, used only where the Node route sets `config.produces` (three routes today: `GET /robots.txt` `text/plain`, `GET /sitemap.xml` `application/xml`, media delivery `binary`; the HTML pages set none); crawl posture is NOT stored here, it is derived by `SurfacePosture` |

Validation = `validateAuthConfig` ported rule for rule (`11-rbac.ts`). Token audience for a route audience:
`Member → "member"`, `Staff → "admin"`, `Merchant → "merchant"`, `Partner → "partner"`.
Gate order for a member (copy, do not reorder): live session → status (`locked`/`inactive`/`ended`) → [`Onboarding`
stops here] → application `denied` → email unconfirmed → application `pending` → [`Profiling` stops here] →
profiling incomplete → city required unless `City` → `Requires` flag.

### B2. `RouteClass` and `RouteBudget`

17 classes (`public-page`, `sitemap`, `auth`, `otp-send`, `email-send`, `member-read`, `member-write`,
`media-upload`, `checkout`, `marketplace`, `messaging`, `threads`, `admin-read`, `admin-write`, `admin-report`,
`rag`, `health`), each `{ DeadlineMs, Calls[] }`. Outbound budgets (ms): payments 8000, sms 10000, mail 10000,
geocoding 3000, redis 250, mediaImage 6000, mediaVideoJob 300000, ragEmbed 5000, ragGenerate 20000, pushExpo 10000, pushFcm 10000.
Invariant, asserted before `app.Run()`: for every class `Σ(Calls) < DeadlineMs < RequestTimeoutMs`, and every
`Call` names a known dependency. `health` is exempt from the deadline.

### B3. `Bucket`

`{ Name, Dimension ∈ ip|account|phone|challenge|session, Max, Window, OnStoreError ∈ FailOpen|FailClosed }`, 17
buckets copied from `rate-limits.ts`: `public-read` 300/min ip (fail-open), `sign-in-ip` 100/15 min ip,
`sign-in-account` 5/15 min account, `otp-send` 60/h phone, `otp-verify` 60/10 min challenge, `register` 60/h ip,
`email-code-send` 5/h account, `password-reset` 3/h account, `password-reset-sms` 3/h phone, `password-reset-ip`
20/h ip, `refresh` 60/h session, `member-api` 600/min account (fail-open), `admin-api` 1200/min account
(fail-open), `write-heavy` 60/min account, `upload` 30/h account, `messages` 120/min account, `rag-ask` 10/min ip.
Only `public-read`, `member-api` and `admin-api` fail open; every other bucket fails closed. The file is the
source of truth and a test compares this table to it.
`OnStoreError` has no default and `Dimension` decides the stage: `ip` is keyed in the middleware stage, every other
dimension in the endpoint-filter stage. A bucket is **not** a quota.

### B4. `DependencyPolicy`

`{ Name, Timeout, FailureRatio, MinimumThroughput, BreakDuration, Unavailable ∈ FailClosed|RefuseRetryLater|EnqueueForLater|SaveWithoutCoordinates|PerBucketSkipOnError|RetryLater, RetrySafe, Why }`.
`FailClosed` dependencies (`payments`, `mediaImage`, `mediaVideo`) are run through a gate type that has no
fallback parameter. A business rejection is never a breaker failure.

### B5. `Principal`

`{ Id, Kind ∈ member|admin|merchant|partner, SessionId, DeviceId?, OrganisationId?, Role?, CityId? }`, rebuilt on
**every request** from the database; `CityId`, `OrganisationId`, `Role` and permissions are never read from the token.
The access token carries exactly `sub, sid, aud, typ=access, jti, iat, exp`; a token with any other claim set is
refused at mint time by the same strict schema.

### B6. `Problem` and the `ProblemResponse` family

`Problem(Type (URI), Title, Status)` and the 73 `Problems` entries are the owner-supplied catalogue, equal to `packages/contracts/src/errors.ts`. A problem on the wire is a `ProblemResponse` (`type, title, status, detail, instance, requestId`) or one of 13 sealed subtypes that add typed members: `errors[]` for validation, the city extras, the media extras, the marketplace `problems[]`. Each subtype fixes its own catalogue entry; none is declared outside `ProblemResponses.cs`; every one is registered in `GwcJsonContext`. There is no open dictionary, so no member can shadow a standard one. Every outcome, its writer and its Node source line: `contracts/problem-responses.md`.

### B7. `ManifestRoute` (generated, test-only)

`{ Method, Path, Access, Budget, Buckets[], Produces?, Owner ∈ node|dotnet, Crawl{indexed, public} }`.
The comparison test asserts equality of `(Method, Path, Access, Budget, Buckets, Produces, Crawl)` for every endpoint that exists in `dotnet-server`, switched over or not (`Produces` comes from `.DeclaresContentType`, `Crawl` from `SurfacePosture.For`, never from endpoint metadata), that every `Owner = dotnet` route has an endpoint, and it prints the manifest routes not yet implemented.

### B8. `JobDefinition`

`{ Name, Cron, Description, Handler }` for the 12 platform jobs. Runtime state is the shared `job_definitions` and
`job_runs`, not memory.

---

### B9. The EF Core model (generated)

`GwcDbContext` maps all 82 tables (81 entity classes plus one untyped join table) and 32 PostgreSQL enums as CLR enums. It is generated by `tools/Gwc.ModelTool` from the database that Node's migrations build, committed under `src/Gwc.Server/Generated/Model/`, and is a **view** of §A, never a source: a column that exists only in the model is a defect, and `ModelTool check` (T018) fails on any difference. EF never creates or changes a table. Rules and evidence: `contracts/data-access.md`.

## C. State transitions

### C1. A session (shared with Node)

```
(sign-in) ──> active ──refresh──> active (new refresh token, old one consumed)
   active ──sign-out / end device / status becomes locked|inactive|ended──> revoked(reason)
   active ──refresh lineage expired, or member device unused 30 days (sessions.expire)──> revoked('expired')
   active ──a consumed refresh token is presented again──> revoked (whole lineage)  // replay = compromise
```
A revocation writes `revoked_at`, then the Redis denylist entry. A token whose `sid` is denylisted **or** whose row is
revoked is refused `session-revoked`.

### C2. Job ownership (new, cutover)

```
unset ──(owner declares)──> node-owned   : .NET scheduler idle, JOBS_ENABLED absent
node-owned ──(Node scheduler stopped, then JOBS_ENABLED=true on .NET)──> dotnet-owned
dotnet-owned ──(rollback: JOBS_ENABLED removed, Node scheduler started)──> node-owned
```
Invariant checked after every transition: no `job_name` has two `job_runs` rows whose `[started_at, finished_at]` overlap.

### C3. A video asset (shared)

```
processing ──all files written and charged──> ready
processing ──job fails after retries──> failed(reason)        // never left processing
ready ──backfill, any error──> ready (unchanged)               // a backfill never demotes
```
Claim for work: `SELECT … FOR UPDATE SKIP LOCKED` on `processing` rows; the job writes and charges **only the files that are missing**.

### C4. A domain's cutover (new)

```
node ──(proxy prefix switched)──> dotnet ──(proxy prefix switched back)──> node
```
A domain is `dotnet` only if every one of its manifest routes passes the parity suite against `dotnet-server` and
the cross-sign tests pass. There is no per-row state; the proxy is the switch.
