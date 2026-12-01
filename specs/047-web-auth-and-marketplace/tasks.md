---

description: "Task list for feature 047 — password visibility toggle, keep-me-signed-in, default routes and marketplace listing pages"
---

# Tasks: Password Toggle, Keep Me Signed In, Default Routes, Marketplace Listing Pages

**Input**: Seven requests, mapped to six user stories below.

| Request | Story |
| --- | --- |
| 6. Threads is the default page after a member signs in (web) / 7. Offers is the default after a merchant signs in (web) | US1 |
| 5. Changing a marketplace listing's photos does not work (web) | US2 |
| 1. Show-password icon in the Expo app: sign-in, registration, password reset | US3 |
| 2. The same in the web app | US4 |
| 3. "Keep me signed in" checkbox on the web, refresh-token behaviour, redirect to sign-in when there is none | US5 |
| 4. A page per marketplace listing with a photo carousel like offers, photos in each row, and the offers fallback image | US6 |

**Prerequisites**: none. There is no spec.md or plan.md; the context below replaces them. Tasks are written for `main` as it is now, and the work should go on a new branch when it starts.

**Tests**: not requested. Verification is the manual check at the end of each story, plus the existing guard suites in the final phase (i18n parity, no hard-coded strings, token check, `tsc`, `eslint`).

## Context the tasks rely on

- **Web client** is `client/` (Vite, React 19, Tailwind with design tokens; `check-tokens` forbids colour literals). Routes are in `client/src/console/routes.tsx`. The post-sign-in home comes from `homeFor()` in `client/src/lib/capabilities.tsx`, which reads `HOME_FOR_KIND` in `packages/contracts/src/capabilities.ts` (`member: '/konsole/mitglied'`, `merchant: '/konsole/merchant'`, and so on). Interface strings live in `client/src/i18n/en.ts` and `de.ts` and must keep the same keys (`npm run -w client test:i18n`); a component must not import a catalogue directly (`useTranslations()`).
- **Expo app** is `expo-client/german-world-club/` (SDK 57, read the SDK 57 docs before using an API). Styles live in `StyleSheet.create`, never inline objects in JSX (an ESLint rule); theme colours go through `useThemedStyles(makeStyles)` or `useTheme()`. Its catalogues are `src/i18n/en.ts` and `de.ts`.
- **Password inputs**: the app uses `TextField` in `expo-client/german-world-club/src/components/ui.tsx` with `secureTextEntry` at `src/app/(public)/sign-in.tsx:100`, `src/app/(public)/register.tsx:103` and `src/app/(public)/reset-password.tsx:147` and `:157`. The web uses `Field` in `client/src/components/ui/Field.tsx` with `type="password"` in `client/src/auth/SignIn.tsx` (~line 134), `client/src/auth/PasswordReset.tsx` and `client/src/onboarding/Register.tsx`.
- **Session cookies** (server): `setAuthCookies` in `server/src/modules/auth/cookies.ts` sets the access cookie (path `/`, 24 h) and the refresh cookie (path `/auth/refresh`, `SameSite=Strict`, 30 days). The browser renews its own session: `client/src/lib/api.ts` answers a 401 `unauthenticated` with one `POST /auth/refresh` and one retry (feature 029). Do not weaken the refresh cookie's narrow path to "fix" a bug.
- **Marketplace**: member browse/compose is `client/src/member/Marketplace.tsx` (rows around line 830, edit flow around lines 330–430, photo upload `uploadAndAttach` around line 59), photo picker `client/src/member/MediaPicker.tsx`. Server routes are in `server/src/modules/marketplace/routes.ts`: `GET /marketplace/listings/:id`, `POST /marketplace/listings/:id/media`, `DELETE /marketplace/listings/:id/media/:assetId`. A `Listing.media` item is a `ListingMedia` (`url`, `posterUrl`, `alt`, `width`, `height`, from `packages/contracts/src/marketplace.ts`); an `OwnListing.media` item is a `MediaItem` with variants (`packages/contracts/src/media.ts`).
- **Offers pieces to reuse**: `client/src/offers/OfferGallery.tsx` (carousel), `OfferPicture.tsx` (16:9 frame with the bundled fallback `OFFER_FALLBACK` from `client/src/offers/frame.ts`), and `OfferDetail.tsx` (page layout and route param handling).
- **Server rules from `CLAUDE.md` that apply**: responses are serialised through Zod and drop undeclared keys, so a new response field must be added to the route schema; queries name their columns (no `SELECT *`); ownership refusals are 404.

