---

description: "Task list for feature 044: real-time delivery over WebSocket"
---

# Tasks: Real-time delivery over WebSocket (notifications, messages and XP)

**Input**: Design documents in `/specs/044-realtime-websocket/` (`plan.md`, `spec.md`, `research.md`, `data-model.md`, `quickstart.md`, `contracts/`).
**Prerequisites**: all of the above exist. No migration is needed (data-model.md): do not add one.

**Tests**: INCLUDED. The plan's Constitution Check requires an automated check per principle, and the quickstart's section 10 lists the suites. Within each story the test tasks come first, are written to fail, and pass once the story's implementation lands. Every test carries a counter-assertion where it would otherwise pass against a server that did nothing (CLAUDE.md, Conventions).

**Organization**: by user story. US1 is the connection itself and blocks the rest; US2 to US5 each add one capability on top and can then proceed independently.

## Format: `[ID] [P?] [Story] Description`

- **[P]**: can run in parallel (different files, no dependency on an unfinished task)
- **[Story]**: US1 to US5, from spec.md
- Paths are from the repository root. `expo-client/…` means `expo-client/german-world-club/…`.

## Ground rules for every task (from CLAUDE.md and the constitution)

- **SQL suites never run against a dev or production database.** Use a scratch database (`server/tests/global-setup.ts`); a suite that needs one skips loudly without it.
- Comments explain **why**, where the obvious implementation is wrong. Server code is TypeScript (`.ts`, Node type stripping), checked by `tsc --noEmit`.
- Queries in `application/` **name their columns**; never `SELECT *` on a path that reaches a frame.
- Errors are RFC 9457 problems; clients branch on `type`. **No server-localised text** in any frame.
- A client catch logs `console.error('<Component>.<function>', error instanceof ApiError ? error.problem : error)` and shows nothing for a missing socket (FR-035).
- Styles in the Expo app go in `StyleSheet.create`; this feature adds **no interface string** and no new style except a number on a badge.
- Announcements run **after commit and outside the transaction**, never throw, and a failure is logged and swallowed (the `notifyAfterCommit` shape).

---

## Phase 1: Setup

**Purpose**: the dependency, and the three facts about the library the design marks "verify first".

- [ ] T001 Add `@fastify/websocket` (^11) and `ws` (^8) to `dependencies` and `@types/ws` to `devDependencies` in `server/package.json`, then run `npm install` so the root lockfile records them (research R1, plan Complexity Tracking row 4).
- [ ] T002 Write `server/tests/realtime/library-behaviour.test.ts`: a **minimal** Fastify app (not the gwc app) with `@fastify/websocket`, `@fastify/rate-limit` and `@fastify/under-pressure` registered the way plugins `07`/`08` do, and assert what research R1 marks "verify first": (a) a plain `GET` with no `Upgrade` to a `websocket: true` route runs the `onRequest` hooks and answers with their refusal (401 for no credential) or the library's own non-upgrade answer; (b) an `onRequest` refusal on a real upgrade arrives as an HTTP status, never `101`; (c) a rate-limit `429` and an under-pressure `503` apply to an upgrade request and `Retry-After` survives; (d) an upgrade request to an ordinary (non-socket) route is refused rather than left hanging. Then replace the "Verify first" paragraph in `specs/044-realtime-websocket/research.md` R1 with the observed results, and correct any row of `contracts/realtime-protocol.md` section 2 that an observation contradicts.

---

## Phase 2: Foundational (blocks every user story)

**Purpose**: the shared shapes and numbers, the client core, and the server plumbing every story needs. No story work starts until this phase is done.

### Contracts package

- [ ] T003 [P] Create `packages/contracts/src/realtime.ts`: the single definition of the wire (contracts/realtime-protocol.md sections 3 to 8, data-model.md section 4). Export `REALTIME_KINDS` (`member`, `staff`, `merchant`, `partner`) and a `realtimePath(kind)` helper; `serverFrameSchema` (zod discriminated union on `type`, every frame carrying `v: 1`): `hello` (`pingIntervalMs`, `expiresAt`, `expiresInMs`, `serverTime`), `ping`, `badge` (optional integer `activity` and `messages`, each ≥ 0), `message` (`conversationId`, `message` = the existing `messageSchema` from `./messaging`), `invalidate` (`topic`: `activity` or `inbox`), `referrals` (`xpBalance`, `counts` = `stageCountsSchema`, `referrals` = `referralPageSchema`, `xp` = `xpEntryPageSchema`, all imported from `./referrals`, **no link field**), `bye` (`reason`: `session-ended`, `token-expired`, `replaced`, `shutdown`); `clientFrameSchema` accepting only `{ v: 1, type: 'resync' }`; and **every number in one place** as frozen constants: close codes (`1008`, `1009`, `1012`, `4401`, `4403`, `4409`), reconnection (1 s first retry, ×2, 30 s ceiling, 10 minutes after a `404`, full jitter, reset after 30 s open, 30 s pause after 4409, 60 s after 1008/1009), `FALLBACK_AFTER_MS = 5000`, `FALLBACK_POLL_MS = 60_000` (replaces the two local `UNREAD_POLL_MS` copies), limits (client frame 1 KiB, `resync` 1 per 5 s, server frame 64 KiB, per-account 8, per-instance 5000, badge coalescing 300 ms, liveness cache 10 s). Export the inferred TypeScript types. Comments say why each number is what it is, pointing to the protocol contract.
- [ ] T004 [P] Add `unreadMessagesSchema = z.object({ unread: z.number().int().min(0) })` and `type UnreadMessages` to `packages/contracts/src/messaging.ts` (contracts/rest-additions.md).
- [ ] T005 Create `packages/contracts/src/realtime-client.ts`: the framework-free connection manager of contracts/clients.md section 1 (`createRealtimeClient({ open, renewSignIn, now, setTimer, clearTimer, random, onFallback })` returning `{ start, stop, resync, subscribe, state, on }`). States `idle → connecting → open → backoff → stopped`; back-off and jitter from T003; dead-connection rule (silence for 2.5 ping intervals, taken from `hello.pingIntervalMs`); one action per close code and per refused-handshake status exactly as the tables in contracts/realtime-protocol.md section 5 (4401 and `401` renew **once** then reconnect, else stop; 4403 and `403` stop; 4409 pause 30 s; 1008/1009 pause 60 s and log; 1012 random 0 to 5 s then normal back-off; `404` back off up to 10 minutes; `429` waits `Retry-After`; `503` waits `Retry-After` plus jitter); resync limited to one per 5 s; frames parsed through `serverFrameSchema` (an unknown `type` ignored, an unknown `v` stops the client); `onFallback(true)` when not open for more than 5 s, `onFallback(false)` once open. It must contain **no** reference to `window`, `WebSocket`, `AppState`, cookies, headers or storage. Depends on T003.
- [ ] T006 Add `"./realtime": "./src/realtime.ts"` and `"./realtime-client": "./src/realtime-client.ts"` to `exports` in `packages/contracts/package.json`, in the file's existing style. Depends on T003, T005.
- [ ] T007 [P] Write `packages/contracts/tests/realtime.test.ts`: every server frame parses and an **undeclared key is dropped**; the `referrals` frame accepts a real `referralPageSchema`/`xpEntryPageSchema` payload and **has no `link` key** (a payload carrying one has it stripped); `message.message` is exactly `messageSchema`; `clientFrameSchema` rejects everything except `resync` (a counter-assertion for `ping`, `badge`, extra keys and a wrong `v`); counts must be non-negative integers.
- [ ] T008 [P] Write `packages/contracts/tests/realtime-client.test.ts` with a fake socket, fake timers and injected `random`: **one test per row** of the close-code table and of the refused-handshake table (contracts/realtime-protocol.md section 5), the back-off sequence with jitter bounds and reset after 30 s, the 10-minute ceiling after `404`, the single renewal on 4401 (a second 4401 straight after stops), the dead-connection rule, the resync rate limit, an unknown frame `type` ignored, `onFallback(true)` only after 5 s unconnected and `false` on open, and that `stop()` leaves no timer running. Counter-assertion: a client that never receives a close code does not stop retrying.

