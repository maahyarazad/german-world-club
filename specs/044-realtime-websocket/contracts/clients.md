# Contract: how the web console and the Expo app use the connection

**Feature**: 044-realtime-websocket | Spec FR-030 to FR-035, US1 to US5 | Research R11 to R13. The wire behaviour is in [realtime-protocol.md](./realtime-protocol.md); this is what each client does with it, so that the two behave the same where the rule is the same (Principle I) and differ only in the adapter.

## 1. One core, two adapters

`@gwc/contracts/realtime-client` is a framework-free connection manager. It knows nothing about browsers, React Native, cookies, headers or storage: the adapter hands it what it cannot know.

```ts
createRealtimeClient({
  open: (attempt) => RealtimeSocket,        // the adapter builds the URL and headers and returns a socket-like object
  renewSignIn: () => Promise<boolean>,      // the platform's EXISTING single-flight refresh; true if it worked
  now: () => number, setTimer, clearTimer,  // injected, so tests control time
  random: () => number,                     // injected, so jitter is testable
  onFallback: (on: boolean) => void,        // true when polling should run, false when it should stop
})
// returns: { start(), stop(), resync(), subscribe(type, handler), state, on('state', fn) }
type RealtimeSocket = { send(text: string): void; close(code?: number): void;
  onopen / onmessage / onclose / onerror }   // the shape both WebSocket implementations already have
```

It owns: the states `idle → connecting → open → backoff` (and `stopped`); the back-off and jitter (protocol section 6); the dead-connection rule (2.5 intervals of silence); what to do on each close code and each refused handshake status (protocol section 5); the single renewal on 4401 / `401`; the resync rate limit; frame parsing through the shared schemas (an unknown `type` ignored, an unknown `v` stops the client); and the hand-off to polling (`onFallback(true)` when not open for more than 5 s, `onFallback(false)` once open).

It is tested once, in the contracts package, with a fake socket and fake timers, against every row of the protocol's close-code table. **Neither adapter contains a back-off number, a close-code branch or a parse.**

## 2. The web console

**Where:** `client/src/realtime/`: `socket.ts` (the adapter), `RealtimeProvider.tsx`, `useRealtime.ts`.

| Concern | Behaviour |
|---|---|
| URL | `new URL('/realtime/<kind>', location.origin)` with `https:` to `wss:` and `http:` to `ws:`. Same origin, so the cookie goes with it. **No credential in the URL.** |
| Which path | the portal layout that mounts the provider names its kind: `MemberLayout` → `member`, `AdminLayout` → `staff`, `OrganisationLayout` → `merchant` or `partner` |
| Where mounted | **inside each portal layout**, not at the application root, so a signed-out page or the public site never connects, and unmounting (sign-out) closes the socket with 1000 |
| Renewal | `renewSignIn = refreshSession` from `lib/api.ts`: the existing one-at-a-time, across-tabs refresh (Web Locks). The socket never refreshes by itself |
| Visibility | the socket stays open in a hidden tab (it is cheap and keeps the count right). A handler that would reload a page runs at once when the tab is visible, and on `visibilitychange` when it becomes visible if it was missed while hidden |
| Window focus | one `resync` frame instead of the two HTTP requests the layout makes on focus today |
| Dev | `/realtime` added to `API_PREFIXES` and `ws: true` on the proxy in `client/dev-server.ts`; the existing source-scan test then covers the client's use of the prefix |

**API** (React): `useRealtimeState()` → `{ state, connected }`; `useBadges()` → `{ activity: number, messages: number }` (member only; counts come from `badge` frames and from nothing else while connected); `useRealtimeEvent(type, handler)` subscribes while the component is mounted.

**Screen by screen**

