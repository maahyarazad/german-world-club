---

description: "Task list for feature 046 — Hide this phone from the app's signed-in devices list"
---

# Tasks: Hide This Phone From the Devices List

**Input**: The request to change `expo-client/german-world-club/src/app/(member)/profile/devices.tsx` so that a device whose id is saved as this phone's own record is not shown in the list.

**Prerequisites**: none. There is no spec.md or plan.md. The context below replaces them. The server needs no change.

**Tests**: not requested. Verification is the manual checklist in T006 plus a type check.

## Interpretation (read this first)

"If the deviceId is saved as the record, do not show it" is read as: **the row that stands for the phone you are holding is not listed.** The app cannot compare ids itself, because the server deliberately never sends the device key (`packages/contracts/src/devices.ts`: no device key, token or session id). The one signal it does send is `current: true`, which `server/src/modules/devices/application/list.ts` computes as "this row's session is the one making the request". That is the same phone the app saved its `gwc.device-id` for, so **`device.current` is the rule**. If you meant something else (for example, hide *duplicate* rows for the same phone, or hide rows by another id), stop and say so before running T002.

Two consequences, both handled below:
- **No "Sign out here" row.** Signing out this phone is already on the Profile screen (`src/app/(member)/profile/index.tsx` calls `signOut`), so nothing is lost. `t.devices.signOutHere` and `t.devices.thisDevice` become unused strings.
- **A list that can be empty.** With only this phone signed in, the list has nothing to show. The screen must say so, not render a bare intro line (CLAUDE.md: never nothing and never a false "empty" message while loading; here the data *has* loaded).

## Format: `[ID] [P?] [Story] Description`

- **[P]**: can run in parallel (different files, no dependency on an incomplete task)
- **[Story]**: US1 = the list hides this phone

---

## Phase 1: Setup

- [ ] T001 Read `expo-client/german-world-club/src/app/(member)/profile/devices.tsx` and `expo-client/german-world-club/src/i18n/en.ts` (the `devices:` block, around line 357) and `expo-client/german-world-club/src/i18n/de.ts` (the same block). Confirm `MemberDevice.current` exists in `packages/contracts/src/devices.ts` and that `grep -rn "t.devices.thisDevice\|t.devices.signOutHere" expo-client/german-world-club/src` finds only `devices.tsx`. If either string is used elsewhere, keep it and skip the removals in T005.

---

## Phase 2: User Story 1 — This phone is not listed (Priority: P1) 🎯 MVP

**Goal**: Profile → Devices lists only the *other* phones and browsers signed in to the account, each with its sign-out button.

**Independent Test**: Sign in on the phone and on a browser (or a second phone). Open Profile → Devices on the phone: only the browser appears. Sign out the browser: the screen shows the "no other devices" message. The phone's own sign-out still works from Profile.

- [ ] T002 [US1] In `expo-client/german-world-club/src/app/(member)/profile/devices.tsx`, derive the shown list once, below the `if (!devices) return <Loading />;` line: `const others = devices.filter((device) => !device.current);`, with a comment: this phone is hidden because it is the one in your hand, and its sign-out lives on Profile; the server marks it `current` (the device key itself is never sent). Render `others.map(...)` instead of `devices.map(...)`.
- [ ] T003 [US1] In the same file, remove the now-dead `device.current` branches inside the row: the ` · ${t.devices.thisDevice}` suffix on the label, and the `device.current ? t.devices.signOutHere : t.devices.signOutDevice` choice (use `t.devices.signOutDevice` only). In `end`, remove the `if (device.current) { await signOut(); return; }` block, the `useSession` import and the `const { signOut } = useSession();` line, and fix the comment above it. Row keys, the confirm/cancel buttons and the `ending` state stay as they are.
- [ ] T004 [US1] In the same file, add the empty state: when `others.length === 0`, render `<ThemedText themeColor="textSecondary">{t.devices.noOthers}</ThemedText>` after the intro text, instead of the (empty) row list. Do this only after the `failed` and `!devices` early returns, so a list that has not loaded never shows it.
- [ ] T005 [P] [US1] Add the new string `noOthers` to the `devices:` block in both catalogues, which must keep the same keys (`npm run -w client test:i18n` fails the build otherwise): in `expo-client/german-world-club/src/i18n/en.ts` `noOthers: 'No other phones or browsers are signed in to your account.',` and in `expo-client/german-world-club/src/i18n/de.ts` `noOthers: 'Bei deinem Konto ist kein anderes Smartphone und kein anderer Browser angemeldet.',` (match the formal or informal address the German catalogue already uses in `intro`). Leave `thisDevice` and `signOutHere` in place unless T001 showed nothing else uses them, in which case remove them from both files together.

**Checkpoint**: the screen shows other devices only, with an empty state.

---

## Phase 3: Polish

- [ ] T006 Run `npx tsc --noEmit` and `npx eslint "src/app/(member)/profile/devices.tsx"` in `expo-client/german-world-club/`, and `npm run -w client test:i18n` at the repository root. Then check by hand and note the result under the task: (1) phone + browser signed in → phone shows only the browser; (2) end the browser → empty message appears; (3) the phone's own sign-out on Profile still signs out and removes its push device.

---

## Dependencies and execution order

- T001 first. T002 → T003 → T004 edit the same file, so run them in order. T005 edits different files and runs in parallel with T002–T004. T006 last.

```
T001 → T002 → T003 → T004 ─┐
            T005 (parallel) ┴→ T006
```

## Parallel example

```text
After T001, together:
  T002–T004  expo-client/german-world-club/src/app/(member)/profile/devices.tsx (in order)
  T005       expo-client/german-world-club/src/i18n/en.ts and de.ts
```

## Implementation strategy

One story, one increment: T001–T006 is the MVP. Nothing is half-changed in between except that the new string must land with the screen change (T004 needs T005), so merge them together.

## Notes

- Total: **6 tasks**. Setup 1, US1 4, Polish 1.
- Touches only the app: `devices.tsx`, `en.ts`, `de.ts`. The server list query is unchanged, so the web console's device list still shows the phone.
