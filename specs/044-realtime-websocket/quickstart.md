# Quickstart: validating real-time delivery (044)

How to see the feature work, in the order of the user stories. Contracts: [realtime-protocol.md](./contracts/realtime-protocol.md), [rest-additions.md](./contracts/rest-additions.md), [clients.md](./contracts/clients.md), [operations.md](./contracts/operations.md). Numbers (intervals, limits, close codes) are in the protocol contract; nothing here restates them as a second source.

## 0. Prerequisites

- A **scratch** database, never the one in `server/.env` if that is shared or production (the server tests `TRUNCATE`; `seed:demo` publishes passwords). The rule from CLAUDE.md stands: a laptop `.env` must not point `DATABASE_URL` at production, and with `SMS_DEV_LOG` on, sign-in can text real numbers.
- `npm install` (the implementation adds `@fastify/websocket` and `ws` to `server/package.json`).
- Redis is **not** needed for sections 1 to 6 (the in-process bus is used). Section 9 needs it.

```bash
npm run -w server migrate
npm run -w server seed:dev      # member@test.invalid / konsole-entwicklung, six fixed accounts
npm run -w server seed:demo     # the full population; prints a credentials table (development only)
npm run -w server dev           # REALTIME_ENABLED is on by default in development
npm run -w client dev           # the dev proxy forwards /realtime with the upgrade
```

In development the browser's `Origin` is the Vite origin, not the server's canonical one. Set `CORS_ORIGINS=http://localhost:5173` (or whatever Vite prints) in `server/.env`, exactly as credentialed HTTP calls need today, or the socket is refused with `403 Origin not allowed.`

## 1. See the connection from a terminal (US1)

Sign in as `member@test.invalid` in the console, open the browser's dev tools, copy the value of the `gwc_at` cookie, then:

```bash
COOKIE="gwc_at=<paste>" ORIGIN="http://localhost:5173" node -e '
  const WebSocket = require("ws");
  const ws = new WebSocket("ws://localhost:3000/realtime/member", { headers: { cookie: process.env.COOKIE, origin: process.env.ORIGIN } });
  ws.on("open", () => console.log("OPEN"));
  ws.on("message", (m) => console.log(m.toString()));
  ws.on("close", (code, why) => console.log("CLOSE", code, why.toString()));
  ws.on("unexpected-response", (_r, res) => console.log("REFUSED", res.statusCode));'
```

| Do | Expect |
|---|---|
| run it | `OPEN`, then `{"v":1,"type":"hello",...}` with `pingIntervalMs` and `expiresInMs`, then `{"v":1,"type":"badge","activity":n,"messages":m}` |
| wait one heartbeat interval | `{"v":1,"type":"ping"}` repeatedly |
| send `{"v":1,"type":"resync"}` (add `ws.send(...)` after `OPEN`) | another `badge` frame; a second `resync` within 5 s is ignored |
| send `{"x":1}` or any binary data | `CLOSE 1008` |
| send 2 KiB of text | `CLOSE 1009` |
| the same command with no `cookie` | `REFUSED 401` |
| with `origin: "https://evil.example"` | `REFUSED 403` |
| with the right cookie and **no** `origin` | `REFUSED 403` (a cookie alone is not a browser) |
| a staff credential at `/realtime/member` | `REFUSED 403` |
| with `?token=abc` (or any query string) on the URL | `REFUSED 400`; grep the server log: the value `abc` appears **nowhere** |

## 2. Revocation and expiry (US1)

| Do | Expect |
|---|---|
| keep the probe open; sign out of the console | `{"v":1,"type":"bye","reason":"session-ended"}` then `CLOSE 4403` within a second (same instance) |
| keep it open; as `super@test.invalid`, lock `member@test.invalid` in the staff console | `CLOSE 4403` within **10 s** (a database trigger revokes the session without the denylist; the liveness check catches it) |
| reconnect with the old cookie | `REFUSED 401`/`403`, the same as an HTTP call |
| (test only) mint a token that expires in 20 s | `bye token-expired`, `CLOSE 4401` at expiry |
| open 9 probes as the same member | the first gets `bye replaced`, `CLOSE 4409` |
| stop the server with Ctrl-C while one is open | `bye shutdown`, `CLOSE 1012` within about 5 s, and the process exits promptly |

