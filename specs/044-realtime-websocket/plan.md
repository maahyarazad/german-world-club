# Implementation Plan: Real-time delivery over WebSocket (notifications, messages and XP)

**Branch**: `044-realtime-websocket` (not created: no branch hook is registered; create it from `main` before implementing) | **Date**: 2026-11-30 | **Spec**: [spec.md](./spec.md)

**Input**: Feature specification from `/specs/044-realtime-websocket/spec.md`

## Summary

Both clients keep their badges current by asking the server, on every member page, twice a minute (a six-way `UNION ALL` for Activity and a whole inbox page for Messages), and the app's open conversation never updates at all. This feature adds the transport the Technology Baseline and feature 008 already planned: **a WebSocket per signed-in client**, so the server tells the client when something changes.

**What travels** is deliberately small: the member's authoritative unread counts (computed by the server, only for people who are connected, coalesced), a new message (the very object `GET /messages/conversations/:id` returns, to its participants only), "this changed, reload it" hints for Activity and the inbox, and, for Refer & earn, **the data itself** (the XP balance, the stage counts and the first page of the referral list and XP history, built by the very functions the page's three GETs call), so an open page updates without a single request. Every list, rule and visibility decision stays on the existing REST endpoints, so a client without a socket works exactly as today by polling, and a dropped connection loses nothing because every event is announced **after** the row is committed.

**How it is built.** `@fastify/websocket` keeps the socket inside Fastify's lifecycle, so the route-posture gate, `app.guard` authentication and rate limiting apply unchanged and a refusal is an ordinary HTTP answer before any upgrade. There is one route per kind of account. A new `realtime` route class bounds the handshake and exempts the established connection from the handler deadline; the connection's life is bounded instead by the sign-in's expiry, a heartbeat, and per-account and per-instance caps. Revocation is honoured by closing on `denylist.add`, and, because a database trigger can revoke a session without it, by a 10-second liveness check **before every private frame**. Events fan out across instances over Redis pub/sub (production already requires Redis), falling back to local delivery.

**Clients.** One framework-free, tested connection manager lives in `@gwc/contracts` (the Expo app has no test runner, so this is the only way its behaviour is tested at all); the web console and the app each add a thin adapter (cookie URL and Web Locks refresh; bearer header and `AppState`). The web layout's two `setInterval`s go; the app's `use-unread` and a new Messages indicator read from one provider.

**Production safety.** The feature ships **off** in production until the proxy in front of Node is known to pass upgrades and its idle timeout is stated (a required setting when enabled). With it off, or the proxy refusing, nothing changes for anyone: clients are refused, back off and keep polling.

**No migration.** Feature 008's research said real-time "adds no tables", and it adds none. Two small additive REST endpoints are included (`GET /messages/unread`, `POST /messages/conversations/:id/read`).

## Technical Context

**Language/Version**: TypeScript (strict) on Node 22; Fastify 5.12; web client React 19 + Vite; app Expo SDK 57 / React Native 0.86 (its built-in `WebSocket`, which applies handshake `headers` on both platforms, checked in the RN source)

