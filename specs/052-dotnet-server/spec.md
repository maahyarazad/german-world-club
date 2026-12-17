# Feature Specification: The platform API on ASP.NET Core 10 (`dotnet-server`)

**Feature Branch**: `052-dotnet-server` (a spec directory only: no git branch was created. The working
branch is still `051-looping-video-and-marketplace-grid`; create `052-dotnet-server` from it, or from
`main`, before the first commit.)

**Created**: 2026-12-16

**Status**: Draft

**Input** (the user's words): "rewrite the server from Fastify to ASP CORE .NET version 10 - use
https://learn.microsoft.com/en-us/aspnet/core/performance/rate-limit?view=aspnetcore-10.0 for all the
features like rate limiting and middleware setup, Request and response operations, Turn Map methods into
request delegates with the ASP.NET Core Request Delegate Generator, Dependency injection in ASP.NET Core.
Use Vertical Slice Architecture use https://github.com/hasanxdev/DispatchR for CQRS part. Keep the current
server and the deploy job - add another folder and name it dotnet-server. I will provide the deploy
instruction later - this will be published and use as a Kestrel in supervise service on linux."

## What changes, in one paragraph

A second implementation of the platform API is written in `dotnet-server/` on ASP.NET Core 10, Minimal APIs
and Kestrel, organised as vertical slices with DispatchR for commands and queries. It is a **behaviour-
preserving port**: the same endpoints, the same wire shapes, the same PostgreSQL schema, the same Redis keys,
the same cookies and tokens, so that the web client, the Expo app and the staff console are not changed at
all and a member signed in through one server is still signed in through the other. The Node server in
`server/` and its deploy job are **left exactly as they are**; nothing is retired by this feature. The new
server is published as a process run by `supervisor` on Linux, with the deployment recipe to follow from the
owner.

## Non-goals

- No change to any client (`client/`, `expo-client/`), to `packages/contracts`, to `server/`, or to
  `.github/workflows/deploy-*.yml`. Anything the port needs from them is generated *from* them, never edited in them.
- No new product behaviour, no endpoint added or removed, no field renamed, no schema change in the port itself.
  Where the Node server has a defect, the port reproduces it and the defect is listed in `research.md`, not fixed here.
- No deployment automation. The owner will supply it; the plan only records what the process needs.
- No Native AOT. The Request Delegate Generator is used without it.

## User Scenarios & Testing

### User Story 1 — A server that refuses to boot wrongly, and answers like the old one (Priority: P1) 🎯 MVP

An engineer starts `dotnet-server` and gets a process whose platform behaviour is the Node server's: one error
envelope, one request id, the security headers, the canonical-origin redirects, rate limits with the same
buckets, a deadline per route class, circuit breakers per dependency, load shedding, health probes. A route
with no declared access posture, a route class whose outbound budgets do not fit its deadline, or a dependency
with no declared unavailable-behaviour stops the process at boot.

**Why this priority**: every later slice stands on it, and the three boot gates are constitutional (Principle II and V).

**Independent Test**: start the server with a deliberately undeclared route, an over-budget route class and a
breaker with no fallback; each stops the boot with a named message. Start it correctly; `/health/live`,
`/health/ready`, `/auth/csrf` and an unknown path answer with the Node server's status, headers and body shape.

**Acceptance Scenarios**:

1. **Given** an endpoint registered with no posture, **When** the process starts, **Then** it exits non-zero naming the route.
2. **Given** `Σ(outbound budgets) ≥ deadline` for any route class, **When** it starts, **Then** it exits naming the class.
3. **Given** any request that fails unexpectedly, **Then** the answer is the one generic `INTERNAL` problem with the
   request id, a `server_faults` row is written without delaying the answer, and no message or stack is in the body.
4. **Given** a client that sends `x-request-id`, **Then** the server's own ULID is used and the client's is echoed as `x-client-request-id`.
5. **Given** a request for `/Health/Live` or `/health/live/`, **Then** it is the same 404 the Node server gives (routing is case- and slash-exact).

---

### User Story 2 — Sign in, stay signed in, and cross between the two servers (Priority: P1)

A member, a staff member, a merchant user and a partner user sign in, verify a code, refresh, sign out and reset
a password against `dotnet-server` exactly as against the Node server. A session started on one server is
accepted by the other, in both directions.

**Why this priority**: identity is the one thing that cannot be cut over in halves, and token and password
compatibility is what makes a gradual cutover possible at all.

**Independent Test**: a token minted by the Node server is accepted by `dotnet-server` and the reverse; a
password hashed by Node verifies in .NET and the reverse; an OTP challenge issued by one is redeemed by the
other; a session revoked on one is refused on the other on the next request.

**Acceptance Scenarios**:

1. **Given** a member's stored Argon2id hash, **When** they sign in through `dotnet-server`, **Then** it verifies with
   the parameters stored in the hash itself, whatever they are, and no one is forced to reset.
2. **Given** an access token for audience `member` presented to a staff route, **Then** the answer is 403
   `insufficient-permission`, not 401, as today.
3. **Given** two simultaneous sign-ins, **Then** at most the configured number of password hashes run at once, and memory stays bounded.
4. **Given** an unknown account, **Then** the response time and body match a wrong password (the dummy-hash rule).
5. **Given** a refresh token used twice, **Then** the lineage is revoked and both requests are refused (replay is compromise).

---

### User Story 3 — Every route's access rule is the same, proved by a table (Priority: P1)

For every route and every kind of caller (anonymous, member in each state, staff with and without the grant,
merchant, partner), the allowed and refused outcomes are identical to the Node server's, including the gates
(approval, profiling, city) and the object-level 404s.

**Independent Test**: a route manifest exported from the Node server lists method, path, posture, budget class,
rate-limit buckets and produced content type for every route; `dotnet-server`'s own endpoint metadata is compared to it and the
build fails on any difference. The ported authorization matrix runs against both servers over HTTP.

**Acceptance Scenarios**:

1. **Given** the manifest, **Then** the set of method+path pairs in `dotnet-server` equals it (no extra route, none missing), apart from routes explicitly marked not yet ported.
2. **Given** a member who has not completed profiling, **When** they call a route that is not `profiling: true`, **Then** 403 `profiling-incomplete`, identically.
3. **Given** a listing owned by someone else, **Then** 404, indistinguishable from an absent id in status, body and headers.

---

### User Story 4 — The member product, slice by slice (Priority: P2)

Onboarding, profiling, cities, profile, devices, events, referrals, Threads, messaging, the marketplace and its
moderation, media upload and delivery behave as they do today. Each domain is one vertical slice that can be
ported, tested and switched over on its own.

**Independent Test**: for a domain, the ported suite passes against `dotnet-server` and the response bodies
have the same shape as Node's responses to the same requests (SC-003).

**Acceptance Scenarios**:

1. **Given** a domain's routes, **Then** every response body has the same shape as Node's for the same request, and no key Node does not write.
2. **Given** a message accepted for sending, **Then** it is committed before anyone is told, and a failed notification cannot roll it back.
3. **Given** an upload of 25 MB over a slow link, **Then** the deadline covers the whole upload, and a HEIC photo is refused `unsupported-media-type`.

---

### User Story 5 — Merchants, offers, stores, redemptions, push and mail (Priority: P2)

Merchant stores, offers with their media, city authorisation, redemptions, the push outbox and its staff send tools, and the mail outbox behave as today, including at-most-once push delivery and persist-before-notify.

**Independent Test**: the redemption ledger, city-removal guard and push-claim suites pass against `dotnet-server`
over the same database; a push is claimed by exactly one of two servers.

---

### User Story 6 — The public face and search engines (Priority: P2)

The landing pages, sitemap, robots, legacy redirects, canonical origin, structured data and the
signed-in avatar on `/` and `/en` are served by `dotnet-server` with the Node server's markup, caching headers and crawl posture.

**Independent Test**: an HTTP crawler (the successor of `verify:seo`, which today boots the Node app in-process and
cannot be pointed at another server) walks the real sitemap on `dotnet-server` and exits non-zero on any status,
metadata, JSON-LD or canonical problem.

---

### User Story 7 — Staff console APIs and background work (Priority: P3)

Admins and roles, the dashboard figures, SEO staff tools, server-fault reading, the RAG question endpoint, the twelve scheduled jobs, the video derivative worker and the OpenAPI docs behave as today, and exactly one server runs the jobs.

**Independent Test**: with both servers up, `job_runs` shows no job started by both in the same tick once ownership is set; every job is individually enableable and every run recorded.

---

### User Story 8 — Published as a Kestrel process under supervisor (Priority: P3)

`dotnet publish` produces a folder that runs on Linux as `supervisor`'s child, binds a loopback port, honours
the three deployment preconditions, drains on SIGTERM within supervisor's wait, and logs structured JSON to stdout.

**Independent Test**: publish, run under a local `supervisord`, send SIGTERM during a request, and see the request finish and the process exit 0.
*Deployment steps themselves are deferred by the owner.*

### Edge Cases

- A request that the Request Delegate Generator could not see at build time. Silent runtime fallback is not acceptable; the build fails.
- `HEAD` on a route registered for `GET` (Fastify answers it; Minimal APIs do not by default).
- `Retry-After` and `RateLimit-*` headers on a success, not only on a 429.
- Two servers both holding a job, both holding a push batch, or both processing one video asset.
- A browser holding a CSRF secret minted by the other server.
- A stored password hash with parameters other than today's policy.
- A timestamp that reaches JSON with seven fractional digits instead of three.
- A `bigint` or `numeric` column that Node's driver delivered as a string.
- A culture-sensitive lower-casing of a public path.
- Proxy headers from a peer the server does not trust: every client looks like the proxy and shares one rate-limit bucket.

## Requirements

### Functional Requirements

- **FR-001**: `dotnet-server/` MUST build with the .NET 10 SDK, target `net10.0`, and run on Kestrel with no IIS and no reverse-proxy-specific hosting model.
- **FR-002**: Every HTTP route, status code, header that a client reads, cookie (name, attributes, path), body shape and problem `type` MUST equal the Node server's, except for the differences listed in `contracts/http-parity.md`.
- **FR-003**: Endpoints MUST be Minimal API `Map*` calls the Request Delegate Generator can see; any RDG diagnostic MUST fail the build.
- **FR-004**: Business operations MUST be commands and queries handled through DispatchR; an endpoint MUST do request/response shaping only.
- **FR-005**: Code MUST be organised by use case (vertical slices); a slice MUST NOT reference another slice's handler or private types.
- **FR-006**: Every endpoint MUST declare an access posture, a route class (deadline) and its rate-limit buckets; an endpoint without a posture MUST stop the boot.
- **FR-007**: Rate limits MUST use the named buckets of `server/src/config/rate-limits.ts` (same max, window, dimension, fail-open or fail-closed), enforced across instances through Redis, with `ratelimit-*` and `retry-after` headers and the `rate-limited` problem.
- **FR-008**: Each route class MUST have a deadline; `Σ(outbound budgets) < deadline < request timeout` MUST be asserted at boot.
- **FR-009**: Each outbound dependency MUST have a declared unavailable-behaviour; fail-closed dependencies MUST be unable to take a fallback.
- **FR-010**: Authorization MUST be resolved per request from the database; nothing but identity is read from the token.
- **FR-011**: The server MUST verify and mint EdDSA (Ed25519) access tokens with the existing PEM keys, and verify existing Argon2id hashes, OTP digests, refresh-token hashes and the Redis denylist key as they are stored.
- **FR-012**: The same PostgreSQL database MUST serve both servers with no schema change by the port. Queries MUST name their columns.
- **FR-013**: The two servers MUST be able to run side by side; exactly one MUST run scheduled jobs, and the outbox claims MUST remain at-most-once per device.
- **FR-014**: Media MUST be validated by content, stripped of metadata, derived at the declared breakpoints, stored content-addressed in the existing layout, and the original MUST never be served; video MUST be served with byte ranges.
- **FR-015**: Configuration MUST use the existing environment-variable names and the refusals `server/src/config/env.ts` makes today: production MUST NOT boot when `CANONICAL_ORIGIN`, `TRUST_PROXY`, `REDIS_URL`, `JWT_PRIVATE_KEY`, `JWT_PUBLIC_KEY` or `EXPO_ACCESS_TOKEN` is unset, when `REDIS_ENABLED` is not `true`, or when `SMS_DEV_LOG` is on; `TRUST_PROXY` MUST be a hop count or `false`, never `true`; `CONNECTION_TIMEOUT_MS` MUST exceed `REQUEST_TIMEOUT_MS`. In addition, and **stricter than the Node code**, production MUST NOT boot when `KEEP_ALIVE_TIMEOUT_MS` is unset, because the constitution's Technology & Security Baseline names keep-alive among the settings with "no silent default" (see Q4).
- **FR-016**: Logs MUST be structured, redact credentials and contact details centrally, and mask the text of `q`.
- **FR-017**: Rules the contracts package computes (mobile-number validity, profiling steps, media sniffing, category modes) MUST be ported with golden vectors exported from the TypeScript implementation.
- **FR-018**: A route manifest, permission constants, cookie and media constants and the golden vectors MUST be generated from the Node server and `packages/contracts` without editing them. No request or response schema is generated and Zod is not used on the .NET side: the C# DTOs are the schema (A-006), and the wire shape is held to Node's by the recorded-shape comparison (SC-003). The problem catalogue is the exception to generation, by the owner's decision (A-007): it is the hand-written `Problems` class in `contracts/owner-supplied/`, and a test MUST fail the build when it differs from `packages/contracts/src/errors.ts` in any entry. Problem bodies are one closed, typed family covering every outcome Node can produce (`contracts/problem-responses.md`).
- **FR-019**: `/admin/docs` and its OpenAPI document MUST stay gated on `settings.read`; an unauthenticated copy MUST exist only when `ASPNETCORE_ENVIRONMENT=Development`, by registration, not by a check.
- **FR-020**: The process MUST drain on SIGTERM: stop accepting, finish in-flight requests within a configured window, stop the job scheduler, exit 0.
- **FR-021**: The parity harness and generators MUST NOT be npm workspaces of the repository root, and MUST NOT change the root lockfile.

### Key Entities

- **Slice** — one use case: endpoint, request, handler, validator, response. The unit of porting and of cutover.
- **Access posture** — the declared audience and gates of an endpoint (public, member with onboarding/profiling/city flags, staff with module and flag or any-staff, merchant, partner).
- **Route class** — a named deadline and the outbound dependencies a request of that class may call inline.
- **Bucket** — a named rate limit: dimension, max, window, failure mode.
- **Dependency policy** — a breaker's thresholds and its declared unavailable-behaviour.
- **Route manifest** — the generated, language-neutral list of what the Node server exposes; the oracle for parity.
- **Shared store** — a table, Redis key or directory both servers read or write; its format is frozen (`data-model.md`).
- **Job** — a named scheduled task with a cron, an `enabled` flag in the database and a run log.

## Success Criteria

### Measurable Outcomes

- **SC-001**: 100% of the method+path pairs in the route manifest that `dotnet-server` implements match it in posture, route class, bucket list, declared content type and crawl posture, whether or not the route has been switched over; every manifest route not yet implemented is listed by the same test and must be owned by `node` in `cutover/route-ownership.json`. The comparison is a failing test, not a review.
- **SC-002**: 0 differences across the ported access matrix (every route class × every principal kind) when the same suite runs over HTTP against both servers.
- **SC-003**: For every (method, route, status) that the parity suites exercise against both servers, the shape of the `dotnet-server` response body (key set, JSON type of each value, `null` versus an absent key, shape of array elements) equals the shape of Node's; and `GwcJsonContext` is the only serialiser and replaces the default resolver, so a response type that is not registered fails the request instead of being written.
- **SC-004**: A token, password hash, OTP digest and refresh token created by either server is accepted by the other (4 of 4 directions pass).
- **SC-005**: Under the benchmark scripts, 5 runs per server on the same hardware and database with the first run discarded as warm-up, the median p95 of the .NET server for the Threads hot paths is at most 1.10 times the Node server's and within the `bench:feed` budgets (300 ms feed, 150 ms Activity).
- **SC-006**: `verify:seo` equivalent crawl of the real sitemap reports 0 problems on `dotnet-server`.
- **SC-007**: With the real Kestrel socket, a 25 MB upload at 5 Mbps completes inside the `media-upload` deadline and one that exceeds it is answered 503 `request-deadline-exceeded`.
- **SC-008**: 0 RDG diagnostics, 0 `SELECT *`, 0 endpoints without posture in the build.
- **SC-009**: No client, `server/` file, root lockfile or deploy workflow is modified by this feature (checked by `tools/check-touch-boundary.sh`, which `dotnet test` runs, and by a path-filtered CI diff if Q5 adds one).
- **SC-010**: Any one domain can be switched between servers, and back, without a client release and without signing anyone out.

## Assumptions

- **A-001**: The owner's production host can run .NET 10 (self-contained publish assumed so the host needs no runtime) and has, or will have, `supervisor`, a reverse proxy in front of Kestrel, `ffmpeg`, and Redis. The recipe is theirs to give.
- **A-002**: Node and .NET both stay deployed during the transition; the existing `deploy-server.yml` keeps deploying Node unchanged.
- **A-003**: `server/migrations/*.sql` stays the single source of schema while both servers exist. New migrations are expand-then-contract so the Node server keeps working. The .NET server checks the schema version at boot and does not apply migrations in this feature's first phases.
- **A-004**: Development and tests use a scratch PostgreSQL and Redis, as the Node suites do; a laptop `.env` never points at production.
- **A-005**: Native dependencies (libvips through NetVips, libsodium through NSec) are acceptable; their licences (LGPL-3.0 for libvips) are recorded for the owner in `research.md`.
- **A-006**: The C# DTO records and `GwcJsonContext` are the contract of `dotnet-server`; nothing in it is generated from, or validated against, Zod or a JSON Schema. The Zod schemas in `packages/contracts` remain Node's and the clients' own source, read by a person when a DTO is written. What a DTO must write is decided by what Node is observed to write, which the shape comparison (SC-003) enforces. (The constitution's 2.0.0 note says Zod was removed while the code, `CLAUDE.md` and feature 037 say it is back; that drift is listed for the owner in `node-drift-notes.md` and no longer affects this feature.)
- **A-007**: `packages/contracts` and everything the Expo app imports from it stay exactly as they are; nothing in `dotnet-server` replaces or edits them. For errors only, the .NET server uses the owner-supplied static class `Problems` (`specs/052-dotnet-server/contracts/owner-supplied/Problems.cs`, 73 entries) instead of a generated file; all 73 were compared with `errors.ts` on 2026-12-17 and equal it in type URI, title and status. Endpoints are Minimal APIs only, with no MVC.
- **A-008**: The owner amended the constitution to 5.0.0 on 2026-12-17 so that Principle I no longer requires one shared package imported by every client: each implementation language holds its own typed definitions, held together by the checks in the amendment's Sync Impact Report. That edit is the one change outside `dotnet-server/` and `specs/052-dotnet-server/` this feature depends on, and `tools/check-touch-boundary.sh` allow-lists that exact path (SC-009).
- **A-009**: The owner instructed on 2026-12-17 that `dotnet-server` uses **Entity Framework Core** for data access (Dapper is not used). EF Core never owns the schema (no migrations; A-003 stands) and never replaces a database guarantee; its model is generated from the database. The rules, and what was run to establish them, are in `contracts/data-access.md`.

## Open Questions (do not block planning)

- **Q1 — Constitution.** *Resolved 2026-12-17.* The owner amended the constitution to 5.0.0: Principle I no longer requires one shared package, and a server in another language is held to `@gwc/contracts` by an entry-by-entry catalogue test, by parity with the running Node server (then recorded goldens) and by typed DTOs. See A-008 and `constitution-compliance.md` (T191).
- **Q2 — Cutover shape.** All at once per environment, or domain by domain behind the proxy? The design supports both; the plan recommends domain by domain. The owner's deploy instruction decides.
- **Q3 — Migrations after Node is retired.** Which runner owns `server/migrations`? Deferred; `dotnet-server migrate` is a later task, not part of the first phases.
- **Q4 — `KEEP_ALIVE_TIMEOUT_MS` drift (found while reading `env.ts`, pre-existing).** Constitution "Technology & Security Baseline" (and `CLAUDE.md`) say keep-alive has no silent default and production startup MUST fail when it is unset. The Node code gives it a 72 000 ms default and does not require it. **Decision taken in this plan:** `dotnet-server` follows the constitution, because it is new code and the constitution outranks existing code ("the design changes — not the principle"). So `dotnet-server` refuses to boot in production without `KEEP_ALIVE_TIMEOUT_MS`; a host `.env` that omits it will stop the .NET server, loudly, in staging, which is the intended failure. Left for the owner: whether to fix the Node server too (out of scope here; `server/` is untouched).
- **Q5 — CI workflow.** Add a path-filtered `.github/workflows/dotnet-server-ci.yml` (build, test, generated-file freshness, the SC-009 path-boundary check), or leave CI to the owner's deploy instruction? Default in the plan: not added; the boundary, generated-file freshness and gitignore checks run under `dotnet test` instead, so a local test run fails on a violation. It would be a new file only and would not touch `deploy-*.yml`.
