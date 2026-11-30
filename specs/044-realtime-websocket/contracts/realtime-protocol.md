# Contract: the real-time connection (protocol version 1)

**Feature**: 044-realtime-websocket | Spec FR-001 to FR-012, FR-020 to FR-027 | Research R1 to R6, R14 | The definitions below live in `@gwc/contracts/realtime` (types, zod schemas the server serialises through, the numbers); this document is the behaviour they must have. Where a number appears, it is the single source: code imports it, nothing restates it.

## 1. Endpoints

One path per kind of account, each a route that declares its posture like any other (an undeclared one stops the server booting), each registered by one factory.

| Path | `config.auth` | Budget class | Rate-limit buckets | Events it receives |
|---|---|---|---|---|
| `GET /realtime/member` | `{ audience: 'member' }` | `realtime` | `realtime-connect-ip` (address), `realtime-connect` (account) | `hello`, `ping`, `badge`, `message`, `invalidate` (`activity`, `inbox`), `referrals`, `bye` |
| `GET /realtime/staff` | `{ audience: 'staff', anyStaff: true }` | `realtime` | same | `hello`, `ping`, `referrals`, `bye` |
| `GET /realtime/merchant` | `{ audience: 'merchant' }` | `realtime` | same | same as staff |
| `GET /realtime/partner` | `{ audience: 'partner' }` | `realtime` | same | same as staff |

All four use `onRequest: app.guard`, so **every gate that refuses an HTTP request from that kind of account refuses the connection, before it is established**, with the same problem type: wrong audience (`insufficient-permission`), unauthenticated (`unauthenticated`), revoked session (`session-revoked`), locked / inactive / ended (`account-locked`, `account-inactive`, `membership-ended`), organisation not active (`account-inactive`), application not approved (the existing onboarding gates; an applicant has no connection, see the spec).

The routes exist only when `REALTIME_ENABLED` is true. When it is off there is no route and a client's attempt is an ordinary `404`.

## 2. The handshake

A WebSocket upgrade is an HTTP `GET` with `Upgrade: websocket`. The server answers `101` or an ordinary problem response; nothing is sent over the socket before `101`.

| Presented | Answer |
|---|---|
| a valid credential for this kind, an allowed `Origin` (or none, with a bearer header) | `101 Switching Protocols` |
| no credential | `401 unauthenticated` |
| a credential for another kind | `403 insufficient-permission` |
| a revoked session, or a locked / inactive / ended account | the existing `403`/`401` problem for that state |
| **any query string at all** (these endpoints take no parameters; the usual mistake is `?token=…`) | `400 validation-failed`; the value is never read and never logged |
| `Origin` present and not in the allowed list (`CORS_ORIGINS`, default `[CANONICAL_ORIGIN]`) | `403 insufficient-permission`, `detail: "Origin not allowed."` |
| no `Origin` and no `Authorization` header (a cookie alone) | `403 insufficient-permission` (a browser always sends `Origin`; this is not one) |
| over the connect rate limit | `429 rate-limited` with `Retry-After` |
| the server is shedding load, or at `REALTIME_MAX_CONNECTIONS` | `503 service-unavailable` with `Retry-After: 10` |
| feature off | `404` (no route) |

**Credentials.** Web: the `gwc_at` cookie, sent by the browser on the same-origin upgrade. App: `Authorization: Bearer <access token>` in the handshake headers (React Native applies `{ headers }` to the handshake on iOS and Android). No subprotocol is used. The connection never carries or asks for a refresh token.

**Ids and logging.** The server mints a connection id (a ULID, not derived from any credential). Opens and closes are logged with the id, the audience, the principal id, the duration and the close code. No header, cookie or query value is logged.

## 3. Frames

Every frame is one JSON object in a text message: `{ "v": 1, "type": "<type>", ... }`. A receiver ignores an unknown `type` (so a later server can add frames without breaking an older client) and closes on an unknown `v` (the client then stays on polling).

### 3.1 Server to client