**Primary Dependencies**: **new, server only:** `@fastify/websocket` ^11.3.7 (MIT, Fastify org, Fastify 5, depends on `ws` ^8.16, `fastify-plugin` ^6 which the server already has) and `ws` as a direct dependency (it is installed today only through Expo's dev tooling, and the deploy installs `--omit=dev`). Existing: `@fastify/redis`/`ioredis` (pub/sub on a duplicated connection), `pg`, Zod, `@gwc/contracts`. **No new package in either client.**

**Storage**: none new. PostgreSQL unchanged (no migration, no trigger). Redis only as a transient bus; nothing is stored in it.

**Testing**: vitest. Server: `describe.skipIf(!hasDatabase)`, `buildOnboardingApp()`, the library's `injectWS`, plus a real `ws` client for what only a socket shows; Redis suites `skipIf(!REDIS_ENABLED)` like the existing ones. Contracts: the client core with a fake socket, clock and random. Web: jsdom with a fake `WebSocket`. **The Expo app has no test runner**; it is covered by the shared core's tests, `tsc`, `expo lint` and the device scenarios.

**Target Platform**: Linux server behind an unknown proxy (a deployment precondition, not an assumption); browsers; iOS and Android.

**Project Type**: web service + web client + mobile app sharing `packages/contracts`.

**Performance Goals**: an event reaches a connected recipient within 2 s (SC-001, SC-002); one event to 1,000 sockets within 1 s p95; 5,000 idle connections per instance below the load-shedding threshold (SC-008, `bench:realtime`). The saving to measure: today the server recomputes Activity and the inbox for every open page every minute; after, only for someone something happened to who is listening.

**Constraints**: a route must declare its posture or the server will not boot; every request class has a bounded budget asserted at boot; authorization is never read from a token; queries in `application/` name their columns; no credential in a log; the server emits no localised text; announcements run after commit, outside the transaction, and may never fail the request; the app has no inline style objects and shows no refusal it only needs to log; **the server is HTTP/1.1 behind the proxy's TLS** (the upgrade needs it).

**Scale/Scope**: 4 routes from one factory; 1 route class (+ a deadline exemption); 2 rate-limit buckets; 4 settings; 1 dependency pair; a hub, a bus (memory and Redis), a liveness cache and a coalescer; a generic publisher (`message`, `lazy`, `invalidate`) with a thin helper per domain (messages, Activity, referrals), called from **14 existing write functions**; 2 REST endpoints; 1 shared mapper moved; 2 new contracts modules (types and the client core); a web provider plus 5 edited pages; an app provider plus 6 edited screens and 2 small exports from `api/client.ts`.

No `NEEDS CLARIFICATION` remains. Open items for the requester are below; none blocks the design.

## Constitution Check

*GATE: passed before Phase 0; re-checked after Phase 1 (below).* Against constitution **4.0.0**.

| Principle | Verdict | How this feature meets it | Automated check |
|---|---|---|---|
| **I. One rule set, three clients** | Pass | Unread counts and "what a participant may see" are computed on the server and sent as authoritative numbers; a client **replaces** its number, never increments it, so no client re-implements Activity's visibility rule. Event types, zod schemas and every number (intervals, back-off, close codes) live once in `@gwc/contracts/realtime`, and the connection behaviour itself lives once in `@gwc/contracts/realtime-client` with a thin adapter per platform. The Messages badge becomes a single server rule instead of a client sum over one page. Authentication *mechanism* differs (cookie, bearer header); the *outcome* is the same `app.guard` | contracts tests for the schemas and for **every row** of the close-code/reconnect tables; the `toMessage` deep-equal test (socket frame equals REST read); a client test that a `badge` replaces, not adds; a guard scan that no badge `setInterval` remains outside the fallback; the `referrals` frame equals the three REST responses for the same owner |
| **II. Declare every posture** | Pass | Four routes each declare `config.auth.audience` affirmatively (staff `anyStaff: true`) and use `onRequest: app.guard`, so an undeclared one stops the boot and every HTTP refusal is a connection refusal. A new `originGuard` runs first. Authorization is re-resolved from server-held state: at the handshake (the guard), and for a socket's life by the liveness check before every private frame (≤ 10 s) plus immediate closure on `denylist.add`. A message goes only to its participants, resolved by the participants query at publish time (the target-dependent rule enforced on the loaded target) | authz matrix rows for the four routes; handshake suite (every SC-004 case + its counter-assertion); session suite (denylist, the lock **trigger**, expiry); the boot posture gate; a no-frame-to-a-non-participant test |
| **III. Published state matches real state** | Pass | No public page, sitemap or crawl posture changes. A `badge` count is computed live by the same function as `GET …/unread`, never from a cached copy; a `message` frame is the REST object; hints carry no data, so nothing on a socket can disagree with the endpoint a page then reloads through | counts-equal-REST tests; the deep-equal test |
| **IV. Integrity lives in the database** | Pass | The Baseline's "a message MUST be persisted before it is delivered" is the ordering: every announcement runs **after commit and outside the transaction**, and a failure is logged and swallowed (`notifyAfterCommit`'s existing shape). Nothing is stored for real-time: no event table, no queue, no count column (counts are derived from `last_read_at` and the existing computed Activity query). The one write, `markRead`, is idempotent and by an existing row. The `referrals` frame is **read-only** and never calls `getOrCreateLink`, which would create a link. A lost frame is repaired by resync, so no integrity property depends on a connection | `persist-before-notify` extended to the socket (the announcement is broken on purpose and the message still commits and returns `201`); `markRead` idempotency; the coverage scan (below) |
| **V. Failure is explicit and bounded** | Pass, with one recorded departure | The upgrade request has a **declared** budget (class `realtime`, 2 s, Σ outbound 250 ms) asserted at boot with the rest; the established connection is bounded by the token's expiry, a heartbeat with a server drop rule (2 intervals) and a client drop rule (2.5), per-account and per-instance caps, a 1 KiB client-frame limit and a drain window on shutdown. The Redis bus has a **declared fallback** (local delivery plus client resync) through the existing `app.withRedis`. Connect-rate limits fail **permissive** (`skipOnError: true`): refusing a connection only costs a client its optimisation, and a protection must not cause the outage. Handshakes are refused under load shedding; open sockets are not touched. Badge recomputation is coalesced (300 ms) so a burst cannot become a query storm. The departure is in Complexity Tracking | budget assertion with the new class; a connection outlives the handshake deadline **and** the same test fails when the exemption is removed; induced Redis failure falls back; limits suite (cap, rate, shedding, 1008/1009); drain test |
| **VI. The server shapes what leaves it** | Pass | Every frame is serialised through zod, which drops any key not declared; hints carry no data; a `message` is the existing mapper's output to its participants only; a `referrals` frame is the output of the existing read functions to the referrer only, with a referee shown as the handle or "First L." the REST list shows; no frame carries an email, phone number, name, token or contact detail. **No credential is accepted in an address**, so none can reach a log; opens and closes are logged with ids only, and the existing central redaction covers `authorization` and `cookie`. New queries name their columns | the logging-redaction gate extended over a connection's whole life (cookie, bearer, `?token=`); `no-select-star` over the new queries; `no-server-localisation` (frames carry no text); the schema drop-undeclared test; `referrals/no-pii` extended to the frame |