### Server settings and plumbing

- [ ] T009 [P] Edit `server/src/config/env.ts`: add `REALTIME_ENABLED` (default **true** in development and test, **false** in production), `REALTIME_PROXY_IDLE_TIMEOUT_MS` (integer ≥ 10 000, default 60 000 in development and test, **no default in production**), `REALTIME_MAX_CONNECTIONS` (5000) and `REALTIME_MAX_PER_ACCOUNT` (8); in the existing `superRefine` make production with `REALTIME_ENABLED=true` and no idle timeout **fail to boot naming the variable**; expose `env.realtime = { enabled, pingIntervalMs: min(25_000, idleTimeout / 2), maxConnections, maxPerAccount }` (contracts/operations.md section 1). Comment why the timeout has no safe default.
- [ ] T010 [P] Write `server/tests/ops/realtime-env.test.ts`, in the shape of `server/tests/ops/push-env.test.ts` (same `base` object): production + `REALTIME_ENABLED=true` + no timeout throws naming `REALTIME_PROXY_IDLE_TIMEOUT_MS`; the **counter-assertion** that production with the flag unset boots (feature off) and that production with the flag and a timeout boots; development needs neither; the derived `pingIntervalMs` is `min(25 s, timeout / 2)`; a timeout below 10 000 is refused.
- [ ] T011 [P] Add the four `REALTIME_*` settings, commented with why, to `server/.env.example` (development values; state that production leaves `REALTIME_ENABLED` unset until the proxy passes upgrades).
- [ ] T012 [P] Edit `server/src/config/budgets.ts`: add route class `realtime` = `{ deadlineMs: 2000, calls: ['redis'] }` so Σ outbound (250 ms) < 2000 < `REQUEST_TIMEOUT_MS`, with a comment that this bounds the **handshake** only (research R4).
- [ ] T013 Edit `server/src/plugins/12-deadline.ts`: replace the single-class `health` exemption from the handler race with an `EXEMPT_CLASSES` set containing `health` and `realtime`, commented with why (a hijacked reply would be answered 503 seconds into every connection, and relying on "the handler returns no thenable" is the accident a later `async` removes). Depends on T012.
- [ ] T014 Extend `server/tests/resilience/budget-assertion.test.ts` for the `realtime` class (declared, Σ outbound < deadline < `REQUEST_TIMEOUT_MS`). Depends on T012.
- [ ] T015 [P] Edit `server/src/config/rate-limits.ts`: add two single-dimension buckets, `realtime-connect-ip` (by address, 120/min) and `realtime-connect` (by account, 30/min), both `skipOnError: true`, in the file's existing style (contracts/realtime-protocol.md section 8).
- [ ] T016 [P] Edit `server/src/plugins/02-security-headers.ts` to add `connect-src` with `'self'` **and** the explicit `ws:`/`wss:` origin derived from `canonicalOrigin` (FR-043; the CSP today has only `default-src 'self'`), and extend `server/tests/console/shell-csp.test.ts` to assert the directive and that no wildcard scheme is added. Comment that relying on a browser treating `'self'` as covering WebSocket is not enough.
- [ ] T017 [P] Edit `server/src/ops/metrics.ts` (the `createMetrics()` / `snapshot()` shape): add `realtimeConnections` (gauge), `realtimeEvents` (by frame type), `realtimeRefusals` (by status), `realtimeCloses` (by code) and `realtimeBusFailures` (contracts/operations.md section 5).
- [ ] T018 [P] Edit `server/src/modules/auth/sessions.ts`: give `createDenylist` an `onAdd(listener)` that is called with the session id whenever a session is denylisted (so the hub can close that session's sockets at once on this instance, research R3). Existing behaviour and the derived `DENYLIST_TTL_SECONDS` are unchanged; add a unit test beside the existing sessions tests.
- [ ] T019 [P] Move `toMessage` from `server/src/modules/messaging/controller.ts` to a new `server/src/modules/messaging/application/wire.ts` and import it in the controller (contracts/rest-additions.md, "The shared mapper"). Pure move; the existing messaging suites must still pass untouched.
- [ ] T020 Create `server/src/modules/messaging/application/unread.ts` exporting `messageUnreadCount(db, memberId)`: one aggregate over `messages` joined to the caller's `conversation_participants`, counting messages not sent by the caller where `p.last_read_at IS NULL OR m.created_at > p.last_read_at`, **columns named**, across **all** conversations (contracts/rest-additions.md). It lives here, not in `realtime.ts`, so the REST route does not import the real-time module (this refines the plan tree, which listed it with the builder).
- [ ] T021 Add `GET /messages/unread` to `server/src/modules/messaging/routes.ts` and `controller.ts`: `{ unread }` through `unreadMessagesSchema`, `config.auth.audience: 'member'`, `onRequest: app.guard`, budget class `messaging`, bucket `member-api`, `cache-control: private, no-store`, no query string. Depends on T004, T020.
- [ ] T022 Write `server/tests/messaging/unread-and-read.test.ts` (GET half; the POST half is added in US2): counts across **more than one inbox page** of conversations (the old web sum counted only the newest page, so this fails against the old rule), excludes the caller's own messages, falls to 0 after `markRead`; another member's count is independent; unauthenticated is 401. Then check the query with `EXPLAIN` on `npm run -w server seed:perf` data and record the plan and timing in `research.md` R9 (it must use the existing `(conversation_id, created_at DESC, id DESC)` index). Depends on T021.

**Checkpoint**: contracts compile, `npm run -w @gwc/contracts test` passes, the settings gate works, the `realtime` class exists and is exempt, and the REST unread endpoint answers. Foundation ready.

---

## Phase 3: User Story 1 - A signed-in client holds one live connection, safely (Priority: P1) 🎯 MVP

**Goal**: the server accepts `/realtime/{member,staff,merchant,partner}`, authenticates like every other route, ends a connection when its session or token ends, sends hello plus the current counts, survives restarts and missing proxies, and both clients connect, recover and fall back to today's polling.

**Independent Test** (spec US1): with valid member credentials, connect and receive `hello` then the current `badge` counts; show each refusal (wrong audience, wrong origin, no credential, revoked session, expired token); a connected client is closed within seconds of its session ending. Quickstart sections 1 to 3.

### Tests for User Story 1 (write first; they fail until the implementation exists)

- [ ] T023 [US1] Create `server/tests/realtime/helpers.ts`: build the gwc app with `REALTIME_ENABLED` on (reuse `buildAuthApp`/`createMember`/`createAdmin`/`signIn`/`bearerFor` from `server/tests/helpers/auth.ts`), start it on an ephemeral port for real-socket tests and expose `injectWS` for the rest, open a socket with a cookie or a bearer header and an optional `Origin`, collect frames with a timeout helper, and resolve a close `{ code, reason }`. Reset helpers follow `resetAuthTables`.
- [ ] T024 [P] [US1] Write `server/tests/realtime/handshake.test.ts`: **every row** of contracts/realtime-protocol.md section 2 (`101` for each of the four kinds; no credential 401; wrong kind 403; revoked session; locked, inactive and ended accounts and an inactive organisation with the existing problem types; **any** query string, including `?token=`, 400 with the value never read; a foreign `Origin` 403 even with a valid cookie; no `Origin` and cookie only 403; feature off 404), each refusal asserting **no frame was sent**. Counter-assertion: a valid credential for the right kind with an allowed `Origin` **is** accepted, and a bearer header with no `Origin` is accepted (the app). Depends on T023.
- [ ] T025 [P] [US1] Write `server/tests/realtime/session.test.ts`: denylisting a session closes its sockets immediately with `bye { session-ended }` / 4403; locking a member **by the database trigger** closes the socket within 10 s and **no private frame is written after revocation** (drive a `badge` announcement after the lock and assert nothing arrives); token expiry closes with `bye { token-expired }` / 4401 (use a short-lived token); the `hello` carries `expiresInMs`. Counter-assertion: a live session keeps receiving. Depends on T023.
- [ ] T026 [P] [US1] Write `server/tests/realtime/budget.test.ts`: a connection is still open well past the 2 s handshake deadline (the `realtime` class is exempt from the handler race), **and** the counter-assertion that the same route with the exemption removed is cut off (so the test is not vacuous: build a variant app or temporarily clear `EXEMPT_CLASSES` through its exported seam). Depends on T023.
- [ ] T027 [P] [US1] Write `server/tests/realtime/limits.test.ts`: per-account cap evicts the **oldest** with `bye { replaced }` / 4409 while another account is unaffected; the instance cap answers `503` + `Retry-After: 10`; the connect rate answers `429` + `Retry-After`; load shedding answers `503` and leaves open connections unaffected; a forbidden client frame, a non-JSON frame and a second `resync` inside 5 s are handled (1008 after repeats), a frame over 1 KiB closes 1009; compression is off. Depends on T023.
- [ ] T028 [P] [US1] Write `server/tests/realtime/shutdown.test.ts`: `app.close()` sends `bye { shutdown }` and closes every connection with 1012 within the bounded window (≤ 5 s, spread out), and does not hang on a client that never answers. Depends on T023.
- [ ] T029 [US1] Extend `server/tests/authz/matrix.test.ts` for the four new routes (posture, audience, `anyStaff` for staff) using the HTTP probe whose behaviour T002 recorded, so the matrix row matches what the library answers for a plain `GET`.
- [ ] T030 [P] [US1] Extend `server/tests/ops/logging-redaction.test.ts` with a scan over a connection's **whole life**: cookie, bearer token and `?token=` never appear in any log line (opens and closes carry the connection id, audience, principal id, duration and close code only).
- [ ] T031 [P] [US1] Extend `server/tests/ops/no-server-localisation.test.ts`: no frame body varies with `Accept-Language` and no frame carries text meant for a person.

### Implementation: server (User Story 1)

- [ ] T032 [P] [US1] Create `server/src/modules/realtime/application/origin.ts`: the Origin rule of research R2 against `env.CORS_ORIGINS ?? [env.canonicalOrigin]` (the same list `app.ts` gives `@fastify/cors`, imported or derived from one place so there is one allowlist): present and listed passes; present and not listed refuses; absent passes only with an `Authorization` header. Refusal is the platform's `insufficient-permission` problem, English `detail: "Origin not allowed."`.
- [ ] T033 [P] [US1] Create `server/src/modules/realtime/application/liveness.ts`: the checks `authenticate` makes (live session, member status, admin `is_active`, organisation active) as a function of a connection's principal, **cached 10 s**, returning `{ ok }`; named columns; reuse the existing session/status helpers rather than copying their SQL.
- [ ] T034 [US1] Create `server/src/modules/realtime/application/connection.ts`: one connection per data-model.md section 2 (id = ULID not derived from any credential; kind, principalId, sessionId, openedAt, expiresAt from the token's `exp`; `lastHeard`; liveness cache; `lastResyncAt`/`ignoredResyncs`). It owns the heartbeat (`ping` every `env.realtime.pingIntervalMs`, terminate after 2 missed pongs), the expiry timer (`bye { token-expired }`, 4401), the 1 KiB / `resync`-only input rule (1008, 1009), and the invariant that **no private frame is written unless liveness was confirmed within 10 s** (a failed check sends `bye { session-ended }`, 4403). Depends on T033.
- [ ] T035 [P] [US1] Create `server/src/modules/realtime/application/bus.ts` with the `Bus` interface and the **memory** implementation (data-model.md section 3: `frame`, `compute`, `revoke` envelopes, delivered to the local hub directly). The Redis implementation is T052.
- [ ] T036 [US1] Create `server/src/modules/realtime/application/hub.ts`: `byChannel` (`kind:principalId`) and `bySession` maps, the instance count against `maxConnections`, the per-account cap with oldest-first eviction (`bye { replaced }`, 4409), `send(channel, frame)` that serialises through `serverFrameSchema` (undeclared keys dropped) and respects the liveness invariant, `closeSession(sessionId)`, and `drain()` (1012, spread over ≤ 5 s). Removal from both maps happens in the connection's `close` handler whatever the cause (data-model invariant 1). Depends on T034, T035.
- [ ] T037 [US1] Create `server/src/modules/realtime/application/publish.ts` for `app.realtime`: **generic, imports no domain**. `register(builderName, builder)`; `lazy(channel, builderName)` that builds a frame **only if the channel has a connection** (on this instance, or through the bus on any) and coalesces repeats per `channel|builder` with a 300 ms trailing window; `message(...)` (participants' channels) and `invalidate(channel, topic)`. Every call is fire-and-forget, never throws, never awaits inside a caller's transaction, counts `realtimeEvents`, and logs and swallows a failure. Depends on T036.
- [ ] T038 [P] [US1] Create `server/src/modules/messaging/application/realtime.ts`: `registerMessagingBuilders(app)` registering `messages-badge` (a `badge` frame with `messages` from `messageUnreadCount`). Depends on T020, T037.
- [ ] T039 [P] [US1] Create `server/src/modules/threads/application/realtime.ts`: `registerThreadsBuilders(app)` registering `activity-badge` (a `badge` frame with `activity` from the **existing** `unreadCount(app, { viewerId })` in `activity.ts`; do not reimplement Activity's visibility rule). Depends on T037.
- [ ] T040 [US1] Create `server/src/plugins/16-realtime.ts`: build the hub and bus from `env.realtime`, decorate `app.realtime`, subscribe the hub to `denylist.onAdd` (T018), count metrics, and `onClose` → `hub.drain()`. Comment why it is numbered 16 (after authentication, before the route modules; the websocket library itself is registered earlier, T043). Depends on T036, T037, T018, T017.
- [ ] T041 [US1] Create `server/src/modules/realtime/controller.ts`: the **synchronous** socket handler (never `async`, so the deadline race can never apply) — mint the connection, register it with the hub, send `hello`, then the badge snapshot for a member (`lazy`-independent: call the two builders directly once), wire `message` (parse through `clientFrameSchema`; `resync` re-sends counts, at most 1 per 5 s), `pong`, `close`/`error` handling, and log open and close with id, audience, principal id, duration and close code only. Depends on T036, T037.
- [ ] T042 [US1] Create `server/src/modules/realtime/routes.ts`: one factory producing `GET /realtime/member|staff|merchant|partner`, each with `websocket: true`, `config.auth.audience` set affirmatively (staff as `anyStaff: true`, no module), `config.budget` class `realtime`, `onRequest: [originGuard, ...app.guard]`, a `preHandler`/`onRequest` applying the two connect buckets, a refusal of **any** query string (400 `validation-failed`, never reading the value), the instance-cap `503` + `Retry-After: 10`, and the `@fastify/under-pressure` refusal. The 11-rbac boot gate must accept all four. Depends on T032, T015, T041.
- [ ] T043 [US1] Edit `server/src/app.ts`: register `@fastify/websocket` (`maxPayload` 1 KiB, no `perMessageDeflate`) **early, before the static and console scopes** (the scopes starting near the `fastifyStatic` registration), and plugin `16-realtime` after `authPlugin`/`rbac`/`deadline`/`breakers` and before the route modules; add `realtimeRoutes` to the route registrations; and call `registerMessagingBuilders` and `registerThreadsBuilders` from the messaging and threads route registrations (**guarded**: `app.realtime` does not exist when the feature is off, so a missing publisher must skip registration, not throw). **Everything conditional on `env.realtime.enabled`**: off means no library, no hub and no routes (a `404`), byte-for-byte today's process. Verify an upgrade to an ordinary route such as `/konsole` is refused (T002 (d)). Depends on T040, T038, T039, T042.

### Implementation: Redis bus and multi-instance (User Story 1)

- [ ] T044 [US1] Add the **Redis** `Bus` to `server/src/modules/realtime/application/bus.ts`: one channel `gwc:realtime`, a **dedicated duplicate** subscriber connection (a subscribed ioredis connection cannot issue other commands), publish through `app.withRedis(fn, fallback)` whose **declared fallback is local delivery** on the raising instance plus a `realtimeBusFailures` count; envelopes carry only frames and intents, never a credential. `REDIS_ENABLED=false` keeps the memory bus. Depends on T035, T040.
- [ ] T045 [US1] Write `server/tests/realtime/bus.test.ts` (skips loudly without Redis, like the other Redis suites): an event raised on one app instance reaches a client connected to another; a `revoke` envelope closes the session's sockets on the other instance; **induced Redis failure** falls back to local delivery without throwing and counts `realtimeBusFailures` (the declared-fallback gate). Depends on T044.

### Implementation: web client (User Story 1)

- [ ] T046 [P] [US1] Create `client/src/realtime/socket.ts` (the web adapter): `new URL(realtimePath(kind), location.origin)` with `https:` → `wss:` and `http:` → `ws:`, **no credential in the URL** (the cookie rides along), returning the socket-like object `createRealtimeClient` expects. No back-off number, close-code branch or parse in this file (contracts/clients.md section 2).
- [ ] T047 [US1] Create `client/src/realtime/useRealtime.ts`: the context and hooks `useRealtimeState()` → `{ state, connected }`, `useBadges()` → `{ activity, messages }` and `useRealtimeEvent(type, handler)` (subscribes only while the component is mounted). Depends on T006.
- [ ] T048 [US1] Create `client/src/realtime/RealtimeProvider.tsx`: builds the core with the T046 adapter and `renewSignIn = refreshSession` from `client/src/lib/api.ts` (the existing one-at-a-time, across-tabs refresh; the socket never refreshes on its own); holds the **badge state** (a `badge` frame **replaces** a number, never adds); on `onFallback(true)` polls `GET /threads/activity/unread` and `GET /messages/unread` once on entering the state and then every `FALLBACK_POLL_MS`, only while the tab is visible, and stops on `onFallback(false)`; on window focus sends one `resync` instead of the two requests the layout makes today; closes with 1000 on unmount. A failed connect is `console.error('RealtimeProvider.connect', …)` and shows nothing. Depends on T046, T047.
- [ ] T049 [US1] Edit `client/src/member/MemberLayout.tsx`: mount `RealtimeProvider` (kind `member`), delete **both** `setInterval(…, UNREAD_POLL_MS)` and both `focus` listeners (`useUnread` and `useUnreadMessages`), read `useBadges()` for the two sidebar badges, and keep the exported `clear` behaviour so the Activity page can zero its badge at once. Remove the local `UNREAD_POLL_MS` in favour of the contracts constant. Depends on T048.
- [ ] T050 [P] [US1] Edit `client/src/console/admin/AdminLayout.tsx` to mount `RealtimeProvider` (kind `staff`); it has no badge polling to remove. Depends on T048.
- [ ] T051 [P] [US1] Edit `client/src/organisation/OrganisationLayout.tsx` to mount `RealtimeProvider` with the principal's kind (`merchant` or `partner`). Depends on T048.
- [ ] T052 [P] [US1] Edit `client/dev-server.ts`: add `/realtime` to `API_PREFIXES` and `ws: true` on the proxy so the upgrade is forwarded in development (FR-046). The existing `client/tests/dev-server.test.ts` source scan then covers the client's use of the prefix; run it and make it pass without weakening it.
- [ ] T053 [P] [US1] Write `client/tests/realtime/provider.test.tsx` (use the `tests/helpers/` fake-socket and timers style): the provider connects per layout kind; a `badge` frame replaces (not adds to) a count; polling starts only after 5 s unconnected and stops on reconnect; `404` keeps the client working by polling with no error shown; unmount closes the socket with 1000. Depends on T048.

### Implementation: Expo app (User Story 1)

- [ ] T054 [US1] Edit `expo-client/src/api/client.ts`: export `currentAccessToken()` and `refreshTokens()`; `refreshTokens()` **joins the existing single-flight `refresh()`** (refresh tokens are single-use and a replay revokes the whole session, so the socket must never refresh on its own). No other behaviour changes.
- [ ] T055 [P] [US1] Create `expo-client/src/realtime/socket.ts` (the Expo adapter): `API_URL` with `https:` → `wss:` / `http:` → `ws:`, then the kind's path; `new WebSocket(url, undefined, { headers: { Authorization: 'Bearer <token>' } })`, the token read **at each connect** via `currentAccessToken()` and never cached; **no credential in the URL**.
- [ ] T056 [US1] Create `expo-client/src/realtime/use-realtime.ts` and `expo-client/src/realtime/realtime-provider.tsx`: same three hooks as the web; connect only when `AppState` is `active`, close with 1000 on `background` and on sign-out, reconnect and `resync` on return; `renewSignIn = refreshTokens`; the same badge state and the same fallback poller (shared constants), polling only while foregrounded. Depends on T054, T055, T006.
- [ ] T057 [US1] Edit `expo-client/src/app/_layout.tsx` to mount the provider for `session.status === 'member'` (kind `member`) and `'organisation'` (the principal's `merchant`/`partner` kind); an applicant waiting for approval and a signed-out app **do not connect**. Depends on T056.
- [ ] T058 [US1] Edit `expo-client/src/hooks/use-unread.ts` so it is a thin reader of the provider's `activity` count (one source: it is called from **both** `src/app/(member)/_layout.tsx` and `profile/index.tsx`, each with its own 60 s timer today), with no timer of its own and the provider owning the fallback; keep `publishUnread` so the Activity screen can clear the badge at once. Depends on T056.
- [ ] T059 [US1] Run `npx tsc --noEmit` and `npx expo lint` in `expo-client/` and fix what this phase introduced (the Expo app has no test runner; its connection behaviour is covered by T008).

**Checkpoint**: User Story 1 works alone. A member connects from the console and the app, receives `hello` and the current counts, every refusal in the handshake table holds, a revoked or expired session ends within the bounds, and with the feature off or unreachable both clients poll as before. Validate with quickstart sections 1 to 3. **This is the MVP**; the feature can stop here and still be a safe, useful transport.

---

## Phase 4: User Story 2 - Messages arrive as they are sent (Priority: P1)

**Goal**: a persisted message reaches every participant's open connections as the very object REST returns, the unread count follows, and reading on one device clears the others.

**Independent Test** (spec US2): two connected members; one replies; the other's open conversation shows it within 2 s with no request, their Messages count rises, and after reading on one device it falls on the other. Quickstart section 4.

### Tests for User Story 2

- [ ] T060 [P] [US2] Write `server/tests/realtime/messages.test.ts`: a message reaches exactly its participants (the sender's other connections included) and is **deep-equal to the REST read** of the same message (so the socket cannot carry a field REST does not); the recipient's `badge` rises and falls with `markRead`; reading on device A lowers the count on device B; a first request about a listing (`startConversation`) updates the owner's inbox and count; **persist-before-notify**: with the announcement made to throw, the message still commits and the sender gets `201`. Counter-assertions: a non-participant, and another member, receive nothing; a connection for a staff/merchant/partner never receives `message` or `badge`. Depends on T023.
- [ ] T061 [US2] Extend `server/tests/messaging/unread-and-read.test.ts` with `POST /messages/conversations/:id/read`: `204` with no body, idempotent on repeat, lowers `GET /messages/unread`, and a non-participant's `404` is **byte-identical** (status, body, headers) to an unknown id's (compare like `tests/marketplace/ownership.test.ts`). Depends on T022.
- [ ] T062 [P] [US2] Extend `server/tests/messaging/persist-before-notify.test.ts` so the socket announcement is also deliberately failed and the message still persists, returns `201` and is readable afterwards.

### Implementation: server (User Story 2)

- [ ] T063 [US2] Add `POST /messages/conversations/:id/read` to `server/src/modules/messaging/routes.ts` and `controller.ts` using the existing `markRead` (`converse.ts`): `204`, no body, `audience: 'member'`, `onRequest: app.guard`, budget `messaging`, bucket `member-api`, a non-participant answers the same 404 as an unknown id (contracts/rest-additions.md). Depends on T022.
- [ ] T064 [US2] Edit `server/src/modules/messaging/application/converse.ts`: in `notifyAfterCommit` (after commit, outside the transaction) also call `app.realtime.message(...)` for every participant (the sender's other sockets included), shaped by `toMessage` from `wire.ts` (T019), and `app.realtime.lazy(recipient, 'messages-badge')` for each other participant; announce from `startConversation` and `appendMessage`; and in `markRead` call `lazy(reader, 'messages-badge')` and `invalidate(reader, 'inbox')` after commit. The swallow-and-log behaviour stays. Depends on T037, T038, T019.

### Implementation: web client (User Story 2)

- [ ] T065 [P] [US2] Edit `client/src/member/messages/Inbox.tsx`: on a `message` frame or `invalidate inbox` (debounced 500 ms) reload the first page, keeping any pages already loaded below it, while mounted. Depends on T047.
- [ ] T066 [P] [US2] Edit `client/src/member/messages/Conversation.tsx`: on a `message` for this `conversationId` append it (**skip an `id` already shown**); if the tab is visible and the view is at its end call `POST /messages/conversations/:id/read` (not a refetch); a message arriving in a background tab is added but marked read only when the person is actually looking. Opening still calls `GET …/:id`. Depends on T047, T063.
- [ ] T067 [P] [US2] Write `client/tests/realtime/messages.test.tsx`: Inbox reloads on a frame, Conversation appends once and ignores a duplicate id, marks read through the new endpoint only when visible. Depends on T065, T066.

### Implementation: Expo app (User Story 2)

- [ ] T068 [P] [US2] Edit `expo-client/src/app/(member)/marketplace/messages/index.tsx`: reload the first page on a `message` frame or `invalidate inbox` while focused (alongside the existing reload-on-focus). Depends on T056.
- [ ] T069 [P] [US2] Edit `expo-client/src/app/(member)/marketplace/messages/[id].tsx`: append a `message` for this conversation (skip a known `id`; today a new message **never appears** here) and, while the screen is focused, `POST …/read`; opening still calls `GET …/:id`. Depends on T056, T063.
- [ ] T070 [US2] Edit `expo-client/src/app/(member)/_layout.tsx`: show the provider's `messages` count as the **badge on the Marketplace tab** (Messages lives under Marketplace's header menu and Marketplace is the fifth, last tab slot) — the new Messages unread indicator, spec US2 scenario 8. Number only, no new string. Depends on T056.

**Checkpoint**: Messages are live on both clients; the badge is correct across **all** conversations; persist-before-notify holds for the socket.

---

## Phase 5: User Story 3 - Notifications (Activity) update by themselves (Priority: P1)

**Goal**: any of the six Activity events (like, reply, quote, repost, mention, follow), their undoing, deletion, hiding and blocks change the affected member's authoritative Activity count within 2 s, computed only for connected members and coalesced.

**Independent Test** (spec US3): A connected; B likes A's post; A's count rises with no request; B unlikes and it falls; A opens Activity and every device clears. Quickstart section 4.

### Tests for User Story 3

- [ ] T071 [P] [US3] Write `server/tests/realtime/activity.test.ts` using `server/tests/threads/social-helpers.ts`: each of the six events and each undo changes the count; a post deleted or hidden by moderation and a block that makes the actor invisible lower it (the server's visibility rule applied once, equal to what a reload shows); `markSeen` on one device clears the others; a burst of fifty likes in a second produces a small bounded number of `badge` frames (coalescing). **Counter-assertion**: an unconnected member costs **no count query** (spy on the query/`unreadCount`). Depends on T023.

### Implementation: server (User Story 3)

Each of these edits adds, after the transaction commits and never inside it, `app.realtime.lazy(affectedMemberId, 'activity-badge')` and `app.realtime.invalidate(affectedMemberId, 'activity')` to the existing write path; the **affected** member is the post's author, the followee, the mentioned member, or the member whose visibility changed. Depends on T037, T039 for all of them.

- [ ] T072 [P] [US3] Announce from `setReaction` (like and repost, created and undone), `setFollow` and `deleteOwnPost` in `server/src/modules/threads/application/threads.ts`.
- [ ] T073 [P] [US3] Announce from `createPost` (reply, quote, mention) in `server/src/modules/threads/application/compose.ts`.
- [ ] T074 [P] [US3] Announce from `moderatePost` (hide, remove, restore) in `server/src/modules/threads/application/moderate.ts`.
- [ ] T075 [P] [US3] Announce from `setRelation` (a block removes follows and changes visibility, so it can lower either side's count) in `server/src/modules/threads/application/relations.ts`.
- [ ] T076 [P] [US3] Announce from `markSeen` in `server/src/modules/threads/application/activity.ts`: `lazy(viewer, 'activity-badge')` so the viewer's other devices clear.

### Implementation: clients (User Story 3)

- [ ] T077 [P] [US3] Edit `client/src/member/threads/Activity.tsx`: on `invalidate activity` while mounted and visible reload the first page, then mark seen as it already does. Depends on T047.
- [ ] T078 [P] [US3] Edit `expo-client/src/app/(member)/profile/activity.tsx`: also reload on `invalidate activity` while focused, then mark seen as it does. Depends on T056.
- [ ] T079 [P] [US3] Write `client/tests/realtime/activity.test.tsx`: the page reloads on the hint, the badge replaces its number from the frame, and marking seen clears it. Depends on T077.

**Checkpoint**: Activity is live; the most expensive poll in the system (a six-way query per minute per open page) no longer runs while connected.

---

## Phase 6: User Story 4 - The XP report (Refer & earn) stays current without asking (Priority: P2)

**Goal**: the referrer's open Refer & earn page updates its balance, stage counts, referral list and XP history from one pushed frame, with **zero requests**, for all four kinds of account; the personal link is never in it and is never created by it.

**Independent Test** (spec US4): a member has Refer & earn open with the Network tab cleared; a new applicant registers through their link and verifies their number; balance, counts, list and history update within 2 s and no request appears; staff reverse the entry and it updates again. Quickstart section 5.

### Tests for User Story 4

- [ ] T080 [P] [US4] Write `server/tests/realtime/referrals.test.ts` using `server/tests/referrals/helpers.ts` (`memberOwner`, `orgOwner`, `staffOwner`, `registerAndVerify`): each of the four writes (referral recorded and awarded, an XP entry reversed, an application decided including the automatic approval and the non-German denial, profiling completed) sends the `referrals` frame to the referrer of **every kind** (member, merchant, partner, staff); the frame is **deep-equal to the three REST responses** (`GET /referrals` summary's `xpBalance`/`counts`, the referral list, the XP history) for that owner; the frame has **no link and never creates one** (assert no `referral_links` row exists afterwards for an owner who had none); an award and a stage change a moment apart coalesce to one frame; an unconnected referrer costs **no query**. Counter-assertion: a member who is not the referrer receives nothing. Depends on T023.
- [ ] T081 [US4] Extend `server/tests/referrals/no-pii.test.ts` to scan a `referrals` frame: a referee appears only as `REFEREE_NAME` (a handle or "First L."), with no email, phone, legal name or token anywhere in the serialised frame.

### Implementation: server (User Story 4)

- [ ] T082 [US4] Create `server/src/modules/referrals/application/realtime.ts`: `registerReferralBuilders(app)` registering `referrals`, which, for an owner `{ kind, id }`, runs `balanceOf`, `stageCounts`, `listReferrals` and `listXp` (all from `read-model.ts` / `lists.ts`, the **same functions** the endpoints call) and returns the `referrals` frame; **read-only** — never call `getOrCreateLink` (it creates a link on first read) and put no link in the frame; named columns only. Also export `announceReferralChange(app, owner)` and `referrerOfReferee(db, refereeMemberId)` (`referrals WHERE referee_member_id = $1`, returning the `account_kind` owner or null; null sends nothing). Depends on T037.
- [ ] T083 [US4] Call `registerReferralBuilders` from `server/src/modules/referrals/routes.ts`'s registration (guarded the same way: skip when `app.realtime` is absent), and announce **after commit** from `recordReferral` in `server/src/modules/referrals/application/attribution.ts` (the award goes to the **referrer**, `lazy(referrer, 'referrals')`). Depends on T082.
- [ ] T084 [P] [US4] Announce from `reverseAward` in `server/src/modules/referrals/application/ledger.ts` to the entry's owner. Depends on T082.
- [ ] T085 [P] [US4] Announce from `applyDecision` in `server/src/modules/onboarding/application/review.ts` to the referee's referrer via `referrerOfReferee` (this is the single path for staff decisions, the `onboarding.auto-approve` job in `auto-approve.ts` and the non-German denial in `verify.ts`; do **not** announce from those callers as well). Depends on T082.
- [ ] T086 [P] [US4] Announce from the profiling completion in `server/src/modules/profiling/application/complete.ts` to the referee's referrer. Depends on T082.

### Implementation: clients (User Story 4)

- [ ] T087 [US4] Edit `client/src/member/Referrals.tsx`: add `replaceFirstPage(page)` to the local `usePagedList` (it replaces the items **and takes the frame's `nextCursor`**, dropping pages loaded below the first so "load more" resumes from the new cursor); on a `referrals` frame while mounted replace `xpBalance` and `counts` in the summary state (**the link in state stays untouched**), then call `replaceFirstPage` on the referral list and on `XpHistory`. **No request is made.** A frame that arrives before the summary has loaded is ignored (the mount's three GETs deliver). The three GETs on open are unchanged. Depends on T047.
- [ ] T088 [P] [US4] Edit `expo-client/src/hooks/use-paged.ts` to add `replaceFirstPage(page)` (items and cursor, extra pages dropped), then edit `expo-client/src/components/referrals-view.tsx` to apply a `referrals` frame the same way while mounted: replace balance and counts, replace the first page of each list, keep the link, make **no request**; the focus reload stays as the fallback and for a screen that was not mounted when the frame arrived. Depends on T056.
- [ ] T089 [P] [US4] Write `client/tests/realtime/referrals.test.tsx`: **zero requests** on a frame (count them with the fake XHR helper), exactly three GETs on mount, extra pages dropped and "load more" continues from the frame's cursor, no duplicated row, the link still shown and unchanged, a frame before the summary is ignored. Depends on T087.
- [ ] T090 [US4] Add the new Refer & earn page to the outcome-reveal and loading-state guards if their allow-lists require it (`client/tests/outcome-reveal-guard.test.ts`, `client/tests/loading-states.test.tsx`): confirm they still pass; add an entry **with a reason** only if one of them flags the change. Depends on T087.

**Checkpoint**: Refer & earn is live for member, merchant, partner and staff, with no request after open; the staff-wide referral ledger and the redemption reports are untouched.

---

## Phase 7: User Story 5 - The constant requests stop, and a missing socket costs nothing (Priority: P2)

**Goal**: prove, and guard against regression, that with a live connection neither client makes recurring badge requests, and that without one each behaves as before. The mechanism lives in the provider built in US1 (T048, T056, T058); this phase is the measurement and the guards.

**Independent Test** (spec US5): connected client, clock advanced ten minutes: **zero** requests to the two badge endpoints; drop the socket: polling resumes at today's cadence; reconnect: polling stops and one resync restores exactness. Quickstart section 6.

- [ ] T091 [P] [US5] Write `client/tests/realtime/zero-polling.test.tsx`: while connected, advance the clock ten minutes on any member page and assert **zero** requests to `/threads/activity/unread` and `/messages/conversations` and `/messages/unread`; counter-assertion: with the socket down for more than 5 s the same page **does** poll once a minute.
- [ ] T092 [P] [US5] Write `client/tests/realtime/fallback.test.tsx`: polling starts only after 5 s unconnected, stops on reconnect, the `badge` snapshot replaces what the poll last said, a window focus while open sends one `resync` instead of two HTTP requests, and a `404` (feature off) leaves every screen behaving as before with no error displayed.
- [ ] T093 [P] [US5] Write `client/tests/realtime/no-badge-interval.test.ts`, a source scan in the style of `client/tests/no-hardcoded-strings.test.ts`: no `setInterval` on a badge endpoint remains outside the provider's fallback, and no component other than the provider imports `refreshSession` for the socket.
- [ ] T094 [P] [US5] Write `server/tests/realtime/disabled.test.ts`: with `REALTIME_ENABLED=false` the four routes answer `404` (not `401`, so no refusal confirms the surface exists), `app.realtime` is absent, `/health/ready` and the existing routes behave as before, and the CSP is unchanged. Counter-assertion: with the flag on the same URL no longer answers `404`.
- [ ] T095 [US5] Verify the **Messages badge correction** end to end: with more than one inbox page of conversations, the web badge, the app's Marketplace-tab badge, the socket snapshot and the fallback poll (`GET /messages/unread`) all show the same number; add the assertion to `client/tests/realtime/fallback.test.tsx` and fix any place still summing the first page. Depends on T092.

**Checkpoint**: all five stories are independently demonstrable and the "no constant requests" claim is guarded by tests, not by intent.

---

## Phase 8: Polish and cross-cutting

- [ ] T096 Write `server/tests/realtime/coverage.test.ts` (FR-045; the style of `server/tests/auth/sms-gateway.test.ts` and `tests/messaging/no-select-star.test.ts`): scan `server/src/modules/**/application/` and fail when a file that issues an `INSERT INTO`, `DELETE FROM` or `UPDATE` of one of the source tables (`messages`, `conversation_participants`, `thread_likes`, `thread_reposts`, `member_follows`, `thread_posts`, `thread_post_mentions`, `member_blocks`, `member_activity_cursor`, `referrals`, `xp_entries`, `membership_applications`, `member_profiling`) neither calls `app.realtime.` nor is on an allowlist **with a reason per entry** (seeders, read models, `applyDecision`'s callers). Counter-assertion: the scan fails on a fixture write that is neither. Run it and add what it finds to the right place (an announcement or an allowlist reason), never silence it. Depends on T064, T072–T076, T083–T086.
- [ ] T097 [P] Create `server/src/scripts/bench-realtime.ts` and add `"bench:realtime": "node --env-file-if-exists=.env src/scripts/bench-realtime.ts"` to `server/package.json`, in the shape of `bench-feed.ts`: one event to 1,000 sockets, and 5,000 idle sockets with their memory and heartbeat cost, each against a stated budget; dev only, like `seed:perf`. Record the measured figures in `research.md` R14.
- [ ] T098 [P] Edit `server/README.md`: add the proxy precondition beside `TRUST_PROXY`, `CANONICAL_ORIGIN` and `KEEP_ALIVE_TIMEOUT_MS` (the proxy must pass WebSocket upgrades and its idle timeout must be stated in `REALTIME_PROXY_IDLE_TIMEOUT_MS`, and why neither has a safe default), plus the `curl` `101` check from `contracts/operations.md` section 3.
- [ ] T099 [P] Edit `server/ARCHITECTURE.md` to describe `modules/realtime/` and `plugins/16-realtime.ts` (generic publisher, domain-owned builders, announcements after commit).
- [ ] T100 Edit `/CLAUDE.md`: **rewrite** the "A message is persisted before anyone is told about it" paragraph (it says "in-app real-time transport is a later feature" and "messages are delivered on read today", which this feature supersedes; keep the persist-before-notify rule and the push-is-not-this-transport remark) and add the real-time rules that look optional and are not: hints plus authoritative state and at-most-once with resync; no credential in an address and the Origin allowlist; the `realtime` route class and its deadline exemption; liveness re-checked before every private frame; announcements after commit with the coverage scan; the `referrals` frame is the same four functions, read-only, never a link; the feature is off in production until the proxy is configured. Keep the file's existing voice and density.
- [ ] T101 Run every automated check in quickstart.md section 10 and fix failures at their cause: `npm run -w @gwc/contracts test`, `npm run -w server test` against a scratch database, `npm run -w client test`, `npm run -w client test:i18n`, `npm run typecheck`, `npm run lint`, `npx tsc --noEmit` and `npx expo lint` in `expo-client/`, `npm run -w server verify:seo`, and `npm run -w server bench:realtime`. Do not weaken or skip a test to get green.
- [ ] T102 Walk `quickstart.md` sections 1 to 8 by hand on a laptop (terminal probe with `ws`, revocation and expiry drills, Messages, Activity, Refer & earn with the Network tab cleared, the fallback by killing the socket, two instances with Redis) and record any divergence in `research.md` or fix the code. The Expo screens are checked on a device or simulator (the app has no test runner); the iOS and Android header-menu and tab-badge behaviour is **untested until someone does this**, as with feature 040.
- [ ] T103 Prepare, without performing, the production rollout of `contracts/operations.md` section 6: deploy with `REALTIME_ENABLED` unset, then (after the requester has configured the proxy's upgrades and idle timeout themselves) set `REALTIME_ENABLED=true` and `REALTIME_PROXY_IDLE_TIMEOUT_MS`, run the `curl` `101` check, watch `realtimeRefusals`/`realtimeCloses`, and keep the kill switch. Do **not** flip the flag; that is the requester's decision. Note in the PR description that `server/migrations/delete-member.sql` still needs its deletion committed and a redeploy before `/health/ready` is clean.

---

## Dependencies and execution order

### Phase dependencies

- **Setup (Phase 1)**: none. T002's findings may correct the protocol contract before anything depends on it.
- **Foundational (Phase 2)**: after Setup; **blocks every story**. Inside it: contracts T003 → T005 → T006; the server settings tasks T009 to T018 are independent of each other and of the contracts; T019 → T020 → T021 → T022 is the messaging chain.
- **US1 (Phase 3)**: after Phase 2. Blocks US2 to US5 (they need the hub, the publisher and the client providers).
- **US2, US3, US4**: after US1; independent of each other (different files; the shared files are `publish.ts`, which US1 completes, and the clients' providers).
- **US5**: after US1; its tests are most meaningful after US2 and US3 have removed the remaining screen-level polling.
- **Polish (Phase 8)**: after the stories you intend to ship; T096 needs the announcements from US2 to US4.

### Within a story

Tests first and failing; then server application code; then routes/controllers; then clients. A task touching a file another task touches (`converse.ts`, `MemberLayout.tsx`, `bus.ts`, `app.ts`) is sequential, not `[P]`.

### Parallel opportunities

- Phase 2: T003, T004, T007 (once T003 exists) and the server settings T009, T011, T012, T015, T016, T017, T018, T019 can proceed together; T008 follows T005.
- US1 tests T024 to T028, T030, T031 are independent files; the server modules T032, T033, T035 are independent; the web tasks T046, T050, T051, T052 and the Expo task T055 can run beside the server work once T006 exists.
- After US1: **US2, US3 and US4 can be built by three people in parallel**, and the web and Expo clients of each story are separate files.
- US5's tests T091 to T094 are independent files.

### Parallel example: after the checkpoint of Phase 3

```text
Person A (US2):  T060 T061 T062 → T063 T064 → T065 T066 T068 T069 T070
Person B (US3):  T071 → T072 T073 T074 T075 T076 → T077 T078
Person C (US4):  T080 T081 → T082 → T083 T084 T085 T086 → T087 T088
```

---

## Implementation strategy

### MVP first (User Story 1 only)

1. Setup, then Foundational (the contracts and the plumbing).
2. US1 end to end: the connection, its security and failure behaviour, both clients connecting and falling back, the Redis bus.
3. **Stop and validate** with quickstart sections 1 to 3 (and the handshake, session, budget, limits, shutdown and bus suites). The feature is switched **off** in production, so shipping the code changes nothing until the requester has configured the proxy and enabled it.

### Incremental delivery

1. US1 → a safe, observable transport (MVP).
2. US2 → live messages and a correct Messages badge (clearest gain: an open conversation in the app never updated before).
3. US3 → live Activity (removes the most expensive poll).
4. US4 → live Refer & earn (the requester's named example: three GETs become zero).
5. US5 → the measurement and the guards that make "no constant requests" a tested property.
6. Polish → coverage scan, benchmark, documentation, the rollout checklist.

Each story is demonstrable on its own, and each can be deferred without breaking the others.

## Notes

- `[P]` means a different file and no unfinished dependency; it does not mean "safe to skip the checkpoint".
- Commit after each task or logical group; verify the story's tests fail before implementing and pass after.
- Never run SQL suites against a dev or production database; never `SELECT *` on a path that reaches a frame; never add a migration for this feature.
- Out of scope, do not build: typing indicators, read receipts, delivered markers, "online now", live updates for applicants awaiting approval, making the staff-wide reports live, any change to push notifications (feature 011) or the new-message email (feature 020).