| Screen | Today | After |
|---|---|---|
| `MemberLayout` (every member page) | two `setInterval(…, 60 000)` and two `focus` listeners calling `GET /threads/activity/unread` and `GET /messages/conversations` | both removed. Badges from `useBadges()`. While **not connected for more than 5 s**: `GET /threads/activity/unread` and `GET /messages/unread` once a minute, stopping on reconnect |
| `AdminLayout`, `OrganisationLayout` | no badge polling | provider only; they receive the `referrals` frame |
| `messages/Inbox.tsx` | loads on mount | on `message` or `invalidate inbox` (debounced 500 ms): reload the first page, keeping any pages already loaded below it |
| `messages/Conversation.tsx` | loads on mount | on `message` for this `conversationId`: append (skip a known `id`); if the tab is visible and the conversation is scrolled to its end, `POST …/read`. Opening it still calls `GET …/:id`, which marks read as today |
| `threads/Activity.tsx` | loads on mount, marks seen | on `invalidate activity` while mounted and visible: reload the first page, then mark seen as it already does |
| `member/Referrals.tsx` (all four faces, by `basePath`) | **three GETs on mount** (the summary, `ReferralList`, `XpHistory`), unchanged; nothing after | on a `referrals` frame while mounted: replace `xpBalance` and `counts` in the summary state (**the link stays**), and replace the **first page** of the referral list and the XP history with the frame's (via a new `replaceFirstPage(page)` on `usePagedList`, which also takes the frame's `nextCursor`). **No request.** Extra pages loaded below are dropped; "load more" resumes from the new cursor. A frame that arrives before the summary has loaded is ignored (the mount's GETs will deliver) |
| everything else | unchanged | unchanged |

## 3. The Expo app

**Where:** `src/realtime/`: `socket.ts` (the adapter), `realtime-provider.tsx`, `use-realtime.ts`.

| Concern | Behaviour |
|---|---|
| URL | `API_URL` with `https:` to `wss:` / `http:` to `ws:` (a development build on a LAN address uses `ws://`, which needs the same cleartext allowance its `http://` calls already have), then `/realtime/<kind>` |
| Credential | `new WebSocket(url, undefined, { headers: { Authorization: 'Bearer <access token>' } })`: React Native applies `headers` to the handshake on both platforms. The token is read **at each connect**, never cached in the adapter |
| Which path | `session.status === 'member'` → `member`; `'organisation'` → the principal's kind (`merchant` or `partner`); no other status connects (an applicant waiting for approval does not; the app never signs staff in) |
| Renewal | `renewSignIn` calls a new `refreshTokens()` exported from `api/client.ts` that **joins the existing single-flight `refresh()`** (refresh tokens are single-use and a replay revokes the whole session, so the socket must never refresh on its own) |
| Foreground only | connects when `AppState` is `active`; closes (1000) on `background`; on returning to `active`, reconnects and resyncs. Closes on sign-out. Push (011) remains the channel for a closed app |
| Provider | in the root layout, next to the session's consumers; exposes the same three hooks as the web |

**Screen by screen**

| Screen / hook | Today | After |
|---|---|---|
| `use-unread.ts` (Profile tab badge; called from `(member)/_layout.tsx` **and** `profile/index.tsx`, each with its own 60 s timer) | polls `GET /threads/activity/unread`; `publishUnread(0)` clears it | a thin reader of the provider's `activity` count (one source, so the two call sites cannot disagree); a fallback poll only while not connected; `publishUnread` kept so the Activity screen can clear it at once |
| **New:** Messages unread indicator | none | `messages` count on the **Marketplace** tab's badge (Messages lives under Marketplace's header menu, and Marketplace is the tab bar's fifth and last slot) |
| `marketplace/messages/index.tsx` | `usePaged` + reload on focus | also reload (first page) on `message` or `invalidate inbox` while focused |
| `marketplace/messages/[id].tsx` | loads once; **a new message never appears** | append on `message` for this conversation; if the screen is focused, `POST …/read`; opening still calls `GET …/:id` |
| `profile/activity.tsx` | reload on focus; mark seen | also reload on `invalidate activity` while focused, then mark seen as it does |
| `components/referrals-view.tsx` (member and organisation) | `load` on focus (three requests with the lists); `usePaged` for the lists | on a `referrals` frame while mounted: replace balance and counts, and replace the first page of each list (a new `replaceFirstPage` on `usePaged`, which already exposes `setItems`, now also takes the cursor). **No request.** The focus reload stays as the fallback and for a screen that was not mounted when the frame arrived |

## 4. The fallback, exactly

| State of the socket | What runs |
|---|---|
| open | nothing recurring. The only HTTP for badges is none; the snapshot arrived over the socket |
| not open, for 5 s or less | nothing (a brief reconnect should not cost two requests) |
| not open, for more than 5 s | each badge endpoint once on entering this state, then **once a minute** (today's cadence, from the same `UNREAD_POLL_MS`), only while the app/tab is in the foreground/visible |
| open again | polling stops; the snapshot replaces whatever the poll last said |
| feature off (`404`) | the fallback runs forever at today's cadence; the core retries the handshake with its back-off up to 10 minutes |

The person sees no error and no indicator for any of this (FR-035): a failed connect is a `console.error('Realtime.connect', …)` like every other client failure and shows nothing.

## 5. Rules both clients keep

- **A count comes from the server.** A `badge` frame replaces the number; a client never adds one to a number it holds.
- **A message is shown once.** An `id` already on screen is ignored.
- **An update replaces the first page, it does not append to it.** Rows the person had loaded below the first page are dropped and offered again by "load more", so a list can neither duplicate a row nor jump.
- **A reconnect after a gap reloads what is open** (the open conversation, the Activity list, the Refer & earn page) once, through the existing endpoints; the `badge` snapshot covers the counts.
- **No interface text is added.** The only new UI is a number on a badge, so no catalogue key changes and `test:i18n` is unaffected.
- **Nothing is persisted on the device** by this feature: no queue, no stored frame, no stored token beyond what the client already holds.