**Technology & Security Baseline**: *"Real-time transport is additive; a message MUST be persisted before it is delivered"* is the design's ordering rule, not a side effect. *"Credentials MUST be short-lived and server-revocable"*: a socket ends at its token's expiry and when its session ends. *"Settings that must agree with infrastructure MUST have no silent default; production startup MUST fail when they are unset"*: the proxy's idle timeout is exactly such a fact, so `REALTIME_PROXY_IDLE_TIMEOUT_MS` is required in production **when the feature is enabled**, and the feature is off unless enabled so that deploying the code cannot fail a boot.

**Workflow gates**: each principle above has at least one automated check that fails the build; the access-control matrix, the log scan, the budget assertion and induced dependency failure (Redis) are all extended, not bypassed.

**Constraints from CLAUDE.md this plan honours**: "a message is persisted before anyone is told about it" and "in-app real-time transport is a later feature" (this is it; `delivered_at`/`read_at` stay absent by decision); "authorization is never read from the token"; "three gates refuse to boot" (route with no `config.auth`; Σ outbound budgets; a dependency with no declared fallback); "a third-party plugin's routes are still your routes" (the library's routes are declared per kind, inside the posture gate); "the server emits no localised text"; "Messages are delivered on read today" is superseded by this feature and the CLAUDE.md paragraph is rewritten in the same change; "never run tests against the dev or production database".

**Post-design re-check**: still passes. The departures and one behaviour change are recorded below.

## Project Structure

### Documentation (this feature)

```text
specs/044-realtime-websocket/
├── spec.md                          # 5 stories, FR-001..046, SC-001..010, decisions taken on the requester's behalf
├── plan.md                          # this file
├── research.md                      # R1..R18: decisions and rejected alternatives, and the facts checked
├── data-model.md                    # no tables; the hub's runtime state, the bus, the wire shapes
├── quickstart.md                    # runnable validation, by story, plus the automated checks
├── contracts/
│   ├── realtime-protocol.md         # endpoints, handshake, frames, lifecycle, close codes, numbers
│   ├── rest-additions.md            # GET /messages/unread, POST /messages/conversations/:id/read, the shared mapper
│   ├── clients.md                   # the shared core, the web console, the Expo app, the fallback
│   └── operations.md                # settings, proxy preconditions, CSP, shutdown, metrics, rollout
└── checklists/requirements.md
```

### Source Code (repository root)

```text
packages/contracts/
├── package.json                                   # + exports ./realtime, ./realtime-client
├── src/realtime.ts                                # NEW  frame types + zod schemas + every number (back-off, intervals, close codes, limits)
├── src/realtime-client.ts                         # NEW  the framework-free connection manager (R11)
├── src/messaging.ts                               # (+ UnreadMessages type)
└── tests/realtime.test.ts, realtime-client.test.ts # NEW  schemas; the manager against every close-code and reconnect row, fake socket/clock/random

server/
├── package.json                                   # + @fastify/websocket, ws (dependencies)
├── src/config/
│   ├── env.ts                                     # + REALTIME_ENABLED, REALTIME_PROXY_IDLE_TIMEOUT_MS (required in production when enabled), _MAX_CONNECTIONS, _MAX_PER_ACCOUNT; env.realtime
│   ├── budgets.ts                                 # + class 'realtime' { deadlineMs: 2000, calls: ['redis'] }
│   └── rate-limits.ts                             # + 'realtime-connect-ip' (ip, 120/min), 'realtime-connect' (account, 30/min), both skipOnError: true
├── src/plugins/
│   ├── 02-security-headers.ts                     # + connect-src 'self' + the explicit wss origin
│   ├── 12-deadline.ts                             # the handler race skips an EXEMPT_CLASSES set ('health', 'realtime')
│   └── 16-realtime.ts                             # NEW  the hub, the bus, app.realtime; closes on onClose. (@fastify/websocket itself is registered early in app.ts, before the static and console scopes, because it must precede every route)
├── src/modules/realtime/
│   ├── routes.ts                                  # NEW  one factory -> GET /realtime/{member,staff,merchant,partner}: config.auth, onRequest [originGuard, ...app.guard], preHandler rate limit
│   ├── controller.ts                              # NEW  the (synchronous) socket handler: hello, snapshot, message/pong/resync handling, close handling
│   └── application/
│       ├── hub.ts                                 # NEW  byChannel / bySession, caps, eviction, send, drain
│       ├── connection.ts                          # NEW  one connection: heartbeat, expiry timer, liveness cache, resync limit
│       ├── liveness.ts                            # NEW  the authenticate checks as a function (session, status, organisation), cached 10 s
│       ├── bus.ts                                 # NEW  Bus interface; memory and redis (duplicate connection, app.withRedis, fallback local)
│       ├── publish.ts                             # NEW  app.realtime.{message, lazy, invalidate}: generic, imports no domain; after-commit, never throws, builds a frame only if the channel is listening, coalesced; builders registered by name
│       └── origin.ts                              # NEW  the Origin rule against CORS_ORIGINS ?? [canonicalOrigin]
├── src/modules/messaging/
│   ├── routes.ts, controller.ts                   # + GET /messages/unread, POST /messages/conversations/:id/read; toMessage moved
│   └── application/
│       ├── wire.ts                                # NEW  toMessage, shared by the controller and the publisher
│       ├── unread.ts                              # NEW  messageUnreadCount: one aggregate over all conversations; used by GET /messages/unread and the builder
│       ├── realtime.ts                            # NEW  the 'messages-badge' builder (calls messageUnreadCount) and its registration
│       └── converse.ts                            # notifyAfterCommit also calls app.realtime.message; markRead also announces the badge and the inbox
├── src/modules/threads/application/               # threads.ts (setReaction, setFollow, deleteOwnPost), compose.ts (createPost), moderate.ts (moderatePost), relations.ts (setRelation), activity.ts (markSeen): announce after commit
│   └── realtime.ts                                # NEW  the 'activity-badge' builder (the existing unreadCount) and its registration
├── src/modules/referrals/application/             # attribution.ts (recordReferral), ledger.ts (reversal): announce
│   └── realtime.ts                                # NEW  the 'referrals' frame builder: balanceOf + stageCounts + listReferrals + listXp, read-only, no link; the referrer lookup
├── src/modules/onboarding/application/            # review.ts (applyDecision), and the automatic paths that call it: announce to the referee's referrer
├── src/modules/profiling/application/complete.ts  # announce to the referee's referrer
├── src/modules/auth/sessions.ts                   # createDenylist gains onAdd(listener); the hub subscribes
├── src/ops/metrics.ts                             # + realtimeConnections, realtimeEvents, realtimeRefusals, realtimeCloses, realtimeBusFailures
├── src/scripts/bench-realtime.ts                  # NEW  + "bench:realtime" in package.json
├── README.md                                      # + the proxy precondition beside TRUST_PROXY / KEEP_ALIVE_TIMEOUT_MS
└── tests/realtime/                                # NEW  handshake, session, budget, limits, messages, activity, referrals, coverage, bus
    tests/messaging/unread-and-read.test.ts        # NEW
    tests/authz/matrix.test.ts, ops/logging-redaction.test.ts, resilience/budget-assertion.test.ts, ops/no-server-localisation.test.ts, console/shell-csp.test.ts   # extended
    tests/ops/realtime-env.test.ts                 # NEW  (beside push-env.test.ts): production with the flag on and no idle timeout fails to boot

client/
├── dev-server.ts                                  # + '/realtime' in API_PREFIXES; proxy ws: true
├── src/realtime/                                  # NEW  socket.ts (adapter), RealtimeProvider.tsx, useRealtime.ts
├── src/member/MemberLayout.tsx                    # both setIntervals and focus listeners removed; useBadges(); fallback poll only while disconnected
├── src/console/admin/AdminLayout.tsx, src/organisation/OrganisationLayout.tsx   # mount the provider
├── src/member/messages/Inbox.tsx, Conversation.tsx, src/member/threads/Activity.tsx, src/member/Referrals.tsx   # react to frames
└── tests/realtime/                                # NEW  provider, badges, fallback, zero-polling-while-connected, each page

expo-client/german-world-club/
├── src/api/client.ts                              # + currentAccessToken(), refreshTokens() (joins the existing single-flight refresh)
├── src/realtime/                                  # NEW  socket.ts (adapter), realtime-provider.tsx, use-realtime.ts
├── src/hooks/use-unread.ts                        # reads the provider; one source for both call sites; fallback poll only while disconnected
├── src/app/_layout.tsx                            # mounts the provider (member and organisation sessions only)
├── src/app/(member)/_layout.tsx                   # Marketplace tab badge for unread Messages
├── src/app/(member)/marketplace/messages/index.tsx, [id].tsx, profile/activity.tsx, src/components/referrals-view.tsx   # react to frames
└── (no new strings: only a number on a badge)
CLAUDE.md                                          # the "delivery is on read" paragraph is rewritten; the real-time rules are added
```

## Delivery order

1. **Contracts**: frame types and schemas, the numbers, the client core and its tests. Nothing else can start without the shapes, and this is where the app's connection behaviour gets its only tests.
2. **Server foundation (US1)**: dependencies; settings and the production precondition; the `realtime` class, the deadline exemption and the buckets; the CSP; plugin `16`; hub, connection, liveness, the memory bus; the four routes; metrics. First action: **verify the library's behaviour** this plan marks "to verify" (a plain `GET` to a socket route; the under-pressure and rate-limit hooks on an upgrade). Then the handshake, session, budget and limits suites.
3. **Publishers and the first events (US2, US3)**: move `toMessage`; the two REST endpoints; `app.realtime`, badges and the coalescer; announce from the messaging and Activity write functions; the coverage scan. Server-side end-to-end tests.
4. **Referrals (US4)**: the `referrals` frame builder (read-only, no link, the same four functions the endpoints use); announcing from the four XP and stage writes with the referrer lookup; tests for all four kinds of account, that the frame equals the three REST responses, and that it never creates a link.
5. **Redis bus (US1, multi-instance)**: the adapter, the revocation envelope, the induced-failure test.
6. **Web (US2 to US5)**: adapter, provider, layouts, pages (including `replaceFirstPage` on the paged-list hook so a `referrals` frame replaces the first page), dev proxy, tests including zero polling while connected and zero requests on a Refer & earn update.
7. **Expo (US2 to US5)**: `api/client.ts` exports, adapter, provider, `use-unread`, the Messages indicator, the four screens (with `usePaged` taking a replaced first page); `tsc`, lint, device checks.
8. **Operations**: README precondition, CLAUDE.md, `bench:realtime`, the quickstart end to end, the rollout in `operations.md`.

Steps 3 and 4 can proceed in parallel after 2; 6 and 7 after 1 and the server's frames from 2 and 3, in parallel with each other.

## Complexity Tracking

| Departure or cost | Principle | Why it is needed | The simpler alternative, and why it was rejected |
|---|---|---|---|
| A route class whose established connection is **exempt from the handler deadline** | V ("every request MUST have a bounded time budget") | A WebSocket handler runs for hours; the deadline plugin would answer 503 on a hijacked reply seconds in. The handshake **is** bounded (2 s, asserted at boot) and the connection is bounded by expiry, heartbeat and caps, which is the meaningful bound for a long-lived channel | *Reuse `member-read`*: cuts every connection at 2 s. *A very long deadline*: the rule's invariant (`< REQUEST_TIMEOUT_MS`, 30 s) cannot hold it. *Rely on the handler returning no thenable*: a later `async` silently reintroduces the cut. The exemption is by class, with a test that fails without it |
| A stateful, per-instance in-memory hub | (none violated; a new kind of component) | Fan-out needs to find a principal's connections; there is no stateless way to push to an open socket | *Polling (status quo)*: the problem. *SSE or long polling*: still a held connection per client, the same state, with a worse React Native story. The hub holds no data beyond the open sockets (data-model invariant 5), so a restart loses nothing |
| **Application-level announcements, not database triggers**, for events | IV leans on the database for integrity; this is not integrity | Events are *hints* and replaceable counts, a lost one is repaired by resync, and a trigger design needs a migration on ~13 tables, a dedicated non-pooled `LISTEN` connection and extra work on the hottest write paths; production migrations are run by hand and the runner currently errors (Open item 6) | *Triggers + `LISTEN`/`NOTIFY`*: complete by construction. Rejected for now; the replacement protection is the coverage scan (research R7), and the revisit trigger is named there |
| A new production dependency pair (`@fastify/websocket`, `ws`) and a CSP change | VI (attack surface) | The transport itself | *Raw `ws`*: bypasses the posture gate. *socket.io*: a protocol, rooms and a long-poll fallback this platform does not want. Both packages are small, maintained, and the surface they add is gated by the same hooks as every route |
| Production behaviour depends on an infrastructure fact the repo cannot see (the proxy) | Baseline ("no silent default") | An idle timeout below the heartbeat kills connections invisibly | The feature is **off in production** unless enabled, and enabling **requires** the timeout to be stated, so the unknown is a decision someone makes, not a default someone inherits |
| **Pushing data, not just hints, for Refer & earn** (the `referrals` frame) | I and VI (one shaping path; nothing leaves in a shape the server did not choose) | The requester chose it: the page makes three GETs on open and a change reaches it only by asking again, and an update that costs three more requests is the pattern to remove. The frame is produced by the **same four functions** the endpoints call, read-only, to the one referrer, and a test asserts it equals the REST responses | *A hint and three re-GETs* (this plan's first version): correct, simpler, but answers one change with three requests. *Per-row deltas*: a stage shown on an existing row changes when an application is decided, so deltas would put the stage computation on the socket |
| **A behaviour change:** the web Messages badge counts all conversations, not the newest page | I (one rule) | The old sum was a client-side shortcut that disagreed with the server's own count | Keeping the shortcut would put two different numbers on one badge (snapshot vs fallback). Flagged for the requester (Open item 5) |

## Decisions confirmed by the requester (2026-11-30)

1. **"XP report" is Refer & earn**, for all four kinds of account, and the data should be pushed because the page makes several GETs. **Done:** the `referrals` frame (research R10, spec User Story 4, SC-011).
2. **The proxy**: the requester will set up the WebSocket upgrades and the idle timeout themselves. The feature stays off in production until they have and have enabled it.
3. **A Messages unread indicator in the app is in scope.** **Done:** it is in the spec (User Story 2, FR-032) and the client contract.
4. **The two additive endpoints and the corrected Messages badge** (all conversations) are approved.

## Still open

1. **`delete-member.sql`**: deleted in the requester's working tree only. It is **not committed** and is still on `origin/main`, which the deploy workflow checks out, so production keeps it (and `/health/ready` keeps reporting a pending migration) until the deletion is committed and merged **and** the server redeployed (`rsync --delete` removes it), or the file is removed by hand on the server.
2. **Receipts and typing indicators** (the reason the transport was deferred) are **not** in this feature. The socket makes them possible; say if they should be planned next.
