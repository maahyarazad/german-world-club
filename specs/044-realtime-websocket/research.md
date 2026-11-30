# Research: Real-time delivery over WebSocket (044)

Every unknown in the Technical Context is resolved here. Facts were read from the repository (and the one library, from its published README) on 2026-11-30; where a claim could not be checked without installing a package, it is marked **verify first** and is the first thing the implementation checks (plan, delivery step 2).

## Facts this plan rests on (checked)

| Fact | Where | Why it matters |
|---|---|---|
| The server is `Fastify({...})` with no `http2` or `https` option: plain HTTP/1.1 behind a TLS-terminating proxy | `server/src/app.ts:178` | `ws` upgrades over HTTP/1.1 only. (The `Http2SecureServer` in the TypeScript errors is a typing quirk, not the runtime.) |
| `@fastify/websocket` 11.3.7 (MIT, Fastify org, modified 2026-11-04) depends on `ws ^8.16.0`, `duplexify`, `fastify-plugin ^6.0.0`; the server already has `fastify-plugin ^6.0.0` | `npm view` | No conflict; one new production dependency (`ws` is installed today only through Expo's dev tooling, and the deploy installs `--omit=dev`) |
| The library runs `onRequest`, `preParsing`, `preValidation` and `preHandler` hooks **before** the upgrade, does not run `onSend`/`preSerialization`, must be registered **before** the routes, closes all sockets when the server closes by default (customisable `preClose`), takes `verifyClient`/`maxPayload`/`clientTracking`, and decorates `injectWS` for tests | its README | `app.authenticate` and the posture gate apply unchanged; a refusal is an ordinary HTTP 401/403; tests need no real port |
| Authentication reads `request.jwtVerify()`, which accepts the **cookie** `gwc_at` (httpOnly, `SameSite=Lax`, `path=/`) or an **`Authorization: Bearer`** header | `plugins/09-jwt.ts`, `modules/auth/cookies.ts` | The same call authenticates a browser and the app on the upgrade request |
| React Native's `WebSocket` takes `(url, protocols, { headers })` and **both** native modules apply the headers to the handshake (Android `WebSocketModule.kt` L106-118, iOS `RCTWebSocketModule.mm` L101-104) | `node_modules/react-native` | The app can authenticate with a header; no token in a URL. Browsers cannot set headers, so they use the cookie |
| `denylist.add(sid)` is how revocation is made immediate, called from sign-out, device end, password reset and others; but a **database trigger** also revokes a member's sessions when they become `locked`/`inactive`/`ended` without calling it | `modules/auth/sessions.ts`, CLAUDE.md (feature 026) | A socket cannot rely on the denylist alone: it must also re-read the session |
| The deadline plugin arms `AbortSignal.timeout(budget)` in `onRequest` and wraps every route handler in a race against it, **except** class `health`, and only when the handler returns a thenable | `plugins/12-deadline.ts` | A socket handler must return nothing (synchronous) and the new class must be exempt structurally, not by luck |
| `ROUTE_BUDGETS` classes need `deadlineMs < REQUEST_TIMEOUT_MS` and `Σ outbound < deadlineMs`, asserted at boot | `config/budgets.ts`, `hooks/budget-on-ready.ts` | The `realtime` class carries a handshake budget |
| Production already **requires** `REDIS_ENABLED=true` and says why: per-instance fallbacks would multiply limits "across N instances" and let a revoked session live out its token | `config/env.ts:160-190` | Redis fan-out is consistent with an existing precondition; several instances are already contemplated |
| The three settings that "must agree with infrastructure" have no safe production default and fail the boot (`CANONICAL_ORIGIN`, `TRUST_PROXY`, `REDIS_URL`, keys) | `config/env.ts` `superRefine` | The proxy's idle timeout is a fourth such fact |
| Persist-before-notify is already a seam: `notifyAfterCommit` runs after commit, calls `app.notifyMessage` (the email scheduler), and **swallows and logs** any failure; `tests/messaging/persist-before-notify.test.ts` breaks it on purpose | `modules/messaging/application/converse.ts` | The announcement plugs in beside it, with the same guarantees and the same test pattern |
| Activity is computed on read (`UNION ALL` of six sources with visibility); only `member_activity_cursor` is stored | `modules/threads/application/activity.ts` | The right event is a hint plus a server-computed count, never a client-side increment |
| The web layout polls two endpoints every 60 s per open page; the app's `useUnread` is called from **two** places (`(member)/_layout.tsx` and `profile/index.tsx`), each with its own 60 s timer; an open conversation screen loads once and never updates; the app has no Messages indicator | `MemberLayout.tsx`, `use-unread.ts`, `marketplace/messages/[id].tsx` | The size of the problem; the app's duplicate timer is part of it |
| The web's Messages badge sums `unreadCount` over the **first inbox page only** | `MemberLayout.tsx` `useUnreadMessages` | A correctness gap the new endpoint closes |
| The console shell and the API share one origin; API calls are relative (`fetch('/auth/csrf')`) | `client/src/lib/api.ts` | The web socket URL is the page's own origin with `ws(s)` |
| The dev proxy forwards an **explicit list** of prefixes (and a test fails when a client names one not listed) | `client/dev-server.ts` `API_PREFIXES` | `/realtime` must be added, with WebSocket forwarding |
| The CSP is `default-src 'self'` with no `connect-src` | `plugins/02-security-headers.ts` | `'self'` covering `ws`/`wss` is a CSP3 rule older Safari did not apply; make it explicit |
| Only three places in the repo poll today besides the badges: the staff push history, the media-upload status check and nothing in the XP pages | grep | The XP "constant requests" are the layout's badge polls on those pages (see R10) |

---

## R1. Transport: WebSocket through `@fastify/websocket`

**Decision.** `@fastify/websocket` 11.x with `ws` 8.x, one route per account kind, authenticated by the existing hooks.

**Rationale.**
- It is what was asked for, and it keeps the socket **inside Fastify's request lifecycle**: the route-posture gate that refuses to boot an undeclared route applies (Principle II), `app.authenticate` is the one definition of "signed in", and rejection happens as an HTTP response before any upgrade.
- React Native has `WebSocket` built in (no `EventSource`), and the browser has `WebSocket` natively, so neither client needs a library.
- `injectWS` makes the handler testable without a port, with a real-socket test for what only a socket shows.

**Alternatives rejected.**
- *Raw `ws` on the HTTP server's `upgrade` event.* Bypasses the routing, hooks and the posture gate; the first thing a maintainer would add is a hand-rolled copy of `authenticate`. The library is a thin layer over exactly this and keeps the repo's gates.
- *Server-Sent Events.* Not available in React Native without a polyfill, one-way only (the resync request would be a second channel), and long-lived HTTP responses fight the deadline plugin just as a socket does.
- *socket.io.* Its own protocol, its own reconnection and rooms, a heavy client, and a fallback to long polling that duplicates what the clients already do. The requirement is small and the rules are the repo's, not a library's.
- *Long polling.* It is the problem restated.

**Verify first, in the implementation (delivery step 2).** That a plain `GET` (no `Upgrade`) to a `websocket: true` route runs the pre-upgrade hooks and answers with the hooks' refusal (401 for no credential) or the library's non-upgrade answer, so the authz matrix test's HTTP probe works; the matrix rows are written to match what is observed. **Placement:** the library must be registered before *every* route, and `app.ts` registers the static and console-shell scopes (about lines 297 to 365) before the point where plugin 16 would naturally sit. The library itself only adds the server's `upgrade` listener and the `websocket: true` route option, so it is registered **early in `app.ts`, before those scopes**, while the hub plugin (which needs the database, Redis and `app.guard`) is plugin 16, registered after authentication and before the route modules. Verify that an upgrade request to an ordinary route (for instance `/konsole`) is refused rather than left hanging.

## R2. Authentication and origin

**Decision.**
- Four routes, `GET /realtime/member|staff|merchant|partner`, each `config.auth.audience` set affirmatively (staff as `anyStaff: true`, no module), from one factory. Each uses `onRequest: app.guard` (`[app.authenticate, app.requirePermission]`), the same wiring as every authenticated route and a hook the library runs before the upgrade, so kind mismatch, revoked session, locked/ended/inactive and organisation-not-active gates are the existing ones with the existing problem types.
- **Credential transport:** web uses the cookie (the browser sends it on the same-origin upgrade); the app sends `Authorization: Bearer <access token>` in the handshake headers. **Never** a query string, a path segment or a subprotocol: an address is logged by proxies and browsers, and the constitution forbids a credential in a log.
- **Origin:** if `Origin` is present it must be in the list the platform already allows for credentialed cross-origin requests, `env.CORS_ORIGINS ?? [env.canonicalOrigin]` (the very list `app.ts` hands to `@fastify/cors`, so there is one allowlist to maintain, and a developer's Vite origin or the Expo web build works the moment it is allowed for HTTP); if it is absent the request must carry an `Authorization` header (a browser always sends `Origin` on a WebSocket handshake, so "no Origin plus only a cookie" is not a browser and is refused). Refusal is HTTP 403 with the platform's existing `insufficient-permission` problem and an English `detail`, before the upgrade.
- `SameSite=Lax` already keeps a cross-site page from sending the cookie on a WebSocket handshake in current browsers. That is the **second** line; the Origin check is the first, because Cross-Site WebSocket Hijacking is the standard attack on cookie-authenticated sockets and a cookie attribute is not a control the server enforces.

**Rationale.** One definition of "signed in" (Principle II); authentication mechanism may differ per client but the outcome may not (Principle I); no credential in a log (Principle VI).

**Alternatives rejected.**
- *A one-time ticket minted by `POST /realtime/ticket` and passed in the address.* The standard workaround for browsers that cannot set headers, and unnecessary here: a browser has the cookie and the app can set a header. A ticket would be a new credential, new storage, new expiry rules, and still in a URL.
- *Authenticate by the first frame after the upgrade.* Leaves an unauthenticated open socket (a resource and an attack surface), runs outside `authenticate`, and forces the posture gate to treat the route as public.
- *One path with the audience read from the token.* The gate demands a declared audience per route; four declared routes keep it a diff-visible, per-kind decision.

## R3. A socket outlives a request: expiry and revocation

**Decision.**
1. **Expiry.** At upgrade, the connection records the token's `exp` (and sends it in `hello`). A timer closes it at that moment with code 4401 and a `bye { token-expired }` frame. The client renews its sign-in through the existing single-flight refresh and reconnects once; if the renewal fails it stops (signed out).
2. **Revocation, immediate where possible.** `createDenylist` gains an `onAdd(listener)`; the hub subscribes and closes every connection of a session the moment it is denylisted, on this instance.
3. **Revocation, bounded everywhere else.** The hub keeps a per-connection *liveness* check, the same `liveSession` plus status gates as `authenticate`, cached **10 s**, run (a) on each heartbeat tick and (b) **before any private frame is sent** to that connection. It catches the revocations that never touch the denylist (the lock/inactive/ended **trigger**, an administrator deactivating an account, a revocation made on another instance).
4. The bound is stated as a requirement: nothing private after ten seconds (FR-005, SC-005), immediate on the instance that ended the session.

**Rationale.** "Authorization is never read from the token" and "a revoked grant takes effect on the next request" are the repo's rules. A socket has no "next request", so the equivalent is "the next delivery or tick". Checking before each private frame, rather than only on a timer, is what makes "no private frame after revocation" true rather than probable.

**Alternatives rejected.**
- *Trust the token for its 24 hours.* Exactly what the platform's design forbids.
- *Poll the database for every connection every second.* The cost this feature exists to remove, moved server-side.
- *Redis pub/sub of revocations only.* Does not cover the database trigger, which is the case that matters most (a locked member).

## R4. Time budget: bound the handshake, bound the life

**Decision.** A new route class `realtime` in `ROUTE_BUDGETS`: `{ deadlineMs: 2000, calls: ['redis'] }` (Σ 250 < 2000 < `REQUEST_TIMEOUT_MS`). It is **exempt from the handler race** in `12-deadline.ts` the way `health` is (a small `EXEMPT_CLASSES` set), and the socket handler is **synchronous** (returns nothing), which independently skips the race. After the upgrade the code never reads `request.deadlineSignal`.

The connection's lifetime is then bounded by, in order: the token's expiry (at most 24 h), the dead-peer rule (R6), the per-account cap, and shutdown. That is the reading of Principle V that fits a long-lived channel: *every request has a bounded budget* (the upgrade request does) and *nothing waits indefinitely* (a connection that stops answering, or whose sign-in ends, is closed).

**Rationale.** Without the exemption the deadline plugin would answer a 503 on a hijacked reply a few seconds into every connection. Relying only on "the handler happens to return undefined" is the accidental protection that a later `async` keyword removes, so the class is exempt on purpose and a test asserts a connection survives past the deadline.

**Alternatives rejected.** *Reusing `member-read`*: its 2 s deadline would be enforced against a connection that lives for hours. *A very long deadline*: the rule's invariant (`< REQUEST_TIMEOUT_MS`, 30 s) cannot hold it, and "a bound that lets a connection sit open for minutes is not a bound" is the repo's own wording about uploads.

## R5. What travels: authoritative small state, the message itself, and hints

**Decision.** Protocol version 1, JSON text frames, one shared type definition (R11). Server to client:

| Frame | Carries | Sent when |
|---|---|---|
| `hello` | heartbeat interval, the sign-in's expiry (absolute and as a duration), server time | once, first |
| `ping` | nothing | every heartbeat interval (an application frame, because a browser's JavaScript cannot see a protocol-level ping and so cannot tell a dead connection from a quiet one) |
| `badge` | `activity` and/or `messages`: the member's current unread **counts** | right after `hello` (a snapshot), on `resync`, and when a count changes |
| `message` | `conversationId` and the message, shaped by the same mapper as `GET /messages/conversations/:id` | a message is persisted, to the participants |
| `invalidate` | `topic`: `activity` or `inbox` | the thing a page lists changed; the page reloads it through its endpoint |
| `referrals` | `xpBalance`, `counts` (the four stages), and the **first page** of the referral list and of the XP history, each exactly as the existing endpoints return them | a referral is recorded and awarded, an XP entry is reversed, a referee's application is decided or they finish profiling; to the **referrer**, of any kind of account (R10) |
| `bye` | `reason`: `session-ended`, `token-expired`, `replaced`, `shutdown` | just before the server closes |

Client to server: `resync` only (R6).

**Rationale.**
- *Counts are server-computed.* A client that increments on every event drifts the first time an actor is blocked, a post is hidden or an event is undone, and re-implements visibility, which Principle I forbids. The server already has `unreadCount`; it computes for **connected** members only.
- *The message travels with its content* because that is the one case where a round trip per event is the thing users feel (an open conversation) and because the participants are the only recipients and the shape already exists. It is the same mapper, so the socket cannot carry a field the REST read does not (Principle VI), and a contract test compares the two.
- *Everything else is a hint, with one deliberate exception.* Lists keep their REST endpoints, their paging and their visibility rules; the socket says "reload". The exception is Refer & earn (R10), where the requester asked for the data itself: it is the same three server functions that already answer the page's three GETs, so nothing is shaped twice, and it is sent only to the one person it belongs to.
- *At most once, no replay buffer.* A frame lost to a drop is repaired by the resync every client does on (re)connect, which is exactly the "a dropped connection never loses data" guarantee (the row was committed first), and no buffer means no per-connection memory that grows.

**Alternatives rejected.** *Push the full entities (feed items, activity items, referral summaries).* Duplicates every endpoint's shaping and visibility rules on the socket, and every future column is a new leak path. *Send only hints, including for messages.* Costs a request per message in exactly the place latency is seen, and a thundering refetch when many participants are connected. *A client-held count.* See above.

## R6. Heartbeat, dead connections, and what a client may send

**Decision.**
- **Interval**: derived from the proxy's idle timeout, `min(25 s, floor(idle / 2))`, sent as `ping` and, on the server side, also as a protocol-level `ping` to detect a dead peer (a `pong` is answered automatically by browsers and React Native).
- **Server drop rule**: no `pong` within two intervals closes the connection (`terminate`).
- **Client drop rule**: nothing received within 2.5 intervals closes and reconnects (the application `ping` is what makes this observable in a browser).
- **Client to server**: exactly one frame type, `{ "v": 1, "type": "resync" }`, at most one every 5 s per connection; `maxPayload` is 1 KiB; `perMessageDeflate` is off (frames are tiny and per-connection compression state is memory). Anything else, or too many, closes with 1008.

**Rationale.** A proxy that does not see traffic closes the connection (60 s is the common default), so the interval must be a function of a fact about infrastructure, which is why that fact is a required production setting (R15). A receive-only socket cannot be used to make the server do work.

**Alternatives rejected.** *Client application pings*: would make every connection a request source again. *Protocol pings only*: invisible to browser JavaScript.

## R7. Where events are raised: the application layer, after commit, with a coverage test

**Decision.** `app.realtime` is a **generic** publisher with three methods, called after a transaction commits: `message(...)`; `lazy(channel, builderName, opts)`, which builds a frame **only if that channel has a connection** (on any instance, through the bus) and coalesces repeats; and `invalidate(channel, topic)`. It imports no domain. Each domain owns a thin helper that registers its frame builders by name at boot and calls `lazy`: `messaging/application/realtime.ts` (`messages` badge), `threads/application/realtime.ts` (`activity` badge), `referrals/application/realtime.ts` (the `referrals` frame). A bus message is a builder **name** and a channel, never code. Each call is fire-and-forget, never throws, and never runs inside a transaction (the persist-before-notify rule, the same shape as `notifyAfterCommit`). The write sites are inventoried below (the list is the scope of FR-045):

| Domain | Write functions that must announce | Recipients |
|---|---|---|
| Messages | `startConversation`, `appendMessage`, `markRead` | participants / the reader's other sockets |
| Activity | `setReaction` (like, repost), `setFollow`, `createPost` (reply, quote, mention), `deleteOwnPost`, `moderatePost`, `setRelation` (block removes follows and changes visibility), `markSeen` | the affected member (the post's author, the followee, the mentioned) |
| XP / stages | `recordReferral` (the award), the ledger's reversal, `applyDecision` (approve, deny, automatic), profiling `complete` | the referrer of the referee (any account kind) |

**Coverage test.** A scan in the style of `sms-gateway.test.ts` and `no-select-star.test.ts`: any file under `modules/**/application/` containing an `INSERT INTO`, `DELETE FROM` or `UPDATE` of one of the source tables (`messages`, `conversation_participants`, `thread_likes`, `thread_reposts`, `member_follows`, `thread_posts`, `thread_post_mentions`, `member_blocks`, `member_activity_cursor`, `referrals`, `xp_entries`, `membership_applications`, `member_profiling`) must also call `app.realtime.`, or be on an allowlist with a reason per entry (a seeder, a read model). So a new write path cannot silently skip announcing.

**Rationale.** No migration and no new moving part in production (which matters: production migrations are run by hand and the runner currently exits with an error, see Open item 6); the seam and the failure behaviour already exist for messages; the scan gives the completeness that a trigger would give by construction.

**Alternatives rejected.**
- *Triggers plus `LISTEN`/`NOTIFY`.* Complete by construction (it covers a seeder, a manual fix, a moderator's SQL), multi-instance for free, and in the database where Principle IV puts integrity. Rejected **for now** because it needs a migration on every source table (about thirteen), a dedicated non-pooled `LISTEN` connection (a pooler in transaction mode breaks it, and what sits in front of this database is not known), trigger code that resolves recipients in SQL or a second lookup, and extra work on the hottest write paths (a like). **Revisit when** the number of write sites makes the scan a burden, or a second instance makes the Redis bus the weak link.
- *Events from the outbox (`mail_outbox`, `push_notifications`).* They exist for other consumers and have their own semantics (merged emails, per-device pushes).

## R8. Counts: computed for the connected, coalesced

**Decision.** When a write announces an unread count (`lazy(channel, 'activity-badge' | 'messages-badge')`), the hub checks whether that member has any connection **on this instance** (or, through the bus, any instance); only then does it run the domain's builder, which calls the existing `unreadCount` (Activity) or a new `messageUnreadCount` (Messages), and sends `badge`. Recomputation is **coalesced per channel and builder with a 300 ms trailing window**, so fifty likes in a second produce one or two `badge` frames. The same mechanism builds the `referrals` frame (R10).

`messageUnreadCount` is one query over all the member's conversations (`messages m JOIN conversation_participants p`, `m.sender_id <> me AND (p.last_read_at IS NULL OR m.created_at > p.last_read_at)`), an index-backed aggregate, replacing the web's "fetch the inbox page and add up".

**Rationale.** Today the server recomputes for everyone who is polling, every minute, whether or not anything happened. After: it recomputes for someone only when something happened to them and they are listening. For an idle connected member that is zero queries.

**Alternatives rejected.** *Per-event count recomputation without coalescing*: a viral post turns into a query storm. *Sending deltas*: drift (R5).

## R9. Messages: delivery, reading, and the two new endpoints

**Decision.**
- `appendMessage` and `startConversation` already return the committed row; the controller already calls `notifyAfterCommit`. That function additionally calls `app.realtime.message({ conversationId, message, participantIds })`. Recipients are the conversation's participants (**including the sender**, whose other tabs and devices should show it; the originating client dedupes by message id). The mapper is the controller's existing `toMessage`, moved to a shared module so the socket and the REST read cannot diverge.
- `markRead` (reading the conversation, or the new endpoint) calls `lazy(reader, 'messages-badge')` and `invalidate(reader, 'inbox')`, so the reader's other devices update.
- **`POST /messages/conversations/:id/read`** (204): marks the caller's participation read. A non-participant gets the same 404 as an unknown id (byte-identical, as the other conversation routes). It exists so an open conversation can mark a **live** message read without refetching the page: the `GET` that marks read also returns a whole page.
- **`GET /messages/unread`** → `{ unread }`: the fallback poll's endpoint and the source of the snapshot. It makes the web's badge count **all** conversations instead of the newest page (a deliberate correction, Open item 5).
- Posture, budget class `messaging`, and the participant rules are those of the existing messaging routes.

**Rationale.** One shaping function (Principle VI), one participation rule, the persist-before-notify ordering unchanged, and the one new endpoint a live append needs.

**Alternatives rejected.** *Mark read implicitly when the server delivers to a connected socket.* The server cannot know the person is looking at it (a background tab, a phone in a pocket), and "delivered" is not "read" (that is the receipt feature, deferred).

## R10. XP / Refer & earn: push the data

**Decision (the requester's, 2026-11-30).** The page makes **three separate GETs the moment it opens** (the summary, the referral list, the XP history: `Referrals`, `ReferralList` and `XpHistory` each fetch on their own), and a change reaches it only if the person asks again. The requester named this the textbook case for a socket, so on a change the referrer is sent **the data**, not a hint:

```ts
{ v: 1, type: 'referrals',
  xpBalance: number,            // balanceOf(owner)
  counts: StageCounts,          // stageCounts(owner)
  referrals: ReferralPage,      // listReferrals(owner)   first page, PAGE_SIZE 50
  xp: XpEntryPage }             // listXp(owner)          first page
```

- **Same functions, read-only.** `balanceOf`, `stageCounts`, `listReferrals` and `listXp` are plain functions of an `Owner { kind, id }` (`referrals/application/read-model.ts`, `lists.ts`), the same ones the page's endpoints call. The builder never calls `getOrCreateLink`: that function **creates** a link on first read, and a publisher must never write. For the same reason the frame carries **no link**; the link stays on the REST summary (and `replaceLink` still answers with a fresh summary).
- **Recipients.** The referrer, of any kind of account: `referrals.referrer_kind` / `referrer_id` is the `account_kind` enum (`member`, `admin`, `merchant`, `partner`), so all four socket audiences receive it (`admin` is the staff audience).
- **When.** After commit, on the four writes in R7: the referral and award (`recordReferral`), a reversal (the ledger), an application decision (`applyDecision`, including the automatic approval and denial), and profiling completion. For a stage change the referrer is found by `referrals WHERE referee_member_id = $1`; with no referrer, nothing is sent. Built **only if the referrer is connected** and **coalesced** (300 ms): an award and a stage change a moment apart produce one frame.
- **What the client does.** It replaces the balance and counts, and replaces the **first page** of each list with the frame's, keeping the frame's `nextCursor` so "load more" continues from there; pages the person had already loaded below the first are dropped and offered again by "load more". The link in its state is untouched.
- **The page's three GETs on open are unchanged.** First paint, paging and the no-socket fallback need them. After that, an open page makes no request to stay current.
- **Cost.** Four small keyset queries per event per **connected** referrer, where events are rare for any one referrer (a registration, an approval). The page does not have to be open for the frame to be built, because the server cannot see which screen is mounted; the cost is bounded by the coalescer and measured in `bench:realtime`.
- **Referee privacy.** A referee appears exactly as in the REST list (`REFEREE_NAME`: a handle or "First L."); `tests/referrals/no-pii.test.ts` already guards the endpoints and is extended to scan a `referrals` frame.

**Alternatives rejected.** *A hint, and the page re-GETs its three endpoints* (the first version of this plan): correct, but it answers one change with three requests, which is the pattern the requester pointed at. *Pushing individual new rows and deltas*: the stage shown on an existing row changes when an application is decided, so deltas would need the stage computation per row on the socket; replacing the first page is simpler and cannot drift. *Pushing the link as well*: it does not change on these events and building it creates one.

**On the "constant XHR" in the XP report.** Besides the three GETs on open, what is constant on the pages around it is the **layout's** badge polling (two requests a minute per tab), which this feature removes. I looked for a request loop in the other report pages (`ReportView`'s effect depends on memoised loaders in both users, `RecentRedemptions` fires once) and found none.

## R11. One client core, tested once, two thin adapters

**Decision.** `packages/contracts` gains `src/realtime.ts` (the event types, the zod schemas the server serialises through, the numbers: back-off, intervals, close codes) and `src/realtime-client.ts`, a **framework-free** connection manager: it takes a `connect()` factory, timers and a clock as parameters and owns the state machine (`idle → connecting → open → backoff`), the back-off with full jitter, dead-connection detection, close-code handling, resync, and dispatch to subscribers. The web and the app each add a ~40-line adapter (build the URL and headers, wire `visibilitychange`/`AppState`, call the existing refresh).

**Rationale.** Principle I: a rule expressed twice drifts, and the app has **no test runner**; keeping the logic in the one package that does have one is what makes the app's connection behaviour tested at all. It is also the only way "the same close code means the same thing on both" can be asserted.

**Alternatives rejected.** *Two implementations*: exactly the drift the constitution names. *A third-party reconnecting-socket library*: it would not know the platform's close codes, refresh protocol or back-off rules, and adds a dependency to both clients for ~150 lines of logic that is mostly policy.

## R12. Web integration

**Decision.** A `RealtimeProvider` is mounted inside each portal layout (`MemberLayout`, `OrganisationLayout`, `AdminLayout`), not at the application root, so only a signed-in face connects, to its own audience path. It exposes `useBadges()` and `useRealtimeEvent(type, handler)`. `MemberLayout` drops both `setInterval` polls and their `focus` listeners: counts come from `badge` frames; the old endpoints are called **only** while disconnected for more than 5 s (once a minute, today's cadence) and on a `resync` failure. Pages subscribe while mounted: `Inbox`, `Conversation`, `Activity`, `Referrals`. Window focus sends one `resync` instead of two HTTP requests.

**Dev server**: `/realtime` is added to `API_PREFIXES` and the proxy sets `ws: true`; the existing source-scan test then covers the client's use of the prefix.

**CSP**: `connect-src 'self' <wss origin derived from CANONICAL_ORIGIN>` (R15).

## R13. Expo integration

**Decision.** A `RealtimeProvider` beside `SessionProvider`'s consumers in the root layout, active only for a signed-in member (the app's other groups need no events). It connects when `AppState` is `active`, closes on `background`, reconnects and resyncs on return, and closes on sign-out. `use-unread.ts` becomes a thin reader of `badges` (and loses its **two** independent 60 s timers, one per call site, in favour of the provider's single state), keeping its fallback poll for the disconnected case. New: a Messages unread indicator (on the Marketplace tab's badge, since Messages lives under Marketplace's header menu). Open conversation appends live messages and calls the new read endpoint; the inbox, Activity and Refer & earn screens reload on the matching frame while focused.

The app obtains its access token through two small exports from `api/client.ts` (`currentAccessToken()` and a `refreshTokens()` that reuses the existing single-flight refresh): the client already says "everybody waits on the same attempt", and the socket must join that queue, never refresh on its own (a refresh token is single-use and a replay revokes the session).

**Background.** iOS and Android suspend or kill sockets in the background and treat a held connection as a battery cost; push (011) is the channel for a closed app, and this feature does not touch it.

## R14. Limits and hardening

| Control | Value | Why |
|---|---|---|
| Connections per account | 8 (oldest closed with `bye { replaced }`, code 4409, which a client treats as "do not reconnect for 30 s") | tabs plus phones; stops a runaway tab leak or a reconnect loop from holding unbounded sockets |
| Connections per instance | 5,000 (`REALTIME_MAX_CONNECTIONS`), refused with 503 + `Retry-After` beyond | memory and event-loop safety; the ceiling is a stated number, benchmarked (SC-008) |
| Handshake rate | two buckets (a bucket has one dimension): `realtime-connect-ip`, per **address**, 120/min, enforced at `onRequest` before authentication; and `realtime-connect`, per **account**, 30/min, enforced at `preHandler` once `request.principal` exists. Both `skipOnError: true` | a bug or an attacker reconnecting in a loop; permissive on a Redis outage because a refused connection only costs a client its optimisation, per the Principle V rule that a protection must not cause the outage |
| Load shedding | handshakes are refused with 503 under pressure (the existing `pressureHandler` is an `onRequest` hook, and the library routes the upgrade through Fastify's lifecycle, so it should apply to the upgrade request; **verify first, delivery step 2**); open sockets are not touched | the instance is drained, not killed |
| Client frame | `resync` only, ≤ 1 per 5 s, ≤ 1 KiB | R6 |
| Frame to a client | ≤ 64 KiB | the largest is the `referrals` frame: two full first pages (`PAGE_SIZE` = 50 rows each, about 230 bytes a row) are about 25 KB. A message body is at most `MESSAGE_MAX` = 4,000 characters, at most about 16 KB in UTF-8 (all four-byte characters); every other frame is under 200 bytes |
| `perMessageDeflate` | off | memory per socket |
| Message ordering | per connection, in the order raised on the instance that sent it; no cross-instance order guarantee | the client orders messages by their own `createdAt`/id, as the REST read does |

## R15. Operating it: the flag, the proxy, the origin, shutdown

**Decision.**
- **`REALTIME_ENABLED`** (boolean). Default **on** in development and test, **off in production** unless set. When off, the routes are not registered (a client gets 404, which it reads as "unavailable", R12) and nothing else about the server changes.
- **`REALTIME_PROXY_IDLE_TIMEOUT_MS`**. Required in production **when `REALTIME_ENABLED=true`**; boot fails naming it otherwise, as for the other settings that must agree with infrastructure. The heartbeat is derived from it (R6). Development defaults to 60 000. The server cannot discover the proxy's value, which is the whole case for a required setting.
- **Proxy precondition** (documented in `server/README.md` beside `TRUST_PROXY` and `KEEP_ALIVE_TIMEOUT_MS`): forward `Upgrade` and `Connection`, use HTTP/1.1 to the backend, and an idle/read timeout above the heartbeat interval **and** above the proxy's own default. The quickstart has the one-line `curl` that shows `101 Switching Protocols` or the failure.
- **Origin** is the platform's allowed-origins list, `CORS_ORIGINS` defaulting to the canonical origin (R2). The canonical-origin plugin redirects any other host or scheme, so a client must connect to the canonical host, which both already do. In development the Vite dev server's origin is not the canonical one, so a developer sets `CORS_ORIGINS` to include it, exactly as they must for credentialed HTTP calls today.
- **CSP**: add `connect-src 'self'` **plus** the explicit `wss://<canonical host>` (CSP3 treats `'self'` as covering `ws`/`wss` for the same host, which Safari before 15.4 did not; being explicit costs nothing and removes a browser-version dependency).
- **Shutdown**: `app.beginDraining()` already runs first and fails readiness. The hub then sends `bye { shutdown }` and closes each connection with 1012 over a randomised window of up to 5 s, and the `onClose` hook closes any remainder, so `server.close()` is never held by sockets (the process has a 15 s hard exit). Clients treat 1012 as "reconnect after a random 0-5 s, then the normal back-off".
- **Rollout**: (1) deploy with the flag off (nothing changes); (2) find the proxy's real idle timeout and apply any proxy change; (3) set the two variables and restart, which is low-risk because a client that cannot connect only keeps polling; (4) run the one-line `curl` that shows `101 Switching Protocols` or the failure (it cannot pass while the flag is off, so it follows enabling); (5) watch the connection count and the close-code counters for the first hour; (6) the kill switch is unsetting the flag and restarting. The deploy workflow does not run migrations and this feature needs none, so it adds no step there.

## R16. Observability

`app.metrics` is `createMetrics()`: an in-memory set of counters with a `snapshot()` an exporter or a health payload reads (no Prometheus names, no client library; wiring one is "a mapping rather than a rewrite", its own comment says). It gains, in the same shape: `realtimeConnections` (`current` and `byAudience`, moved up and down as sockets open and close), `realtimeEvents` (total, `byType`), `realtimeRefusals` (total, `byReason`: no-credential, wrong-kind, origin, revoked, cap, shedding, rate-limited, disabled), `realtimeCloses` (total, `byCode`) and `realtimeBusFailures`. The connection count and the close-code counts are what tell an operator in the first hour whether the proxy is eating connections (a burst of 1006 closes with a short duration). Log lines at open and close carry the connection id, audience, principal id (a uuid, not a contact detail), duration and close code; **no** header, cookie or query value is logged (the redaction list already covers `authorization` and `cookie`, and a test extends the log scan to a full connection life).

## R17. What does not change

Push notifications and their outbox; the message email scheduler (`app.notifyMessage` still runs, beside the new announcement; suppressing an email to a recipient who read the message live is a later, separate decision); onboarding and the waiting screen; every public page; the `delivered_at`/`read_at` columns (still absent); all existing REST endpoints and their shapes (two are added); the database schema (no migration).

## R18. Testing strategy

| Level | What | How |
|---|---|---|
| Contracts (vitest, node) | event schemas accept/refuse; the client core's state machine, back-off with a seeded jitter, dead-connection detection, each close code, resync, fallback hand-off | a fake socket and fake timers injected into the core, 100% of its branches |
| Server, `injectWS` | handshake accepted and refused (each SC-004 case), `hello` + `badge`, `resync` limits, policy-violation closes, caps, expiry close, revocation close (denylist and trigger paths), liveness check before a private frame, that a connection outlives the deadline (R4) | `describe.skipIf(!hasDatabase)`, `buildOnboardingApp()` |
| Server, real socket | what only a socket shows: close codes on the wire, `Retry-After` on a refused upgrade, proxy-style idle, graceful drain | a `ws` client against `app.listen` (the repo already tests over real sockets for the deadline bug) |
| Server, end to end | a message / a like / a referral raises the right frame to the right principal and no other; persist-before-notify (break the announcement, the message still commits); the coverage scan | in-process bus |
| Server, Redis | an event raised on one app instance reaches a client on another; Redis down falls back to local | `describe.skipIf(!REDIS_ENABLED)` like the existing Redis suites |
| Gates | authz matrix rows for the four routes; logging-redaction over a connection; budget assertion with the new class; the no-select-star scan on the new queries; `no-server-localisation` (frames carry no text) | existing suites extended |
| Web (vitest, jsdom) | provider connect/disconnect, badges, fallback polling only when disconnected, zero badge requests while connected with the clock advanced (SC-003), inbox/conversation/Activity/Referrals reactions | a fake `WebSocket` and the client core |
| Expo | `tsc`, lint, the existing source-reading guard style for "no badge `setInterval` outside the fallback", and the device checks in the quickstart | the app has no runner |
| Load | one event to 1,000 sockets, 5,000 idle sockets | `npm run -w server bench:realtime` (new), budgets recorded like `bench:feed` |
