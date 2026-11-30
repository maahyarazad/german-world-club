# Contract: the two REST additions (and what is unchanged)

**Feature**: 044-realtime-websocket | Spec FR-033, US2, US5 | Research R9. Both are additive, member-only, in the existing `messaging` module, with the posture, budget class and rate-limit bucket of the routes beside them. The shared types go in `@gwc/contracts/messaging` (existing module).

## `GET /messages/unread`

The number a Messages badge shows, counted over **all** the member's conversations.

```ts
// 200
type UnreadMessages = { unread: number }   // an integer >= 0
```

| | |
|---|---|
| Posture | `config.auth.audience: 'member'`, `onRequest: app.guard`, budget class `messaging`, bucket `member-api`: the same as `GET /messages/conversations` |
| Query | none |
| Rule | `count(messages)` where the message is in a conversation the caller participates in, `sender_id <> caller`, and `p.last_read_at IS NULL OR m.created_at > p.last_read_at` |
| Cost | one aggregate over `messages` joined to the caller's `conversation_participants`; the index `(conversation_id, created_at DESC, id DESC)` already serves it. **To be checked with `EXPLAIN` on `seed:perf` data during implementation**, and added to `bench:feed`'s style of budget |
| Columns | named explicitly (`tests/messaging/no-select-star.test.ts` applies) |
| Used by | the `badge` snapshot (the server calls the same function), and each client's **fallback** poll in place of `GET /messages/conversations` |
| Behaviour change | the web's badge counted only the newest inbox page; this counts everything. Intended (Open item 5) |

## `POST /messages/conversations/:id/read`

Mark the caller's participation read, without returning the conversation.

| | |
|---|---|
| Posture | `audience: 'member'`, `onRequest: app.guard`, budget `messaging`, bucket `member-api` |
| Request | no body |
| Success | `204`, no body. Idempotent: reading an already-read conversation is `204`. |
| Not a participant, or no such conversation | `404 not-found`, **byte-identical** (status, body, headers) to an unknown id, as `GET /messages/conversations/:id` answers (`tests/marketplace/ownership.test.ts`-style comparison) |
| Effect | `UPDATE conversation_participants SET last_read_at = now()` for the caller (the existing `markRead`), then, after commit, `app.realtime.lazy(caller, 'messages-badge')` (the caller's count, built only if they are connected) and `app.realtime.invalidate(caller, 'inbox')` |
| Used by | an open conversation, when a live `message` arrives and the person is looking at it, in place of refetching a whole page |
| Idempotency / retries | safe to repeat; no reference needed (the state converges) |

## Unchanged, on purpose

- `GET /messages/conversations` and `GET /messages/conversations/:id` keep their shapes. The second still marks the conversation read as a side effect (existing behaviour; the app's and the console's conversation screens keep using it on open).
- `POST /messages/conversations/:id/messages` still returns `201 { message }` and still persists **before** anyone is told: `notifyAfterCommit` runs after the transaction and now also calls `app.realtime.message(...)`, with the same swallow-and-log failure behaviour.
- `GET /threads/activity/unread`, `GET /threads/activity`, `POST /threads/activity/seen`: unchanged. `markSeen` now additionally calls `app.realtime.lazy(viewer, 'activity-badge')` after commit.
- The referral endpoints (`GET /referrals…`, `/member/referrals…`, `/merchant/…`, `/partner/…`, `/admin/referrals/me`): unchanged.

## The shared mapper

`toMessage` (today private to `modules/messaging/controller.ts`) moves to `modules/messaging/application/wire.ts` and is imported by the controller **and** by the real-time publisher. A contract test builds one message, passes it through the REST read and through the socket frame, and asserts the two objects are deep-equal; so the socket cannot carry a field the REST read does not, and cannot fall behind a field REST gains.
