# Data Model: Real-time delivery (044)

**No table, column, index, trigger or migration is added or changed.** Feature 008's research R13 said the real-time feature "adds no tables: it attaches a transport to rows that already exist", and it does. What follows is (1) the existing data this feature reads and writes, (2) the runtime state the server holds in memory, and (3) the shapes on the wire.

## 1. Existing data it uses (read as-is)

| Data | Used for | Note |
|---|---|---|
| `messages`, `conversation_participants` (`last_read_at`), `conversations` | the `message` frame; the Messages unread count; who the participants are | `last_read_at` is the **only** read state, as today. There is still **no `delivered_at` or `read_at` on messages**; the transport now exists, but receipts are out of scope |
| `member_activity_cursor (member_id, seen_at)` and the computed Activity query | the Activity unread count (the existing `unreadCount`) | Activity is computed on read, never stored, and still is |
| `referrals (referrer_kind, referrer_id, referee_member_id)` | finding whom to tell when a referee's stage changes | `referrer_kind` is the `account_kind` enum: `member`, `admin`, `merchant`, `partner` |
| `xp_entries`, `referrals` and their stage inputs (`membership_applications`, `member_profiling`) | read by the `referrals` frame through the existing `balanceOf`, `stageCounts`, `listReferrals` and `listXp` | **read-only.** `referral_links` is never read or written by the socket (building a link would create one); the ledger stays append-only and unchanged |
| `sessions` (`revoked_at`), `members.status`, `admin_users.is_active`, `organisation_users`/`organisations` status | the per-connection liveness check (the same reads `authenticate` makes) | revocations by **trigger** (a locked member) are caught here, not by the denylist |
| the access token's `sid`, `sub`, `aud`, `exp` | which session and principal a connection belongs to; when to close it | claims identify a session; they never grant anything (authorization is re-read) |

**Writes this feature makes to existing data: one**, the existing `markRead` (`UPDATE conversation_participants SET last_read_at`), now also reachable through `POST /messages/conversations/:id/read`. Nothing else is written. Events are never stored, queued or replayed.

## 2. Runtime state (per server instance, in memory)

```text
Hub
 ├─ byChannel:  Map<channelKey, Set<Connection>>        channelKey = `${kind}:${principalId}`
 ├─ bySession:  Map<sessionId, Set<Connection>>         to close a session's sockets at once
 ├─ count:      number                                  against REALTIME_MAX_CONNECTIONS
 ├─ builders:   Map<builderName, (channelKey) => Promise<ServerFrame | null>>   registered at boot by each domain (messages-badge, activity-badge, referrals)
 ├─ coalescer:  Map<`${channelKey}|${builderName}`, { timer }>                   300 ms trailing
 └─ bus:        Bus                                      memory | redis

Connection
 ├─ id             ULID (not derived from any credential)
 ├─ kind           'member' | 'admin' | 'merchant' | 'partner'     (the token audience)
 ├─ principalId    uuid
 ├─ sessionId      uuid                                    (token `sid`)
 ├─ openedAt       Date
 ├─ expiresAt      Date                                    (token `exp`; a timer closes it then)
 ├─ lastHeard      Date                                    (last pong, for the server drop rule)
 ├─ live           { ok: boolean, checkedAt: Date }        (liveness cache, 10 s)
 ├─ lastResyncAt   Date                                    (5 s limit)
 ├─ ignoredResyncs number                                  (5 in a minute closes with 1008)
 └─ socket         ws WebSocket
```

**Invariants**

1. A connection is in exactly one `byChannel` set (its own channel) and one `bySession` set. It is removed from both in its `close` handler, whatever the cause.
2. No frame is written to a connection before its `hello`, and none after its `close` started.
3. **No private frame (`message`, `badge`) is written unless `live.ok` was confirmed within the last 10 s**, re-checked on demand. A failed check closes the connection with `bye { session-ended }`, 4403.
4. `count` never exceeds `REALTIME_MAX_CONNECTIONS`; a connection beyond the per-account limit evicts the oldest of that account first.
5. The hub holds **no message body, no count, no list and no history** beyond the frame being written and the coalescer's pending set. A restart loses nothing that was not already in the database.
6. Counts are computed only for a channel that has at least one connection (on this instance; with the Redis bus, on whichever instance holds one).

