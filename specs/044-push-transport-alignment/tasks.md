---

description: "Task list for feature 044 — Push transport alignment with the production-proven sender"
---

# Tasks: Push Transport Alignment

**Input**: The pasted production reference (`pushService` + `sendTestNotification` controller + the legacy Expo model), audited against feature 011 (`specs/011-push-notifications/`).

**Branch**: stay on `main`. No feature branch was requested.

**Prerequisites**: none beyond the repo. There is no spec.md or plan.md for this feature. The two tables below take their place. If a spec is wanted later, run `/speckit-specify` and keep the IDs here.

**Tests**: Included. `CLAUDE.md` requires behaviour tests with a counter-assertion, so no test passes against a server that did nothing. Write each story's tests first and watch them fail.

## What the reference does, and what this repo already does

The server's push pipeline (outbox, at-most-once claims, receipts, breakers) is more complete than the reference. **Do not replace it.** The reference is used as a behaviour oracle for what actually reaches phones.

| Behaviour in the working reference | This repo today | Verdict |
| --- | --- | --- |
| Expo message carries `priority: "high"` (legacy model) | `sendExpo` in `server/src/modules/push/providers.ts` sends `sound` and `channelId`, no `priority` | **Gap → US1** |
| Token format checked with `Expo.isExpoPushToken`, bad tokens dropped and never sent | `deviceRegistrationSchema.token` is `z.string().min(1).max(512)`, with no format rule for `provider: 'expo'` | **Gap → US1** |
| Dead tokens are cleared so they are not retried | Only Expo's `DeviceNotRegistered` and FCM's 404/`UNREGISTERED` set `disabled_reason = 'unregistered'` (`recordOutcomes` in `dispatch.ts`). A malformed token is sent to Expo, fails as non-permanent, and stays eligible | **Gap → US1** |
| `data` values stringified (`normalizeData`) | `normalizeData` in `providers.ts` | Already matches |
| Expo 100 per request, FCM 500 per multicast | Expo 100 (`EXPO_CHUNK`); FCM one call per message | Moves to the SDKs in US2 |
| FCM via `firebase-admin` and a service-account JSON next to the code | HTTP v1 over `undici` with `FCM_*` env vars | **Adopt the reference → US2** |
| Android: `priority: high`, `sound: default`; APNs `sound: default` | `sendFcm` sends `priority: 'HIGH'`, `sound`, `channel_id`, and the APNs sound | Already matches |
| Provider picked per recipient (`push_provider`, default `fcm`) | `push_devices.provider`, one provider per batch (FR-026) | Already matches |
| Test send goes to a chosen user list and logs the result | `push_test_recipients` rehearsal list plus `/admin/push/*` | Already covered, verify in US3 |

## Constraints (these decide what NOT to do)