```ts
type ServerFrame =
  | { v: 1; type: 'hello';  pingIntervalMs: number; expiresAt: string; expiresInMs: number; serverTime: string }
  | { v: 1; type: 'ping' }
  | { v: 1; type: 'badge';  activity?: number; messages?: number }
  | { v: 1; type: 'message'; conversationId: string; message: Message }
  | { v: 1; type: 'invalidate'; topic: 'activity' | 'inbox' }
  | { v: 1; type: 'referrals'; xpBalance: number; counts: StageCounts; referrals: ReferralPage; xp: XpEntryPage }
  | { v: 1; type: 'bye';    reason: 'session-ended' | 'token-expired' | 'replaced' | 'shutdown' }
```

| Frame | Meaning | Rules |
|---|---|---|
| `hello` | the connection is ready | always first. `expiresAt` is the sign-in's expiry (ISO); `expiresInMs` is the same as a duration (clients use the duration, so clock skew does not matter). `pingIntervalMs` is what the client's dead-connection rule is built on |
| `ping` | the server is alive | every `pingIntervalMs`. A client sends nothing back |
| `badge` | the member's **authoritative** unread counts | a member connection receives one immediately after `hello` (a snapshot with both fields), one after a `resync`, and one whenever a count changes (only the changed field, or both). A client **replaces** its number with the value; it never adds or subtracts. Absent field = unchanged. Not sent to staff, merchant or partner connections |
| `message` | a message was persisted in a conversation the member is in | `message` is byte-for-byte what `GET /messages/conversations/:id` returns for it (`id, conversationId, senderId, body, createdAt`; the same mapper). Sent to every participant's connections **including the sender's** (their other tabs and devices); a client ignores an `id` it already shows |
| `invalidate` | the data behind a page changed; reload it through the existing endpoint | `activity`: the Activity list; `inbox`: the conversation list. Carries no data, so it can never carry a field a REST endpoint would not |
| `referrals` | the **data** behind an open Refer & earn page changed | the authoritative `xpBalance` and `counts`, and the **first page** of the referral list and of the XP history, each shaped by the very function the REST endpoint calls (`balanceOf`, `stageCounts`, `listReferrals`, `listXp`). The client replaces its balance and counts and the first page of each list, and keeps the frame's `nextCursor`; the personal **link is never in it** (it stays on the REST summary, and building it would create one). Sent to staff, merchant and partner connections as well as members', to the referrer only |
| `bye` | the server is about to close | sent just before the close code in section 5 |

**No frame carries** an email address, a phone number, a name, a token or any detail beyond the message above, which is the member's own correspondence, delivered only to its participants, and the `referrals` frame, in which a referee appears only as the handle or "First L." the REST list shows (FR-026, FR-027, FR-028). Frames are serialised through the zod schemas in `@gwc/contracts/realtime`, which drop any key not declared, exactly as the REST responses are.

### 3.2 Client to server

```ts
type ClientFrame = { v: 1; type: 'resync' }
```

`resync` asks the server to send the current `badge` snapshot again. It is the only frame a client may send. At most one every **5 s** per connection (a faster one is ignored and counted; five ignored in a minute closes with 1008). Maximum size 1 KiB (`maxPayload`); anything larger closes with 1009. Any other frame, or a binary frame, closes with 1008.

## 4. Lifecycle

```text
client                                   server
  | -- GET /realtime/member (cookie|bearer) -->|  guard, origin, caps, rate limit
  |<-- 101 ----------------------------------- |
  |<-- hello { pingIntervalMs, expiresInMs } --|
  |<-- badge { activity: n, messages: m } -----|  (members)
  |  ... events ...                             |
  |<-- ping --------------------------------- |  every pingIntervalMs (also a protocol ping)
  |-- resync -------------------------------> |  (on focus / foreground / a gap)
  |<-- badge { activity, messages } ----------|
  |<-- bye { token-expired } + close 4401 ----|  at the token's expiry
```

**Delivery guarantees.** At most once per connection; per-connection order is the order raised on the instance that raised them; there is **no replay buffer**. A frame lost to a drop is repaired by what the client does on every (re)connect: it receives the `badge` snapshot, and any page that is open reloads through its endpoint. This is what "a dropped connection never loses data" means here: the row was committed before anyone was told (FR-022), so the worst case is a late update, never a lost message.

**Heartbeat and dead connections.**

