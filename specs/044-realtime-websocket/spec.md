# Feature Specification: Real-time delivery over WebSocket (notifications, messages and XP)

**Feature Branch**: `044-realtime-websocket` (not created; no branch hook is registered, create it from `main` before implementing)
**Created**: 2026-11-30
**Status**: Draft. The requester answered the open items on 2026-11-30; see "Decisions confirmed" at the end.
**Input**: "Implement WebSocket connection (server setup, web application, Expo React Native) and wire up notifications (not push notification), messages, and the XP report, where there is constant XHR request."

## Where this comes from

Both clients keep themselves current by asking the server over and over. Counted from the code, not guessed:

| Where | What repeats | How often | Cost to the server |
|---|---|---|---|
| Web member area, **every page** (`MemberLayout.tsx`) | `GET /threads/activity/unread` for the Activity badge | on load, on window focus, **every 60 s** while the tab is visible | a six-way `UNION ALL` over likes, replies, quotes, reposts, mentions and follows, with visibility joins, per poll |
| Web member area, **every page** | `GET /messages/conversations` (a whole inbox page) only to add up `unreadCount` for the Messages badge | the same: load, focus, **every 60 s** | the inbox query with a lateral join and a correlated unread count per row |
| Expo app (`use-unread.ts`) | `GET /threads/activity/unread` for the Profile tab badge | every 60 s in the foreground and on return to it | the same six-way query |
| Expo app, open conversation | nothing: a message that arrives while the screen is open **does not appear** until it is reopened | n/a | n/a |
| Expo app | no unread-messages indicator exists at all | n/a | n/a |
| Refer & earn (XP balance, stage counts, XP history), web and app | **three separate GETs the moment it opens** (the summary, the referral list and the XP history; each part of the page fetches on its own, and the app repeats them on every focus). Nothing loops, but a referral that registers or XP that is awarded reaches the page only if the person asks again (a reload on the web, the next focus in the app) | on open, and on every focus in the app | the summary's stage counts, and two keyset-paged queries, each time |

The code says why, in so many words: *"delivery is on read in 010: there is no push and no socket to be told by"* (`MemberLayout.tsx`, `use-unread.ts`; research R8 of feature 010). Feature 008's research R13 and the Technology & Security Baseline already planned this feature: *"Real-time transport is additive: a message MUST be persisted before it is delivered, so a dropped connection never loses data"*, and *"the later real-time feature adds no tables."* Feature 002 built the authentication *"that a socket upgrade will reuse."* This is that feature.

## Decisions taken on the requester's behalf

Each is the default a reviewer would pick; each has its reason in [research.md](./research.md) and is listed again under Open items, so none is a surprise.