## 3. Messages (US2)

Two browser profiles (or one normal and one private window), signed in as two different members (take a conversation from `seed:demo`, or have one start a conversation from a marketplace listing).

| Do | Expect |
|---|---|
| B has the conversation open; A replies | the message appears at the foot of B's conversation within about a second, **no request in B's network tab** except the small `POST …/read` |
| B is on another member page | B's **Messages** badge in the sidebar rises; B's Network tab shows no `GET /messages/conversations` and no `GET /threads/activity/unread` for as long as you watch |
| B opens the Messages inbox | the conversation is at the top with the new excerpt; sending another message re-orders it live |
| B reads it in one window while signed in in two | the other window's badge falls within about a second |
| A starts a **new** conversation from a listing | the owner's inbox and badge update |
| stop B's network (browser offline) for a minute, A sends two messages, restore | on reconnect B's badge and inbox are correct; the open conversation shows both (resync) |
| open the same conversation id as a third member | the usual `404`, and no frame about it ever reaches that member |
| make the announcement fail (the test does this by stubbing `app.realtime.message` to throw) | A's reply still returns `201` and the message is in the database |

**In the app** (device or simulator, development build): the same, plus: an open conversation screen now shows a reply without reopening it (it never did), and the **Marketplace tab** shows a number for unread Messages.

## 4. Notifications / Activity (US3)

