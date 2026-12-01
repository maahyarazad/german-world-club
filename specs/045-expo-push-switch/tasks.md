---

description: "Task list for feature 045 — Expo push switch bound to SecureStore, and the foreground-notification crash"
---

# Tasks: Expo Push Switch and Foreground Crash

**Input**: The request to (1) stop the app crashing when a notification arrives while it is open, and (2) make the Profile → Notifications switch a plain read of SecureStore, with the database updated before SecureStore on every change.

**Prerequisites**: none beyond the repo. There is no spec.md or plan.md. The context below replaces them. The server needs no change.

**Tests**: not requested (the owner tests by hand). Verification is the manual checklist in T019. A type check is run in T018.

**Scope**: only `expo-client/german-world-club/` plus one `CLAUDE.md` note. Paths below are relative to the repository root.

**Reading rule**: `expo-client/german-world-club/AGENTS.md` says to read the Expo SDK 57 docs before writing code. T002 does it.

## Context the tasks rely on

- **Where the token goes today.** `registerThisDevice` in `expo-client/german-world-club/src/notifications/registration.ts` sends the Expo token to `POST /push/devices` (`pushApi.devices.register`) and saves only the server's device id (`gwc.push-device`). The token itself is not kept on the phone.
- **The switch today.** `expo-client/german-world-club/src/app/(member)/profile/notifications.tsx` builds the "this phone" switch from `permission.granted && device.enabled`, where `device` comes from `pushApi.devices.list()`.
- **The foreground path today.** `src/notifications/setup.ts` sets the foreground handler. `src/hooks/use-unread.ts` has a received-listener that refreshes the Profile tab badge. `src/notifications/notification-router.tsx` handles taps and cold starts only.
- **Server behaviour that matters.** `POST /push/devices` upserts on `token` and **keeps** the existing `enabled` unless `enabled` is sent. `PATCH /push/devices/:id` with `{ enabled }` switches a row. A row with `enabled = false` is never sent to.

## Design rules (from the request, and what follows from them)