**Connection lifecycle**

```text
upgrade requested
   └─ guard ok, origin ok, caps ok, rate limit ok ──▶ OPEN (hello, badge snapshot)
        │                                                │
        │   refused (HTTP status, no frame)              ├─ pong missing 2 intervals ──▶ CLOSED (terminate)
        ▼                                                ├─ token exp reached ─────────▶ bye token-expired, 4401
     (never opened)                                      ├─ session ended / liveness fails ▶ bye session-ended, 4403
                                                         ├─ per-account cap exceeded ──▶ bye replaced, 4409   (the oldest)
                                                         ├─ forbidden frame / too many resync ▶ 1008
                                                         ├─ server draining ───────────▶ bye shutdown, 1012
                                                         └─ client closes ─────────────▶ 1000/1001
```

## 3. The bus

How an event raised on one instance reaches the channel's connections on all of them.

```ts
type BusEnvelope =
  | { kind: 'frame';  channel: string; frame: ServerFrame }          // deliver this frame to the channel (a message, an invalidate)
  | { kind: 'compute'; channel: string; builder: string }            // run the named builder and send the frame, if you hold a connection on that channel
  | { kind: 'revoke'; sessionId: string }                             // close this session's sockets, if you hold any
```

| Implementation | When | Behaviour |
|---|---|---|
| **memory** | `REDIS_ENABLED=false` (development, tests) | calls the local hub directly |
| **redis** | `REDIS_ENABLED=true` (required in production) | one channel `gwc:realtime`; a **dedicated duplicate** connection subscribes (a subscribed ioredis connection cannot issue other commands); a publish goes through `app.withRedis(fn, fallback)`. **Fallback on failure: deliver locally on the raising instance** and count `realtimeBusFailures`. The subscriber's reconnection is ioredis's own; events published during an outage are lost and recovered by client resync, which is safe because every event is a hint or a replaceable count |

The bus carries **frames and intents only**, never a credential and never more than the frame itself (a message body travels only to be delivered to its participants' connections).

## 4. Wire shapes

Defined once in `packages/contracts/src/realtime.ts` (types and the zod schemas the server serialises through), imported by the server and both clients. The full definitions and rules are in [contracts/realtime-protocol.md](./contracts/realtime-protocol.md) section 3. In summary:

```ts
type ServerFrame =
  | { v: 1; type: 'hello'; pingIntervalMs: number; expiresAt: string; expiresInMs: number; serverTime: string }
  | { v: 1; type: 'ping' }
  | { v: 1; type: 'badge'; activity?: number; messages?: number }
  | { v: 1; type: 'message'; conversationId: string; message: Message }     // Message from @gwc/contracts/messaging
  | { v: 1; type: 'invalidate'; topic: 'activity' | 'inbox' }
  | { v: 1; type: 'referrals'; xpBalance: number; counts: StageCounts; referrals: ReferralPage; xp: XpEntryPage }   // types from @gwc/contracts/referrals
  | { v: 1; type: 'bye'; reason: 'session-ended' | 'token-expired' | 'replaced' | 'shutdown' }
type ClientFrame = { v: 1; type: 'resync' }
```

`Message` is the **existing** `messageSchema` (`id, conversationId, senderId, body, createdAt`), not a second definition; a contract test asserts the socket frame and the REST read are deep-equal for the same message.

## 5. Validation rules

| Rule | Where enforced |
|---|---|
| a frame is serialised through its zod schema, which drops undeclared keys | server, at the one place frames are written |
| a client frame is parsed through its schema; only `{ v: 1, type: 'resync' }` is accepted | server, before any work is done |
| `activity` and `messages` are integers ≥ 0 | schema |
| a `message` is sent only to a participant of `conversationId` | the publisher (the participants query that `notifyAfterCommit` already runs) |
| a count is sent only for the member it belongs to | the hub (channel-addressed; there is no way to address another principal's count) |
| a connection of one kind receives only that kind's frames (`badge` and `message` never reach staff, merchant or partner) | the publisher, by channel kind |