| Do | Expect |
|---|---|
| A has any member page open; B likes one of A's posts | A's Activity badge rises within about a second, no polling request |
| B unlikes | it falls |
| B likes, follows, reposts, replies, quotes and mentions A in turn | one authoritative number each time; fifty likes in a script produce a handful of `badge` frames, not fifty |
| A opens Activity | the list shows the items, they are marked seen, the badge clears **on A's other devices** too |
| A blocks B, then B likes A's post | A's badge does not change (the server's visibility rule, applied once) |
| a moderator hides the liked post | A's count falls |

## 5. Refer & earn (US4)

The page makes **three GETs when it opens** (the summary, the referral list, the XP history) and that is all: after that an update arrives over the socket.

| Do | Expect |
|---|---|
| open **Refer & earn** (member, then repeat as a merchant, a partner and staff) with the Network tab cleared | exactly three GETs on open, then **no request** for as long as you watch |
| a new applicant registers through your link and verifies their mobile number | within about a second the XP balance, the "registered" count, the referral list (a new row) and the XP history (a new award) change, and the Network tab shows **no new request** |
| staff approve the applicant; then they finish profiling | the stage counts and the stage on that referral change (the XP balance does not move), again with no request |
| staff reverse the XP entry | the balance falls and the history gains the reversal, no request |
| have "load more" pages open, then trigger an update | the first page refreshes, the extra pages are dropped and "load more" offers them again; no duplicated or jumping rows |
| your personal link, copy buttons | unchanged by an update (the frame carries no link) |
| close the page, repeat the above, reopen | nothing was shown while closed; reopening loads current data through its three GETs |
| a referee who is not the person | appears only as a handle or "First L.", exactly as in the list |
| the staff-wide referral ledger and the redemption reports | unchanged |

## 6. The requests have stopped, and the fallback works (US5)

1. Open a member page, open the Network tab, clear it, wait **ten minutes**: **zero** requests to `/threads/activity/unread`, `/messages/conversations` or `/messages/unread` (SC-003). (The automated test advances a fake clock instead.)
2. Stop the server (or block the socket, e.g. `REALTIME_ENABLED=false` and restart): after about 5 s the page begins polling once a minute, exactly as before this feature, and the badges still change.
3. Start it again: the socket reconnects (watch `ws` in the Network tab), polling stops, and the badge snapshot corrects any drift.
4. With the feature off, run the existing suites and use the console and the app normally: nothing is different and no error is shown (SC-007).

## 7. Proxy and production readiness (before and after enabling)

Follow [operations.md](./contracts/operations.md) sections 3 and 7. In short: with the flag on, the one `curl` shows `101 Switching Protocols`, the `content-security-policy` for `/konsole` contains `connect-src` with `'self'` and the explicit `wss://` origin, and in the first hour `realtimeConnections.current` tracks signed-in users with few short-lived `1006` closes.

## 8. Logs show no credential (US1, SC-009)

With `LOG_LEVEL=debug`, open a socket with a cookie and one with a bearer header, send a `resync`, close both. `grep` the server output for the token, the cookie value and the `Authorization` header: **no match**. The lines present are `REALTIME_OPEN` and `REALTIME_CLOSE` with a connection id, audience, principal id, duration and close code.

## 9. Two server instances (needs Redis)

```bash
REDIS_ENABLED=true REDIS_URL=redis://localhost:6379 PORT=3000 npm run -w server dev
REDIS_ENABLED=true REDIS_URL=redis://localhost:6379 PORT=3001 npm run -w server dev   # second terminal
```

Connect the probe to port 3001 as B and send a message to B **through port 3000** (a normal authenticated `POST`): the frame arrives on 3001. Stop Redis: events raised on an instance still reach that instance's own connections, and `realtimeBusFailures` rises; restart Redis and the instances resume without a restart.

## 10. Automated checks

```bash
npm run -w @gwc/contracts test          # event schemas; the client core against every close code, with a fake socket and clock
npm run -w server test                  # SQL suites need a scratch DB; see CLAUDE.md
npm run -w server bench:realtime        # one event to 1,000 sockets; 5,000 idle sockets; against the budgets
npm run -w client test                  # provider, badges, fallback, zero-polling-while-connected
npm run typecheck && npm run lint
```

| Suite | Asserts | Counter-assertion |
|---|---|---|
| `realtime/handshake.test.ts` | every refusal in the protocol's section 2 table, each with no frame sent; `101` for each of the four kinds | a valid credential for the right kind **is** accepted |
| `realtime/session.test.ts` | revocation by the denylist (immediate), by the lock **trigger** (within 10 s), token expiry (4401), no private frame after revocation | a live session keeps receiving |
| `realtime/budget.test.ts` | a connection is still open well past the handshake deadline (the `realtime` class is exempt from the handler race) | the same handshake with the exemption removed is cut off (so the test is not vacuous) |
| `realtime/limits.test.ts` | per-account cap (4409), instance cap (503), connect rate (429 + `Retry-After`), shedding (503), 1008 / 1009 | another account is unaffected |
| `realtime/messages.test.ts` | a message reaches exactly its participants (sender included), deep-equal to the REST read; persist-before-notify (a throwing announcement still commits and returns `201`) | a non-participant receives nothing |
| `realtime/activity.test.ts` | each of the six events and each undo changes the count; blocks and hides change it; coalescing | an unconnected member costs no count query |
| `realtime/referrals.test.ts` | each of the four writes sends the `referrals` frame to the referrer of **every kind** (member, merchant, partner, staff), equal to what the three REST endpoints return for that owner; the frame has no link and **never creates one** (assert no `referral_links` row appears for an owner with none); coalescing; no frame for an unconnected referrer costs no query; a referee appears only as a handle or "First L." (`no-pii` extended) | a member who is not the referrer receives nothing |
| `realtime/coverage.test.ts` | every write to a source table is announced or allowlisted with a reason | the scan fails on a fixture write that is neither |
| `realtime/bus.test.ts` (Redis) | an event raised on one instance reaches another; Redis down falls back to local | |
| `messaging/unread-and-read.test.ts` | `GET /messages/unread` counts all conversations; `POST …/read` is `204` and idempotent; a non-participant's `404` is byte-identical to an unknown id | |
| `authz/matrix.test.ts`, `ops/logging-redaction.test.ts`, `resilience/budget-assertion.test.ts`, `ops/no-server-localisation.test.ts` | extended for the four routes, the log scan over a connection's life, the new class, frames with no text | existing counter-assertions |
| `ops/realtime-env.test.ts` (new, beside `push-env.test.ts`) | production with `REALTIME_ENABLED=true` and no idle timeout **fails to boot**; with the flag unset it boots (feature off) | |
| `contracts/realtime-client.test.ts` | every row of the close-code and reconnect tables | |
| `client/tests/realtime/*.test.tsx` | zero badge requests for ten simulated minutes while connected; polling resumes when disconnected for more than 5 s; Inbox, Conversation, Activity, Referrals react | |

The Expo app has no test runner: its connection behaviour is covered by the shared core's tests above, and the app itself by `tsc`, `expo lint` and the device scenarios in sections 3 to 6.