| Rule | Value |
|---|---|
| `pingIntervalMs` | `min(25 000, floor(REALTIME_PROXY_IDLE_TIMEOUT_MS / 2))` |
| server drops a connection that sends no `pong` | within `2 × pingIntervalMs` (`terminate`) |
| client drops and reconnects a connection that has received **nothing** (any frame) | within `2.5 × pingIntervalMs` |
| connection ends at the sign-in's expiry | `bye { token-expired }`, close 4401 |
| session liveness cached | 10 s, re-checked on every ping tick and **before every private frame** |

## 5. Close codes and what a client does

| Code | Sent when | Client action |
|---|---|---|
| 1000 | normal close (the client left) | none |
| 1001 | the client is going away | none |
| 1006 | no close frame (network drop, process killed, a proxy cut it) | reconnect with back-off |
| 1008 | the client broke the protocol (a forbidden frame, too many `resync`) | do not retry for 60 s; log it (it is a bug) |
| 1009 | a frame over 1 KiB | as 1008 |
| 1012 | the server is restarting (`bye { shutdown }`) | reconnect after a random 0 to 5 s, then normal back-off |
| 4401 | the access token expired or is no longer accepted (`bye { token-expired }`) | renew the sign-in **once** through the client's existing single-flight refresh, then reconnect; if the renewal fails, stop (the person is signed out) |
| 4403 | the session ended or the account may no longer connect (`bye { session-ended }`) | stop; the next HTTP call will say why and the client's existing sign-out handling applies |
| 4409 | more than the per-account limit (`bye { replaced }`) | do not reconnect for 30 s (otherwise two tabs fight forever) |

A refused **handshake** (an HTTP status instead of `101`) maps the same way: `401` renews once then stops; `403` stops; `404` means the feature is off (back off up to 10 minutes); `429` waits `Retry-After`; `503` waits `Retry-After` plus jitter; anything else is a network failure.

## 6. Reconnection (the numbers both clients use)

| | Value |
|---|---|
| first retry | 1 s |
| growth | ×2 |
| ceiling | 30 s (10 minutes after a `404`) |
| jitter | full jitter: the wait is a random value between 0 and the current step |
| reset | after a connection has stayed open for 30 s |
| fall back to polling | when not connected for more than 5 s (the clients' existing 60 s poll) |

## 7. Recipients

| Raised by | Frame | Goes to |
|---|---|---|
| a message persisted (`appendMessage`, `startConversation`) | `message`, then `badge` (messages) | every participant's connections, the sender's included for `message`; `badge` for the recipients |
| a conversation read (`markRead`, `POST .../read`) | `badge` (messages), `invalidate inbox` | the reader's connections |
| Activity marked seen | `badge` (activity) | the viewer's connections |
| like, repost, follow, reply, quote, mention (created or undone), a post deleted or hidden, a block | `badge` (activity), `invalidate activity` | the **affected** member's connections (the post's author, the followee, the mentioned, the member whose visibility changed) |
| a referral recorded and awarded; an XP entry reversed; the referee's application decided; the referee's profiling completed | `referrals` (the data, coalesced, built only if the referrer is connected) | the **referrer's** connections, whatever kind of account (`member`, `admin`, `merchant`, `partner`) |
| the server shutting down | `bye { shutdown }` | all |
| a session ending | `bye { session-ended }` | that session's connections |
| the per-account limit exceeded | `bye { replaced }` | the oldest connection |

A frame is never broadcast: it is addressed to a principal and delivered only to that principal's connections.

## 8. Limits (single source)

| Limit | Value | Setting |
|---|---|---|
| connections per account | 8 | `REALTIME_MAX_PER_ACCOUNT` |
| connections per instance | 5 000 | `REALTIME_MAX_CONNECTIONS` |
| client frame | 1 KiB, only `resync` | fixed |
| `resync` | 1 per 5 s | fixed |
| server frame | at most 64 KiB (the `referrals` frame at two full pages is about 25 KB; a 4 000-character message is at most about 16 KB in UTF-8; everything else is under 200 bytes) | fixed |
| compression | off | fixed |
| connect rate | 30 / minute per account, 120 / minute per address | `config/rate-limits.ts` |
| badge coalescing | 300 ms trailing, per member | fixed |
| handshake budget | 2 000 ms (route class `realtime`) | `config/budgets.ts` |