1. **"The XP report" is the Refer & earn page** (confirmed by the requester, who named the reason: the page "sends multiple XHR (GET) requests", and a change reaches it only by asking again, which makes it the textbook case for pushing). It shows the XP balance, the stage counts and the XP history, and exists for all four kinds of account (member, merchant, partner, staff). It is not the staff-wide referral ledger or the merchant redemption report, which staff open on purpose and which neither poll nor loop (checked: `ReportView`'s effect dependencies are memoised and do not re-fire).
2. **"Notifications (not push)" means the in-app Activity feed**: likes, replies, quotes, reposts, mentions and follows, and the unread badge that goes with it. Push (feature 011) is untouched.
3. **The socket carries what is needed to be current, not the rules.** It sends small authoritative numbers (the unread counts, and Refer & earn's XP balance and stage counts), the new message itself, the **first pages of the Refer & earn referral list and XP history** when they change, and "this changed, reload it" hints for Activity and the inbox. Each of those is produced by the same server function that the existing endpoint calls, so no rule or shape is written twice. Every other list, and all paging beyond a first page, stays on the existing REST endpoints. A client that has no socket still works, by polling as it does today.
4. **The socket is almost receive-only.** The server sends; the only thing a client may send is a one-line request to be told the current counts again. Typing indicators, read receipts and "online now" are **not** part of this feature (they were deferred to "a later feature" in 008, and the transport this adds is what lets them be built; they need their own decisions about privacy).
5. **The app connects only while it is in the foreground.** A phone's operating system suspends sockets in the background, and push (011) is the background channel.
6. **In production the feature ships switched off** until the requester has set up the proxy in front of the server to pass WebSocket upgrades and has stated its idle timeout (they said they will configure both themselves). With it off, nothing changes for anyone: clients try, are told no, and keep polling.
7. **Applicants who are waiting for approval are not connected.** Their screens deliberately do not poll ("approval is a human decision that takes hours"), and an onboarding socket would need its own posture. A natural follow-up, not this feature.

## User Scenarios & Testing *(mandatory)*

### User Story 1 - A signed-in client holds one live connection, safely (Priority: P1)

A member opens the web console or the app. A connection to the server opens by itself, using the same sign-in the rest of the client already uses, and stays open while it is useful. If it is refused, drops, or the network changes, the client recovers by itself without the person noticing, and meanwhile works exactly as it does today. The server never leaves a connection open for someone who is no longer allowed to have one.

**Why this priority**: Everything else rides on it. It is also where the risk is: a long-lived, authenticated channel is a new way in, so the security and the failure behaviour are the feature, not an afterthought.

**Independent Test**: With nothing else built, connect with valid member credentials and receive a hello and the current badge counts. Then show each way in that must fail (wrong audience, wrong origin, no credential, a revoked session, an expired token), and show a connected client being closed within seconds of its session ending.

**Acceptance Scenarios**:

1. **Given** a signed-in member on the web, **When** the console opens, **Then** a connection opens to the same origin with the browser's own cookie, and the server answers with a hello (heartbeat interval, when the sign-in expires) followed by the member's current unread counts.
2. **Given** a signed-in member in the app, **When** the app is in the foreground, **Then** a connection opens carrying the same bearer token the app's requests use, **in a header and never in the address**, so it cannot reach a log.
3. **Given** a request from a web page on another site, **When** it tries to open the connection, **Then** it is refused before anything is sent, even if the browser attaches the member's cookie.
4. **Given** a staff, merchant or partner credential presented at the member connection (or any mismatch of kind), **When** it connects, **Then** it is refused exactly as an HTTP request with that credential would be.
5. **Given** a member whose session is ended (sign-out, "end this device", a password reset, an administrator locking the account), **When** they have an open connection, **Then** it is closed promptly and nothing private is sent to it after that moment, the same "takes effect on the next request" rule the rest of the server follows.
6. **Given** a sign-in that expires while the connection is open (it lasts 24 hours), **When** it expires, **Then** the server closes the connection saying so, and the client renews its sign-in once and reconnects.
7. **Given** a connection the network has silently killed (a phone in a lift, a laptop that slept), **When** nothing arrives for longer than the heartbeat allows, **Then** the client notices, drops it and reconnects with a growing, randomised wait, so a server restart does not make every client return in the same second.
8. **Given** the server restarts, **When** it shuts down, **Then** it tells connected clients to come back later and closes them gently, and they reconnect spread out over a few seconds.
9. **Given** the proxy in front of the server does not pass WebSocket upgrades, or the feature is switched off, **When** a client tries, **Then** it is refused, backs off for longer each time (up to ten minutes) and the app and the console keep working by polling as they do today.
10. **Given** one member with many tabs and phones, **When** they exceed the per-person limit, **Then** the oldest connection is closed with a reason that stops it reconnecting at once, instead of the tabs fighting each other.
11. **Given** the server is under heavy load or at its connection ceiling, **When** a new connection is requested, **Then** it is refused with a "try again shortly" answer, and connections already open are unaffected.

---

### User Story 2 - Messages arrive as they are sent (Priority: P1)

Someone replies to a conversation or sends a first request about a listing. The other person, if they have the console or the app open, sees it at once: in the open conversation, in the inbox, and in an unread count. Reading a conversation on one device clears the count on the others.

**Why this priority**: It is the clearest gain (today an open conversation in the app never updates) and the Technology Baseline built the persistence for it first.

**Independent Test**: Two members, each connected. One sends a reply. The other's open conversation shows it within two seconds without any request from the client, their unread count rises, and, after they read it on one device, falls on the other.

**Acceptance Scenarios**:

1. **Given** a conversation open on the recipient's screen, **When** the other participant replies, **Then** the message appears at the foot of it within two seconds and is marked read (the person is looking at it), without reloading the page and without a polling request.
2. **Given** the recipient is elsewhere in the app or console, **When** a message arrives, **Then** their Messages unread count rises, and the inbox, if open, shows the conversation at the top with its new excerpt.
3. **Given** a first request about a listing (it starts a conversation), **When** it is sent, **Then** the owner's inbox and count update the same way.
4. **Given** the same member signed in on two devices, **When** they read a conversation on one, **Then** the count on the other falls to match, within two seconds.
5. **Given** a message sent while the recipient had no connection, **When** they reconnect or return to the app, **Then** the count and the inbox are correct (the client asks the server again), and nothing was lost: the message was in the database before anyone was told.
6. **Given** a participant who is not in a conversation (or does not exist), **When** anything about it is sent, **Then** they receive nothing, and a connection that tries to read another's conversation by id learns nothing new: answers stay byte-identical to "no such conversation".
7. **Given** a message that the server persisted but could not announce (the announcing failed), **When** the sender sent it, **Then** the sender's request still succeeds; a failed announcement never fails or rolls back a message.
8. **Given** the app, **When** Messages has unread items, **Then** the app shows an unread indicator for them (it has none today).

---

### User Story 3 - Notifications (Activity) update by themselves (Priority: P1)

Somebody likes, replies to, quotes or reposts a member's post, mentions them, or follows them. The member's Activity badge changes within seconds, and the Activity screen, if open, shows the new item, with no polling.

**Why this priority**: It is the most expensive poll in the system (a six-way query per minute per open page) and the one the requester named first.

**Independent Test**: Member A is connected. Member B likes A's post. A's Activity count rises within two seconds, with no request from A's client. B unlikes; the count falls. A opens Activity; the count clears on every device.

**Acceptance Scenarios**:

1. **Given** a connected member, **When** any of the six kinds of event happens to them, **Then** their Activity badge shows the new authoritative count within two seconds.
2. **Given** a like, follow, repost or similar that is then undone, a post that is deleted or hidden by moderation, or a block that makes the actor invisible, **When** it happens, **Then** the badge falls too, because the count is computed by the server the way it always was (an actor you cannot see produces no item).
3. **Given** the Activity screen is open, **When** a new event arrives, **Then** the list shows it without a manual refresh, and the screen marks the items seen as it already does.
4. **Given** the member opens Activity (marks items seen) on one device, **When** they have another, **Then** its badge clears.
5. **Given** an event about a member who is not connected, **When** it happens, **Then** nothing extra is computed or stored for them: the server only recomputes counts for people who are connected, which is the saving (today it recomputes for everyone who is polling, every minute).
6. **Given** a burst of events (a post that is suddenly liked fifty times), **When** they arrive within a moment, **Then** the member's client receives a small, bounded number of updates, not fifty.
7. **Given** a member who blocked or muted someone, or who is blocked, **When** that person acts, **Then** the badge is exactly what it would be after a reload (visibility is the server's rule, applied once).

---

### User Story 4 - The XP report stays current without asking (Priority: P2)

On the Refer & earn page, in the console or the app, the XP balance, the stage counts (registered, approved, joined, did not join), the list of referrals and the XP history change by themselves when someone registers through the member's link, is approved, finishes profiling, or when staff reverse an entry. The page does not make a request to find out: the data arrives.

**Why this priority**: The requester asked for it and named it as the clearest case, but it is an on-purpose page rather than a global badge, so it follows the three above.

**Independent Test**: A member has the Refer & earn page open and the browser's Network tab cleared. A new applicant registers through their link and verifies their number. The page's balance, counts, referral list and XP history update within two seconds, and the Network tab shows **no request**. A staff member reverses the entry; the balance, the list and the history change, again with no request.

**Acceptance Scenarios**:

1. **Given** the page is open for any kind of account that has a link (member, merchant, partner, staff), **When** a referral is recorded and its XP awarded, **Then** the balance, the stage counts, the referral list and the XP history update within two seconds, with no request made by the page.
2. **Given** a referee's application is approved or denied (by staff or automatically), or they finish profiling, **When** it happens, **Then** the referrer's stage counts and referral list update. XP does not move with a stage (that rule is unchanged); the counts and the stage shown on each referral do.
3. **Given** staff reverse an XP entry, **When** they do, **Then** the owner's balance and XP history update.
4. **Given** the page is open and has "load more" pages below the first, **When** an update arrives, **Then** the first page is replaced and the person's place is kept sensibly (the extra pages are dropped and "load more" offers them again), rather than the list jumping or duplicating rows.
5. **Given** the page is not open, **When** any of this happens, **Then** nothing is fetched or shown; the page loads current data the next time it opens, through its normal endpoints.
6. **Given** the person's link, **When** an update arrives, **Then** it is untouched: the update carries no link, and sending it never creates one (only a person asking for their page does).
7. **Given** the staff-wide referral ledger and the redemption reports, **When** this feature ships, **Then** they behave exactly as before (they are not made live).
8. **Given** a referee, **When** a referrer's list is pushed, **Then** it shows exactly what the existing list shows (a handle or "First L.", never a contact detail).

---

### User Story 5 - The constant requests stop, and a missing socket costs nothing (Priority: P2)

With a connection up, neither client makes recurring requests to keep a badge current. With no connection, they fall back to exactly today's behaviour, and the person cannot tell.

**Why this priority**: It is the measurable reason for the feature and the guarantee that makes it safe to switch on in production.

**Independent Test**: With a connected client and the clock advanced ten minutes, count the requests to the two badge endpoints: none. Then disconnect the socket: polling resumes at today's cadence and badges still update; reconnect: polling stops and one resync restores exactness.

**Acceptance Scenarios**:

1. **Given** a connected web console left open ten minutes on any member page, **When** nothing happens to the member, **Then** **zero** requests are made to `/threads/activity/unread` or `/messages/conversations` for badges.
2. **Given** the socket is not connected for more than a few seconds, **When** the client is in the foreground, **Then** it polls once a minute as it does today, and stops when the socket returns.
3. **Given** the window regains focus (web) or the app returns to the foreground, **When** the socket is up, **Then** one resync request over the socket replaces the focus-triggered HTTP requests.
4. **Given** the feature is off or unreachable in an environment, **When** the clients run, **Then** every screen behaves as it did before this feature, and there is no error shown for the missing socket.
5. **Given** the Messages badge, **When** it is computed, **Then** it counts unread across **all** conversations, not only the newest page (a correction: the web sums only the first inbox page today).

---

### Edge Cases

- An event for someone who has just signed out or whose session just ended: not delivered (the liveness check runs before anything private is sent).
- The same message announced to a recipient twice (a retry, two instances): the client ignores a message id it already shows.
- A very long conversation open on a slow phone: the live message is appended, the old pages are not refetched.
- A message arrives for the conversation open in a **background tab**: it is added and the tab's own unread logic applies (it is marked read only when the person is actually looking at it).
- Clock skew between the device and the server: the sign-in's expiry is sent as a duration and an absolute time; clients use the duration.
- Two instances of the server (production already requires Redis for exactly this reason): an event raised on one reaches clients connected to the other.
- Redis unavailable: events raised on an instance still reach that instance's own clients; the rest recover on their next resync. Rate limits and session revocation already degrade this way.
- A client that sends anything but its one allowed request, or sends too much: closed with a policy-violation code; it cannot be used to make the server do work.
- A staff account is locked while connected: its connection ends within seconds, like a member's.
- The merchant, partner and staff faces have no Messages or Activity, so they receive only the XP events, and their layouts do not poll for badges they do not have.

## Requirements *(mandatory)*

### Functional Requirements

**The connection**

- **FR-001**: The server MUST accept WebSocket connections at one path per kind of account (`/realtime/member`, `/realtime/staff`, `/realtime/merchant`, `/realtime/partner`), each declaring its access posture like every other route, so an undeclared one stops the server booting.
- **FR-002**: A connection MUST authenticate with the credential the client already holds: the browser's session cookie, or the app's bearer token in an `Authorization` header. A credential MUST NOT be accepted in the address or the query string, and the server's logs MUST NOT contain one.
- **FR-003**: A connection from a browser MUST be refused unless its `Origin` is one the platform already allows for credentialed requests (`CORS_ORIGINS`, which defaults to the canonical origin). A connection with no `Origin` MUST authenticate by the `Authorization` header, never by cookie alone.
- **FR-004**: Everything that refuses an HTTP request from a signed-in principal (wrong kind, revoked session, locked, ended or inactive account, organisation not active) MUST refuse the connection, with the same problem type, before it is established.
- **FR-005**: An open connection MUST end promptly when its session ends. Nothing private MUST be sent to a connection whose session ended more than ten seconds earlier, and on the instance that ended the session it MUST be immediate.
- **FR-006**: A connection MUST NOT outlive the sign-in that opened it: the server MUST close it when the access token expires, saying why, so the client can renew and reconnect.
- **FR-007**: The server MUST send a heartbeat often enough to keep a proxy from idling the connection out, MUST drop a connection that stops answering, and clients MUST drop and re-establish one that stops hearing from the server.
- **FR-008**: There MUST be a limit on connections per account and per server instance. Beyond the per-account limit the oldest is closed with a "replaced" reason; beyond the instance limit a new connection is refused with a "try again shortly" answer.
- **FR-009**: Opening connections MUST be rate limited per account and per address, and MUST be refused while the server is shedding load. Existing connections MUST be unaffected by either.
- **FR-010**: What a client may send MUST be limited to a single, tiny "resync" request, itself rate limited. Any other input, or anything oversized, MUST close the connection with a policy-violation code.
- **FR-011**: On shutdown the server MUST tell clients to reconnect later and close connections within a bounded time, so a restart is neither held up by them nor answered by all of them at once.
- **FR-012**: Clients MUST reconnect with a growing, randomised wait, MUST distinguish "feature unavailable" (back off to ten minutes) from "signed out" (stop) from "sign-in expired" (renew once, then reconnect), and MUST NOT reconnect in a tight loop under any failure.

**What is sent**

- **FR-020**: Every message the server sends MUST be one JSON object carrying a protocol version and a type, shaped by one shared definition that the server serialises through and both clients import, so a field renamed in one place is a type error everywhere and a field nobody declared cannot reach a client.
- **FR-021**: On connecting, a member MUST be sent the authoritative unread counts for Activity and Messages. A member's client MUST NOT keep a count of its own that the server does not set.
- **FR-022**: When a message is persisted, every other participant who is connected MUST be sent the message itself, shaped exactly as the existing conversation endpoint shapes it. The announcement MUST happen only after the message is committed, MUST never run inside the transaction, and a failure of it MUST be logged and swallowed, never failing the sender's request.
- **FR-023**: When a conversation is read or Activity is marked seen, the same member's other connections MUST be sent the new counts.
- **FR-024**: When something happens that changes a connected member's Activity (any of the six events being created, undone, deleted, hidden or made invisible by a block), they MUST be sent the new authoritative Activity count and a hint that the Activity list changed. Counts MUST be computed only for connected members and coalesced, so a burst produces a few updates, not one per event.
- **FR-025**: When a referral is recorded and awarded, an XP entry is reversed, a referee's application is decided, or a referee completes profiling, the referrer (of any kind of account) MUST be sent the authoritative XP balance and stage counts and the first page of the referral list and of the XP history, so an open Refer & earn page updates without making a request. This MUST be computed only for a referrer who is connected, and coalesced, like the unread counts.
- **FR-026**: A message or hint MUST go only to the principals entitled to see its subject: the conversation's participants, the affected member, the referrer. The server MUST NOT broadcast to everyone.
- **FR-027**: The connection MUST carry nothing a client could not already read over HTTP at that moment, and MUST NOT carry email addresses, phone numbers, tokens or any member contact detail.
- **FR-028**: What is pushed for Refer & earn MUST be produced by the same server functions the page's endpoints use, **read-only**: sending it MUST NOT create a referral link or write anything, MUST NOT include the link (which stays on the REST summary), and MUST show a referee exactly as the existing list does (a handle or "First L.").

**The clients**

- **FR-030**: The web console and the app MUST share one tested implementation of the connection's behaviour (states, back-off, dead-connection detection, resync), with a thin adapter per platform, so the rules are written once.
- **FR-031**: With a live connection, neither client MUST make recurring requests to refresh a badge. Without one, each MUST fall back to the polling it does today, and stop when the connection returns.
- **FR-032**: The web console MUST update, from the connection and without being asked: the two sidebar badges, the inbox, an open conversation, the Activity list, and the Refer & earn page. The app MUST update: the Activity badge, the inbox, an open conversation, the Activity screen, the Refer & earn screen, and a new Messages unread indicator.
- **FR-033**: An open conversation MUST mark a live message read without refetching the conversation, through a small new endpoint. A new endpoint MUST also give the total unread messages across all conversations in one cheap query.
- **FR-034**: The app MUST hold the connection only while it is in the foreground, MUST reconnect and resync on returning to it, and MUST close it on sign-out.
- **FR-035**: A failure to connect MUST be logged to the console like every other client failure and MUST NOT be shown to the person.

**Operating it**

- **FR-040**: The feature MUST be switchable off by one setting. In production it MUST be off unless explicitly enabled, and enabling it MUST require the proxy's idle timeout to be stated (the heartbeat is derived from it), with boot refusing otherwise, as for the other settings that must agree with infrastructure.
- **FR-041**: The connection MUST have its own time-budget class: a short budget for the handshake, and no handler deadline that would cut an established connection off. Its lifetime MUST be bounded by the token's expiry and the heartbeat, not by a request deadline.
- **FR-042**: Events MUST fan out across server instances. With Redis (required in production) an event raised on one instance MUST reach clients on another. Without Redis, or if it fails, delivery MUST continue on the raising instance and the declared fallback MUST be recovery by resync.
- **FR-043**: The content-security policy served with the console MUST permit the connection explicitly, not rely on a browser treating `'self'` as covering it.
- **FR-044**: The server MUST report connections, events sent, refusals and closes by reason as metrics, and MUST log opens and closes (identity, audience, duration, close code) without any credential.
- **FR-045**: Every place the server writes a fact that produces one of the events above MUST announce it, and a test MUST fail the build when a write to one of those tables is added that does not.
- **FR-046**: The development server's proxy MUST forward the new path including the upgrade, and a test MUST fail when the client names an API prefix it does not list (the existing guard).

### Key Entities *(runtime only: the feature adds no table)*

- **Connection**: one open socket. Belongs to one principal (kind and id), one session, one expiry. Lives only in the server's memory, per instance.
- **Channel**: the principal's address, `kind:id`. A connection is subscribed to its own channel and no other.
- **Event**: one of `hello`, `ping`, `badge`, `message`, `invalidate`, `referrals`, `bye` from the server; `resync` from the client.
- **Bus**: how an event raised on one instance reaches the channel's connections on all instances (Redis publish/subscribe, or in-process).
- **Unread counts**: derived, never stored: Activity from the existing computed query and the existing `member_activity_cursor`; Messages from the existing `conversation_participants.last_read_at`.

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **SC-001**: A message sent to a connected recipient is visible in their open conversation within **2 seconds** of the sender's request succeeding, in an automated test over a real socket.
- **SC-002**: A like, reply, quote, repost, mention or follow changes the connected recipient's Activity badge within **2 seconds**, and an undo, deletion, hide or block changes it back, in automated tests.
- **SC-003**: A connected web console left open for ten minutes makes **zero** requests to the two badge endpoints (counted with the clock advanced in a test).
- **SC-004**: A connection is refused, with no frame sent, for each of: no credential, wrong kind of credential, credential in the address, a foreign `Origin`, a missing `Origin` with a cookie, a revoked session, a locked account.
- **SC-005**: An open connection is closed within **10 seconds** of its session ending (immediately on the same instance), and no private frame is sent after that.
- **SC-006**: Pulling the network from a client and restoring it loses nothing: a message sent during the gap is shown after the reconnect.
- **SC-007**: With the feature switched off, or the proxy refusing upgrades, every existing screen behaves as before this feature, verified by running the existing suites unchanged with the feature off.
- **SC-008**: One event reaches **1,000** connected recipients' sockets within **1 second** at the 95th percentile on development hardware, and a server holding **5,000** idle connections keeps its event-loop delay under the load-shedding threshold (benchmarked, following `bench:feed`).
- **SC-009**: No credential (token, cookie, `Authorization` value) appears in any log line produced by opening, using or closing a connection (the existing log-scan gate, extended).
- **SC-010**: Every principle the feature touches has an automated check that fails the build (listed in the plan's Constitution Check), and no migration is needed.
- **SC-011**: An open Refer & earn page reflects a new referral, a stage change and a reversal within **2 seconds** and **makes zero requests** to do it (counted in a test), and the three requests it makes on open are unchanged.

## Assumptions

- **The requester will set up the production proxy's WebSocket upgrades and its idle timeout themselves** (their answer, 2026-11-30). Until they have, and have enabled the feature, it stays off and nothing is lost. The repository documents what the proxy must do and checks it with one command (the quickstart and the operations contract); it cannot see the proxy.
- Production keeps running with Redis (it already refuses to boot without it) and, today, as one process; the design must still be correct with several.
- The console and the API share one origin in production (they do: the server serves the console), so the browser's cookie reaches the socket and the policy `'self'` is the right origin.
- Access tokens last 24 hours and refresh tokens are single-use, as today; the socket never handles a refresh token.
- The server remains plain HTTP/1.1 behind the proxy's TLS, which is what the WebSocket upgrade needs (checked: the server is built without HTTP/2).
- A conversation is between members only, so Messages and Activity are member-only features and the other three kinds receive only XP events.

## Out of Scope

- Typing indicators, read receipts, delivered markers, "online now" (no `delivered_at`/`read_at` columns are added; the per-person `last_read_at` already in the schema is all this feature reads or writes).
- Any change to push notifications (feature 011), to the email that tells a member about a message (feature 020), or to what triggers either.
- Making the staff-wide referral ledger, the redemption reports, the staff push-history page or the media-upload status check live (each polls or is opened on purpose; none is a constant request on every page).
- Live updates for applicants awaiting approval.
- A server push of page *content* beyond what is stated: feeds, listings, offers and every other list stay on their REST endpoints. The one exception is the **first page** of Refer & earn's two lists (US4). The Refer & earn page's own three requests on open are unchanged (first paint, paging, and the no-socket fallback need them).
- Offline queues or message drafts in the app.
- Any change to the public pages (they run no JavaScript, by design).

## Decisions confirmed by the requester (2026-11-30)

1. **"XP report" is Refer & earn**, for all four kinds of account, and it is the clearest case for pushing because it issues several GETs. Done: User Story 4 now pushes the data itself (balance, counts, first pages), not just a hint.
2. **The proxy**: the requester will set up the WebSocket upgrades and the idle timeout themselves. The feature stays off in production until they have and have enabled it.
3. **A Messages unread indicator in the app is in scope** (it has none today). Done: it is part of FR-032 and User Story 2.
4. **The two additive endpoints and the corrected Messages badge** (all conversations, not the newest page) are approved.

## Still open

1. **`server/migrations/delete-member.sql`**: the requester has deleted it **in their working tree**. It is **not committed**, and it is still on `origin/main`, which is what the deploy workflow checks out. So production keeps the broken file, and `/health/ready` keeps reporting a pending migration, until the deletion is committed and merged **and** the server is redeployed (the deploy's `rsync --delete` then removes it), or the file is removed by hand on the server. Not part of this feature, but readiness is how a deploy of this feature is judged healthy.
2. **Receipts and typing indicators** are not in this feature. The socket makes them possible; say if they should be planned next.