## Format: `[ID] [P?] [Story] Description`

- **[P]**: can run in parallel (different files, no dependency on an incomplete task)
- **[Story]**: US1–US6
- Paths are repository-relative.

---

## Phase 1: Setup

- [X] T001 Create a working branch from `main` (`git checkout -b 047-web-auth-and-marketplace`) and confirm `git status` is clean.
- [X] T002 [P] Install the web icon package: `npm install -w client react-icons`. It provides `IoEye` and `IoEyeOff` in `react-icons/io5`, the same Ionicons glyphs the app's `Ionicons` set draws, so the two faces match. Add nothing else.

---

## Phase 2: User Story 1 — Landing pages after sign-in (Priority: P1) 🎯 MVP

**Goal**: A member lands on Threads and a merchant lands on Offers (the club offers list, not "Manage Offers").

**Independent Test**: Sign in as a member: the address is `/konsole/mitglied/threads`. Sign in as a merchant: it is `/konsole/merchant/angebote-entdecken`. Reload `/konsole`: same targets. Staff and partner still land where they did.

- [X] T003 [US1] In `packages/contracts/src/capabilities.ts`, change `HOME_FOR_KIND.member` to `'/konsole/mitglied/threads'` and `HOME_FOR_KIND.merchant` to `'/konsole/merchant/angebote-entdecken'`. Leave `staff` and `partner` as they are. (The merchant route `angebote-entdecken` renders `ClubOffers`, labelled "Offers" in the sidebar; the route `angebote` is "Manage Offers".)
- [X] T004 [US1] Search for anything that assumes the old values: `grep -rn "HOME_FOR_KIND\|homeFor\|/konsole/mitglied'\|/konsole/merchant'" client/src server/src expo-client/german-world-club/src packages/contracts/src`. Check `client/src/member/MemberLayout.tsx` and `client/src/organisation/OrganisationLayout.tsx` (they read the home path, probably to mark the sidebar's home entry active or to build a "back" link) and `client/src/onboarding/Application.tsx`. Fix any that compared a location to the old home path, so the Threads/Offers entries highlight correctly and the logo or "home" link still goes to the new home.
- [X] T005 [US1] Confirm the member index route in `client/src/console/routes.tsx` (the `<Route index element={<MemberMarketplace />} />` at `/konsole/mitglied`) is still reachable from the sidebar, and add nothing else there. The default changes only through `homeFor`; the old index page stays at its own address.

**Checkpoint**: both defaults work. US1 ships alone.

---

## Phase 3: User Story 2 — Changing a listing's photos works on the web (Priority: P1)

**Goal**: A member editing their own listing can add and remove photos and sees the result.

**Independent Test**: Open one of your listings in edit, add a photo, save: the photo appears on the listing. Remove a photo: it disappears and stays gone after reload. A sold or hidden listing refuses with the "not editable" message, not silence.

- [X] T006 [US2] Reproduce and record the failure in `specs/047-web-auth-and-marketplace/photo-notes.md` (create it): in the browser dev tools Network tab, edit a listing, add a photo, save, and note every request in order (`POST /media`, `GET /media/:id` polling, `POST /marketplace/listings/:id/media`, `PATCH /marketplace/listings/:id`) with its status and problem `type`; then remove a photo (`DELETE /marketplace/listings/:id/media/:assetId`). Note also what the page shows. **Stop and ask the owner for the failing request and response if this cannot be run.**
- [X] T007 [US2] Using those notes, find the cause in this order and record which it was. (a) `client/src/member/Marketplace.tsx`: the picker is disabled by `disabled={busy || (editing && !existing?.canEdit)}`; check `canEdit` is really set on the loaded listing (it exists on the wire only because the route schema lists it) and that `setBusy(false)` is reached on every path of `saveEdit`, including the error branches that return early. (b) `uploadAndAttach` (~line 59): the loop that waits for the asset to become `ready` and what it does on `failed` or on timeout. (c) the order in `saveEdit`: photos are attached only after the PATCH succeeds, so a PATCH that fails or is refused 409 means no photo is ever attached; check what a photo-only change sends. (d) the server: `attachMedia` and `detachMedia` in `server/src/modules/marketplace/controller.ts` and `application/media.ts`, for an editable-state check, a media-count limit and the ownership 404. (e) the `existingMedia` list: its items must carry `assetId`, since removal uses it.
- [X] T008 [US2] Fix the cause found in T007 in the file it lives in, with a comment saying why the previous code failed. Keep the 037 rules: attaching or removing a photo does not move `version`, editable states are `draft`, `active` and `expired`, and a failure is logged with `console.error('<Component>.<function>', error instanceof ApiError ? error.problem : error)`. A photo-only edit must work without touching the title or body.
- [X] T009 [US2] If the member cannot tell that a photo failed (the page just does nothing), make the failure visible through the existing `setError(t.memberMarketplace.mediaFailed)` path, and add a retry for the removal as for uploads (`mediaRetry`). Do not add a new catalogue key if an existing one fits; if one is needed, add it to both `client/src/i18n/en.ts` and `de.ts`.

**Checkpoint**: photo changes work. US2 ships alone.

---

## Phase 4: User Story 3 — Show-password icon in the Expo app (Priority: P2)

**Goal**: Every password field on the sign-in, registration and password-reset screens has an eye button that toggles between hidden and shown, drawn with Ionicons in theme colours.

**Independent Test**: On each of the three screens, tap the eye on each password field: the text appears (icon `eye`) and tap again hides it (icon `eye-off`). The icon colour follows light and dark mode. Screen-reader label says "Show password" / "Hide password".

- [X] T010 [US3] In `expo-client/german-world-club/src/components/ui.tsx`, give `TextField` an optional `right?: ReactNode` prop, rendered over the right edge of the input (wrap the `TextInput` in a `View` with `position: 'absolute'` styling in `StyleSheet.create`, and add right padding to the input only when `right` is given so text does not run under the icon). No inline style objects.
- [X] T011 [US3] In the same file add and export `PasswordField`: props are `TextFieldProps` minus `secureTextEntry`; it keeps `const [visible, setVisible] = useState(false)`, passes `secureTextEntry={!visible}` and sets `right` to a `Pressable` (hit slop 12, `accessibilityRole="button"`, `accessibilityLabel` from `t.auth.showPassword` / `t.auth.hidePassword`) containing `<Ionicons name={visible ? 'eye' : 'eye-off'} size={24} color={theme.textSecondary} />`, with `import Ionicons from '@expo/vector-icons/Ionicons'` and the colour from `useTheme()`. When hidden the icon is `eye-off`, when shown it is `eye`. Use `Ionicons`' existing glyphs only.
- [X] T012 [P] [US3] Add the two strings to both catalogues, `expo-client/german-world-club/src/i18n/en.ts` (`showPassword: 'Show password'`, `hidePassword: 'Hide password'`) and `de.ts` (`'Passwort anzeigen'`, `'Passwort verbergen'`), in the block where the sign-in strings live (find it with `grep -n "forgotPassword" src/i18n/en.ts`); if no `auth` block exists, put them in the block that holds the sign-in labels and use that path in T011.
- [X] T013 [US3] Replace the `TextField` that has `secureTextEntry` with `PasswordField` (keep every other prop) in `expo-client/german-world-club/src/app/(public)/sign-in.tsx` (~line 100), `src/app/(public)/register.tsx` (~line 103) and `src/app/(public)/reset-password.tsx` (the two fields at ~lines 147 and 157, each with its own toggle). Check the file for a confirm-password field on register and convert it too.
- [X] T014 [US3] Run `npx tsc --noEmit` and `npx eslint src/components/ui.tsx "src/app/(public)"` in `expo-client/german-world-club/`, then check the three screens by hand in light and dark mode.

**Checkpoint**: US3 done.

---

## Phase 5: User Story 4 — Show-password icon on the web (Priority: P2)

**Goal**: The same eye toggle on the web sign-in, registration and password-reset forms, with the same icons.

**Independent Test**: On `/konsole/anmelden`, `/konsole/registrieren` and `/konsole/passwort` (both steps) every password field has a button that shows and hides the text, reachable by keyboard, announced as pressed or not.

- [X] T015 [US4] In `client/src/components/ui/Field.tsx` add an optional `trailing?: ReactNode` prop that is rendered inside a `relative` wrapper around the `<input>`, positioned at the right edge (Tailwind: `absolute inset-y-0 right-0 flex items-center pr-3`), and add `pr-10` to the input only when `trailing` is given. No colour literals.
- [X] T016 [US4] Create `client/src/components/ui/PasswordField.tsx`: it takes `FieldProps` without `type`, keeps `visible` state, renders `Field` with `type={visible ? 'text' : 'password'}` and `trailing` set to a `<button type="button" aria-pressed={visible} aria-label={visible ? t.common.hidePassword : t.common.showPassword}>` holding `<IoEye />` when `visible` and `<IoEyeOff />` when hidden (`import { IoEye, IoEyeOff } from 'react-icons/io5'`), `className="text-text-muted hover:text-text focus-visible:outline-2 ..."`, icon `size={20}` and `aria-hidden`. Use the same hidden-shows-`eye-off` rule as the app. Read strings through `useTranslations()`.
- [X] T017 [P] [US4] Add `showPassword` and `hidePassword` to the shared block of both `client/src/i18n/en.ts` and `client/src/i18n/de.ts` (English and German wording as in T012), under the key path used in T016 (`common` if it exists; otherwise the block holding the sign-in strings).
- [X] T018 [US4] Replace `<Field type="password" …>` with `<PasswordField …>` in `client/src/auth/SignIn.tsx`, `client/src/auth/PasswordReset.tsx` (the new-password and confirm fields) and `client/src/onboarding/Register.tsx` (password and confirm), keeping `name`, `autoComplete`, `value`, `onChange` and `error`.
- [X] T019 [US4] Run `npm run -w client lint`, `npm run -w client test:i18n` and the client type check (`npx tsc --noEmit -p client`), then check the three pages by hand with the keyboard (Tab to the button, Space or Enter toggles).

**Checkpoint**: US4 done.

---

## Phase 6: User Story 5 — Keep me signed in, and renewal that works (Priority: P2)

**Goal**: The web sign-in has a "Keep me signed in" checkbox. Checked: the session survives closing the browser (30 days, renewed from the refresh cookie). Unchecked: the session ends when the browser closes. In both cases an expired access token is renewed without a sign-in while a refresh cookie exists, and with no refresh cookie the console goes to sign-in.

**Independent Test**: (1) Check the box, sign in, delete the access cookie in dev tools, reload `/konsole/mitglied/threads`: the page loads signed in and a new access cookie appears. (2) Delete both cookies, reload: you land on `/konsole/anmelden`. (3) Sign in unchecked, close and reopen the browser: signed out. Checked: still signed in.

- [X] T020 [US5] Reproduce the renewal bug before changing anything and write it in `specs/047-web-auth-and-marketplace/session-notes.md` (create it): sign in on the web, delete only the access cookie (`gwc_access` or whatever `COOKIES.access` is in `packages/contracts/src/auth.ts`) in dev tools, reload a console page, and record the requests in order (`GET` that 401s, `POST /auth/refresh` status, retried `GET`) and what the page shows. Then repeat with the refresh cookie also deleted. The mechanism is the client's `refreshSession` in `client/src/lib/api.ts` (feature 029), not a server middleware: the refresh cookie travels only to `/auth/refresh`, so an ordinary route never sees it. **Stop and ask the owner for the failing request if this cannot be run.**
- [X] T021 [US5] From the notes, fix the point where renewal breaks, in the file it lives in. Check in this order: (a) the capabilities fetch in `client/src/lib/capabilities.tsx` goes through the same request function that refreshes on a 401, and not around it; (b) the `isExpiredAccess` helper in `client/src/lib/api.ts` (~line 232) matches the problem `type` the server sends for a missing or expired access cookie in `server/src/plugins/10-auth.ts` (around line 307, where a request without the access cookie returns `null`); (c) the 24-hour `maxAge` on the access cookie is not shorter than the token's own expiry, so the cookie is not dropped early; (d) `recentlyRefreshed()` (the `gwc.refreshedAt` shortcut) does not make a tab skip a refresh it actually needs, for example when the access cookie is gone. Keep the three rules: one refresh at a time, tabs take turns, only for `unauthenticated`. If the cause is that the server answers a missing access cookie with a problem type the client does not treat as renewable, fix the server's answer to `unauthenticated` rather than widening what the client renews.
- [X] T022 [US5] Add `keepSignedIn: z.boolean().optional()` to `signInRequestSchema` in `packages/contracts/src/auth.ts` with a comment: web only; absent means "keep" so existing clients and the app behave as before.
- [X] T023 [US5] In `server/src/modules/auth/cookies.ts` give `setAuthCookies` a `persistent` option (default `true`). When `false`, set both the access and the refresh cookie **without `maxAge`** (a browser session cookie). When `true`, keep today's lifetimes. Also set or clear a small companion cookie `COOKIES.keep` (add the name to `packages/contracts/src/auth.ts`; httpOnly, `SameSite=Strict`, path `/auth/refresh`, same persistence rule, value `1`) so that `POST /auth/refresh`, which rotates both cookies, knows which kind of session it is renewing. It carries no credential.
- [X] T024 [US5] In `server/src/modules/auth/controller.ts`, pass `persistent: body.keepSignedIn !== false` to `setAuthCookies` on the web sign-in (and on onboarding's mobile verification, which also opens a browser session, with `true`), and in the refresh handler (~line 128) pass `persistent: request.cookies?.[COOKIES.keep] === '1'` when the refresh token came from the cookie. A refresh with no keep cookie renews a session cookie as a session cookie. Do not change the refresh token's database expiry rules.
- [X] T025 [US5] In `client/src/auth/SignIn.tsx` add a checkbox "Keep me signed in" (`useState(false)`), rendered under the password field with a native `<input type="checkbox" id=…>` and a `<label htmlFor>`, token-coloured classes only. Send `keepSignedIn` in the `post('/auth/sign-in', { email, password, keepSignedIn })` body. Add `keepSignedIn: 'Keep me signed in'` / `'Angemeldet bleiben'` to the `signIn` block of both `client/src/i18n/en.ts` and `de.ts`.
- [X] T026 [US5] Make "no refresh cookie means the sign-in page" certain. In `client/src/lib/capabilities.tsx` confirm that a 401 which the refresh could not renew ends in `STATUS.ANONYMOUS`, and in `client/src/console/routes.tsx` that every protected layout (`/konsole/admin`, `/konsole/mitglied`, `/konsole/merchant`, `/konsole/partner`) redirects an anonymous visitor to `/konsole/anmelden` (the `Navigate` at ~line 155 does this for one guard; check the others). Fix any route that renders a blank or "not available" page for an anonymous visitor, and make a request that fails with 401 *after* the console was already open (the session ended in another tab) move to sign-in too, not just the first load. Keep `gwc.refreshedAt` out of this decision.
- [X] T027 [US5] Run `npx tsc --noEmit` in `server/` (no test run is requested) and confirm no new error in `cookies.ts` or `controller.ts` against the list that was already failing, then do the three-part manual check above.

**Checkpoint**: US5 done.

---

## Phase 7: User Story 6 — A page for every marketplace listing (Priority: P3)

**Goal**: Each marketplace listing has its own page with a photo carousel like an offer's, every row in the web marketplace shows its photo between the title and the description, and a listing without a photo shows the offers fallback image.

**Independent Test**: Open the marketplace: every row has a picture (the fallback for listings with none) between title and description, and its title opens `/konsole/mitglied/marktplatz/<id>`. That page shows the title, a carousel of all photos (a single image shows no arrows), the details and the contact options. A listing without photos shows the fallback, not a gap. Another member's hidden or removed listing gives the same "not available" as an unknown id.

- [X] T028 [US6] Check whether the browse response already carries media: read `server/src/modules/marketplace/application/browse.ts` and the browse route's response schema in `server/src/modules/marketplace/routes.ts` (`GET /marketplace/listings`). If each listing in the list already has `media` with `url`, `alt`, `width`, `height` for at least the first ready item, note it and skip T029. If it does not, do T029.
- [X] T029 [US6] **(Done differently: browse already carries media; the own-listings list `GET /marketplace/mine` did not, so `controller.mine` now attaches it.)** (Only if T028 says the list carries no media.) Add the leading image to each browse row: extend the query in `browse.ts` to select, per listing, the first media item whose asset is `ready` (the same rule as `LEAD_OFFER_ASSET` in `server/src/modules/offers/application/offer.ts`, so "first" means the same thing in both places), naming its columns, and add `media` to the list item in the Zod response schema in `routes.ts` (undeclared keys are dropped). Never return the original upload, only derivatives at declared breakpoints. Return `media: []` when there is none; do not invent a stand-in on the server (the clients draw the fallback).
- [X] T030 [US6] **(Done differently: the wire media is already `MediaItem[]`, so no adapter; `member/listing-media.ts` has `mediaOf`/`leadMedia` helpers only.)** Add the adapter `client/src/member/listing-media.ts` exporting `toMediaItem(media: ListingMedia): MediaItem`, built from the shapes in `packages/contracts/src/marketplace.ts` and `packages/contracts/src/media.ts` (read both first), so `OfferPicture` and `OfferGallery` can draw a listing's photos without being changed. Also export `leadMedia(listing)` returning the first item or `null`. If `OfferGallery`'s props turn out to require fields a listing photo cannot supply, add the smallest optional field to the gallery instead of copying the component.
- [X] T031 [US6] Create `client/src/member/ListingDetail.tsx`, modelled on `client/src/offers/OfferDetail.tsx` (read it first for the loading, not-found and layout pattern): read `:id` with `useParams`, `get('/marketplace/listings/${id}')` (a `Listing`), show `PageLoader` while loading, a "not available" state on 404, and then the title, category and mode, the owner's display name, `OfferGallery` fed with `listing.media.map(toMediaItem)` (and the fallback frame via `OfferPicture` when there is none), the body, the category details, and the existing request/contact controls that `client/src/member/ListingRequest.tsx` already provides. Failures go to `console.error('ListingDetail.load', …)`. Add the strings it needs to both catalogues' `memberMarketplace` block (parity is enforced).
- [X] T032 [US6] Register the route in `client/src/console/routes.tsx` inside the `/konsole/mitglied` group: `<Route path="marktplatz/:id" element={<ListingDetail />} />`, next to `angebote/:id`. Add the import. Do not change the member index route.
- [X] T033 [US6] In `client/src/member/Marketplace.tsx`, change each browse row (the `<li>` around line 831): make the title a `Link` to `/konsole/mitglied/marktplatz/${listing.id}` (import `Link` from `react-router`), and render `<OfferPicture item={leadMedia(listing)} maxWidth={480} />` **between the title and the description**, in the same 16:9 frame the offers list uses, with `className="my-3"`. `OfferPicture` already draws the offers fallback image when the item is `null` or fails to load, which satisfies "use the same fallback as offers". Do the same for the rows in `client/src/member/MyListings.tsx` (the member's own listings), using the `OwnListing.media` items directly (they are already `MediaItem`s).
- [ ] T034 [US6] **(Manual check, not done.)** Check by hand: a listing with several photos (arrows and swipe work, as on an offer), one photo (no arrows), none (fallback in the row and on the page), a failed image URL (fallback), and a listing that is hidden by staff (the page answers like an unknown id).

**Checkpoint**: US6 done. The Expo app already has a listing detail screen (`expo-client/german-world-club/src/components/listing-detail.tsx`); this story is the web only.

---

## Phase 8: Polish and cross-cutting

- [X] T035 [P] Run `npm run -w client lint`, `npm run -w client test:i18n` and `npx tsc --noEmit` in `client/`, `server/` and `expo-client/german-world-club/`, and fix anything introduced by these tasks (the server and the app have errors that were already there; compare against `git stash` if unsure).
- [X] T036 [P] Add the new rules to `CLAUDE.md`, in the style of the neighbouring entries, saying why: the post-sign-in homes are Threads and club Offers; the web session is a session cookie unless "Keep me signed in" is ticked, and the `keep` cookie is how a refresh knows which; the listing page and rows reuse `OfferPicture`/`OfferGallery` so the fallback image cannot drift between offers and listings.
- [ ] T037 Commit per story (US1, US2, US3, US4, US5, US6) so each can be reverted alone, and open one pull request from `047-web-auth-and-marketplace`.

---

## Dependencies and execution order

- **Phase 1** first. **US1** and **US2** have no dependencies and can start straight after it.
- **US3** (app) and **US4** (web) are independent of each other and of US1/US2. Within US3, T010 → T011 → T013; T012 is parallel. Within US4, T015 → T016 → T018; T017 is parallel; T016 needs T002.
- **US5**: T020 → T021 (diagnosis and fix) is independent of T022 → T023 → T024 → T025 (the checkbox), which are sequential because they share the cookie and controller files. T026 needs both. T025 needs T022.
- **US6**: T028 → (T029) → T030 → T031 → T032 → T033. T030 needs T028's result. T034 last.
- **Polish** after the stories being shipped.
- Stories touching the same file: `client/src/auth/SignIn.tsx` (US4 and US5, do US4 first), `client/src/i18n/en.ts` and `de.ts` (US4, US5, US6), `client/src/console/routes.tsx` (US5 T026 and US6 T032). Do not run those in parallel.

```
T001,T002 ─┬─ US1 (T003→T005)
           ├─ US2 (T006→T009)
           ├─ US3 (T010→T011→T013→T014; T012 ∥)
           ├─ US4 (T015→T016→T018→T019; T017 ∥)
           ├─ US5 (T020→T021 ∥ T022→T023→T024→T025 → T026 → T027)
           └─ US6 (T028→T029?→T030→T031→T032→T033→T034)
                                                  → T035–T037
```

## Parallel example

```text
Together after setup, on different files and by different people if you like:
  US1  packages/contracts/src/capabilities.ts
  US3  expo-client/german-world-club/src/components/ui.tsx
  US4  client/src/components/ui/Field.tsx
  US2  client/src/member/Marketplace.tsx (diagnosis first)
```

## Implementation strategy

1. **MVP = US1** (T001–T005): two one-line changes plus the check for anything that assumed the old paths. Ship it first.
2. **US2** next: it is a bug that blocks a feature already shipped, and its diagnosis (T006) needs the owner's browser.
3. **US3 and US4** together (the same feature on two faces), then **US5** (touches the server and the contract, so review it separately), then **US6** (the largest, and the only one that may need a server change).
4. Stop after any checkpoint. Each story leaves the product working.

## Notes

- Total: **37 tasks**. Setup 2, US1 3, US2 4, US3 5, US4 5, US5 8, US6 7, Polish 3.
- Assumptions to confirm: (1) "Offers" for a merchant means the club offers list (`angebote-entdecken`), because "Manage Offers" is a separate tab; (2) when the checkbox is absent (the app, older clients) the session stays persistent as today; (3) the eye button shows the **state**: `eye-off` while the text is hidden, `eye` while shown; (4) request 4's listing page is web-only because the app already has one.
- US2 and the renewal part of US5 are bug fixes with no known cause yet; T006/T007 and T020/T021 exist to find it. If a reproduction is not possible, those stories stop at the diagnosis task.