- **Use `firebase-admin` and `expo-server-sdk`** (decided by the team, reversing `providers.ts`'s original `undici` choice), but only inside `providers.ts`, behind the unchanged `PushTransport` interface. The service account is `server/german-world-club-b103ddfadefe.json` (a second identical copy sits in `expo-client/german-world-club/`; the app never needs it, see T003).
- **Never commit a Firebase service-account key.** Both copies of `german-world-club-b103ddfadefe.json` are untracked and ignored (`german-world-club-*.json`); keep it that way. The reference's `gec-rewards-26313` key belongs to the legacy app: do not use it. Loading a file from `server/` is a deliberate exception to `CLAUDE.md`'s "EAS credentials only" wording, which T025 records.
- **No request sends a push.** Everything goes through the `push_notifications` outbox and the `push.deliver` job. Do not port the reference's direct-send controller.
- **At most once per device** stays. Only a provable refusal returns a row to `pending`.
- **A token is never logged, returned or stored in history.** Use `tokenPreview` and `redactTokens`.
- Server code is TypeScript under Node's type stripping. Run `tsc --noEmit`. No `SELECT *` on a path that reaches a response.

## Format: `[ID] [P?] [Story] Description`

- **[P]**: can run in parallel (different files, no dependency on an incomplete task)
- **[Story]**: US1–US3
- Paths are repository-relative.

---

## Phase 1: Setup (baseline)

**Purpose**: Know what is green before touching anything, and make sure no secret is involved.

- [ ] T001 **SKIPPED (testing left to the user).** Run `npm run -w server test -- tests/push tests/resilience/push-breaker-outbox.test.ts tests/ops/logging-redaction.test.ts` and record which suites pass and which skip (the SQL suites skip without a database). This is the baseline every later task is compared against.
- [X] T002 [P] Confirm no service-account file is present or tracked: run `git ls-files | grep -i "firebase-adminsdk"` (must print nothing) and `grep -rn "gec-rewards-26313" --exclude-dir=node_modules --exclude-dir=.git .` (must match only `specs/044-push-transport-alignment/`). If either finds a hit outside it, stop and tell the user.
- [X] T003 [P] Check the two uncommitted edits in `expo-client/german-world-club/src/notifications/registration.ts` (channel created before the token request, `projectId` from `expoConfig` then `easConfig`, thrown if absent) and `notification-router.tsx` (handled-id set capped at 20). Leave them in the working tree. US3 builds on them and adds a guard test.

---

## Phase 2: Foundational (blocking)

**Purpose**: One definition of "a valid Expo push token", used by the server and every client, per the `CLAUDE.md` rule that shared shapes live in `packages/contracts`.

- [X] T004 Add `isExpoPushToken(token: unknown): boolean` to `packages/contracts/src/push.ts`, next to `tokenPreview`. It is the same rule `Expo.isExpoPushToken` applies: a string matching `/^(Exponent|Expo)PushToken\[[^\]]+\]$/`, or a bare UUID matching `/^[a-z\d]{8}-[a-z\d]{4}-[a-z\d]{4}-[a-z\d]{4}-[a-z\d]{12}$/i`. Add a comment saying why it is a copy of the SDK's rule and not an import: the SDK is deliberately not a dependency.
- [ ] T005 **SKIPPED (testing left to the user).** Add cases to `packages/contracts/src/push.test.ts` for `isExpoPushToken`. Accepts `ExponentPushToken[abc]`, `ExpoPushToken[abc]` and a UUID. Rejects `''`, `ExponentPushToken[]`, `ExponentPushToken[abc` (no closing bracket), a raw FCM-looking string (`'fcm:APA91b…'`), `null` and a number. The rejects are the counter-assertions.

**Checkpoint**: `npm test -w packages/contracts` passes.

---

## Phase 3: User Story 1 — A push to an Expo device is accepted, prioritised and never wasted on a bad token (Priority: P1) 🎯 MVP

**Goal**: The server's Expo path behaves like the working reference: messages are high priority, and a malformed token is refused at registration and never sent to Expo.

**Independent Test**: Register a device with a malformed Expo token and get a 400. Register a valid one, send a staff push to the rehearsal list, and observe that the request Expo receives carries `priority: "high"`. A legacy malformed row already in the database is failed locally and marked unregistered, and Expo is never called for it.

### Tests for User Story 1 (write first, confirm they fail)

- [ ] T006 **SKIPPED (testing left to the user).** [P] [US1] Create `server/tests/push/provider-payload.test.ts` with unit tests that call `sendExpo` from `server/src/modules/push/providers.ts` with a stub `send` (the `Send` type there) and no network. Assert the JSON body of the request has `priority: 'high'`, `sound: 'default'`, `channelId: 'default'`, and `data` whose values are all strings. Counter-assertion: a non-string value (`{ id: 42, nid: null }`) arrives as `'42'` and `''`, so the test cannot pass against an empty body.
- [ ] T007 **SKIPPED (testing left to the user).** [P] [US1] In `server/tests/push/devices.test.ts`, add: `POST /push/devices` with `provider: 'expo'` and token `'not-a-token'` answers 400 with a problem `type` (clients branch on `type`, not `detail`) and writes no `push_devices` row. The same token with `provider: 'fcm'` is accepted (FCM tokens have no fixed shape), and `ExponentPushToken[abcdefghijklmnop1234]` with `provider: 'expo'` is accepted. Model the setup on the file's existing cases.
- [ ] T008 **SKIPPED (testing left to the user).** [P] [US1] In `server/tests/push/dispatch.test.ts`, add: a device row inserted straight into the database with provider `expo` and token `'garbage'` (use the helpers in `server/tests/push/helpers.ts`; a legacy row bypasses the new registration rule) is **not** passed to the stub transport. Its delivery ends `failed` with an error mentioning an invalid token, and the device gets `disabled_reason = 'unregistered'`. Counter-assertion: a valid device in the same notification is still sent, so the test fails against a dispatcher that skipped everything.

### Implementation for User Story 1

- [X] T009 [US1] In `sendExpo` in `server/src/modules/push/providers.ts`, add `priority: 'high'` to each message object, beside `sound` and `channelId`. Add a comment: without it Expo delivers at `default` priority and Android may hold the message while the phone is in Doze, which the working reference never did.
- [X] T010 [US1] In `deviceRegistrationSchema` in `packages/contracts/src/push.ts`, add a `.superRefine` (or `.refine` with `path: ['token']`) that requires `isExpoPushToken(token)` when `provider === 'expo'` and leaves `fcm` unchecked. Message: `'Not an Expo push token'`. Keep the existing comment about never guessing the provider from the string: this checks the string *against the declared provider*, it does not choose one.
- [X] T011 [US1] In the `for (const provider of ['expo', 'fcm'])` loop in `server/src/modules/push/application/dispatch.ts`, before calling `transport.send`, split `rows` for `expo` into valid and invalid with `isExpoPushToken` (import it from `@gwc/contracts/push`). Invalid rows get `{ status: 'failed', permanent: true, error: 'invalid Expo push token' }` and join the same `outcomes` map the transport results go into, so `recordOutcomes` marks them failed and sets `disabled_reason = 'unregistered'` through its existing `dead` path. Do not log or store the token. Only valid rows go to the transport.
- [ ] T012 **SKIPPED (testing left to the user).** [US1] Run `npm run -w server test -- tests/push` and `npm test -w packages/contracts`. T006–T008 must now pass, and every suite that passed in T001 must still pass. Run `npx tsc --noEmit` in `server/` and in the workspace that contains `packages/contracts`.

**Checkpoint**: US1 is complete and independently shippable. This is the MVP.

---

## Phase 4: User Story 2 — Providers go through the official SDKs, behind the same outbox (Priority: P2)

**Goal**: `providers.ts` sends through `expo-server-sdk` (Expo) and `firebase-admin` (FCM), as the working reference does, using the service account `server/german-world-club-b103ddfadefe.json`. The outbox, the claim/`sending` state, `recordOutcomes` and the `PushTransport` interface are **unchanged**, so the dispatcher, receipts job and every existing suite keep working.

**Independent Test**: With the key file in place, a device registered with `provider: 'fcm'` is sent through `firebase-admin` and an Expo device through `expo-server-sdk`, never crossed. The suites inject fake clients, so no network is used.

### Tests for User Story 2 (write first)

- [ ] T013 **SKIPPED (testing left to the user).** [P] [US2] Extend `server/tests/push/provider-payload.test.ts` (from T006) to inject fakes through new options on `createPushTransport` (`expoClient`, `fcmMessaging`). Assert for Expo: tokens go through `chunkPushNotifications` (100 per chunk), the message has `priority: 'high'`, `sound`, `channelId` and string-only `data`, and a ticket with `details.error === 'DeviceNotRegistered'` becomes `{ status: 'failed', permanent: true }`. Assert for FCM: `sendEach` is called with `android.priority: 'high'`, `android.notification.sound: 'default'`, `apns.payload.aps.sound: 'default'` and string-only `data`; per-token error `messaging/registration-token-not-registered` becomes `failed` + `permanent`; `messaging/server-unavailable` and `messaging/quota-exceeded` become `retry`; any other thrown error becomes `unknown`. Counter-assertion: a fake that throws for one chunk must not change the outcomes of the other chunk.
- [ ] T014 **SKIPPED (testing left to the user).** [P] [US2] In `server/tests/push/dispatch.test.ts`, confirm `never sends an expo device through FCM or the reverse (FR-026)` asserts both directions, and extend it if either is only implied.

### Implementation for User Story 2

- [X] T015 [US2] Run `npm install -w server firebase-admin expo-server-sdk` (updates `server/package.json` and the root `package-lock.json`). Reverses the earlier "no SDKs" note in `providers.ts`: update that file's header comment to say the SDKs are used on request of the team and the transport is still injectable so suites need no network.
- [X] T016 [US2] Rewrite `sendExpo` and `fetchExpoReceipts` in `server/src/modules/push/providers.ts` over `new Expo({ accessToken })`: `expo.chunkPushNotifications`, `sendPushNotificationsAsync`, `getPushNotificationReceiptsAsync` / `chunkPushNotificationReceiptIds`. Keep the exact outcome shape (`sent` with the ticket id as `providerRef`, `failed`, `retry`, `unknown`) and keep `redactTokens` on every error string. Keep each call inside `breaker.run`. A thrown SDK error goes through `classifyRequestError`; extend that function to read `statusCode` from the SDK's error so a 429/5xx stays `retry`. Do not add automatic SDK retries: at-most-once per device is deliberate.
- [X] T017 [US2] Rewrite `sendFcm` in the same file over `admin.messaging().sendEach(messages)` (500 per call, replacing the 20-way concurrency loop). Initialise lazily and once (`admin.apps.length ? admin.app() : admin.initializeApp({ credential: admin.credential.cert(account) })`) with `account` read from the file named by `FCM_SERVICE_ACCOUNT_FILE`, with **no default path** (implemented that way: a key already sitting in `server/` would make every test run send real pushes). A relative path resolves against `server/`, not the working directory. Read it with `readFileSync` + `JSON.parse` at first use, not at import, so tests and development without the file still boot. Map each `SendResponse` error code as in T013. Never log the account object or any field of it.
- [X] T018 [US2] In `server/src/config/env.ts`, replace the three-variable `FCM_*` gate (around lines 118–125 and 207–215) with: `FCM_SERVICE_ACCOUNT_FILE` (optional path). When it is set, the file must exist and parse with `type === 'service_account'`, or boot is refused in every environment, naming the path and not its contents. Keep the old `FCM_PROJECT_ID`/`FCM_CLIENT_EMAIL`/`FCM_PRIVATE_KEY` trio working as an alternative (all three or none) so production can use secrets without a file. Update `server/.env.example` and `server/README.md` (the row near line 86) to say so, and that the file is git-ignored (`german-world-club-*.json`, `.gitignore` line 52).
- [ ] T019 **SKIPPED (testing left to the user).** [US2] Run `npm run -w server test -- tests/push tests/resilience tests/ops/logging-redaction.test.ts` and `npx tsc --noEmit` in `server/`. Every suite green in T001 must still be green. Then run `git status --short` and confirm neither copy of `german-world-club-b103ddfadefe.json` (`server/` and `expo-client/german-world-club/`) appears.

**Checkpoint**: US2 complete. Behaviour is the reference's, delivery bookkeeping is still the outbox's.

---

## Phase 5: User Story 3 — A phone really receives it, and a tap opens the right screen (Priority: P3)

**Goal**: Close the gap between "the server says sent" and "the member saw it". The client side that decides whether a push is visible and routed is guarded by a test, because the Expo app has no test runner of its own.

**Independent Test**: On a real Android and a real iPhone build, sign in as a member on the rehearsal list, send a staff push, see the banner and tap it to land on the target screen. After a reinstall that keeps the permission grant, Android still shows it.

### Tests for User Story 3

- [ ] T020 **SKIPPED (testing left to the user).** [P] [US3] Create `client/tests/assets/expo-push-registration.test.ts`, in the style of `client/tests/assets/expo-auth-screens.test.ts` (it reads the app's source as text). Read `expo-client/german-world-club/src/notifications/registration.ts` and assert: (a) `ensureAndroidChannel()` is called **before** `getExpoPushTokenAsync` inside `registerThisDevice` (compare string indexes); (b) `getExpoPushTokenAsync` is called with a `projectId` and the file throws when none is found, instead of calling it with `undefined`; (c) the register call sends `provider: 'expo'`. Counter-assertion: run the same checks against a fixture string with the order swapped and assert the test's helper reports a failure, so the guard is proven able to fail.
- [ ] T021 **SKIPPED (testing left to the user).** [P] [US3] In the same new test file, read `expo-client/german-world-club/src/notifications/setup.ts` and assert the channel id passed to `setNotificationChannelAsync` is `'default'`, which must equal the `channelId` in `sendExpo` in `server/src/modules/push/providers.ts` (read both files; fail if they differ). A mismatch means Android drops every push silently.

### Implementation and verification for User Story 3

- [ ] T022 **SKIPPED (testing left to the user).** [US3] Run `npm run -w client test -- tests/assets/expo-push-registration.test.ts` and confirm T020–T021 pass against the working tree from T003. If (a) fails, fix `registration.ts` rather than the test.
- [ ] T023 **SKIPPED (testing left to the user).** [US3] Manual device check, recorded as a short checklist in `specs/044-push-transport-alignment/verification.md` (create it, with the outcome of each line and the date). On a development server with `EXPO_ACCESS_TOKEN` and, if testing FCM, the three `FCM_*` values set from the environment: (1) install an EAS build on one Android and one iPhone, sign in as a member, accept the prompt; (2) add that member to the rehearsal list in the console; (3) send a staff push; (4) confirm the banner shows in the background, that the foreground banner shows silently, and that a tap opens the target screen; (5) check the `push_deliveries` row is `sent` and, after the `push.receipts` job runs, `delivered`; (6) revoke notification permission in system settings, send again, and confirm the device ends without a crash. Do not paste any token into the file. Use `tokenPreview` values only.
- [ ] T024 **SKIPPED (testing left to the user).** [US3] If T023 shows a push reaching `sent` but not the phone, check in this order and record which one it was: Android channel missing (T021), `EXPO_ACCESS_TOKEN` absent or enhanced push security on without it (`server/README.md`), a token registered under another EAS project, then Expo receipt error text in `push_deliveries.error_message`. Do not add retries for it, because at-most-once is deliberate.

**Checkpoint**: all three stories pass independently.

---

## Phase 6: Polish and cross-cutting

- [X] T025 [P] Update the "Push notifications are an outbox" section of `CLAUDE.md`: replace the "FCM service-account key lives in EAS credentials and nowhere else" rule with the file/env arrangement from T018 (gitignored `server/german-world-club-*.json`, never committed, never in the app), and add two sentences: Expo messages are sent at `priority: 'high'`, and `isExpoPushToken` in `@gwc/contracts/push` is the only token-format rule. Registration refuses a malformed Expo token and dispatch fails a legacy one locally, never sending it. Keep the section's style, which says why and not just what.
- [X] T026 [P] Add a line to `specs/011-push-notifications/research.md` under the decision that chose `undici` over the two SDKs, pointing to this feature and recording that the decision was reversed and why (the team wants the same SDKs as the production reference).
- [ ] T027 **SKIPPED (testing left to the user).** Run the full gates: `npm run -w server test`, `npm test` (every workspace), `npx tsc --noEmit` in `server/` and `packages/contracts`, and `npm run -w client test:i18n`. Report anything that failed that passed in T001.
- [X] T028 Re-run T002's two greps and `git status` to confirm the change set contains no credential file and only the files named in these tasks. Leave the commit to the user.

---

## Dependencies and execution order

- **Phase 1** first, nothing blocks it. T002 and T003 are parallel with T001.
- **Phase 2** (T004 → T005) blocks US1, because T010 and T011 import `isExpoPushToken`. It does not block US2 or US3.
- **US1** (T006–T012): T006, T007 and T008 are parallel, each in its own file. T009 is independent of T010 and T011. T010 depends on T004. T011 depends on T004 and on T008 failing first. T012 is last.
- **US2** (T013–T019): T013 and T014 are tests, written first. T015 (install) comes before T016 and T017. T016 and T017 are the same file, so do them in order. T018 (env and docs) is independent of both and can run in parallel with them. T019 is last. Do US1 first: T016 rewrites the Expo code that T009 touches, and T009's `priority: 'high'` must survive the rewrite.
- **US3** (T020–T024) does not depend on the server stories for T020–T022. T023 needs a server that contains US1.
- **Polish** after the stories you are shipping.

```
T001 ─┬─ T004 → T005 ─┬─ T010 ─┐
T002  │               └─ T011 ─┼→ T012 → (US1 MVP)
T003  ├─ T006,T007,T008 (fail first)─┘     T009 ──┘
      ├─ T013,T014 → T015 → T016 → T017 → T019   (US2, T018 in parallel)
      └─ T020,T021 → T022 → T023 → T024    (US3)
                                  → T025–T028
```

## Parallel example: User Story 1

```text
In parallel, three different files:
  T006  server/tests/push/provider-payload.test.ts
  T007  server/tests/push/devices.test.ts
  T008  server/tests/push/dispatch.test.ts
Then in parallel, after T004:
  T009  server/src/modules/push/providers.ts
  T010  packages/contracts/src/push.ts
Then T011 (dispatch.ts, needs T004), then T012.
```

## Implementation strategy

1. **MVP = Phase 1 + 2 + US1** (T001–T012). It fixes the two real gaps against the working reference: missing `priority: high`, and malformed Expo tokens that are accepted and retried forever. Ship and validate on one device.
2. **US2** adds the missing FCM tests and docs. It changes no behaviour, so it is low risk.
3. **US3** proves delivery on real phones and guards the client's channel and project id, which are the usual cause of "sent but never shown".
4. Stop after any checkpoint. Each story leaves the system working.

## Notes

- Total: **28 tasks**. Setup 3, Foundational 2, US1 7, US2 7, US3 5, Polish 4.
- The pasted reference is a different Firebase project's backend and a different database (`app_user_contact`, `fcmToken`). Nothing in it is imported. It informs only the three behaviours in the table above.
- If the real symptom is something this audit did not find (for example, pushes reaching `sent` but never arriving), T023–T024 are where it will show. Report back with the `push_deliveries.error_message`.
