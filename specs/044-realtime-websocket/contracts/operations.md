# Contract: running it (settings, proxy, shutdown, rollout)

**Feature**: 044-realtime-websocket | Spec FR-040 to FR-046 | Research R14 to R16. Everything an operator needs to switch the feature on safely, and to switch it off.

## 1. Settings

| Setting | Type | Default | Rule |
|---|---|---|---|
| `REALTIME_ENABLED` | boolean | development and test: **true**. Production: **false** | When false the four routes are **not registered** (a client's attempt is a `404`), the hub is not created, and the process is byte-for-byte the one that ran before this feature. It is the kill switch |
| `REALTIME_PROXY_IDLE_TIMEOUT_MS` | integer ≥ 10 000 | development and test: 60 000. **Production: none** | **Required in production when `REALTIME_ENABLED` is true**; boot fails naming it otherwise (the `superRefine` that already guards `CANONICAL_ORIGIN`, `TRUST_PROXY`, `REDIS_URL` and the keys). It is the idle/read timeout of whatever sits in front of Node. The server cannot discover it, which is why it has no safe default. The heartbeat is `min(25 000, floor(value / 2))` |
| `REALTIME_MAX_CONNECTIONS` | integer | 5 000 | refused with `503` + `Retry-After: 10` beyond it |
| `REALTIME_MAX_PER_ACCOUNT` | integer | 8 | the oldest is closed with `bye { replaced }` (4409) beyond it |

The parsed values are exposed as `env.realtime = { enabled, pingIntervalMs, maxConnections, maxPerAccount }`. A test asserts production boot **fails** with `REALTIME_ENABLED=true` and no idle timeout, and **succeeds** with the flag unset (feature off) so that deploying this code changes nothing until someone opts in.

## 2. What must be true of the proxy

The repository does not know what sits in front of the production Node process (the README speaks only of "a CDN or a load balancer" with a 60 s idle timeout). **The requester will set up the upgrades and the timeout themselves**, so these are the preconditions they are setting up, checked by the command in section 3 once the flag is on:

1. It forwards `Upgrade: websocket` and `Connection: Upgrade` to Node, over HTTP/1.1.
2. Its idle (read) timeout for that path is **greater than the heartbeat** (the value in the setting above is that timeout), and ideally well above 60 s.
3. It does not buffer or compress the stream and does not rewrite `Origin`.
4. It passes `X-Forwarded-For` as it does for HTTP, so the per-address connect limit sees the client (`TRUST_PROXY` already governs this).

Illustrative only (the real proxy may be anything). **nginx:**

```nginx
location /realtime/ {
  proxy_pass http://127.0.0.1:PORT;
  proxy_http_version 1.1;
  proxy_set_header Upgrade $http_upgrade;
  proxy_set_header Connection "upgrade";
  proxy_set_header Host $host;
  proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
  proxy_read_timeout 3600s;   # must exceed the heartbeat; also the value to put in REALTIME_PROXY_IDLE_TIMEOUT_MS (3600000)
}
```

**Apache** (`mod_proxy_wstunnel`): `ProxyPass "/realtime/" "ws://127.0.0.1:PORT/realtime/"` and a `ProxyTimeout` above the heartbeat.

## 3. Checking it (one command, before the flag is set)

Use a test account you own and a short-lived access token for it (never a real member's).

```bash
curl -i -N --http1.1 \
  -H "Connection: Upgrade" -H "Upgrade: websocket" \
  -H "Sec-WebSocket-Version: 13" -H "Sec-WebSocket-Key: $(openssl rand -base64 16)" \
  -H "Origin: https://staging.german-world-club.com" \
  -H "Authorization: Bearer $TOKEN" \
  https://staging.german-world-club.com/realtime/member
```

| Output | Means |
|---|---|
| `HTTP/1.1 101 Switching Protocols` | the proxy passes upgrades and the feature is on: good |
| `404` with a problem body | the feature is off (route not registered): set `REALTIME_ENABLED` and restart |
| `401` | the token is wrong or expired, or the proxy removed `Authorization` |
| `400`/`426`/`502` or an HTML page | the proxy does not pass upgrades (or Node is down): do **not** enable the flag |
| `403` `Origin not allowed.` | the `Origin` you sent is not in `CORS_ORIGINS` (default: `CANONICAL_ORIGIN`) |

And, for the browser: `curl -sI https://staging.german-world-club.com/konsole | grep -i content-security-policy` must show a `connect-src` that contains `'self'` and the explicit `wss://` origin.

## 4. The content-security policy

`02-security-headers.ts` today has `default-src 'self'` and no `connect-src`. It gains `'connect-src': ["'self'", "wss://<host of CANONICAL_ORIGIN>"]` (or `ws://` for an `http:` development origin). CSP3 says `'self'` covers same-host `ws`/`wss`, but Safari before 15.4 did not apply that, and an explicit entry costs nothing. A test asserts the header contains it for the console and is unchanged for public pages.

## 5. Shutdown and restarts

1. `SIGTERM` → `app.beginDraining()` (readiness fails, as today) → the existing 1 s wait.
2. The hub sends `bye { shutdown }` and closes every connection with **1012**, spread over a **random window up to 5 s**, so a restart is not answered by every client in the same second.
3. `app.close()` → the hub's `onClose` hook closes whatever remains and the library's default `preClose` closes the server's sockets, so `server.close()` is never held by connections (the process still has its 15 s hard exit).
4. Clients treat 1012 as "reconnect after a random 0 to 5 s, then the normal back-off". After a **deploy** (`pkill`, restart) every connection is a `1006` instead, which the same jittered back-off absorbs.

## 6. Watching it

| Source | Meaning | Look for |
|---|---|---|
| `app.metrics.snapshot().realtimeConnections` (`current`, `byAudience`) | sockets open now, per kind | a count that tracks signed-in users; a count that stays near zero after enabling means the proxy is refusing |
| `realtimeCloses.byCode` | why connections ended | many `1006` of short duration right after enabling: the proxy is cutting idle connections (its timeout is below the heartbeat) |
| `realtimeRefusals.byReason` | why handshakes failed | `origin`: a client on the wrong host; `rate-limited`: a reconnect loop; `shedding`/`cap`: capacity |
| `realtimeEvents.byType` | events sent | `badge`/`message` rates |
| `realtimeBusFailures` | Redis publish/subscribe failures | non-zero: events reach only the raising instance until it recovers; clients recover by resync |
| log lines `REALTIME_OPEN` / `REALTIME_CLOSE` | connection id, audience, principal id, duration, close code | never a header, cookie or query value |
| the existing `/health/ready` | **unchanged by this feature** | but see section 8 |

## 7. Rollout

The order follows from one fact: the proxy check cannot pass while the flag is off (the route does not exist, so it answers `404`), and a client that cannot connect simply keeps polling. So enabling is low-risk, and the check comes **after** it.

1. **Deploy with the flag unset.** Nothing changes for anyone; `ws` and `@fastify/websocket` are installed (they are in `dependencies`, which the deploy installs).
2. **Find the proxy's idle timeout** (its configuration, not a guess) and apply the proxy changes in section 2 if it needs them.
3. **Set** `REALTIME_PROXY_IDLE_TIMEOUT_MS` to that value and `REALTIME_ENABLED=true`, restart. The console and the app start connecting on their next load.
4. **Run the section 3 command.** `101` means keep going. Anything else means the proxy is not passing upgrades: go to step 6. Nobody is harmed in the meantime: their clients are refused, back off and poll.
5. **Watch** the section 6 signals for the first hour: connections should track signed-in users, and `1006` closes of short duration should be rare.
6. **Switch off** by unsetting `REALTIME_ENABLED` and restarting: the routes disappear, clients see `404`, back off and poll as they always did. No data and no schema is involved, so there is nothing to roll back.

The deploy workflow does not run migrations and this feature has none, so nothing is added to it.

## 8. A separate problem that sits in the way

`server/migrations/delete-member.sql` is a dev-only maintenance script whose SQL was corrupted long ago, in the directory the migration runner executes. On production, `npm run -w server migrate` exits with an error after applying everything real, and `isCurrent()` counts the file as a **pending migration**, so `/health/ready` reports `not-ready` (503). It deletes nothing, and it is **not part of this feature**.

**Status (2026-11-30):** the requester deleted it **in their working tree**. It is not committed and is still on `origin/main`, which the deploy workflow checks out, so production still has it. It goes away when the deletion is committed and merged **and** the server is redeployed (the deploy's `rsync --delete` removes files that are gone from `server/`), or sooner if the file is removed by hand from `~/staging.german-world-club.com/server/migrations/` on the host. Readiness is how a deploy of this feature is judged healthy, so do one of those first. (A script that is still wanted belongs in `server/scripts/dev/`, where its own header says it lives.)