1. **The switch is SecureStore.** On means a token is stored under `gwc.push-token`. Off means it isn't. The switch never reads the server.
2. **Database first, then SecureStore**, in both directions. Enabling: register with the server, and only on success save the token. Disabling: mark the row disabled on the server, and only on success clear the token. If the server call fails, SecureStore is not touched, so the switch and the database cannot disagree about a successful change.
3. **Disabling must also reach the database.** Clearing SecureStore alone leaves the row `enabled = true`, and the server would keep pushing to the phone. So disable is `PATCH { enabled: false }` and then clear. (This extends the request's "clear the SecureStore"; say so if you want local-only.)
4. **Automatic registration must not undo a switch-off.** The start-up refresh, the language refresh and the token-rotation refresh run only while the switch is on. A phone with no stored token but a known server device id is "switched off", and is left alone. A phone with neither is new, so it is asked and enabled.

## Format: `[ID] [P?] [Story] Description`

- **[P]**: can run in parallel (different files, no dependency on an incomplete task)
- **[Story]**: US1 = the foreground crash, US2 = the SecureStore switch

---

## Phase 1: Setup

**Purpose**: Know what actually crashes before changing anything, and read the SDK 57 docs.

- [ ] T001 Reproduce the crash on a physical device with a development build (`npx expo start` in `expo-client/german-world-club/`, a dev client installed). Open the app, send a staff push to the rehearsal list, and copy the red-screen error or the Metro lines into `specs/045-expo-push-switch/crash-notes.md` (create it). For a release build use `adb logcat '*:E' | grep -iE "AndroidRuntime|ReactNativeJS|FATAL"`. Record: platform, build type, the first error line, and whether it also happens on opening Profile → Notifications. **Stop and ask the owner for the log if this cannot be run.**
- [ ] T002 [P] Read https://docs.expo.dev/versions/v57.0.0/sdk/notifications/ and note in `specs/045-expo-push-switch/crash-notes.md` what it says about `setNotificationHandler`, `addNotificationReceivedListener`, `addNotificationResponseReceivedListener` and `useLastNotificationResponse`, in particular anything that must be done once at module scope or cleaned up on unmount.

---

## Phase 2: Foundational (blocks US2)

**Purpose**: One place that holds the switch.

- [X] T003 In `expo-client/german-world-club/src/session/storage.ts` add `pushToken: 'gwc.push-token'` to `KEYS` and export `loadPushToken = () => SecureStore.getItemAsync(KEYS.pushToken)`, `savePushToken = (token: string) => SecureStore.setItemAsync(KEYS.pushToken, token)` and `clearPushToken = () => SecureStore.deleteItemAsync(KEYS.pushToken)`. Add a comment: the stored token *is* the on/off state of this phone's notification switch, and is never logged (use `tokenPreview` from `@gwc/contracts/push`).
- [X] T004 [P] In `expo-client/german-world-club/src/session/storage.web.ts` add the same three exports over an in-memory `let pushToken: string | null` so the shared interface is identical (push is native-only, as for `pushDevice`).
- [X] T005 **(Also clears the device id in `forget()`, so a lost session reads as a new phone.)** In `expo-client/german-world-club/src/session/session.tsx`, import `clearPushToken` and call `await clearPushToken()` in `forget()` (the one place every end of session passes through, including a lost session) and next to `clearPushDeviceId()` in `signOut`. The next member to sign in on this phone then starts off the "new phone" branch of design rule 4, and is asked afresh.

**Checkpoint**: the storage trio exists on native and web and is cleared when a session ends.

---

## Phase 3: User Story 1 — A notification arriving while the app is open does not crash it (Priority: P1) 🎯 MVP

**Goal**: With the app in the foreground, a push shows the system banner, refreshes the Profile badge, and nothing throws.

**Independent Test**: Open the app signed in as a member, send a push from the console, and watch the banner appear with no crash and no red screen. Repeat while on Profile → Notifications.

- [X] T006 [US1] In `expo-client/german-world-club/src/notifications/notification-router.tsx`, wrap the body of `take` and of `go` in `try/catch` that logs `console.error('NotificationRouter.take', error)` and `console.error('NotificationRouter.go', error)` and returns. A bad payload, or `router.push` before the navigator is ready, must never become an uncaught error. Also guard `response.notification.request.content.data` against a `null` or non-object value before the cast (`typeof data === 'object' && data !== null ? data : {}`). Confirm in a comment that neither `take` nor `go` is reached by a notification that is merely received, only by a tap or a cold start.
- [X] T007 [P] [US1] In `expo-client/german-world-club/src/hooks/use-unread.ts` harden the received-listener: (a) call `refresh` through a 1-second trailing debounce (a burst of pushes makes one request); (b) catch anything `refresh` throws; (c) change `setUnread(r.unread)` to `setUnread((prev) => (prev === r.unread ? prev : r.unread))` so an unchanged count does not re-render the native tab badge; (d) ignore a response that arrives after unmount (a `cancelled` flag set in the effect cleanup); (e) log `console.log('useUnread: push received')` once per listener call. Keep the `Platform.OS === 'web'` guard and keep `listeners.add(setUnread)` / `publishUnread` unchanged.
- [ ] T008 [US1] **PARTIAL: the `setup.ts` handler now has `handleError` logging; the tab-badge and importance branches wait for the T001 log.** Using `specs/045-expo-push-switch/crash-notes.md` from T001, change the one thing the error points at. Decision table: **error names the tab badge or `NativeTabs`** → in `expo-client/german-world-club/src/app/(member)/_layout.tsx` render `<NativeTabs.Trigger.Badge>` only when `unread > 0` instead of toggling its `hidden` prop; **error is in `expo-notifications` native code** → in `expo-client/german-world-club/src/notifications/setup.ts` wrap the body of `handleNotification` in `try/catch` that returns the same `{ shouldShowBanner: true, shouldShowList: true, shouldPlaySound: false, shouldSetBadge: false }`, and check the Android channel call (`importance`, `vibrationPattern`, `lightColor`) against the SDK 57 docs from T002; **error is in the router** → T006 already covers it; **no error is recoverable from the log** → set `Notifications.AndroidImportance.DEFAULT` back in `setup.ts` as a bisect step and record the result. Write which branch applied, and why, in `crash-notes.md`.
- [ ] T009 [US1] Re-run T001's reproduction on the device after T006–T008 and record the outcome (banner shown, no crash, badge updated) in `crash-notes.md`. If it still crashes, paste the new first error line and stop.

**Checkpoint**: US1 complete. A foreground push is harmless.

---

## Phase 4: User Story 2 — The switch is the SecureStore token, database first (Priority: P1)

**Goal**: Profile → Notifications → "Notifications on this phone" is on exactly when `gwc.push-token` is stored. Turning it on registers with the server and then stores the token. Turning it off disables the row on the server and then clears the token.

**Independent Test**: Switch on → a `push_devices` row for this phone exists with `enabled = true`, and the switch stays on after killing and reopening the app. Switch off → that row has `enabled = false`, no push arrives, and the switch is still off after a restart (the start-up refresh does not turn it back on).

### Implementation for User Story 2

- [X] T010 [US2] In `expo-client/german-world-club/src/notifications/registration.ts`, change `registerThisDevice(locale)` to **save the token to SecureStore only after the server accepts it**: after `await savePushDeviceId(device.id)` add `await savePushToken(token)` (import from `@/session/storage`). Send `enabled: true` in the register body so a previously disabled row is switched back on. Update the doc comment above it to state the order (database, then SecureStore).
- [X] T011 [US2] In the same file add `export async function enableThisDevice(locale: PushLocale): Promise<boolean>`: (1) return `false` if `!pushSupported`; (2) `await ensureAndroidChannel()`; (3) read `Notifications.getPermissionsAsync()`; if not granted and `canAskAgain`, call `requestPermissionsAsync()`; if still not granted return `false` (leaving SecureStore untouched); (4) `await registerThisDevice(locale)` (which now does database then SecureStore); (5) return `true`. Errors propagate to the caller, which logs them.
- [X] T012 [US2] In the same file add `export async function disableThisDevice(): Promise<void>`: read `loadPushDeviceId()`; if there is an id, `await pushApi.devices.patch(id, { enabled: false })` **first**; only then `await clearPushToken()`. Keep the saved device id, because rule 4 uses it to tell "switched off" from "new phone". If the PATCH throws, leave SecureStore as it is and rethrow.
- [X] T013 [US2] In the same file add `export const isPushEnabled = async () => (await loadPushToken()) !== null`, and rewrite `requestAndRegister(locale)` as a thin wrapper that returns `enableThisDevice(locale)` (it is still imported by the settings screen until T015; drop the `savePushAsked` write and the now-unused imports with it).
- [X] T014 [US2] In the same file rewrite the body of `useDeviceRegistration` for design rule 4. On a member session, if `pushSupported`, in one async function: (a) **switch on** (`loadPushToken()` non-null) → `registerThisDevice(locale)` as today, refreshing the row's language and last-seen time on every start and language change; (b) **new phone** (no stored token and `loadPushDeviceId()` is `null`) → when the OS will still ask (`canAskAgain`) or permission is already granted, `enableThisDevice(locale)` once per sign-in using the existing `askedThisSession` ref; (c) **switched off** (no token, device id present) → do nothing, except one reconcile for phones that registered before this feature: if permission is granted, fetch `pushApi.devices.list()` and, only if the row whose id equals `loadPushDeviceId()` has `enabled === true`, call `savePushToken` with the current Expo token (no server write, the row is already on). In the token-rotation listener, call `registerThisDevice` only while the switch is on. Every failure goes to `reportRegistrationFailure`.
- [X] T015 [US2] In `expo-client/german-world-club/src/app/(member)/profile/notifications.tsx` make the "this phone" card read SecureStore only. Remove `device`, `setDevice` and the `pushApi.devices.list()` call from `load`. Add `const [on, setOn] = useState<boolean | null>(null)`, set in `load` from `await isPushEnabled()`; keep `permission` (for `blocked`) and `prefs`. The row becomes `row(t.notifications.thisDevice, null, on === true, setThisPhone)`. `setThisPhone(next)`: if `next && blocked` → `await Linking.openSettings()` and return; if `next` → `await enableThisDevice(locale)`; if `!next` → `await disableThisDevice()`; then `await load()`. Catch and `console.error('NotificationSettings.setThisPhone', e instanceof ApiError ? e.problem : e)`. Keep the `blocked` block with `t.notifications.systemDenied` and the `Linking.openSettings` button exactly as it is. Update the file's doc comment ("the switch reads SecureStore").
- [X] T016 [US2] In the same file, in `load`, after reading the permission: if `isPushEnabled()` is true but the OS permission is not granted, call `clearPushToken()` only (no server call), so the switch can never claim "on" for a phone the OS will not deliver to. Add a comment giving that reason. The row on the server stays enabled; it is harmless, since the OS refuses it, and the member's next switch-on repairs it.

**Checkpoint**: US2 complete. SecureStore is the switch, and the server follows it.

---

## Phase 5: Polish and cross-cutting

- [X] T017 [P] Search `expo-client/german-world-club/src` for other readers of the old behaviour: `grep -rn "requestAndRegister\|registerThisDevice\|loadPushAsked\|devices.list" expo-client/german-world-club/src`. Every remaining caller must follow rules 2 and 4 (no SecureStore write before a successful server call; no auto-registration while off). Fix any that do not.
- [X] T018 Run `npx tsc --noEmit` in `expo-client/german-world-club/` and confirm no error in the files changed above (the server has unrelated pre-existing errors; this workspace should be clean). Run `npx eslint src/notifications src/hooks/use-unread.ts "src/app/(member)/profile/notifications.tsx" src/session` and fix anything it reports, including the no-inline-style rule.
- [ ] T019 Manual verification, recorded in `specs/045-expo-push-switch/verification.md` (create it, with the date and the result of each line; never paste a token, use `tokenPreview` values only). On a physical device, signed in as a member: (1) fresh install, sign in → system prompt → accept → a `push_devices` row appears with `enabled = true` and the Notifications switch is on; (2) kill and reopen → still on, row `last_seen_at` moves; (3) switch off → the row's `enabled` is `false`, the switch is off, a staff push does **not** arrive; (4) kill and reopen → still off, row still `enabled = false`; (5) switch on → row `enabled = true`, a staff push arrives; (6) with the app open, send a push → banner shows, no crash (US1); (7) turn the OS permission off in system settings, open the screen → switch is off; (8) sign out and sign in as another member → the new member is asked and gets their own row.
- [X] T020 [P] In `CLAUDE.md`, in the push-notifications section, add two sentences: the app's notification switch is the presence of `gwc.push-token` in SecureStore, and every change writes the server first and SecureStore second, so a failed call cannot leave the two disagreeing; and a switched-off phone keeps its device id so the start-up refresh does not turn it back on. Say why, in the same style as the neighbouring rules.

---

## Dependencies and execution order

- **Phase 1** first. T001 is manual and gates T008 and T009. T002 is parallel with it.
- **Phase 2** (T003 → T005) blocks US2. T004 is parallel with T003 but must finish before T005 is tested on web.
- **US1** (T006–T009) does not depend on Phase 2. T006 and T007 are different files and run in parallel. T008 needs T001's notes. T009 comes last.
- **US2** (T010–T016) needs Phase 2. T010 → T011 → T012 → T013 → T014 all edit `registration.ts`, so do them in order. T015 and T016 edit `notifications.tsx`, need T011–T013, and run in order with each other.
- **Polish** after the stories being shipped. T017 and T020 are parallel.
- US1 and US2 are independent. Ship US1 alone if the crash is the urgent part.

```
T001 ─┬─ T006 ──┐
T002  └─ T007 ──┴─ T008 → T009                         (US1)
T003,T004 → T005 → T010 → T011 → T012 → T013 → T014
                                   └──────→ T015 → T016   (US2)
                                                      → T017–T020
```

## Parallel example

```text
Together at the start:
  T001  reproduce the crash on a device (manual)
  T002  read the SDK 57 notifications docs
  T003  expo-client/german-world-club/src/session/storage.ts
  T004  expo-client/german-world-club/src/session/storage.web.ts
Then together:
  T006  expo-client/german-world-club/src/notifications/notification-router.tsx
  T007  expo-client/german-world-club/src/hooks/use-unread.ts
```

## Implementation strategy

1. **MVP = Phase 1 + US1** (T001–T009): stop the crash. It touches three small files and needs no data change.
2. **US2** (Phase 2 + T010–T016): the switch. Roll out with T019's checklist, since the order of database and SecureStore writes only shows on a real device.
3. Stop after either checkpoint. Neither leaves the app half-changed.

## Notes

- Total: **20 tasks**. Setup 2, Foundational 3, US1 4, US2 7, Polish 4.
- `use-unread.ts` review result: it needs a change. The received-listener runs `refresh` with no debounce or unmount guard and always sets state, which re-renders the native tab badge even when the count is unchanged. T007 fixes that and T008 decides whether the badge itself needs to change.
- `notification-router.tsx` review result: its handlers only run for a tap or a cold start, so by reading it alone it is not the likely source of a crash on arrival. T006 hardens it anyway, and T001 settles it.
- Open question for the owner: should "off" also disable the server row (design rule 3, which this list assumes), or only clear SecureStore? Without the PATCH, the phone keeps receiving pushes while the switch reads off.
