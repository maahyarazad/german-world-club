---

description: "Task list for Looping video, and the marketplace in the offers' grid (feature 051)"
---

# Tasks: Looping video, and the marketplace in the offers' grid

**Input**: `/specs/051-looping-video-and-marketplace-grid/` — [spec.md](./spec.md), [plan.md](./plan.md)

**Branch**: stay on `050-city-subscription` (requested). Do not create a branch.

**Tests**: Included. CLAUDE.md requires each rule to have an automated check with a counter-assertion
(a test that would still pass if the feature did nothing is not a test). The app has no test runner, so
its rules are checked by a source-reading test under `client/tests/assets/` (T028).

**Format**: `[ID] [P?] [Story] Description` — `[P]` = a different file from every other open task and no
dependency on an unfinished one.

## Conventions every task relies on (so you need no other context)

- **Commands** run from the repo root `/Users/germanworldclub/Documents/sample-app`:
  `npm run -w client test -- <path>` (vitest), `npm run -w client lint`, `npm run -w client test:i18n`,
  `npm run -w client test:tokens`, `npm run typecheck` (contracts + server + client + app),
  `npm run -w @gwc/contracts test`, `npm run -w @gwc/server test -- <path>` (SQL suites **skip** without a
  database and say so; say so in your report, do not call a skipped suite passed),
  `npm run lint --workspace expo-client/german-world-club`.
- **jsdom has none of**: `HTMLMediaElement.play/pause` (they exist but log "not implemented": spy on them
  with `vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined)` and `'pause'`),
  `IntersectionObserver`, `matchMedia`, layout. Components call these defensively and tests stub them
  (`vi.stubGlobal`, and `vi.unstubAllGlobals()` in `afterEach`, as `client/tests/offers/gallery.test.tsx` does).
- **Web style**: Tailwind 4 classes; no colour literals (`check-tokens`); strings through `useTranslations()`.
- **App style**: styles only in `StyleSheet.create` (an inline style object is an ESLint error); theme
  colours via `useThemedStyles(makeStyles)`; prop-dependent sizes via a small `useMemo(() => makeX(...))` sheet.
- **A catch logs**, it does not store: `console.error('<Component>.<function>', error)`.
- **The Expo docs have changed** (the app's `AGENTS.md`): the prop and event names used below were read from
  the installed `expo-video` 57.0.4 typings in `node_modules/expo-video/build/*.d.ts`. If a name does not
  type-check, read that file or <https://docs.expo.dev/versions/v57.0.0/sdk/video/>; do not guess.

---

## Phase 1: Setup

- [X] T001 Record the baseline before changing anything: from the repo root run `npm run typecheck`, then
  `npm run -w client test -- tests/offers tests/member tests/i18n.test.ts tests/i18n-parity.test.ts` and
  `npm run -w client lint`. Note any failure that exists **before** this feature (so it is not blamed on it).
  No file changes.

---

## Phase 2: Foundational (blocks every user story)

**⚠️ CRITICAL**: T002 (the shared helper) and T006 (the web component) are used by every story.

- [X] T002 [P] Add `playableVideoOf` to `packages/contracts/src/media.ts` and test it in
  `packages/contracts/src/media.test.ts`.
  - Signature: `export function playableVideoOf(item: Pick<MediaItem, 'kind' | 'variants'>): MediaItem['variants'][number] | null`.
    Returns the variant whose `variant === 'video'` when `item.kind === 'video'`, else `null`. It never
    returns `posterUrl` or any image variant (the poster is deliberately kept out of `variants`; keep it so).
  - Doc comment, why: "the one rule for which file of a video is playable; the web gallery, the app and
    any later surface import it instead of each writing `variants.find(...)` (Constitution I)".
  - Tests (add to the existing file's style): an image item → `null`; a video with a `video`/`webm`
    variant → that variant (url preserved); a video whose only content is `posterUrl` (still processing or
    no derivative) → `null`; a video whose `variants` hold only a `thumb` image variant and whose `posterUrl` is set → `null`
    (counter-assertion: neither a poster nor an image variant is a playable source).
  - Run `npm run -w @gwc/contracts test` and `npm run typecheck`.

- [X] T003 [P] Extend `seedReadyAsset` in `server/tests/offers/helpers.ts` with an optional
  `playable?: boolean` (default `false`, so every existing suite keeps its exact variants). When `true`
  and `kind === 'video'`, also insert one `asset_variants` row `(asset_id, 'video'::asset_variant, 'webm',
  1280, 720, 5000, 'test/<id>-video')` next to the existing poster row (copy the column list and cast
  style of the existing `INSERT INTO asset_variants` in that function; give the new row its own
  `storage_key` so any uniqueness constraint holds). Update the function's doc comment to say what
  `playable` adds and why it is opt-in.

- [X] T004 (written; **not executed**: no PostgreSQL in this environment, the suite skipped. The `video` variant
  is delivered by `loadMediaItems` in `media/application/media-items.ts`, read and confirmed, but the test itself
  has not run: run it where a database exists.) Pin that the offers payloads carry the playable file, in `server/tests/offers/main-media.test.ts`,
  in the existing test `'lets a video lead, and the card then shows its still picture'` (or a sibling next
  to it): seed the video with `playable: true` (T003), then assert on the list's `items[0].thumbnail` that
  `variants` contains `{ variant: 'video', format: 'webm' }` with a non-empty `url`, **and** that
  `posterUrl` is still set, **and** that no variant is named `poster` (counter-assertion: the poster stays
  out of `variants`). Also assert the same `video` variant on the detail's `media[0]`. Run
  `npm run -w @gwc/server test -- tests/offers/main-media.test.ts` (needs a database; report a skip honestly).
  Depends on T003.

- [X] T005 (written; **not executed**: no PostgreSQL and the suite is also `skipIf(!hasVideoPipeline)`. `mediaForListings`
  pushes every non-poster variant into `variants`, read and confirmed; run the test where a database exists.)
  [P] Pin it for listings in `server/tests/marketplace/media.test.ts`, inside
  `'carries one video, and the index renders its poster'` (it already runs a real transcode and is
  `skipIf(!hasVideoPipeline)`): after the existing assertions add, for `fetchListing()`'s `media[0]`,
  `expect(variantNames).toContain('video')` and that the `video` variant's `format` is `'webm'`; then also
  `GET /marketplace/listings` (the browse list; use `app.inject` with `owner.headers` as `fetchListing`
  does and find the item by `id === listingId`; if the owner's own listing is not in their browse list,
  create a second member with `poster(app)` from `./helpers.ts` and browse as them) and assert the same
  on that item's `media[0]`. Update the test's comment: the poster is the first paint, no longer "so a
  browse page never autoplays". Run `npm run -w @gwc/server test -- tests/marketplace/media.test.ts`.

- [X] T006 Create `client/src/components/ui/LoopingVideo.tsx` (web), default and named export.
  - Props: `src: string` (the `video` variant's url), `poster?: string | null`, `label: string` (the
    item's `alt`), `width: number`, `height: number` (the source's own, Principle VI), `active?: boolean`
    (default `true`), `eager?: boolean`, `className?: string`, `onUnplayable?: () => void`.
  - Renders one `<video>` with: `src`, `poster` (when given), `width`, `height`, `muted`, `loop`,
    `playsInline`, `preload={eager ? 'auto' : 'metadata'}`, `disablePictureInPicture`,
    `disableRemotePlayback`, `tabIndex={-1}`, `aria-label={label}`, `className`, `onError={() => onUnplayable?.()}`.
    **No `controls` attribute and no `autoPlay` attribute.** (If the repo's ESLint has
    `jsx-a11y/media-has-caption`, disable it on that line with the reason: a muted loop with no speech.)
  - Playing is an effect on a ref: play iff `active && onScreen && !reducedMotion`, else `pause()`; pause on
    unmount. `onScreen` comes from an `IntersectionObserver` on the element (threshold `0.25`, disconnect on
    cleanup) and is `true` when `typeof IntersectionObserver === 'undefined'`. `reducedMotion` follows
    `window.matchMedia('(prefers-reduced-motion: reduce)')` including its `change` event, called
    defensively (`typeof window.matchMedia === 'function'`), as `OfferGallery`'s `reducedMotion()` does.
  - `el.play()` returns a promise in browsers: ignore a rejection named `AbortError`, otherwise
    `console.error('LoopingVideo.play', error)` (autoplay can be refused, e.g. low-power mode; the poster stays).
  - Doc comment, why: it is the only place the web draws an ambient video, so "muted, looping, no controls,
    only while visible, still under reduced motion" is decided once; Threads' `MediaGrid` is deliberately not
    on it yet.

- [X] T007 Test `LoopingVideo` in `client/tests/components/looping-video.test.tsx` (new). Spy `play`/`pause`
  (see Conventions). Cases, each with its counter-assertion:
  1. renders a `<video>` with `loop === true`, `muted === true`, `playsInline`, **no `controls` attribute**
     (`getAttribute('controls')` is `null`) and `poster`/`width`/`height` as given — counter: it renders
     nothing but a `<video>` (no button: `queryAllByRole('button')` is empty).
  2. plays when `active` (spy called) and pauses when `active` becomes `false` on rerender — counter: it did
     not call `play` while `active` was `false`.
  3. with a stubbed `IntersectionObserver` whose callback reports `isIntersecting: false` it does not play;
     reporting `true` it plays; it disconnects on unmount.
  4. with `matchMedia` stubbed to `matches: true` it never plays — counter: with `matches: false` it does.
  5. firing `error` on the element calls `onUnplayable` once.
  6. a rejected `play()` with `{ name: 'AbortError' }` logs nothing; any other rejection calls
     `console.error` with `'LoopingVideo.play'` (spy on `console.error`).
  7. `await expectNoA11yViolations(container)` from `../setup`. If axe's `video-caption` flags the muted
     loop, disable only that rule for this assertion with a comment (a loop with no speech has nothing to
     caption; do not add a fake `<track>`).
  Depends on T006.

**Checkpoint**: the helper, the component, and the proof that the server already sends the file.

---

## Phase 3: User Story 1 — Offers play their video, web (Priority: P1) 🎯 MVP

**Goal**: an offer's video plays on its list card and on its page, muted, looping, with no controls.

**Independent Test**: serve an offer with a video as its first media; the Offers list card and the offer
page each contain a `<video loop muted>` with no `controls`, no ▶; an image-led offer still shows only an `<img>`.

- [X] T008 [US1] In `client/src/offers/OfferPicture.tsx` add two props: `playVideo?: boolean` (default
  `false`) and `active?: boolean` (default `true`). When `playVideo` and `item` and
  `playableVideoOf(item)` (from `@gwc/contracts/media`, T002) is non-null and this asset has not failed to
  play, render `<LoopingVideo src={video.url} poster={item.posterUrl} label={item.alt} width={item.width}
  height={item.height} active={active} eager={eager} className="h-full w-full object-cover"
  onUnplayable={() => setFailedVideo(item.assetId)} />` **inside the existing frame `<div>`** (keep
  `data-aspect`, `OFFER_FRAME_STYLE`, `rounded-card`, `bg-surface`, the caller's `className`). Remember
  the failure per asset in a second state, `failedVideo`, exactly as `failedAsset` is remembered, so a
  recycled card is tried afresh; after a failure the existing still path renders (poster `<img>`, and its
  own `onError` still falls back to the club picture). With `playVideo` false, or an image, or a video
  with no playable variant, the output is **byte-for-byte what it is today**. A video is only drawn when it
  also has a still (`src` non-empty): the server always makes a poster; document that invariant in the
  comment. Update the component's doc comment (a video may now play; why it is opt-in: editors and "My
  listings" keep stills).

- [X] T009 [US1] In `client/src/offers/Offers.tsx` pass `playVideo` to the card's picture:
  `<OfferPicture item={offer.thumbnail} maxWidth={400} playVideo />`. Update the JSX comment above it.

- [X] T010 [US1] Rewrite the slide body of `client/src/offers/OfferGallery.tsx`:
  - delete the `playing` state, every `setPlaying(...)` call (in `setCurrent` and in the "first item
    changed" effect), the `source` / `isPlaying` locals, the `<video ... controls>` branch and the ▶
    `<button>`;
  - each slide renders `<OfferPicture item={m} maxWidth={1200} eager={i === 0} playVideo active={i === current}
    className="rounded-none" />` (so only the current slide plays, and a slide that is paged away stops);
  - `useTranslations` stays (slide labels, region, buttons); `t.clubOffers.gallery.play` is no longer used;
  - rewrite the doc comment sentence "A video shows its still picture and plays muted only when asked, and
    leaving its slide stops it" to say a video plays by itself, muted and looping, only on the current slide.
  Keep paging, dots, arrow keys, `renderAction` and the `total === 0` fallback untouched.

- [X] T011 [US1] Delete the now-unused `play` key from the `clubOffers.gallery` object in
  `client/src/i18n/de.ts` (`play: 'Video abspielen'`, ~line 661) **and** `client/src/i18n/en.ts`
  (`play: 'Play video'`, ~line 669) in the same change; leave `memberThreads.playVideo` (Threads still uses it).
  Run `npm run -w client test:i18n` and `npm run typecheck`.

- [X] T012 [P] [US1] Extend `client/tests/offers/picture.test.tsx` (`OfferPicture`): keep the existing
  `'shows a video through its still picture'` test unchanged (it is the counter-assertion that the default
  is still a still). Add: with `playVideo`, a video item that has a `video` variant renders a `<video>`
  (muted, loop, no controls, `poster` = `posterUrl`) and no `<img>` of the poster; with `playVideo` an
  **image** item still renders an `<img>` and no `<video>`; with `playVideo` and a video that has **no**
  playable variant it renders the poster `<img>`; after `fireEvent.error` on the `<video>` it renders the poster
  `<img>` (not the fallback) and a later error on that `<img>` shows the fallback; a different `assetId` is
  tried afresh (`rerender`). The frame still has `data-aspect="16/9"` in every case.

- [X] T013 [P] [US1] Rewrite the video test in `client/tests/offers/gallery.test.tsx` (currently
  `'shows a video as its still picture and plays it muted only when asked, and stops it on leaving'`):
  - a video slide renders a `<video>` with `loop`, `muted`, `src` = its `video` variant url, `poster` =
    `posterUrl`, and **no** `controls`; there is **no** button named `de.clubOffers.gallery.play` (the key is
    gone, so assert on the absence of any `button` whose accessible name contains `play`/`abspielen`);
  - spy `play`/`pause`: with `[video(1), image(2)]` slide 1 is playing; after clicking Next, `pause` was called
    for it and the image slide has no `<video>`; after Previous, it plays again (counter-assertion to the old
    "does not resume by itself");
  - an image-only gallery has no `<video>` at all;
  - the existing paging, dots, keyboard, reduced-motion-scroll, `renderAction` and 16:9 tests stay green.
  Update the file's header comment where it says a video "plays muted only when asked".

- [X] T014 [P] [US1] Extend `client/tests/offers/list-picture.test.tsx`: (a) an offers list whose card
  `thumbnail` is a video (build one beside `photo(n)`, with a `video` variant and a `posterUrl`) renders
  `li video` with `loop`/`muted`, no `controls`, and no ▶ (`li` text does not contain `▶`); (b) the same page
  with an image thumbnail renders `li img` and **no** `li video` (counter); (c) the offer page for an offer
  whose `media[0]` is that video renders a `<video>` with the same attributes (follow the existing `open(...)`
  calls for the detail route). Then run `client/tests/offers/staff-main-media.test.tsx` and fix any step that
  clicked a play button (it should not have; if it did, replace the click by asserting the `<video>`).

- [X] T015 [US1] (done; **baseline caveat**: client tests 116/116 pass, `tsc` is 0 errors on contracts, client and the app, and every file this feature touched is lint-clean. But `npm run -w client lint` still fails on 38 files that predate it (e.g. `react-hooks/set-state-in-effect` in `ReportView.tsx`), and root `npm run typecheck` stops at the server step with 1,166 errors in `server/src/**` and `server/tests/**` (Fastify type augmentation not loading), none in this feature's files. So "all green" holds for what this feature changed, not for the repo.) Run `npm run -w client test -- tests/offers tests/components tests/member/offers.test.tsx`,
  `npm run -w client lint` and `npm run typecheck`. All green before moving on.

**Checkpoint**: User Story 1 works and is testable on its own. **MVP.**

---

## Phase 4: User Story 2 — Marketplace listings play their video, web (Priority: P1)

**Goal**: the Marketplace list card and the listing page play a listing's video.

**Independent Test**: a listing whose `media[0]` is a video shows a looping, control-less `<video>` in the
list and on its page; a photo listing still shows an `<img>`.

- [X] T016 [US2] In `client/src/member/Marketplace.tsx`, in the browse list, pass `playVideo` to the
  picture: `<OfferPicture item={leadMedia(listing)} maxWidth={480} playVideo className={...} />` (keep the
  existing `className` for now; US3 replaces that line). Update the JSX comment above it. Do **not** touch
  `MyListings.tsx` (it stays a still) or the compose form's 160 px thumbnails (`smallestUrl(m, 160)`).
  The listing page (`client/src/member/ListingDetail.tsx`) needs no edit: it renders `OfferGallery`, which
  T010 already made play; verify that by reading it.

- [X] T017 [US2] Add `client/tests/member/marketplace-video.test.tsx` (new). Copy the harness of
  `tests/member/marketplace.test.tsx` (`renderConsole`, `mockCapabilityFetch`, `memberSnapshot`, the
  `/marketplace/categories`, `/marketplace/listings`, `/marketplace/terms` routes) and the listing fixture
  shape of `tests/member/marketplace-search.test.tsx`; give the listings a `media` array of **`MediaItem`s**
  (not the shared `ListingMedia` type; cast as `marketplace-search` does). Cases: (a) a listing whose
  `media[0]` is a video → its list card contains a `<video>` with `loop`/`muted`, no `controls`, no ▶;
  (b) a photo listing → `img`, no `video` (counter); (c) the page `/konsole/mitglied/marktplatz/:id`
  (route key `/marketplace/listings/<id>`, as `list-picture.test.tsx` keys the offer page) for the video
  listing renders a `<video>` too. Spy `play`/`pause` in `beforeEach`.

**Checkpoint**: Stories 1 and 2 both work.

---

## Phase 5: User Story 3 — The Marketplace list is the offers' grid, web (Priority: P2)

**Goal**: the browse list uses the Offers list's grid and card shape.

**Independent Test**: with three listings the `<ul>` has the same grid classes as the Offers list, each card
begins with the full-width 16:9 picture, and "Send request" is outside every link.

- [X] T018 [US3] Define the grid once. In `client/src/offers/frame.ts` add
  `export const OFFER_GRID = 'grid gap-4 sm:grid-cols-2 lg:grid-cols-3'` with a comment: the Offers list and
  the Marketplace list share it, so one definition changes both (same reason `OFFER_FRAME_STYLE` is there).
  In `client/src/offers/Offers.tsx` replace the literal class string on the list `<ul>` with
  `className={OFFER_GRID}` (import it next to `OfferPicture`). No visual change to Offers.

- [X] T019 [US3] In `client/src/member/Marketplace.tsx` replace the browse list block (the
  `<ul className="flex flex-col gap-3">` … `</ul>`, ~lines 878–915) with the grid, keeping every existing
  element and its logic (`StatusPill`, `CityBadge`, `formatDate`, `contactUnavailable`, `ListingRequest`):
  ```tsx
  <ul className={OFFER_GRID}>
    {listings.map((listing) => (
      <li key={listing.id}>
        <Card className="flex h-full flex-col gap-3">
          {/* picture first, like an offer; a second link to the same page, out of the tab order and the
              accessibility tree so there is one link per listing for keyboard and screen readers */}
          <Link to={`/konsole/mitglied/marktplatz/${listing.id}`} tabIndex={-1} aria-hidden="true" className="block">
            <OfferPicture item={leadMedia(listing)} maxWidth={480} playVideo />
          </Link>
          <div className="flex flex-col gap-1">
            {/* the existing title Link + mode StatusPill row, unchanged */}
            {/* CityBadge, then the body as <p className="line-clamp-3 text-[13px] text-text-muted"> */}
            {/* category · date · owner line, then the contactUnavailable line, unchanged */}
          </div>
          <div className="mt-auto"><ListingRequest listing={listing} memberId={...same expression as today} /></div>
        </Card>
      </li>
    ))}
  </ul>
  ```
  Import `OFFER_GRID` from `'../offers/frame'` and `Card` from `'../components/ui/Card'` if not already
  imported there. Remove `LISTING_ROW_PICTURE` from this file's import (it is still used by `MyListings.tsx`).
  Do **not** wrap the card in a `<Link>` and add no `hover:border-navy` (the card as a whole is not a link,
  and `ListingRequest` is a button and a modal; a button inside an anchor is invalid).

- [X] T020 [P] [US3] Update the doc comment of `LISTING_ROW_PICTURE` in `client/src/member/listing-media.ts`:
  it now sizes the picture in the "My listings" rows only (browse is the offers' grid and draws the full
  16:9 frame). Change no value.

- [X] T021 [US3] Add `client/tests/member/marketplace-grid.test.tsx` (new; same harness as T017) with three
  listings: (a) the list `<ul>`'s `className` contains every token of `OFFER_GRID` (imported from
  `src/offers/frame`) — and a second assertion that the Offers list (`Offers.tsx`, via its route as in
  `list-picture.test.tsx`) carries the same tokens, so the sharing is tested, not assumed; (b) each `li` has
  a `[data-aspect="16/9"]` frame and **no** element with class `max-w-[266px]`; (c) each `li` has exactly one
  link in the accessibility tree to its listing (`getAllByRole('link', { name: <title> })` has length 1;
  the picture link is `aria-hidden`); (d) with the member not being the owner and `contact.available`, the
  "Send request" button exists and `button.closest('a')` is `null` (counter-assertion for the
  nested-interactive rule); (e) an empty result still shows the empty message and a pending result still
  shows the loader (unchanged behaviour).
  Then run `npm run -w client test -- tests/member` and fix any existing test that asserted the old
  single-column structure.

**Checkpoint**: Stories 1–3 work on the web.

---

## Phase 6: User Story 4 — Every video in the app loops, no controls, Expo (Priority: P2)

**Goal**: every video the app shows plays muted and looping, with no controls, time, fullscreen or PiP.
Independent of Phases 3–5 (needs only T002); can be built in parallel with them.

**Independent Test**: T028's source-reading test passes, and on a phone a Threads video, a listing video, an
offer gallery video, an offers-list card and a store gallery video loop with nothing to press (T033).

> App working directory: `expo-client/german-world-club/src`. Read `AGENTS.md` there first.

- [X] T022 [P] [US4] Move the reduced-motion hook out of `components/spinner.tsx` (the private
  `useReduceMotion()`, ~line 77: `AccessibilityInfo.isReduceMotionEnabled()` plus the `reduceMotionChanged`
  listener) into a new exported hook `hooks/use-reduce-motion.ts`, **verbatim in behaviour**, and import it
  back in `spinner.tsx`. No change to the spinner's output.

- [X] T023 [P] [US4] Create `hooks/use-screen-focused.ts` exporting `useScreenFocused(): boolean`: state
  starts `true`; `useFocusEffect(useCallback(() => { setFocused(true); return () => setFocused(false); }, []))`
  with `useFocusEffect` imported from `'expo-router'` (the app already does, in
  `app/(member)/marketplace/index.tsx`). Comment, why: a screen another screen is pushed over stays mounted,
  and its looping video would otherwise keep playing under it.

- [X] T024 [US4] (deviation: `mediaUrl` now lives in `src/lib/media-url.ts` and `media-carousel.tsx` re-exports it, because importing it from `media-carousel` while that file imports `LoopingVideo` is an import cycle; `offer-picture` would have made a second.) Create `components/looping-video.tsx` exporting
  `LoopingVideo({ item, style, active = true, onUnplayable }: { item: MediaItem; style: StyleProp<ViewStyle>; active?: boolean; onUnplayable?: () => void })`.
  - `const video = playableVideoOf(item)` from `@gwc/contracts/media` (T002);
    `const player = useVideoPlayer(video ? mediaUrl(video.url) : null, (p) => { p.loop = true; p.muted = true; p.keepScreenOnWhilePlaying = false; })`
    (`mediaUrl` is exported from `components/media-carousel.tsx`; import it from there). Comment on
    `keepScreenOnWhilePlaying`: its default is `true`, which would keep the phone awake on an endless loop.
  - Plays iff `active && useScreenFocused() && !useReduceMotion() && !failed` (`useEffect` calling
    `player.play()` / `player.pause()`). `failed` is set from
    `player.addListener('statusChange', ({ status, error }) => …)` when `status === 'error'`:
    `console.error('LoopingVideo.status', error)`, `setFailed(true)`, `onUnplayable?.()`; remove the
    subscription in the effect's cleanup.
  - Layout: a root `<View style={style} pointerEvents="none" accessible accessibilityLabel={item.alt}>` (so a tap
    reaches the card's `onPress` and a swipe reaches the gallery's ScrollView) holding, absolutely filled
    (`StyleSheet.absoluteFill`): the poster `<Image source={item.posterUrl ? mediaUrl(item.posterUrl) : undefined} contentFit="cover" />`
    drawn while the first frame has not rendered, or `failed`, or reduced motion; and, when `video` exists and
    not `failed` and not reduced motion, `<VideoView player={player} nativeControls={false}
    fullscreenOptions={NO_FULLSCREEN} allowsPictureInPicture={false} showsTimecodes={false}
    contentFit="cover" onFirstFrameRender={() => setRendered(true)} />`. `NO_FULLSCREEN` is a module-level
    `const NO_FULLSCREEN = { enable: false } as const` (the docs: native controls are "always enabled in
    fullscreen mode", so fullscreen must be off as well).
  - `VideoView` appears **only** in this file (T028 enforces it). No `Pressable`, no ▶, no text.
  - Doc comment (why): the one place the app plays an ambient video; the list of settings turned off and
    the reason for each.
  Depends on T002, T022, T023.

- [X] T025 [US4] In `components/media-carousel.tsx` replace `VideoItem` with the new component:
  `return <LoopingVideo item={item} style={sized.box} active={active} />` (keep `makeSized` and
  `key={item.assetId}` on the slide, which stops a recycled carousel cell keeping the previous video).
  Delete: the `playing` / `wasActive` state and its "adjusted while rendering" block, `useVideoPlayer` /
  `VideoView` imports, the `Pressable`, the poster-until-tapped `Image`, the `play` and `playIcon` styles,
  and any import left unused (`useState`, `ThemedText`, `useTranslations`, `Pressable`). Keep `mediaUrl`,
  `imageUrl`, `MediaSlide`, `MediaCarousel`, `WideImage` exports. Rewrite the file's doc comment: a video
  plays by itself, muted, looping, no controls (drop "poster until tapped" and the FR-004 sentence).
  `WideImage` (the merchant's store-gallery editor stills) is unchanged. Depends on T024.

- [X] T026 [US4] In `components/offer-picture.tsx` add `playVideo?: boolean` (default `false`) and
  `active?: boolean` (default `true`). When `playVideo`, `own` is set and `playableVideoOf(own)` is non-null
  and this asset has not failed (`failedVideo` state, same per-asset pattern as `failedAsset`), render
  `<LoopingVideo key={own.assetId} item={own} style={themed.frame} active={active}
  onUnplayable={() => setFailedVideo(own.assetId)} />` instead of the `Image`; after a failure the existing
  `Image` path (poster) renders. Otherwise unchanged. In `components/club-offers.tsx` (~line 111) pass
  `playVideo` to the **list card's** picture: `<OfferPicture item={item.thumbnail} recyclingKey={item.id} playVideo />`.
  Do not pass it in `app/(organisation)/my-offer/[id].tsx` (editor). Update the doc comments. Depends on T024.

- [X] T027 [P] [US4] (a) Update the doc comment of `components/offer-gallery.tsx`: "A video is `MediaSlide`'s:
  still picture until tapped" → plays by itself, muted, looping, and `active` pauses it when its slide is left;
  no code change. (b) Delete the unused `playVideo` key from the `threads` object in `i18n/de.ts` (~line 324)
  and `i18n/en.ts` (~line 323) in the same change (it only labelled the removed button; confirm with
  `grep -rn "playVideo" src` that nothing else in the app uses it).

- [X] T028 [US4] Add `client/tests/assets/expo-looping-video.test.ts` (new), in the style of
  `expo-auth-screens.test.ts` (`readFileSync` from `join(process.cwd(), '..', 'expo-client',
  'german-world-club', 'src')`). Assertions: (1) walking every `.ts`/`.tsx` under `src/`, `<VideoView` occurs
  only in `components/looping-video.tsx`; (2) that file contains `nativeControls={false}`, `loop = true`,
  `muted = true`, `keepScreenOnWhilePlaying = false`, `allowsPictureInPicture={false}`,
  `showsTimecodes={false}` and `enable: false`; (3) no file under `src/` contains `nativeControls` followed
  by anything other than `={false}` (regex `/nativeControls(?!=\{false\})/`); (4) `media-carousel.tsx`
  contains no `Pressable`, no `▶` and no `playVideo`, and imports `LoopingVideo`; (5) `playVideo` is absent
  from both `i18n/de.ts` and `i18n/en.ts` of the app; (6) **counter-assertion**: run the regex of (3) against
  the literal string `'<VideoView nativeControls player={p} />'` and expect it to match, so a regex that
  matches nothing cannot pass the suite; (7) `club-offers.tsx` passes `playVideo` to the list card and
  `my-offer/[id].tsx` does not.

- [X] T029 [US4] (done; **baseline caveat**: app `tsc` 0 errors, `client tests/assets` 53/53, no native or package change. `npm run lint --workspace expo-client/german-world-club` still fails with 13 problems in 12 files that predate this feature (`react-hooks/*` in `use-grace.ts`, `use-action.ts`, `registration.ts` and others); none is in a file this feature touched.) Verify the app: `npm run typecheck` (includes `tsc --noEmit` for the app) and
  `npm run lint --workspace expo-client/german-world-club` and `npm run -w client test -- tests/assets`.
  Fix what they report. No `app.config.js`, `package.json` or native change is part of this feature (the
  `expo-video` plugin and package are already in the build; do **not** add `supportsPictureInPicture`).

**Checkpoint**: all four stories complete.

---

## Phase 7: Polish & cross-cutting

- [X] T030 [P] Make the comments that state the old rule true. In `packages/contracts/src/media.ts`
  (the `mediaItemSchema` doc, ~lines 150–156) and `packages/contracts/src/marketplace.ts` (the
  `ListingMedia` doc, ~lines 253–259) and `server/src/modules/marketplace/application/media.ts` (the FR-040
  comment in `mediaForListings`, ~lines 181–183, and the `posterUrl` doc on its `MediaItem` type): the poster
  stays a separate field and is still the first paint, the reduced-motion picture and the fallback, but a
  client **may** play the `video` variant, muted and looping (see `playableVideoOf`). **Comment-only: no
  code change in the server file.** Run `npm run typecheck`.

- [X] T031 [P] Update `/Users/germanworldclub/Documents/sample-app/CLAUDE.md`. (a) In the feature 042 bullet
  that says `MediaCarousel` and `OfferGallery` "share only `MediaSlide` (poster until tapped, muted, one
  player per slide)" change it to: plays by itself, muted, looping, no controls, one player per slide. (b)
  Add one paragraph, "**Videos play by themselves, silently and in a loop (feature 051,
  `specs/051-looping-video-and-marketplace-grid/`).**", stating the rules that look optional and are not:
  `playableVideoOf` in `@gwc/contracts/media` is the one rule for the playable file; web `LoopingVideo` and
  the app's `LoopingVideo` are the only places a video is drawn without controls, and `VideoView` appears
  only in the app's (`tests/assets/expo-looping-video.test.ts`); `playVideo` is **opt-in** on `OfferPicture`
  (offers list, marketplace list and the shared gallery pass it; editors, "My listings" and the compose
  thumbnails do not); web plays only on screen and never under reduced motion; the app sets
  `keepScreenOnWhilePlaying = false` and `fullscreenOptions.enable = false` and why; the delivered file is
  VP9 WebM, so a platform that cannot play it shows the still, which is the design not a bug; web Threads
  (`MediaGrid`) is still tap-to-play on purpose; the Marketplace list shares `OFFER_GRID` with Offers and a
  listing card is a `Card` whose title and picture are links but which is not one big link (it holds
  "Send request"). Keep the file's existing voice and length conventions.

- [X] T032 (done, with these results; **"all green" is true of what this feature changed, not of the repo**:
  `tsc` per project (root `npm run typecheck` stops at the server step): contracts 0, client 0, app 0, server 1,166 (the same 1,166 as before this feature, none in a file it touched). `client lint`: 59 problems, identical to before. `client test`: 901/902 (was 855/856 on clean HEAD, +46 tests); the one failure, `merchant-offers-admin › the redemption reports › … merchant filter`, is a 1,000 ms `waitFor` flake that also fails on a clean `HEAD` (1 of 2 runs) and passes alone. `test:i18n` and `test:tokens` pass. `@gwc/contracts` 178/178. `@gwc/server tests/offers tests/marketplace tests/media`: **not run in effect**: no PostgreSQL, and `ffmpeg` cannot derive video here, so 512 tests skipped, 83 passed, and 11 files fail in an `afterAll` after `ECONNREFUSED 127.0.0.1:5432` (none is a file this feature touched). `git status`: only plan files changed, plus the new `lib/media-url.ts` (T024); `specs/050-city-subscription/` untouched.) Final verification, from the repo root: `npm run typecheck`; `npm run -w client lint`;
  `npm run -w client test`; `npm run -w client test:i18n`; `npm run -w client test:tokens`;
  `npm run -w @gwc/contracts test`; `npm run -w @gwc/server test -- tests/offers tests/marketplace tests/media`.
  Report each command's result. A suite that **skipped** (no database, no `ffmpeg`) is reported as skipped,
  not passed. Run `git status` and confirm no file outside this feature's list in `plan.md` changed and that
  `specs/050-city-subscription/` is untouched.

- [ ] T033 **NOT DONE: not performed, and deliberately not ticked.** (No database, so no server to serve a video; no browser run and no phone. Everything in this list is still to be looked at by a person.) Manual checks that no test can make (state plainly in your report which you could not do):
  1. **Web, a real browser** (`npm run -w client dev` with `seed:demo` data, or any offer and listing you
     give a short mp4 to; a processed video appears once its job has run): Offers list, an offer, the
     Marketplace list, a listing. Videos play without a click, no controls on hover or right-click-free; a
     page with many cards plays only what is on screen (watch the network tab); with the OS "Reduce
     motion" setting on, stills are shown; the Marketplace list shows 1/2/3 columns at phone/`sm`/`lg` widths.
  2. **A phone, iOS and Android** (needs a dev build; the change is JS only): a Threads post with a video, a
     listing with a video, an offer gallery, the offers list, a store gallery: loops, nothing to press, no
     time shown, no fullscreen/PiP; swipe a gallery away (pauses) and back (resumes); push a screen over a
     feed (pauses); background the app (pauses); the screen still dims and locks. Record the platform and
     what you saw. **If iOS shows only stills, that is the WebM risk in `plan.md` (Risk 1), not a defect of
     this change.** If a long Threads or offers list stutters while scrolling, say so (Risk 2).

---

## Phase 8: User Story 5 — An H.264 + AAC MP4 for the app, iOS and Android (Priority: P1, added 2026-12-15)

**Goal**: every video the club delivers also exists as an **MP4 (H.264 + AAC, `yuv420p`, faststart)** next to
the VP9 WebM, the app plays the MP4, and the server can serve it the way iOS needs it (byte ranges).
This closes Risk 1 of `plan.md` ("iOS and WebM") instead of leaving iOS on stills.

**Independent Test**: upload a short clip as a member. When its asset is `ready`, `variants` holds
`video/webm`, `video/mp4`; `GET /media/<checksum>/video.mp4` answers `video/mp4`, and with
`Range: bytes=0-99` answers `206`. In the app (dev build) the video loops on an iPhone and on an Android
phone. The web is unchanged (it still plays the WebM).

**Why a new story and not a patch to US4**: US4 deliberately changed no server code and treated "iOS shows
only stills" as an accepted risk. Making the MP4 changes the media pipeline, a table constraint, the delivery
route and the shared contract; it needs its own tests and its own review. Decisions D10–D14 are in `plan.md`.

> Read first: `server/src/modules/media/worker.ts`, `derive-video.ts`, `application/deliver.ts`,
> `application/format.ts`, `storage.ts`, `controller.ts`, and `packages/contracts/src/media.ts`.
> The app's `AGENTS.md` applies: read <https://docs.expo.dev/versions/v57.0.0/sdk/video/>, not `latest`
> (`latest` is SDK 58; the app is on 57).

### 8a. Decide and prove the encoder (no code until this is answered)

- [X] T034 (done: encoders present, see plan.md "R-mp4 result"; **the owner's acceptance is still outstanding and is a merge/deploy gate**, not a gate on writing the code.) Verify the bundled ffmpeg can write the target and record the licence stance. From `server/` run
  `node -e "import('ffmpeg-static').then(m=>console.log(m.default))"`, then
  `<that path> -hide_banner -encoders | grep -E "libx264|aac"`. Expect `libx264` and the native `aac` encoder
  (`tests/helpers/media.ts` already uses `libx264` to build fixtures, so it should be there). Then add a short
  "R-mp4" note to `plan.md` (under Decisions) stating: (a) the result of that command; (b) that H.264 is an
  encumbered codec and `libx264` is GPL, used here only as a **subprocess** (ffmpeg-static, same as today's
  `libvpx-vp9`) and never linked into the server; (c) that this is the same class of question `CLAUDE.md`
  records for HEIC (research R12 of feature 037, "patent and licence exposure") and that the **owner must accept
  it** before this ships. If the owner does not accept H.264 encoding, stop the phase here and say so.
  If `libx264` is missing from the binary, stop and report: do not swap in another encoder (`mpeg4`, `h264_videotoolbox`)
  without asking, because neither is portable to the production host.

### 8b. Contract, database, and delivery plumbing

- [X] T035 (done with T056: one change to `packages/contracts/src/media.ts`; contracts 184/184, `tsc` 0 errors in contracts, client and app.) [P] [US5] `packages/contracts/src/media.ts` (+ `media.test.ts`):
  1. add `'mp4'` to `FORMATS` (line ~14) and to the `ext` enum of `deliveryParamSchema` (line ~211);
  2. change `playableVideoOf(item, prefer = DEFAULT_VIDEO_FORMATS)` where
     `export const DEFAULT_VIDEO_FORMATS = ['webm', 'mp4'] as const` and
     `export const APP_VIDEO_FORMATS = ['mp4', 'webm'] as const`. It returns the first `variant === 'video'`
     entry whose `format` is earliest in `prefer`, else `null` (an item with a `video` variant whose format is not
     in `prefer` is `null`). **Web behaviour must not change**: an item with only a webm still returns it, and an
     item with both returns the webm. Why: the WebM is the web's file, the MP4 is the app's (iOS's AVPlayer cannot
     decode VP9 WebM; ExoPlayer can play either) and the one-rule principle of FR-009 means the preference is a
     parameter of the one function, not a second `find` in the app;
  3. add `export function imageVariantsOf(item): MediaItem['variants']` returning the variants whose
     `variant !== 'video'`. Why: four call sites filter with `v.format !== 'webm'` to mean "not the video"; the moment
     an `mp4` exists that filter hands the MP4 to `<img>`/`expo-image` as a picture.
  Tests (same style as the existing `playableVideoOf` ones, with the counter-assertions): both formats present →
  `['webm','mp4']` gives webm and `APP_VIDEO_FORMATS` gives mp4; only webm → both orders give webm; only mp4 → the
  default order gives mp4 (never `null`); an image variant is never returned; `imageVariantsOf` of a video holding
  `thumb` + `video/webm` + `video/mp4` returns just the `thumb`; `deliveryParamSchema.parse` accepts `ext: 'mp4'` and
  still rejects `ext: 'mov'`. Run `npm run -w @gwc/contracts test` and `npm run typecheck` (contracts and client and
  app must stay 0 errors; the server's pre-existing 1,166 are not yours).

- [X] T036 (done as **one** migration with T057's formats: nothing has shipped, so `052_asset_variants_mp4_hls.sql` also allows `m3u8` and `m4s`; there is no `053`. Applied on a fresh PostgreSQL 17 and the CHECK read back.) [P] [US5] New migration `server/migrations/052_asset_variants_mp4.sql` widening the format rule.
  `asset_variants.format` carries an inline `CHECK (format IN ('webp','png','jpeg','webm'))` (migration 003, line 41);
  an `mp4` row would be refused. Confirm the constraint's real name first
  (`SELECT conname FROM pg_constraint WHERE conrelid = 'asset_variants'::regclass AND contype = 'c'`; it is expected to be
  `asset_variants_format_check`), then `ALTER TABLE asset_variants DROP CONSTRAINT <name>; ALTER TABLE asset_variants ADD
  CONSTRAINT <name> CHECK (format IN ('webp','png','jpeg','webm','mp4'));`. Follow `050_otp_password_reset_purpose.sql`
  for form: a header comment saying why, that it is additive and instant (no existing row can violate a wider rule),
  that the primary key `(asset_id, variant, format)` already lets one asset hold a `video/webm` and a `video/mp4`
  row, and a **Rollback** comment (valid once no `mp4` row remains). Check `ls server/migrations` for the next free
  number first (`051_city_subscription.sql` is the latest on this branch). Run `npm run -w server migrate` against a
  development database if one exists; if none does, say it was not run.

- [X] T037 (done, with T057: `storage.ts`, `format.ts`, `build-page-meta.ts`; `picture-srcset.test.ts` 13/13.) [P] [US5] Teach the server's format tables the new format, in three files and nothing else:
  `server/src/modules/media/storage.ts` `EXTENSION` gets `mp4: 'mp4'` (it only has the mime key `'video/mp4'`, so
  `extensionFor('mp4')` is `'bin'` today and the stored key would be `video.bin`); `server/src/modules/media/application/format.ts`
  `MIME_FOR_FORMAT` gets `mp4: 'video/mp4'`; `server/src/modules/seo/build-page-meta.ts` `EXTENSION` (line ~176) gets
  `mp4: 'mp4'`. In `server/tests/media/picture-srcset.test.ts` (the test at line ~61 that builds `{variant:'video',
  format:'webm'}` and asserts `not.toContain('webm')`) add an `mp4` row to the same fixture and assert the sources
  contain neither `webm` nor `mp4`, with the existing image sources still present (counter-assertion).

- [X] T038 (done: `parseByteRange` in `deliver.ts`, handler in `controller.ts`. `@fastify/compress` 9.2.0 already skips a 206 and `video/mp4`, `video/webm` and the HLS playlist type are not compressible, so no plugin change.) [P] [US5] Make the delivery route answer byte-range requests, in
  `server/src/modules/media/application/deliver.ts` (`getVariant`) and `server/src/modules/media/controller.ts`
  (`getVariant` handler, line ~140). Why: iOS's AVPlayer will not play a progressive MP4 from a server that cannot answer
  `Range` with `206` (it fails the item), and Android's player seeks and loops on ranges; today the route sends the whole
  `Buffer` with `200` and no `accept-ranges`. Required behaviour, for **every** variant (images included, it is harmless):
  - always send `accept-ranges: bytes`;
  - `Range: bytes=a-b`, `bytes=a-` and `bytes=-n` (a single range) → `206`, `content-range: bytes a-b/total`,
    `content-length` of the slice, the slice of the stored bytes; `b` beyond the end is clamped;
  - a start at or beyond the total, or `bytes=-0`, → `416` with `content-range: bytes */total` and no body;
  - a malformed header, a unit other than `bytes`, or several ranges → ignore it and answer `200` with the whole body
    (RFC 9110 allows ignoring `Range`; do not implement multipart ranges);
  - `If-Range` is ignored on purpose: the URL is content-addressed, so the bytes behind it can never change;
  - keep `cache-control` (`DELIVERY_CACHE_CONTROL`), `content-type`, `content-disposition` and
    `x-content-type-options: nosniff` on both `200` and `206`.
  Keep the parser a small pure function (`parseByteRange(header, total)`) in `deliver.ts` so it is testable alone.
  Before writing, `rg -n "compress" server/src` and confirm the response-compression plugin (see
  `tests/media/compression.test.ts`) does not compress `video/mp4`/`video/webm` or a `206` (compressing a ranged body
  corrupts the offsets); if it can, exclude those types in the plugin's own configuration and say what you changed.
  `produces: 'binary'` on the route stays; add no response schema.

- [X] T039 (done: 10/10 against a real database, the DB-free half included.) [US5] Test the range behaviour in a new `server/tests/media/range.test.ts` (needs a database, skip loudly
  without one, as the sibling suites do). Seed one `ready` video asset the way `tests/offers/helpers.ts`
  `seedReadyAsset` does, but with a `video/mp4` variant whose bytes you `app.mediaStorage.put` yourself (a known 1,000-byte
  buffer of `i % 251`), so no ffmpeg is needed. Cases: no header → `200`, `accept-ranges: bytes`, full body;
  `bytes=0-99` → `206`, `content-range: bytes 0-99/1000`, 100 bytes equal to the slice; `bytes=900-` → the last 100;
  `bytes=-50` → the last 50; `bytes=990-5000` → clamped to `990-999`; `bytes=1000-` → `416` with
  `content-range: bytes */1000`; **counter-assertions**: `bytes=0-1,5-9` (two ranges) and `items=0-9` and `bytes=abc` each
  answer `200` with the whole body (a server that implemented nothing would also fail the `206` cases, and a server that
  treated every header as a range would fail these); the `206` carries `cache-control: public, max-age=…, immutable` as the
  `200` does and `x-content-type-options: nosniff`; an image variant answers `accept-ranges` too. Unit-test
  `parseByteRange` directly (no database) in the same file or `tests/media/parse-byte-range.test.ts`. Depends on T037, T038.

### 8c. The transcode and the worker

- [X] T040 (done with T058 in `derive-video.ts`: MP4 pass, one shared deadline, `want`, `probeStreams`. Real ffmpeg: a 10 s clip with audio makes webm+mp4+hls+poster in 1.8 s; an odd 321x241 VP9 source gives a 320x240 MP4; no-audio sources work.) [US5] `server/src/modules/media/derive-video.ts`: add the MP4 pass. Depends on T034.
  - New pass after the VP9 one, writing `out.mp4`:
    `-y -i input -vf scale=trunc(min(iw\,W)/2)*2:-2 -c:v libx264 -profile:v high -pix_fmt yuv420p -preset veryfast -crf 23
    -c:a aac -b:a 128k -ac 2 -movflags +faststart -map_metadata -1 out.mp4` (W = `VIDEO_WIDTH`, 1280). Why each:
    the even-width expression because `libx264` with `yuv420p` refuses an odd width and the VP9 pass's
    `scale='min(iw,W)':-2` leaves one for an odd small source (never upscale, FR-056, still holds); `yuv420p` because
    iOS and many Android decoders refuse 4:2:2/4:4:4 (a phone clip can be 10-bit); `high` profile and AAC-LC because they
    are what both platforms decode in hardware; `+faststart` moves the `moov` atom to the front so playback starts
    before the download ends and a range-limited player does not need the tail first; `-map_metadata -1` because the
    file carries location tags like a photograph (FR-054). A source with no audio stream must still succeed (`-c:a aac`
    on a missing stream is a no-op in ffmpeg; the test in T042 proves it).
  - **One shared deadline for all passes.** Today each `runFfmpeg` gets the whole `timeoutMs`; with a third pass the worst
    case is 3 × 300 s, longer than `enqueueVideoDerivatives`'s `expireInSeconds: 600` (pg-boss would hand the job to a
    second worker while ffmpeg still runs). Compute `const deadline = Date.now() + timeoutMs` once and give each pass
    `Math.max(1_000, deadline - Date.now())` (the poster keeps its `Math.min(…, 30_000)` cap). Leave the `mediaVideoJob`
    budget (300,000 ms) and `expireInSeconds` as they are.
  - Add an option `want: Array<'webm' | 'mp4' | 'poster'>` (default all three) so the backfill (T041) can make only the
    MP4. Return `{ video?, mp4?, poster? }` with `{ buffer, width, height, bytes }` each; probe the MP4's dimensions with
    the existing `probeVideo`.
  - Export `probeStreams(buffer, { binary })` returning `{ videoCodec, audioCodec, pixelFormat }` parsed from the same
    `ffmpeg -i` stderr `probeVideo` already reads (`Video: h264 (High), yuv420p(…)`, `Audio: aac (LC)`; `null` when absent).
    T042 uses it to assert what was actually written instead of trusting the flags.
  - Update the header comment: the file now makes WebM (web), MP4 (app) and a poster, and why two containers.

- [X] T041 (done with T059 in `worker.ts`. **Deviations**: the HLS remux runs OUTSIDE the breaker and in a savepoint of its own; and the write is now exact under a duplicate run (`SELECT … FOR UPDATE` on the asset, then only files not already there are written and charged), because the tests' inline queue and a direct call ran the same job at once and double-charged the counter. That is also what two pg-boss workers would do.) [US5] `server/src/modules/media/worker.ts`: store and charge the MP4, and never demote a ready asset.
  Depends on T036, T037, T040.
  1. Delete the file's private `MIME_FOR_FORMAT` and import the one from `./application/format.ts` (T037 added `mp4`
     there), so there is one table.
  2. Read the asset's existing variants (`SELECT variant, format FROM asset_variants WHERE asset_id = $1`). The wanted set
     is `video/webm`, `video/mp4`, `poster/webp`. Replace the `state === 'ready'` early return with: if `ready` and
     nothing is missing → `{ outcome: 'already-ready' }`; otherwise derive **only the missing outputs** (`want`, T040).
     Why: an asset that was `ready` before this feature has no MP4, and re-deriving the WebM would put its bytes into the
     stored-bytes counter a second time.
  3. Store each new output with `keyFor(asset.checksum, { variant, format })` (the MP4 lands at `…/video.mp4`) and
     `contentType: 'video/mp4'`, insert its `asset_variants` row (the existing `ON CONFLICT … DO UPDATE` stays), and charge
     only the bytes of what was added through the existing `reserve(...)` and `UPDATE assets SET bytes = bytes + $2`, in the
     same transaction.
  4. **Failure policy, two cases, both tested in T042.** (a) A **new** upload (`state = 'processing'`): any failure,
     including the MP4 pass, still ends `failed` with a reason, exactly as today (a `ready` asset missing one of its
     files would make "ready" untrue to one client; all-or-nothing). (b) An asset that was **already `ready`** (the
     backfill): a failure of any kind, an exceeded quota included, is logged with `app.log.error({ err, assetId },
     'video mp4 backfill failed')`, the row **stays `ready`** and untouched, and the function returns
     `{ outcome: 'mp4-failed', reason }`. Never write `failed` over a `ready` asset: it is a working video that the web
     shows today.
  5. Update the doc comment's "ends `ready` or `failed`" rule to state the exception in 4(b) and why.

- [X] T042 (done in `video-async.test.ts` + `tests/helpers/media.ts` (`shortVideo` gets `audio` and `codec: 'vp9'`; an odd-size source cannot be H.264). The exact-bytes suites use a silent queue so the job runs exactly when the test says. Two further cases beyond the task: a stream-only backfill reads the stored MP4 and not the original, and a duplicate run charges once. **`seedReadyAsset`'s `'both'` option was not added**: no test needed it (the client tests use their own fixtures).) [US5] Extend `server/tests/media/video-async.test.ts` and its helper `server/tests/helpers/media.ts`
  (`shortVideo`, line ~286) — `describe.skipIf(!RUNNABLE)` as the file does, so say plainly if it skipped.
  Add `audio?: boolean` to `shortVideo` (adds `-f lavfi -i sine=frequency=440:duration=<seconds>` and `-c:a aac`; default
  `false`, so every existing test keeps its exact fixture); the odd-size case below uses the existing
  `{ width, height }` options. Cases, each with a counter-assertion:
  1. after processing, `variants` holds `video/webm` **and** `video/mp4` (and the poster is still outside `variants`);
     `GET /media/<checksum>/video.mp4` answers `200`, `content-type: video/mp4`, and the body's bytes 4–8 are `ftyp`;
     `probeStreams` of the body says `h264`, `yuv420p`, and `aac` for the clip made with audio (and `audioCodec === null`
     for the one without: a no-audio source still succeeds, counter to "it only works with sound");
  2. a 321×241 source ends `ready` with an MP4 of even dimensions (`width % 2 === 0 && height % 2 === 0`) and never
     wider than the source (the never-upscale test's twin);
  3. the quota counter equals the sum of **all** stored bytes: after the job, `stored_bytes` for the uploader equals
     original + webm + mp4 + poster (compare with the existing assertion style in the file / `quota-and-breaker.test.ts`);
  4. **backfill**: take a `ready` asset made before the MP4 (insert it with `processVideoJob` limited to webm+poster by
     deleting its `mp4` row and file afterwards, or construct it with the helpers), run `processVideoJob` again → it gains
     exactly the MP4, stays `ready`, and the counter grows by the MP4's bytes only; running it a **third** time returns
     `already-ready` and changes nothing (idempotent);
  5. **backfill never demotes**: a `ready` asset lacking an MP4 whose original is overwritten with `'not a video at all'`
     (the file already has this trick for the new-upload failure test) → `processVideoJob` returns `mp4-failed`, the
     row is still `ready`, its webm and poster are still there; the existing test that the same corruption on a
     `processing` upload ends `failed` stays green (the counter-assertion);
  6. a quota-exceeded backfill (set the uploader's `MEDIA_ACCOUNT_QUOTA_BYTES` low, as `quota-and-breaker.test.ts` does)
     also leaves the asset `ready` with no MP4.
  Also update `server/tests/offers/helpers.ts` `seedReadyAsset`'s `playable` option (T003) to take
  `playable?: boolean | 'both'`: `'both'` also inserts a `video/mp4` row (own `storage_key`), so the client-selection tests
  can use a realistic payload; `true` keeps meaning webm only. Depends on T040, T041.

- [X] T043 (done, **with a deviation**: the script does NOT enqueue to pg-boss. Nothing starts pg-boss at boot (`createQueue` has no caller; the server runs the in-process inline queue), so a queued job would have no worker. The script builds the app and runs `processVideoJob` itself, one asset at a time, in its own process (which also keeps the CPU off the API process). Selection is `findAssetsMissingDerivatives` in `modules/media/application/backfill.ts`; `tests/media/backfill.test.ts` 5/5; the dry run was exercised against a scratch database, `--apply` was not run anywhere.) [P] [US5] Backfill script for videos that existed before the MP4. New `server/src/scripts/backfill-video-mp4.ts`
  and a `"media:backfill-mp4": "node --env-file-if-exists=.env src/scripts/backfill-video-mp4.ts"` line in
  `server/package.json` (beside `mail:logo`, `seed:perf`). Behaviour: connect with the app's pool/`loadEnv()` as
  `seed-perf.ts` does; select `assets WHERE kind = 'video' AND state = 'ready' AND NOT EXISTS (SELECT 1 FROM asset_variants v
  WHERE v.asset_id = assets.id AND v.variant = 'video' AND v.format = 'mp4')` ordered by `created_at`; **dry run by
  default**, printing the count and the first ten ids; `--apply` enqueues each with `enqueueVideoDerivatives(boss, { assetId,
  checksum, mime })` from `modules/media/queue.ts` through `createQueue({ connectionString })` and then stops the queue
  and the pool; `--limit <n>` bounds a run (default 50). Put the selection in an exported `findAssetsMissingMp4(pg, limit)`
  so a test can call it. Why a script and not a migration or startup hook: a transcode is minutes of CPU, the worker runs
  with `teamSize: 1` inside the API process, and the owner should choose when it happens. **Do not run it with `--apply`
  against any database in this task** (a laptop `.env` must not point at production, see `CLAUDE.md`); the dry run is fine.
  Test `findAssetsMissingMp4` in `server/tests/media/video-async.test.ts` (or a sibling): a ready video without an mp4 is
  listed, one with an mp4 is not, a `processing` or `failed` one is not, an image is not (counter-assertions).
  The worker's own idempotence (T041/T042 case 4) is what makes a re-run safe.

### 8d. The clients

- [X] T044 (done: `MediaGrid.tsx` (`srcSetOf`, `smallestUrl`), the app's `media-carousel.tsx` and `offer-picture.tsx` now use `imageVariantsOf`; no `format !== 'webm'` is left anywhere in either client (asserted by `expo-looping-video.test.ts`, which walks the app's source). Tests: two cases in `client/tests/offers/picture.test.tsx` (an item with thumb, small, webm, mp4, m3u8 and m4s plays the WebM and never takes a video file for a picture) and the MediaGrid srcset case in T067. A brittle server assertion of the same kind (`variants.find(video)` expecting `webm`) was found and fixed in `server/tests/marketplace/media.test.ts`; that test is skipped on a machine whose ffmpeg cannot poster a one-second clip, so it was checked through a temporary three-second copy, which passed.) [P] [US5] Stop treating "not webm" as "an image". Replace the format filters with `imageVariantsOf(item)` from
  `@gwc/contracts/media` (T035) at the four places that exist today:
  `expo-client/german-world-club/src/components/media-carousel.tsx` line ~28 (`item.variants.filter((v) => v.format !== 'webm')`),
  `expo-client/german-world-club/src/components/offer-picture.tsx` line ~44,
  `client/src/member/threads/MediaGrid.tsx` lines ~19 and ~25. Then `rg -n "variants" client/src
  expo-client/german-world-club/src packages/contracts/src server/src/modules/seo | rg "format|webm|\.filter|\.find"` and
  fix any other site that decides "image or video" from a **format** (report what you found even if nothing else needed
  changing). Extend the existing tests for those components with an item whose variants include `thumb`, `video/webm` **and**
  `video/mp4` and assert that no `<img>` `src`/`srcset` (web) and no `expo-image` `source` (read from the source-reading test's
  pattern or the component's chosen url in `client/tests/offers/picture.test.tsx`) contains `.mp4` or `.webm`
  (counter-assertion: the thumb is still used). Depends on T035.

- [X] T045 (done: the app's `LoopingVideo` asks `playableVideoOf(item, APP_VIDEO_FORMATS)` and builds `{ uri, contentType: 'progressive' }` (memoised; `useVideoPlayer` keys on the JSON of the source, so identity does not matter); no `useCaching`. The web keeps the default order, so it still plays the WebM (tested in `picture.test.tsx`). Source-reading tests added to `expo-looping-video.test.ts`, including that only `looping-video.tsx` names `APP_VIDEO_FORMATS`.) [US5] The app plays the MP4. In `expo-client/german-world-club/src/components/looping-video.tsx` replace
  `playableVideoOf(item)` with `playableVideoOf(item, APP_VIDEO_FORMATS)` (T035, `['mp4','webm']`: MP4 first, the WebM only
  if an older asset has nothing else, which Android still plays and iOS turns into the still through the existing
  `onUnplayable` path). Pass the source as an object, not a bare string:
  `{ uri: mediaUrl(video.url), contentType: 'progressive' }` — the URL ends in `.mp4`/`.webm` so `auto` would also work,
  but a looping clip is never HLS and stating it removes a guess (read the `VideoSource` type in
  `node_modules/expo-video/build/VideoPlayer.types.d.ts` and use the field names that file declares; do not guess).
  Do **not** set `useCaching`. Add a comment on the constant: why the app prefers MP4 (AVPlayer cannot decode VP9; H.264/AAC
  is hardware-decoded on both platforms; the file is served with ranges, T038). Web `LoopingVideo` and
  `OfferGallery`/`OfferPicture` keep calling `playableVideoOf(item)` with no second argument: **the web must keep playing
  the WebM**; add a web test in `client/tests/offers/picture.test.tsx` with an item holding both formats asserting the
  `<video>` `src` ends `.webm` (and a second with only an mp4 asserting it ends `.mp4`, never nothing). Extend
  `client/tests/assets/expo-looping-video.test.ts` (T028): the app's `looping-video.tsx` mentions `APP_VIDEO_FORMATS`, and no
  file in the app calls `playableVideoOf(` with a single argument (regex `/playableVideoOf\(\s*[^,()]+\)/`; give it a
  counter-assertion string that must match, as case (6) of T028 does). Depends on T035, T044.

- [ ] T046 [US5] Review and resolve the `app.config.js` change that was made for this task. **Finding, to be confirmed by the
  owner before this task is ticked** (the working tree currently has, in the `expo-video` plugin entry,
  `supportsBackgroundPlayback: true, supportsPictureInPicture: true`):
  1. **Playing MP4 needs no configuration.** Format and codec are decided by the file and the platform decoders; the plugin's
     two options only change native manifests (confirmed in the installed
     `node_modules/expo-video/plugin/build/withExpoVideo.js` and in the v57/latest docs: `supportsBackgroundPlayback` adds iOS
     `UIBackgroundModes: audio`, Android `FOREGROUND_SERVICE` + `FOREGROUND_SERVICE_MEDIA_PLAYBACK` and an
     `ExpoVideoPlaybackService` foreground service; `supportsPictureInPicture` adds `android:supportsPictureInPicture` and the
     same iOS `audio` mode). Both "cannot be set at runtime and require building a new app binary".
  2. **They contradict this feature.** FR-007 requires picture-in-picture **off** and FR-008 requires the video to pause when the app
     is backgrounded; `LoopingVideo` sets `allowsPictureInPicture={false}` and leaves `staysActiveInBackground` at its
     default `false` (docs: each only works when the matching plugin option is set), so with the options on they enable
     capabilities the app never uses. They also add an iOS background-audio entitlement for an app whose videos are muted
     (an App Review question, guideline 2.5.4) and an Android foreground-service type that Google Play asks to be declared.
     Plan task T029 said explicitly "do **not** add `supportsPictureInPicture`" and the plan's "no native rebuild is needed"
     (Assumptions) stops being true.
  3. **Action (recommended):** restore the entry to the plain string `"expo-video"` (what `HEAD` has). The rest of the diff in that
     file is Prettier reformatting and a trailing newline with no behaviour; keep or revert it as the owner prefers, but do
     not mix it into the video commit. **If the owner wants background playback or picture-in-picture**, that is a different
     feature (a player the member starts and sees, with controls) and must not be switched on here: record that in `plan.md`
     instead and leave the plugin entry as decided.
  4. Add to `client/tests/assets/expo-looping-video.test.ts` a source-reading assertion that `app.config.js` contains neither
     `supportsPictureInPicture: true` nor `supportsBackgroundPlayback: true` (a counter-assertion: run the same regex against
     a literal string that has them and expect a match), with a comment pointing at FR-007/FR-008.
  Do not change `app.config.js` further than point 3.

### 8e. Close the loop

- [X] T047 (done: the feature 051 paragraph of `CLAUDE.md` now states the two progressive files, `playableVideoOf(item, prefer)` and `APP_VIDEO_FORMATS`, `imageVariantsOf` as the one "not a video" rule, byte ranges, `media:backfill-derivatives`, that a backfill never demotes, and the H.264 decision as the owner's, pointing at `plan.md`. The line about the `expo-video` plugin was not touched: there was none in the paragraph, and T046 is undecided.) [P] [US5] Update `CLAUDE.md` (feature 051 paragraph, the bullet that says "The delivered file is VP9 WebM with its
  audio kept, so clients mute it, and a platform that cannot decode it shows the still … iOS may show only stills until the media
  pipeline also makes an H.264 MP4, which is a separate decision"): replace it with the new facts: the pipeline makes **both** a
  VP9 WebM (web) and an H.264 + AAC MP4 (app), `playableVideoOf(item, prefer)` with `APP_VIDEO_FORMATS` decides which, audio is
  kept in both and clients mute, `imageVariantsOf` is the "not a video" rule (never filter on `format !== 'webm'`), the delivery
  route answers byte ranges because iOS needs them, an asset ready before the MP4 gets one from `npm run -w server
  media:backfill-mp4` (dry run unless `--apply`), and a backfill failure never demotes a `ready` asset. Also correct the line in the
  same paragraph that says the Expo `expo-video` plugin needs no change (it still does not, see T046). Keep the file's voice.

- [X] T048 (done, results: `@gwc/contracts` 184/184; `tsc --noEmit` 0 errors for contracts, client and the app; client suite 932 passed, 1 failed (below); client lint 59 (baseline 59, none in files of this feature); app lint 13 (baseline 13); `test:i18n` and `test:tokens` pass; server, with PostgreSQL 17 (a throwaway container) and the bundled ffmpeg (libx264, aac, libvpx-vp9, libopus): `tests/media`, `tests/threads/media`, `tests/console`, `tests/offers/{main,lead}-media` 245/245, `tests/marketplace` passes except that its video case is **skipped** here (see below). Server `tsc` 1,185 errors against the 1,168 baseline: the same implicit-any family, none new in a way the repo does not already have (the +17 is parameters in new test code; `worker.ts`'s errors are the untyped `app.*` decorators). **Not passing, and not mine (identical on a clean `HEAD` worktree, test by test):** the full server suite has 18 failing tests in 20 files: `tests/seed/*` (they build scratch databases and run `migrate.ts`, which stops on the tracked `server/migrations/delete-member.sql`, a file the runner treats as a migration and whose guard refuses; a repo defect), `tests/admins/list`, `update` and `admin-dashboard/figures` (they count accounts and members and read what other suites left in one shared database), `tests/resilience/{timeouts,crawler-budget,breaker-errorfilter,budget-assertion}` (route budgets and the push dead-token result). On the client, `tests/console/merchant-offers-admin.test.tsx` "gives staff with the grant the merchant filter" fails inside the directory run and passes alone; it fails the same way on `HEAD`. **A skip to know about:** `tests/marketplace/media.test.ts` "carries one video" is gated on `hasVideoPipeline`, which probes with a one-second clip; this machine's ffmpeg cannot make the animated poster from one (committed code fails identically), so the test never runs here. I fixed its brittle `variants.find(video)` assertion and ran it once through a temporary three-second copy: it passes. `git status` shows only this feature's files, `package-lock.json`, `CLAUDE.md` and `specs/051-…/` plus the owner's own `app.config.js` and `server/src/app.ts` edits; `specs/050-city-subscription/` untouched.) [US5] Verify, from the repo root, and report each result (a **skipped** suite is reported as skipped, never as passed;
  the 051 baseline in T032 stands: root `npm run typecheck` stops at the server step with 1,166 pre-existing errors, so run `tsc`
  per project and compare counts): `npm run -w @gwc/contracts test`; `npx tsc --noEmit -p packages/contracts`,
  `-p client`, and the app's project; `npm run -w client test -- tests/offers tests/member tests/assets`;
  `npm run -w client lint` (compare with the 59 pre-existing); `npm run -w client test:i18n`; `npm run -w client test:tokens`;
  `npm run -w @gwc/server test -- tests/media tests/offers tests/marketplace` (needs PostgreSQL **and** an ffmpeg that can encode
  H.264; with neither it will skip the new suites, and then T042 and T039 are written, not run: say so, as T004/T005 did);
  `git status` shows only files named in this phase plus `specs/051-…/`, and `specs/050-city-subscription/` is untouched.

- [ ] T049 **Manual, a person must do it; do not tick it from an automated run.** (1) With a database and ffmpeg: upload a 5-second
  clip as a member, wait for `ready`, then `curl -sI <origin>/media/<checksum>/video.mp4` shows `200`, `content-type: video/mp4`,
  `accept-ranges: bytes`; `curl -s -r 0-99 -o /dev/null -w '%{http_code} %{size_download}\n' <url>` prints `206 100`;
  `ffprobe` (or `ffmpeg -i`) on the downloaded file says `h264 (High)`, `yuv420p`, `aac (LC)`, and the `moov` atom is first
  (`+faststart`). (2) On an **iPhone and an Android phone** (a dev build; this change is JS and server only **if T046 reverted the
  plugin options**, otherwise a new EAS build is needed first): a Threads post, a listing, an offer gallery, an offers-list card and a
  store gallery with that video loop with nothing to press; swipe a gallery away and back; push a screen over a feed; background the
  app (it pauses). Record the platform and what you saw. (3) An **old** video (made before this phase) shows its still on the iPhone
  until `npm run -w server media:backfill-mp4 -- --apply --limit 5` has run against a **development** database, and then plays.
  (4) The web still plays the WebM (network tab: `video.webm`, never `video.mp4`).

---

## Phase 9: User Story 6 — The app's Marketplace list shows each listing's photo or video (Priority: P1, added 2026-12-15)

**Goal**: in the Expo app's Marketplace list (`app/(member)/marketplace/index.tsx`, the `FlashList` of listing cards) every
card starts with the listing's lead media in the club's 16:9 frame: a photo as a photo, a video playing muted and looping
(the offers list card's behaviour, feature 051 US4), and the club's fallback picture when the listing has no media, exactly as the
web card does (US2 scenario 3). No server change: `GET /marketplace/listings` already returns each listing's `media` as
`MediaItem[]` (`mediaForListings`, `marketplace/controller.ts:109`).

**Independent Test**: a source-reading test (the app has no runner) proves the card renders `OfferPicture` with the lead media,
`recyclingKey` and `playVideo`, and that the list screen holds no `as unknown as` cast; on a phone a listing with a photo, one
with a video and one with neither each show the right picture and scrolling stays smooth.

**Decisions** (also in `plan.md` D15): reuse `OfferPicture` unchanged (it already has the recycling key, the fallback, the
per-asset failure memory and the `playVideo` opt-in); the picture goes at the **top** of the card, like an offer's; `playVideo`
is passed because the request says "thumbnail video or media (photo or video)" and the offers list does the same; "My listings"
(`marketplace/mine.tsx`) and the compose/edit forms stay as they are (stills to manage). The cast that `listing-detail.tsx` already
makes because `Listing.media` is declared as the older `ListingMedia[]` moves into one helper, as the web has in
`client/src/member/listing-media.ts` (do **not** change the shared `Listing` type here: the server, the web helper and the
admin screens all read it, and that is a separate contract fix).

> App working directory: `expo-client/german-world-club/src`. Read `AGENTS.md` there first. Styles in `StyleSheet.create` only.

- [X] T050 [P] [US6] Create `lib/listing-media.ts` (pure TypeScript, **no react-native or expo import**, so the web's vitest can import it):
  `export const listingMediaOf = (listing: { media?: unknown }): readonly MediaItem[] => Array.isArray(listing.media) ? (listing.media as MediaItem[]) : []`
  and `export const leadMediaOf = (listing: { media?: unknown }): MediaItem | null => listingMediaOf(listing)[0] ?? null`,
  `MediaItem` from `@gwc/contracts/media`. Doc comment (why): on the wire a listing's `media` is the media pipeline's `MediaItem[]`, while the
  shared `Listing` type still names the older `ListingMedia[]`, so a listing is read through these helpers instead of through
  that field's declared type (the web's `listing-media.ts` is the same helper). Then in `components/listing-detail.tsx` (line ~43:
  `const media = listing.media as unknown as readonly MediaItem[];`) replace the cast with `listingMediaOf(listing)` and delete its now-
  duplicated comment lines (keep the one sentence that says why, pointing at the helper). No other change in that file.

- [X] T051 [US6] In `app/(member)/marketplace/index.tsx`, inside `renderItem`'s `<Card …>` (lines ~124–139), add as the **first child**, above the
  title row: `<OfferPicture item={leadMediaOf(item)} recyclingKey={item.id} playVideo />`, with a two-line JSX comment saying why: the
  listing's lead photo or video in the offers' 16:9 frame, the club's fallback when it has none, a video playing muted and
  looping with nothing to press (features 042 and 051). Imports: `OfferPicture` from `'@/components/offer-picture'`, `leadMediaOf` from
  `'@/lib/listing-media'`. Do **not** change the `Card`'s `onPress`, the title row, `CityBadge`, the body, the meta line, any `FlashList`
  prop, `keyExtractor`, the separator, the empty component or the other screens. No new style is expected (`OfferPicture` brings its own
  frame style; `Card` already spaces its children as it does on the offers list: confirm by reading `components/ui` `Card` and, if it does not
  gap its children, copy what `club-offers.tsx` does around its `OfferPicture` rather than inventing a style). Do not add `estimatedItemSize` (check the
  installed FlashList major in `package.json`: v2 removed it, and the sibling `club-offers.tsx` list does not pass one). Update the doc comment
  of the component with one sentence. Depends on T050.

- [X] T052 [US6] Add `client/tests/assets/expo-marketplace-list-picture.test.ts` (new, in the style of `expo-looping-video.test.ts`: read the
  app's source with `readFileSync(join(process.cwd(), '..', 'expo-client', 'german-world-club', 'src', …))`). Assertions: (1) `app/(member)/marketplace/index.tsx`
  imports `OfferPicture` and `leadMediaOf` and contains `<OfferPicture item={leadMediaOf(item)} recyclingKey={item.id} playVideo />`, and that element appears
  **before** `t.marketplace.modes[item.mode]` in the file (the picture is first in the card); (2) no file under `src/` other than `lib/listing-media.ts`
  contains `.media as unknown as` (regex `/\.media\s+as\s+unknown\s+as/`), with the counter-assertion that the same regex matches the literal string
  `'listing.media as unknown as readonly MediaItem[]'`; (3) `mine.tsx` does **not** import `OfferPicture` (My listings is unchanged). Behaviour of the helper, imported
  from `../../../expo-client/german-world-club/src/lib/listing-media` as `expo-secure-toggle.test.ts` imports its file: `listingMediaOf({ media: [a, b] })` is `[a, b]`;
  `{ media: undefined }`, `{ media: null }` and `{}` give `[]`; `{ media: 'x' }` gives `[]` (a non-array is never returned); `leadMediaOf` of two items is the first and of
  none is `null`. Depends on T050, T051.

- [X] T053 (done: app `tsc` 0 errors; app lint still 13 problems, the same as T029's baseline, none in `marketplace/index.tsx`, `listing-detail.tsx` or `lib/listing-media.ts`; `client tests/assets` 59/59.) [US6] Verify the app: `npx tsc --noEmit -p expo-client/german-world-club` (0 errors, as at T029), `npm run lint --workspace expo-client/german-world-club`
  (the 13 problems in 12 files that predate 051 are not yours; none may be in `marketplace/index.tsx`, `listing-detail.tsx`, `lib/listing-media.ts`),
  `npm run -w client test -- tests/assets`. Report each.

- [ ] T054 **Manual, a person must do it; do not tick it from an automated run.** On an iPhone and an Android phone (JS-only change, no new native build; on iOS
  a video shows its still until US5's MP4 exists): Marketplace tab with a listing that has one photo, one that has several photos (the first shows), one
  with a video (loops, nothing to press, no time) and one with nothing (the club's fallback); open each (the whole card is the tap target and still opens
  `/marketplace/listing/:id`); scroll a long list fast (no stutter and no wrong picture on a recycled card: if one appears, say so, because it means a
  `recyclingKey` or `key` is not reaching the cell); pull to refresh; search (`q`) and change a category chip (the list reloads, pictures follow). If scrolling
  stutters with several videos, the fallback in `plan.md` Risk 2 applies: drop `playVideo` here (one prop) and report it.

---

## Phase 10: User Story 7 — Threads videos stream with hls.js on the web (Priority: P2, added 2026-12-15)

**Input**: "in the web application use https://github.com/video-dev/hls.js/ to stream the videos in the Thread section."

**Goal**: a video in the web Threads (feed, post page, quote embeds, staff Threads view: they all draw `MediaGrid`) is fetched as
**HLS** (a playlist and byte-ranged fragmented-MP4 media) through hls.js instead of one progressive file. Safari and iOS use their native
HLS; a browser with neither falls back to the progressive file; a video with no HLS rendition (one made before this story) keeps playing
the progressive file. **What the member sees does not change**: poster and ▶ until pressed, then it plays muted with the browser's controls
(feature 010 FR-004 stays, and the original 051 scope left it so on purpose; this story only changes how the bytes arrive).

**Independent Test**: upload a clip; its `variants` hold `video/m3u8` and `video/m4s`; `GET /media/<checksum>/video.m3u8` is a valid VOD playlist that
names only `video.m4s`; in a browser the Threads video plays after the press with the network tab showing `video.m3u8` then ranged `video.m4s` requests
(206) and no `video.webm`; an old video still plays its progressive file.

**Why this is a server story too**: hls.js plays HLS, and the platform makes none. It also needs H.264/AAC (or fMP4 with a codec the
browser's Media Source supports), which exists only after US5. So US7 depends on US5 (T034 licence answer, T038 byte ranges, T040/T041 worker) and must
not start before them.

**Decisions** (also in `plan.md` D16–D19):
- **One rendition, one file, no ladder.** HLS here means a media playlist plus **one fragmented-MP4 file addressed by `#EXT-X-BYTERANGE`**, made by *remuxing*
  the MP4 (`-c copy`, no second encode). One file keeps the "one `asset_variants` row per stored file, one URL per row, content-addressed" model: a segmented
  `.ts` layout would be dozens of rows per video. Adaptive bitrate (several renditions) is **not** built; with clips of at most 25 MB it would add transcode CPU
  for little gain, and it is the first thing to add if the owner wants it.
- **Stored as `video/m3u8` (the playlist) and `video/m4s` (the media)**, not a new `asset_variant` enum value (an enum change cannot be used in the transaction that adds it).
  The playlist names its media by the relative name `video.m4s`, which resolves to `/media/<checksum>/video.m4s`, so the server rewrites nothing.
- **Cost, to be accepted by the owner**: the `m4s` is about the size of the MP4, so every new video stores roughly one more copy, charged to the member's stored-bytes counter like
  every derivative.
- **HLS is optional, unlike the MP4.** A new upload whose HLS step fails still ends `ready` (the poster, WebM and MP4 exist and every client has a progressive fallback); the
  failure is logged and the backfill picks the asset up later. This is the opposite of T041's rule for the MP4 on purpose: no client depends on HLS.
- **The app is not changed**: it plays the MP4 (`expo-video` can play HLS, but that was not asked).

> Read first: T034–T041 above (this story reuses their `want`, shared deadline and missing-outputs logic), `server/src/plugins/02-security-headers.ts`,
> `client/src/member/threads/MediaGrid.tsx`, `client/src/components/ui/LoopingVideo.tsx` (the web's other video component, for style),
> and the hls.js API docs at <https://github.com/video-dev/hls.js/blob/master/docs/API.md> (the current npm version is 1.7.5; read the doc that matches the version you install,
> not memory: option and event names are the part that drifts).

### 10a. Prove the output, then the server

- [X] T055 (done: proven, see plan.md "R-hls". The media file comes out already named `video.m4s`; media ranges start with `sidx`, so T060 asserts `sidx`-then-`moof`, not `moof` first.) [US7] Prove the HLS output before building on it (no code in the repo changes except a note). With the MP4 pass of T040 in place, run by hand in a scratch directory
  (`/private/tmp/claude-501/s/327733924812/scratchpad/hls/`): `ffmpeg -y -i out.mp4 -c copy -f hls -hls_segment_type fmp4 -hls_flags single_file -hls_playlist_type vod -hls_time 4
  -hls_fmp4_init_filename video.m4s video.m3u8` (adjust only what ffmpeg requires) on a 10-second clip that has audio. Record in `plan.md` ("R-hls"): the exact
  command that worked, the playlist text, **what the media file is called inside the playlist** (it must end up exactly `video.m4s`; if ffmpeg names it otherwise, the
  derivation in T058 renames the file and does a literal string replace in the playlist text, and says so), that `#EXT-X-MAP` and every `#EXT-X-BYTERANGE` use
  `length@offset` form, and whether the segments cut cleanly on the keyframes (if a segment is far longer than `-hls_time` the MP4 pass lacks regular keyframes: T058 fixes that
  at the source). Also record the size of `video.m4s` against `out.mp4`. If ffmpeg's `single_file` fMP4 mode does not produce a playlist hls.js can read (check with
  the hls.js demo at <https://hls-js.netlify.app/demo/> only if you serve the files locally, otherwise reason from the format), **stop and ask**: do not fall back to
  hundreds of per-segment rows without the owner's say.

- [X] T056 (done with T035.) [P] [US7] `packages/contracts/src/media.ts` (+ `media.test.ts`): add `'m3u8'` and `'m4s'` to `FORMATS` and to the `ext` enum of `deliveryParamSchema` (T035 added `mp4`);
  add `export function hlsPlaylistOf(item: Pick<MediaItem, 'kind' | 'variants'>): MediaItem['variants'][number] | null` returning the `variant === 'video' && format === 'm3u8'` entry of a
  video, else `null`. Doc comment: the one rule for "is there a stream", used by the web; `m4s` is never returned to a client as something to play (the playlist names it).
  Tests, with counter-assertions: a video holding `video/webm`, `video/mp4`, `video/m3u8`, `video/m4s` → `hlsPlaylistOf` is the m3u8 entry; **`playableVideoOf(item)` and
  `playableVideoOf(item, APP_VIDEO_FORMATS)` still return the webm / the mp4, never the m3u8 or m4s**; `imageVariantsOf(item)` contains none of the four; an item with no m3u8
  → `null`; an image → `null`; `deliveryParamSchema` accepts `m3u8` and `m4s` and still rejects `ts`. Run `npm run -w @gwc/contracts test` and the per-project `tsc`.

- [X] T057 (done: three tables and the migration folded into `052`; `picture-srcset.test.ts` carries the `mp4`/`m3u8`/`m4s` counter-assertion.) [P] [US7] Server format plumbing for the two new formats, three small edits and a migration. (a) `server/src/modules/media/storage.ts` `EXTENSION`: `m3u8: 'm3u8'`, `m4s: 'm4s'`;
  (b) `application/format.ts` `MIME_FOR_FORMAT`: `m3u8: 'application/vnd.apple.mpegurl'`, `m4s: 'video/mp4'` (a fragmented MP4 is an MP4: browsers and Safari's native player want a video type, and `nosniff`
  is sent, so the type must be right); (c) `modules/seo/build-page-meta.ts` `EXTENSION`: the same two names (that table mirrors storage); (d) new migration
  `server/migrations/053_asset_variants_hls.sql` widening `asset_variants_format_check` to `('webp','png','jpeg','webm','mp4','m3u8','m4s')`, written exactly as T036 (header comment, additive,
  Rollback comment). **If `052` has not been applied anywhere yet (nothing has been merged or deployed), extend `052` instead and do not add `053`**: check `git log -- server/migrations/052*` and
  say which you chose. Extend `server/tests/media/picture-srcset.test.ts` (T037): an `m3u8` and an `m4s` row in the fixture appear in no `<source>`.

- [X] T058 (done with T040. The playlist guard `assertSafePlaylist` refuses a foreign file name, a URL, `..`, a missing `#EXTM3U` or `#EXT-X-ENDLIST`; ffmpeg names the media file `video.m4s` itself so no rename was needed.) [US7] `server/src/modules/media/derive-video.ts`: (1) in the MP4 pass of T040 add `-force_key_frames "expr:gte(t,n_forced*2)"` (a keyframe every 2 s, so HLS can cut every 4 s on one and so
  a seek or a loop lands cleanly; mention it in the pass's comment); (2) export `deriveHls(mp4Buffer, { timeoutMs, binary })` running the command recorded in T055 in a temp directory (same
  `mkdtemp` / `rm` discipline as `deriveVideo`), reading back the playlist (text) and the media file, renaming/replacing the file name in the playlist to exactly `video.m4s` if T055 found it differs, and
  returning `{ playlist: { buffer, bytes }, media: { buffer, bytes, width, height } }` (dimensions from `probeVideo` of the MP4 the caller already has). It is a stream copy, so it
  shares the one deadline (T040) and its budget is small; (3) `deriveVideo`'s `want` (T040) gains `'hls'`, which requires an MP4 buffer (derived in the same call, or passed in by the caller as
  `{ mp4: Buffer }` for a backfill that already has one). Add a guard that the playlist text contains `#EXTM3U`, `#EXT-X-ENDLIST` and no `http`, no `/` and no `..` in any non-tag line: if
  not, throw (a malformed playlist must never be stored, it would be served immutably forever).

- [X] T059 (done with T041.) [US7] `server/src/modules/media/worker.ts`: store HLS, as an optional output. Depends on T041, T057, T058.
  Extend the missing-set of T041 to `video/webm`, `video/mp4`, `video/m3u8`, `video/m4s`, `poster/webp`; HLS is **derived from the MP4** (read it back from storage if the asset already has one,
  else from the one just made), never from the original, so a backfill of an old asset first makes its MP4, then its HLS. Store the playlist with `contentType: 'application/vnd.apple.mpegurl'`
  and the media file with `'video/mp4'`, at `keyFor(checksum, { variant: 'video', format: 'm3u8' | 'm4s' })`, insert both `asset_variants` rows and charge both files' bytes through `reserve`, in the
  same transaction as the other outputs. **Failure policy**: a failure of the HLS step alone (an exception from `deriveHls`, a refused reserve for it) is logged
  (`app.log.error({ err, assetId }, 'video hls failed')`), writes **no** HLS row and no bytes, and leaves the asset `ready` (new upload or old), returning `{ outcome: 'ready', hls: 'failed' }`;
  the MP4/WebM/poster rules of T041 are unchanged. Update the doc comment: "the one rule that an asset is never `processing` forever stands; HLS is the one derivative a client can do without".

- [X] T060 (done in `video-async.test.ts`: playlist content, contiguous byte ranges fetched with `Range` (206) starting `ftyp` / `sidx`+`moof` and ending at the file's length, HLS failure leaves the asset ready and uncharged, quota rollback of HLS alone, a corrupt original still fails a new upload. 29/29 against PostgreSQL 17 and the real ffmpeg.) [US7] Server tests for HLS in `server/tests/media/video-async.test.ts` (same `skipIf(!RUNNABLE)`; say if it skipped). Cases with counter-assertions: (1) after a new upload, `variants`
  hold `video/m3u8` and `video/m4s`, the playlist answers `200` with `content-type: application/vnd.apple.mpegurl` and `cache-control` immutable, starts with `#EXTM3U`, ends with
  `#EXT-X-ENDLIST`, and **every non-tag line is exactly `video.m4s`** (counter: none contains `/`, `..`, `http` or `original`); (2) parse the playlist's `#EXT-X-MAP` and `#EXT-X-BYTERANGE`
  entries (`length@offset`), fetch each range of `video.m4s` with `Range` (T038) and assert the init range starts with a `ftyp` box and contains `moov`, every media range starts with `moof`, and the ranges are
  contiguous and end at the file's length; (3) the quota counter equals original + webm + mp4 + m4s + m3u8 + poster; (4) **HLS is optional**: make `deriveHls` fail (stub it with `vi.spyOn` on the
  module, or feed a worker with a playlist-guard violation) → the asset ends `ready` with webm, mp4 and poster and **no** m3u8/m4s rows, counters not charged for them; the same corruption of the *original*
  still ends a new upload `failed` (T042 case 5's twin); (5) the backfill (T043/T061): an old `ready` asset with webm+poster only gains mp4, m3u8 and m4s in one job, charged exactly their bytes, still `ready`;
  a second run is `already-ready`. Add to `tests/helpers/media.ts` any helper you need (a `fetchRange(app, url, 'bytes=a-b')`).

- [X] T061 (done with T043: one script, `media:backfill-derivatives`; `media:backfill-mp4` is the same file with `--only mp4`. No `--apply` run.) [US7] Extend the backfill script of T043 (`server/src/scripts/backfill-video-mp4.ts`; rename it `backfill-video-derivatives.ts` and the package.json script to
  `media:backfill-derivatives`, leaving `media:backfill-mp4` as a second script line pointing at the same file with `--only mp4` so the name used in T047/T049 still works). `--only mp4|hls|all`
  (default `all`) chooses which missing derivative selects an asset: mp4 → no `video/mp4` row, hls → no `video/m3u8` row. `findAssetsMissingMp4` becomes
  `findAssetsMissingDerivatives(pg, { only, limit })`; update its test (T043) with the hls cases (a ready video with an mp4 but no hls is listed under `hls` and `all`, not under `mp4`; one with both is never listed).
  Dry run stays the default, `--apply` is the owner's act, and **no run with `--apply` is part of this task**.

### 10b. The web

- [X] T062 (done: `media-src 'self' blob:` and nothing else; the comment says why. `tests/console/shell-csp.test.ts` asserts it on `/`, `/en` and the console shell, and that `default-src`, `object-src`, `frame-ancestors` and the nonce-only `script-src` are unchanged and `blob:` is in no other directive. **Checked, partly:** the policy's `script-src` is `'nonce-…'` alone (no `'self'`, no `'strict-dynamic'`) and the console had no dynamic import before. Headless Chrome, against a throwaway page that sends the same header, loaded a module `import()`ed from a nonced module script, with and without an un-nonced `modulepreload` link in the page. Firefox would not start headless in this environment and Safari was not available, so those two are on the manual list (T071); the component degrades to the progressive file if a browser refuses the chunk. Vite's injected `modulepreload` link carries no nonce and would be refused and logged each time, so `client/vite.config.ts` sets `build.modulePreload: false` (the one lazy chunk has no CSS and nothing behind it; the call becomes `import()` with an empty dependency list, confirmed in a scratch build).) [P] [US7] Let the browser stream: `server/src/plugins/02-security-headers.ts`. The helmet CSP is `default-src 'self'` with only `img-src` widened, and the server serves the console itself
  (`@fastify/static`, `app.ts`), so `media-src` falls back to `'self'` and **a `blob:` media source is blocked**: hls.js plays through Media Source Extensions and attaches a `blob:` URL to the `<video>`, so
  without this the stream plays nothing in Chrome, Firefox and Edge (Safari's native HLS is unaffected). Add `'media-src': ["'self'", 'blob:']` and nothing else (no `worker-src`: T064 turns hls.js's worker off). Update the
  file's comment (it lists why each directive is there). Read `server/tests/console/shell-csp.test.ts` first and add to it (or beside it) an assertion that the CSP of the console shell contains `media-src 'self' blob:`
  and still contains `default-src 'self'`, `object-src 'none'` and `frame-ancestors 'none'` (counter-assertion: nothing was loosened: the header does not contain `unsafe-eval`, `unsafe-inline` for scripts, or `*`).
  Note for the report: in development the Vite dev server (another origin) is not governed by this header; the production console is.

- [X] T063 (done: `hls.js` 1.7.5 (Apache-2.0) in `client/package.json` `dependencies`; `package-lock.json` +7 lines; no audit finding names it. Build, measured from a clean `HEAD` worktree against this tree: entry chunk 945.42 kB → 946.24 kB (+0.82 kB; gzip 266.37 → 266.63 kB, with `modulePreload: false`), hls.js in its own chunk of 580.29 kB (181.11 kB gzip) that is fetched only when a video is pressed on a browser with no native HLS. The 889 kB of the old `client/dist` is from an earlier build and is not the baseline.) [P] [US7] Add the dependency: from the repo root `npm install --workspace client hls.js@^1.7.5` (confirm the version with `npm view hls.js version` first and use the current 1.x), then confirm
  `client/package.json` lists it under `dependencies` and `package-lock.json` changed only for hls.js and its own dependencies (`git diff --stat`). It is imported **only dynamically** (T064), so it lands in its own
  chunk and the console's first load does not grow (check: `npm run -w client build` and compare the entry chunk size to before; report both numbers; do not paste build output).

- [X] T064 (done: `client/src/components/ui/StreamedVideo.tsx`, the only file that names hls.js, through `import type` and one `import()`.) [US7] Create `client/src/components/ui/StreamedVideo.tsx` (web), the **only** file that imports `hls.js`. Props: `playlist: string | null` (the m3u8 url), `fallback: string | null` (the progressive file
  url, from `playableVideoOf`), `poster?: string | null`, `label: string`, `width: number`, `height: number`, `className?: string`. Renders one `<video>` with `poster`, `width`, `height`, `muted`, `autoPlay`
  is **not** used (play from an effect, like `LoopingVideo`), `controls`, `playsInline`, `preload="none"`, `aria-label={label}`, `className`, as `MediaGrid`'s `<video>` has today. Source selection on mount, in this order:
  1. no `playlist` → `video.src = fallback` (today's behaviour, byte for byte);
  2. `video.canPlayType('application/vnd.apple.mpegurl')` is non-empty (Safari, iOS) → `video.src = playlist`, hls.js is **not imported**;
  3. otherwise `const { default: Hls } = await import('hls.js')` and `if (Hls.isSupported())` → `const hls = new Hls({ enableWorker: false, autoStartLoad: true })`, `hls.loadSource(playlist)`,
     `hls.attachMedia(video)`; keep `hls` in a ref and `hls.destroy()` in the effect's cleanup (unmount, `playlist` change, a second effect run), and guard the async gap with a `cancelled` flag so a component that unmounted
     while the chunk loaded creates nothing. `enableWorker: false` is deliberate (CSP: no `worker-src` was added, and a short clip gains nothing from a worker);
  4. otherwise `video.src = fallback`.
  Errors (`hls.on(Hls.Events.ERROR, (_event, data) => …)`, event and type names from the installed version's typings in `node_modules/hls.js/dist/hls.d.ts`: read them, do not guess): for a **fatal** error of the network
  type call `hls.startLoad()` once; of the media type call `hls.recoverMediaError()` once; any other fatal error, or a second one, `hls.destroy()`, `console.error('StreamedVideo.hls', data)` and
  `video.src = fallback` (then it plays the progressive file as before). A non-fatal error is logged with `console.error` only. If the dynamic `import()` itself rejects (chunk blocked, offline), log
  `console.error('StreamedVideo.import', error)` and use the fallback. Nothing is stored in state to show a failure: the person sees the video play, or the old file play (CLAUDE.md: clients log, they do not show).
  Doc comment, why: it is the only place the web attaches hls.js, so "native first, hls.js second, progressive last, one instance per element, destroyed with it" is decided once; Threads' `MediaGrid` uses it,
  `LoopingVideo` deliberately does not (an ambient loop of a short clip needs no streaming).

- [X] T065 (done: `client/tests/components/streamed-video.test.tsx`, 15 cases. The 'never loaded' counter counts reads of the module's `default`, because vitest runs a mock factory once and caches it; checked by mutation: a component that imports hls.js eagerly fails nine of them, including (a) and (b).) [US7] Test `StreamedVideo` in `client/tests/components/streamed-video.test.tsx` (new). `vi.mock('hls.js', …)` with a fake default export: a class recording `loadSource`, `attachMedia`, `on`, `startLoad`,
  `recoverMediaError`, `destroy`, with a static `isSupported` you can flip, plus an `Events`/`ErrorTypes` object matching the real names, and a module-level counter incremented in the factory so a test can prove hls.js was
  **never loaded**. Stub `HTMLMediaElement.prototype.canPlayType` (`vi.spyOn`), restore in `afterEach`. Cases, each with its counter-assertion: (a) `playlist` null → `src` is `fallback`, hls.js never loaded; (b) native HLS
  (`canPlayType` returns `'maybe'`) → `src` is the playlist, hls.js never loaded; (c) MSE (`canPlayType` returns `''`, `isSupported()` true) → `loadSource(playlist)` and `attachMedia(<the video element>)` each called once and the
  element has no `src` attribute (counter: native path not taken); (d) neither supported → `src` is `fallback`, no instance; (e) unmount calls `destroy` exactly once, and changing `playlist` destroys the old instance and creates
  one new one; (f) unmounting before the dynamic import resolves creates no instance (`await` a resolved promise, then assert the constructor was never called); (g) a fatal network error calls `startLoad` once, the second
  fatal error destroys it, logs `console.error` with `'StreamedVideo.hls'` and switches `src` to `fallback`; a fatal media error calls `recoverMediaError` once; a non-fatal error calls neither (counter);
  (h) a rejected import logs `'StreamedVideo.import'` and uses `fallback`; (i) `muted`, `controls`, `playsInline` set and `poster`/`width`/`height` as given;
  (j) `await expectNoA11yViolations(container)` from `../setup`. Depends on T064.

- [X] T066 (done: `MediaGrid.tsx` `VideoItem` uses `StreamedVideo` with `hlsPlaylistOf` and `playableVideoOf`; a video with neither keeps its poster button.) [US7] Use it in Threads: `client/src/member/threads/MediaGrid.tsx`. Depends on T044 (it also edits this file: apply T044's `imageVariantsOf` change first or together), T056, T064. In `VideoItem`, keep the
  poster-and-▶ button and the `playing` state exactly as they are; when `playing`, replace the inline `<video …>` with
  `<StreamedVideo playlist={hlsPlaylistOf(item)?.url ?? null} fallback={playableVideoOf(item)?.url ?? null} poster={item.posterUrl} label={item.alt} width={item.width} height={item.height} className={className} />`
  (`hlsPlaylistOf` and `playableVideoOf` from `@gwc/contracts/media`; delete the file's own `item.variants.find((v) => v.variant === 'video')`, FR-009). If **both** are `null` (a video with no playable file) the ▶ must not
  start anything: render the poster button as it does when `source` is missing today (keep that behaviour; do not invent one). Update the file's doc comment: a video shows its poster until the member presses play, then
  streams (HLS through hls.js, or natively on Safari, or the progressive file) and plays muted with controls. `memberThreads.playVideo` stays; no string is added or removed (so `test:i18n` is untouched).

- [X] T067 (done: `client/tests/member/threads-media-hls.test.tsx`, 6 cases. There was no existing Threads/MediaGrid test, so nothing needed fixing.) [US7] Test it at the `MediaGrid` level in a new `client/tests/member/threads-media-hls.test.tsx` (follow the harness of the existing Threads media/grid test: `rg -l "MediaGrid|memberThreads" client/tests` and copy its
  render helper; mock `hls.js` as in T065). Cases: (a) before the press there is no `<video>` and hls.js is not loaded (the poster button is shown, counter: the feed does not stream on render); (b) pressing ▶ on a
  video with an m3u8 variant and MSE support calls `loadSource` with that playlist url; (c) the same video with no m3u8 variant gets `src` = its `video/webm` url (the old path) and hls.js is not loaded;
  (d) an image item still renders an `<img>` with `srcSet` that contains neither `.m3u8`, `.m4s`, `.mp4` nor `.webm` (counter-assertion, shared with T044); (e) a post with five videos creates **no** hls.js instance until one is
  pressed, and pressing one creates exactly one. Also run the existing Threads tests (`npm run -w client test -- tests/member`) and fix any that clicked ▶ and asserted the old inline `<video src>`.

- [X] T068 (done with a deviation: `server/tests/threads/media.test.ts` had **no video case**, so a new `describe` uploads a real clip, runs the job and reads the post back as another member: the video files are exactly `m3u8, m4s, mp4, webm`, they share one directory, `posterUrl` is set and no variant is `poster`; and a photo has none of them. Gated on `hasFfmpeg` like `video-async.test.ts`, not on `hasVideoPipeline`, whose one-second probe clip fails the poster step on this machine's ffmpeg (committed code does the same: `HEAD` fails identically on a one-second clip). Passed, 9/9.) [P] [US7] Pin on the server that the Threads payload carries the stream. In `server/tests/threads/media.test.ts` (its video case is the one that needs a real transcode; keep its `skipIf`), after the existing
  video assertions add that the post's media item `variants` contain `video/m3u8` and `video/m4s` with non-empty urls, **and** `posterUrl` is still set and no variant is named `poster`; and that an image item's
  variants contain no `m3u8`/`m4s` (counter). Run `npm run -w @gwc/server test -- tests/threads/media.test.ts` (needs PostgreSQL and ffmpeg; report a skip honestly).

### 10c. Close the loop

- [X] T069 (done in the same edit as T047: Threads is still tap-to-play but streams through `StreamedVideo`, HLS is one rendition in one fMP4 file and optional, the CSP and `modulePreload: false`, and that the nonce question was checked in Chrome only.) [P] [US7] Update `CLAUDE.md` (feature 051 paragraph). Replace "Web Threads (`MediaGrid`) is still tap-to-play on purpose: it was not asked for." with: Threads is still tap-to-play (poster, ▶, muted, controls) but its
  bytes arrive as HLS through `StreamedVideo`, the only file that imports `hls.js` (dynamically; native HLS first on Safari, hls.js with its worker off second, the progressive file last), HLS is **one rendition in one
  fragmented-MP4 file addressed by byte ranges** (`video/m3u8` and `video/m4s`, remuxed from the MP4, so no second encode, and about one more copy of the video in stored bytes), it is **optional** (a failed HLS step leaves the
  asset `ready`, and an asset without it plays its progressive file), it needs the CSP's `media-src … blob:` and the delivery route's byte ranges, and `playableVideoOf` never returns it. Add `media:backfill-derivatives` where the MP4
  backfill is mentioned (T047).

- [X] T070 (done, same run as T048 plus: `tests/components`, `tests/member`, `tests/assets`, `tests/offers` are inside the client suite above; `StreamedVideo.tsx` and `MediaGrid.tsx` add no lint error that was not there (`MediaGrid`'s two `react-refresh` errors predate this, it already exported `srcSetOf` and `smallestUrl`); build: entry 945.42 → 946.24 kB, `hls.js` a separate 580.29 kB chunk, see T063. Not run, deliberately: nothing was pointed at any database but the throwaway one, and `media:backfill-derivatives` was never run with `--apply` (only its dry run, against that database).) [US7] Verify, from the repo root, and report each result (skipped is not passed; the baseline of T032 and T048 stands): `npm run -w @gwc/contracts test`; per-project `tsc --noEmit` for contracts, client, app;
  `npm run -w client test -- tests/components tests/member tests/assets tests/offers`; `npm run -w client lint` (59 pre-existing, none in `StreamedVideo.tsx` or `MediaGrid.tsx`); `npm run -w client test:i18n`;
  `npm run -w client test:tokens`; `npm run -w client build` (entry chunk size before/after, and that `hls.js` is a separate chunk); `npm run -w @gwc/server test -- tests/media tests/threads tests/console`
  (PostgreSQL and an H.264-capable ffmpeg needed, else the new server suites are written, not run, and you say so); `git status` shows only this phase's files, `package-lock.json` and `specs/051-…/`, and
  `specs/050-city-subscription/` is untouched.

- [ ] T071 **Manual, a person must do it; do not tick it from an automated run.** Production-like (the server serving the built console, so the real CSP applies: `npm run -w client build`, then run the server):
  (1) Chrome and Firefox: open a Threads post with a video you uploaded after T059, press ▶: it plays; network tab shows `video.m3u8`, then `video.m4s` with `206` responses, no `video.webm`; the console shows **no** CSP
  violation (a `media-src` violation here means T062 is wrong). (2) Safari on macOS and an iPhone: plays natively (`video.m3u8` requested by the browser itself; hls.js chunk not requested). (3) A video uploaded **before**
  this story still plays (network tab: its progressive file), and after `npm run -w server media:backfill-derivatives -- --apply --limit 5` against a **development** database it streams. (4) Pause, scroll away and back, leave the
  page: no stray requests continue (the instance is destroyed). (5) A feed of ten videos downloads nothing until one is pressed. Record browser, version and what you saw.

---

## Phase 11: Prove it, then share the rules (blocks Phases 12–14, added 2026-12-15 (3))

**Input** (three jobs, one request): "revert the hls for the web application and use Video.js v10 for the Thread Videos - and revert back the generic Video html for the marketplace listing and offers listing; second job is that in the
Threads section the video aspect ratio should be same as the video, do not enforce the 16:9 aspect ratio for both web-application and expo client; third job for the marketplace and offers section if a portrait video presented then it
should be view like this css object-fit: contain".

**Goal**: settle the one thing that can stop the first job (does Video.js run under this server's Content-Security-Policy?), and write the three rules the other phases share (a video's real shape, the largest box inside a limit, and
"portrait means contain") exactly once, in `@gwc/contracts/media`.

**Why a rule about shape is needed at all (measured 2026-12-15, the bundled ffmpeg 6.0)**: a 640×360 H.264 clip remuxed with `-display_rotation:v 90` — what a phone writes for a portrait recording — gives
`probeVideo` → `{ width: 640, height: 360 }`, which `ingestVideo` stores in `assets.width/height` and the API sends as `MediaItem.width/height`, while the WebM, MP4 and poster the worker makes from it are **360×640**. Every Threads box is sized from
`item.width / item.height` (`MediaGrid.tsx:88`, `media-carousel.tsx:63`), so a portrait phone video is put in a landscape box and cropped, whatever CSS is applied afterwards. That is exactly the symptom of the second job, so its fix starts with the data.

> Read first: `specs/051-…/spec.md` User Stories 8–11, `plan.md` "Amendment 2026-12-15 (3)" (D20–D28, Risks 6–10), `packages/contracts/src/media.ts` (lines 160–240), `server/src/modules/media/derive-video.ts` (`probeVideo`, line 94),
> `server/src/plugins/02-security-headers.ts`, `client/vite.config.ts`, `client/src/konsole.tsx`. Constraints that hold for every task below: do **not** edit `expo-client/german-world-club/app.config.js` or `server/src/app.ts` (the owner's own uncommitted work),
> `specs/050-city-subscription/`, or anything that needs `PRODUCTION_DATABASE_URL` (never read, print or use it); never run `media:backfill-*` with `--apply`; never run a server test suite against the `DATABASE_URL` in `server/.env` (suites TRUNCATE tables): create a
> throwaway PostgreSQL if one is needed, with the database named `german_world_club` and `('delete-member.sql')` pre-inserted into `schema_migrations` (an existing defect of the migration runner).

- [X] T072 (done: Video.js 10.9.0 works under the real policy; skin CSS must be in the entry; recorded in plan.md R-videojs) **Spike, no repo change except one note in `plan.md`: prove Video.js v10 plays a progressive file under this server's real Content-Security-Policy, and read its real API.** Work in a NEW EMPTY directory under the scratchpad
  (`/private/tmp/claude-501/s/327733924812/scratchpad/vjs-spike/app` for the npm project, scripts you write in the sibling `…/vjs-spike/scripts`; run scripts by absolute path and never from inside `node_modules`).
  (1) `npm init -y`, then `npm i react@19.2 react-dom@19.2 vite@8 @vitejs/plugin-react @videojs/react@10.9.0`. **Read, do not guess,** the installed typings under `node_modules/@videojs/react/` (find the `.d.ts` with `ls -R | grep d.ts`): exported names and prop types of
  `VideoPlayer`, `VideoSkin`, `Video` and `I18nProvider`; whether `autoPlay`, `muted`, `playsInline`, `preload`, `poster`, `onError` and `aria-label` are accepted and on which of the three; whether `ref` reaches the `<video>`; the package's `license`, which `peerDependencies`
  are NOT optional, and `sideEffects`. List the shipped locale folders and say **whether a `de` pack exists** and its exact import path (`ls -R node_modules/@videojs/react | grep -i locales`).
  (2) Build a page in the docs' pattern: `<I18nProvider locale="de"><VideoPlayer poster={…}><VideoSkin style={{ width: '100%', height: '100%', '--media-object-fit': 'contain' }}><Video src={…} muted playsInline autoPlay /></VideoSkin></VideoPlayer></I18nProvider>`
  rendered into a fixed 300×300 box and a fixed 200×350 box, with the Video.js code behind a dynamic `import()`. Make a 3-second WebM, MP4 and poster with the bundled ffmpeg (`server/tests/helpers/media.ts` `shortVideo` shows the flags). Import the skin CSS twice, in two
  builds: (a) from the lazy module, (b) from the entry. `vite build` both; record each chunk's raw and gzip size (`gzip -c file | wc -c`) and the CSS size.
  (3) Serve each build from a small Node `http` server (in `…/scripts`) that sends **the exact `Content-Security-Policy` the club's server sends for the console shell**. Print it, do not write it from memory: `02-security-headers.ts` lines 40–60 are plain data on top of helmet's defaults with nonces on, so register helmet
  with those directives in a throwaway script and print the header for one request. Put that request's nonce on the entry `<script type="module">` and on the entry `<link rel="stylesheet">`, as the server does for the shell. Record the policy.
  (4) Open each page in headless Chrome (`"/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" --headless=new --enable-logging=stderr --v=0 --dump-dom <url>`), with a script in the page that writes `getBoundingClientRect()` of the skin root and of the `<video>` into the DOM after one second.
  Record: every "Refused to …" CSP line and what it blocked; whether the skin's control bar and large centre play button are in the DOM; whether build (a)'s lazily attached stylesheet loaded or was refused (this decides D28); the two rects (does `height: 100%` fill the box, and does the `<video>` letterbox inside it with `--media-object-fit: contain`?);
  and whether `autoPlay muted` started playback (`!video.paused`).
  (5) Replace the placeholder line "R-videojs result (T072)" at the end of `plan.md` with: the versions, the policy it ran under, the sizes, the violations (or "none"), the exact names and props read, whether `de` exists, and the answers to (4). Delete the spike directory.
  **Stop conditions** (write which one applied in the note, and say so in your report): (a) the skin is visibly broken under the policy (unstyled, no controls) → **do not widen `style-src`, that is a security control only the owner may weaken**; mark T076–T087 blocked, and do US9 and US10 (they do not need Video.js).
  The fallback that needs no answer is US8 with the plain native `<video controls muted>` in place of the player. (b) A lazily attached stylesheet is refused → D28 stands (CSS in the entry) and nothing else changes. (c) `height: 100%` does not fill the box → T077 uses the documented `aspectRatio` style on the skin instead and plan D22 says so.

- [X] T073 [P] Add the three shape rules and the box function to `packages/contracts/src/media.ts` (after `imageVariantsOf`), with doc comments that say **why** (D21: a phone-recorded portrait clip has landscape `width`/`height` and portrait files), and tests in `packages/contracts/src/media.test.ts`:
  `export type VideoFit = 'cover' | 'contain'`;
  `aspectOf(item: Pick<MediaItem,'kind'|'variants'|'width'|'height'>): { width: number; height: number }` → the `width`/`height` of `playableVideoOf(item)` when there is one, else the item's own (an image, or a video with no file yet);
  `isPortraitVideo(item)` → `item.kind === 'video'` and `aspectOf(item).height > aspectOf(item).width` (a square is not portrait: one comparison, easy to change);
  `videoFitOf(item): VideoFit` → `isPortraitVideo(item) ? 'contain' : 'cover'` (a photo is always `'cover'`, even a tall one);
  `boxWithin(shape: {width:number;height:number}, limit: {width:number;height:number}): {width:number;height:number}` → the largest box of `shape`'s ratio inside `limit`: `scale = Math.min(limit.width / shape.width, limit.height / shape.height)`, each side `Math.floor(side * scale + 1e-9)`;
  a limit side may be `Infinity`, but if `scale` is not finite and positive, or `shape` is not positive, it throws a `RangeError` (so "no limit at all" is a loud mistake, not `NaN`).
  Tests (each with the counter-assertion that makes it non-vacuous): a video item with `width: 640, height: 360` and `video` variants `webm`/`mp4` of 360×640 → `aspectOf` = 360×640, `isPortraitVideo` true, `videoFitOf` `'contain'`; **the same item with no `video` variant** → 640×360 and `'cover'`;
  a 1280×720 video → `'cover'`; a 1000×1000 video → `'cover'`; a 640×1000 **image** → `'cover'` and `isPortraitVideo` false; a video whose only variant is `mp4` still answers; a video that also has `m3u8`/`m4s` variants never has those used for its shape;
  `boxWithin({720,1280},{Infinity,520})` → 292×520; `boxWithin({720,1280},{360,480})` → 270×480; `boxWithin({1280,720},{360,480})` → 360×202; `boxWithin({1000,1000},{360,480})` → 360×360; `boxWithin({1,1},{Infinity,Infinity})` and a zero-width shape throw `RangeError`.
  Run `npm run -w @gwc/contracts test` and `npm run typecheck` (contracts, client and app must stay at 0 errors).

- [X] T074 (done: probeVideo swaps for a quarter turn; mutation-checked: 2 of 6 tests fail on the old probe) [P] Report a video's **displayed** size for new uploads: `probeVideo` in `server/src/modules/media/derive-video.ts` (line 94). `ffmpeg -i` prints, under the video stream's line, `displaymatrix: rotation of 90.00 degrees` (measured; the sign may differ for a clip rotated the other way).
  Parse `/displaymatrix: rotation of (-?\d+(?:\.\d+)?) degrees/`; when `Math.round(Math.abs(angle) / 90) % 2 === 1` swap `width` and `height`; any other angle (0, 180) changes nothing. Comment why (a phone's portrait clip is a landscape frame plus this flag, and every later reader trusts `assets.width/height`).
  Do **not** touch the callers that probe the worker's own output (lines ~200, 229, 296): ffmpeg has already rotated those files and written no matrix, so nothing swaps twice (a test below proves it). **No data migration**: rows already stored keep their size and the clients read the delivered file's (T073); say so in a comment on `ingestVideo`.
  Tests: add `rotatedVideo({ degrees })` to `server/tests/helpers/media.ts` (take `shortVideo({ seconds: 3, width: 640, height: 360 })`, then `ffmpeg -y -display_rotation:v <degrees> -i in.mp4 -c copy out.mp4` with the same binary that helper uses; read the printed rotation for 90 and 270 in the test rather than assuming a sign).
  New `server/tests/media/probe-rotation.test.ts`, gated on `hasFfmpeg` (the 3-second clip: the 1-second probe clip in `hasVideoPipeline` cannot make a poster on this machine's ffmpeg, an existing, identical-at-HEAD defect): (1) a 90° clip probes as 360×640 and a 270° one too; (2) a 0° clip stays 640×360 and a 180° clip stays 640×360 (counter);
  (3) `deriveVideo` of the 90° clip gives WebM, MP4 and poster of 360×640, and `probeVideo` of the derived MP4 is 360×640 (no double swap). In the SQL part of the suite (skips loudly without a database, as the neighbouring tests do, and say so if skipped), following `server/tests/media/video-async.test.ts`' upload helper:
  uploading the 90° clip stores `assets.width/height` = 360/640 and the API's `MediaItem.width/height` agree with its `video` variants. Run `npm run -w @gwc/server test -- tests/media`.

- [X] T075 (done: fit on the app LoopingVideo, both layers) [P] The app's `LoopingVideo` takes a `fit`: `expo-client/german-world-club/src/components/looping-video.tsx`. Add `fit?: VideoFit` (type from `@gwc/contracts/media`, default `'cover'`) and use it for **both** `contentFit` props (the still `Image` under the video, line ~96, and `VideoView`, line ~106): they were hard-coded `"cover"`, and a still that stays `cover`
  while the video is `contain` would jump when the first frame renders. Update the header comment (one line: why `fit` exists, D24). Extend `client/tests/assets/expo-looping-video.test.ts` (it reads the file, as its other assertions do; it has no `contentFit` assertion today): the file contains `contentFit={fit}` exactly twice and no `contentFit="cover"` literal;
  `fit` defaults to `'cover'` (counter: a caller that passes nothing is unchanged); the one-`VideoView` and `nativeControls={false}` assertions still hold. `npm run -w client test -- tests/assets` and `npm run lint --workspace expo-client/german-world-club` (13 problems, none new).

**Checkpoint**: T073–T075 are the foundation of Phases 12–14; T072 gates only Phase 12.

---

## Phase 12: User Story 8 — Threads videos on the web play in Video.js v10; hls.js is removed (Priority: P1, added 2026-12-15 (3))

**Input**: "revert the hls for the web application and use Video.js v10 for the Thread Videos - and revert back the generic Video html for the marketplace listing and offers listing".

**Goal**: spec User Story 8. A Threads video is still poster, then ▶ (our button), then a player; the player is Video.js v10 loaded on the press. hls.js, `StreamedVideo`, the policy's `blob:` and the Vite comment about them are gone. The offers and the marketplace keep their bare muted looping
`<video>`, and a test pins that.

**Independent Test**: spec US8 scenarios 1–7. Concretely: `npm run -w client test -- tests/member tests/components` is green; `rg -i hls client/src client/package.json` is empty; in a production-like run the Threads video plays after ▶ with the skin's controls and the console shows no policy violation.

**Decisions** (plan D20, D25, D27, D28): `@videojs/react` only, `ThreadVideo.tsx` its one importer; a manual `import()` with `.catch`, **not** `React.lazy` (the console has no error boundary: a rejected lazy import would unmount the whole app); native `<video controls muted>` as the fallback;
the skin's CSS goes in the console's own stylesheet; the policy goes back to what it was.

> Read first: T072's note in `plan.md` (the exact component and prop names below come from there; where this phase writes a name in code font and T072 recorded a different one, **T072 wins**), `client/src/member/threads/MediaGrid.tsx`, `client/src/components/ui/StreamedVideo.tsx` (what is being replaced: its
> `console.error('StreamedVideo.hls' | '.import')` conventions), `client/src/i18n/index.tsx` (`useLocale`, `LocaleProvider`), `client/src/components/ui/Spinner.tsx`.

- [X] T076 (done: @videojs/react 10.9.0 Apache-2.0; video.js shim only via @videojs/core) [US8] Install the player in the client only: `npm install -w client @videojs/react@^10.9.0` (from the repo root; the version T072 proved). Do **not** remove `hls.js` yet (Threads still imports it until T079). Afterwards: `npm ls @videojs/react` shows one copy; `npm ls video.js` shows it only under `@videojs/react → @videojs/core` at the same 10.9.0 (the small shim arrives as `@videojs/core`'s own dependency and is not ours to import: `client/package.json` must not list `video.js`, and no source file imports it; T084 checks both);
  `node -e "console.log(JSON.parse(require('fs').readFileSync('node_modules/@videojs/react/package.json','utf8')).license)"` prints `Apache-2.0` (`package.json` is not in the package's `exports`, so `require('@videojs/react/package.json')` throws; if it prints anything else, stop and report: the licence is the owner's to accept); `git diff --stat` shows `client/package.json` and `package-lock.json` only; `npm run typecheck` is still 0 errors for contracts, client and app. Record the install's peer-dependency warnings, if any.

- [X] T077 [US8] Create `client/src/member/threads/ThreadVideo.tsx`: `export default function ThreadVideo({ src, poster, label, onUnplayable }: ThreadVideoProps)` with `export type ThreadVideoProps = { src: string; poster: string | null; label: string; onUnplayable: () => void }`.
  It is the **only** file in `client/` that imports `@videojs/react` (T084 enforces it), and it imports **no CSS** (D28: the skin's CSS is in the entry, T082). Render the structure T072 verified, from `@videojs/react/video`: `<VideoPlayer poster={poster ?? undefined}><VideoSkin style={SKIN_STYLE}><Video src={src} muted playsInline autoPlay preload="metadata" aria-label={label} fallback={null} … /></VideoSkin></VideoPlayer>` (**`fallback={null}`**: `Video`'s default renders a "Video player not working?" link to videojs.org inside the element; the club's markup carries no link out)
  with `SKIN_STYLE = { width: '100%', height: '100%', '--media-object-fit': 'contain' } as CSSProperties` at module level (a constant, not an object rebuilt each render; use the `aspectRatio` variant instead if T072 stop-condition (c) applied). A short comment on each choice, **why**: `muted` (nothing in a feed makes sound on its own, Threads FR-004; the member can unmute with the skin's control),
  `autoPlay` (the player is only mounted by a press, so this is the press continuing, and muted autoplay is the allowed case; it is not the ambient autoplay `LoopingVideo` refuses), no `loop` (a post's video ends), no `controls` (the skin supplies them), `contain` (the box already has the video's shape; this keeps a rounding pixel from cropping).
  `aria-label={label}` goes on `Video` (T072: its props extend `VideoHTMLAttributes<HTMLVideoElement>` and it reaches the `<video>`; the skin's own root is a `role="group"` labelled "Mediaplayer").
  `onError` (the typed handler T072 found): `console.error('ThreadVideo.play', el.error ?? event)` then `onUnplayable()`. On unmount pause the element (a `ref` to the `<video>` if T072 found it forwards; `useEffect(() => () => ref.current?.pause(), [])`): the docs say nothing about unmount, so do not rely on it.
  No locale handling yet (T083). `npm run typecheck`.

- [X] T078 (done: 7 tests; jsdom stand-ins, real library proved in Chrome (T072)) [US8] Test the wiring of `ThreadVideo` in `client/tests/member/thread-video.test.tsx`. Mock `@videojs/react/video` with stand-ins that render `<div data-testid="player" data-poster={poster}><div data-testid="skin" style={style}>{children}</div></div>` and a `<video>` that forwards its props (the real library is exercised by T072 and T087, not by jsdom).
  Assert: `src` reaches the `<video>`; it is `muted`, `playsInline`, `autoPlay`, and has no `loop` and no `controls` attribute (counter-assertion: a test that did not look for `loop` would pass a player that loops); the poster is on the player; the skin style is 100% × 100% with `--media-object-fit: contain`; the label is the accessible name;
  firing `error` calls `onUnplayable` once and logs `ThreadVideo.play` (spy `console.error`); unmounting calls `pause` (spy `HTMLMediaElement.prototype.pause`). `vi.unstubAllGlobals()` in `afterEach`. `npm run -w client test -- tests/member/thread-video.test.tsx`.

- [X] T079 [US8] Use it in `client/src/member/threads/MediaGrid.tsx` (`VideoItem`, lines 33–63; also its header comment, lines 6–19, which still describes hls.js). Remove the imports of `hlsPlaylistOf` and `StreamedVideo`; keep `playableVideoOf`, `imageVariantsOf`, `srcSetOf`, `smallestUrl` and every export unchanged
  (`OfferPicture`, `Marketplace`, `Store`, `Avatar`, `OrganisationView` import `smallestUrl`). New behaviour, state `'poster' | 'loading' | 'player' | 'native'`:
  the poster `<img>` and ▶ `<button type="button">` exactly as today (including `aria-label={t.memberThreads.playVideo}`), and **when the item has no `playableVideoOf` file pressing does nothing at all** (no import; as today);
  on press, `import('./ThreadVideo')` (a module-level `() => import('./ThreadVideo')`; the browser caches the module, so a second video costs nothing) while the box shows the poster with a `Spinner` (`components/ui/Spinner`, size `sm`) in place of ▶ (a waiting box must show the loader, not nothing);
  on resolve render `<ThreadVideo src={file.url} poster={item.posterUrl} label={item.alt} onUnplayable={…back to 'poster'} />`; on reject `console.error('MediaGrid.loadPlayer', error)` and render the **native fallback**:
  `<video src={file.url} poster={item.posterUrl ?? undefined} controls muted autoPlay playsInline preload="metadata" aria-label={item.alt} className="h-full w-full object-contain" onError={…console.error('MediaGrid.nativeVideo', …) and back to 'poster'} />`.
  The file is always `playableVideoOf(item)?.url` (WebM, else MP4) and never a playlist. Sizing and ratio are **not** this task (T088 owns the box); until then keep `className` as it is.
  Then `rg -n "StreamedVideo|hlsPlaylistOf" client/src` shows only `StreamedVideo.tsx` itself.

- [X] T080 (done: 11 tests; mutation check: a static import read at render fails 8 of them, reverted) [US8] Replace `client/tests/member/threads-media-hls.test.tsx` with `client/tests/member/threads-media-player.test.tsx` (`git mv`, then rewrite; read the old file first: its mocked-module counter trick is the part to keep). Mock `./ThreadVideo` so a **load counter lives on a getter of the mocked module's `default`** (a plain top-level counter incremented by the factory is cached by Vitest and proves nothing: the previous
  suite learned this). Cases: (1) before any press: the poster `<img>`, a button named `t.memberThreads.playVideo`, **no `<video>` element and no element with a `src` of the video**, counter 0; (2) press → the player is rendered with the **WebM** url (an item that has `webm` and `mp4`), the poster and the alt; counter 1; ▶ gone; (3) an item with only an `mp4` plays the MP4;
  (4) an item that also carries `m3u8` and `m4s` variants is given the progressive file, never a playlist (counter-assertion for FR-021); (5) the import rejects → a native `<video controls muted>` with the same src is rendered and `console.error` was called with `'MediaGrid.loadPlayer'`; (6) the player's `onUnplayable` → the poster and ▶ are back and a second press mounts the player again;
  (7) an item with no playable file: pressing starts nothing and the counter stays 0; (8) a photo renders an `<img>` and no button. **Mutation check, do it once and say so in the report**: temporarily change `MediaGrid.tsx` to import `ThreadVideo` statically and show that cases (1) fails; revert.
  `npm run -w client test -- tests/member/threads-media-player.test.tsx`.

- [X] T081 (done: StreamedVideo+test deleted, hls.js uninstalled (lockfile has none), LoopingVideo header reworded; 27 files/209 tests pass; server tsc at its 1185 baseline) [US8] Remove hls.js from the web. Delete `client/src/components/ui/StreamedVideo.tsx`, `client/tests/components/streamed-video.test.tsx`; `npm uninstall -w client hls.js`; edit the header comment of `client/src/components/ui/LoopingVideo.tsx` (lines 6–10 say Threads' `MediaGrid` "is deliberately not on it yet… keeps its poster-and-play behaviour"):
  say instead that Threads plays in `ThreadVideo` (press to play, with controls) and that this component is the ambient video of the offers and the marketplace only. Check: `rg -i "hls" client/src client/tests client/package.json` → the only hits allowed are test fixtures that put `m3u8`/`m4s` variants on an item to prove they are ignored
  (`client/tests/offers/picture.test.tsx` ~line 152, T080 case 4: leave them; if Phase 15 is approved their comment changes there), and `rg hls.js package-lock.json` is empty (`npm ls hls.js` says so too). `npm run -w client test -- tests/components tests/member tests/offers` and `npm run typecheck`.

- [X] T082 (done: skin.css + video-player.css imported in konsole.tsx entry; modulePreload comment reworded; token check ok; build ok: CSS 33.8→141.6 kB raw (7.5→19.4 gzip), entry JS 945.81 kB/266.51 gz (was 946.24/266.63), lazy ThreadVideo chunk 295.5 kB/82.7 gz) [US8] Ship the skin's stylesheet with the console's own: in `client/src/konsole.tsx` (lines 5–6 import `./styles/theme.css` and `./styles/spinner.css`) add `import '@videojs/react/video/skin.css'` **and `import './styles/video-player.css'`**, with a comment (D28; T072 measured it: a stylesheet attached by the lazy chunk is refused by the policy **and Vite then rejects the import** with "Unable to preload CSS", so the player would never mount: a lazy chunk's CSS is attached at run time as a `<link>` with no nonce, which a nonce-only `style-src` refuses; so it travels with the entry's nonced stylesheet).
  `client/src/styles/video-player.css` (new, **no colour literal**: `check-tokens` reads it) holds the buffering spinner's animation, which the library renders as an inline `<style>` that the nonce-only policy refuses (T072: six `style-src-elem` violations per player, and `skin.css` has no copy of these rules, so the spinner would sit still): `@keyframes media-spinner-fade{0%{opacity:1}to{opacity:0}}` and `.media-spinner__segment{animation:var(--media-spinner-animation, media-spinner-fade 1s steps(8, end) infinite);animation-delay:var(--media-spinner-delay)}` and the `@media (prefers-reduced-motion:reduce){.media-spinner__segment{animation:none}}` override, with a comment saying it is a copy of the library's own rule and must be revisited on a Video.js upgrade. The six console errors remain: the library still tries to inject the `<style>`; **do not add a hash or `'unsafe-inline'` to the policy** (plan D27, Risk 11: the owner's call). Rewrite the comment on `build.modulePreload: false` in `client/vite.config.ts` (lines 47–56): it must no longer say the chunk "has no CSS and no other chunk behind it" and no longer mention hls.js; it still must say why the option stays
  (the lazy chunk is loaded by a nonced script, Vite's run-time `modulepreload` link carries no nonce and is refused) and what it costs (the player's own dependencies are fetched one after another on the first press). Run `npm run -w client test:tokens` (a third-party stylesheet must not trip it; if it does, report rather than weaken the check) and `npm run -w client build`; note the CSS size before (the build's current `index`/`konsole` CSS) and after.

- [X] T083 (done: createI18n() (no loader) + static de pack + I18nProvider locale from useLocale; 3 language tests, 2 mutations caught; i18n parity + no-hardcoded-strings ok; build: 6 asset files, no locale chunks; player chunk 307.6 kB/87.3 gz) [US8] The player speaks the interface's language. In `ThreadVideo.tsx` read `const { locale } = useLocale()` (`../../i18n/index`; `LOCALES` is `['de', 'en']`) and wrap the player in `I18nProvider` with `locale={locale}` (T072 recorded the import path and prop).
  **Case A applies (T072 found the `de` pack)** and case B is not built. In `ThreadVideo.tsx`: `import '@videojs/react/i18n/locales/de/register'` statically (so the German labels are in the same chunk and the controls never flash English) and take the provider from `const { I18nProvider } = createI18n()` (**with no loader**: the default `I18nProvider` makes one lazy chunk per built-in locale, about 50 extra build files; T072 measured 7 files against 60, with the same German labels). English needs no pack: it is the library's own text.
  The club's own catalogues gain nothing. Tests (in `thread-video.test.tsx`; mock `@videojs/react/i18n` the way T078 mocks the video module: `createI18n` returns an `I18nProvider` stand-in that records its `locale`, and the `de/register` import is a no-op): under `LocaleProvider initialLocale="de"` the provider gets `locale="de"`; under `"en"`, `"en"`; switching with `setLocale` re-renders with the new one (counter: it is not read once at module load).
  `npm run -w client test:i18n` (parity, both directions) and `npm run -w client test -- tests/no-hardcoded-strings.test.ts`.

- [X] T084 (done: 9 tests in web-video-players.test.ts; 4 mutations (second @videojs importer, hls.js import, controls on LoopingVideo, blob: in the policy) each fail it) [P] [US8] Guard the library choices and the generic video, in a new `client/tests/components/web-video-players.test.ts` (source-reading, like `client/tests/assets/expo-looping-video.test.ts`; list the files with the same helper `client/tests/no-hardcoded-strings.test.ts` uses for `client/src/**/*.{ts,tsx}`). Assertions:
  (1) the set of files in `client/src` that import `@videojs/react` is exactly `member/threads/ThreadVideo.tsx` (**assert the set equals that, so the scan cannot pass by finding nothing**); (2) no file under `client/src` imports `hls.js`, and `components/ui/StreamedVideo.tsx` does not exist;
  (3) none of `components/ui/LoopingVideo.tsx`, `offers/OfferPicture.tsx`, `offers/OfferGallery.tsx`, `offers/Offers.tsx`, `member/Marketplace.tsx`, `member/MyListings.tsx` imports `@videojs/*`, `hls.js`, `ThreadVideo` or `MediaGrid`'s player (they may import `smallestUrl`), and `LoopingVideo.tsx` renders a native `<video` element with `muted`, `loop` and no `controls` (**FR-025, the generic video of the request**);
  (4) `client/package.json` has `@videojs/react` and has neither `hls.js` nor `video.js`; (5) the policy source `server/src/plugins/02-security-headers.ts` contains no `blob:`. `npm run -w client test -- tests/components/web-video-players.test.ts`.

- [X] T085 (done: media-src entry removed, 02-security-headers.ts identical to eaa5625's; shell-csp test rewritten (media-src absent, no blob:, other refusals kept); run on throwaway DB: tests/console 22 passed; mutation (media-src back) fails 3) [US8] Put the policy back: delete the `'media-src': ["'self'", 'blob:']` entry and its four-line comment from `server/src/plugins/02-security-headers.ts` (lines 50–53; `git show eaa5625:server/src/plugins/02-security-headers.ts` is the version before hls.js, and the directives object must be identical to it afterwards: compare). Unless T072 recorded that Video.js plays a plain file only with `blob:` (it should not need it: no engine, no Media Source), in which case stop and report.
  Rewrite the test in `server/tests/console/shell-csp.test.ts` (lines ~79–113, "Feature 051, US7 … allows media from itself and from blob:"): `media-src` is **absent** (so media falls back to `default-src 'self'`) on `/`, `/en` and `/konsole/passwort`, and **no directive contains `blob:`** (the old counter-assertion, kept: the policy's other refusals are still there). Server suites with a database skip loudly without one; if you have none, say the test is written and not run. `npm run -w @gwc/server test -- tests/console`.

- [X] T086 (done: client tests components+member+offers+assets 35 files/283 pass; lint 59 (baseline, 2 in MediaGrid.tsx predate hls); i18n+tokens ok; build: entry 945.80 kB/266.51 gz (was 946.24/266.63), ThreadVideo chunk 307.56/87.32 gz, CSS 141.64/19.36 gz (was 33.84/7.52), videojs only in the lazy chunk; tsc: contracts 0, server 1185 (baseline), client 0, app 0) [US8] Run the whole of the web side and record it (the report must say which commands ran): `npm run -w client test -- tests/components tests/member tests/offers tests/assets`; `npm run -w client lint` (**59** problems before this story; none new, none in `ThreadVideo.tsx`, `MediaGrid.tsx` or the new tests); `npm run -w client test:i18n`; `npm run -w client test:tokens`;
  `npm run -w client build` and record the entry chunk (**946.24 kB, 266.63 kB gzip** before this story), the Video.js chunk(s) raw and gzip, and the CSS size; the entry chunk must not have grown by more than the few lines of `MediaGrid.tsx` (SC-009), and `rg -l "videojs"` over the build output (`build.outDir` in `client/vite.config.ts`, default `client/dist`) must list only the lazy chunk(s), not the entry; `npm run typecheck`.
  `git status` shows only this phase's files, `package-lock.json` and `specs/051-…/`; the two files the owner edited are untouched.

- [ ] T087 [US8] **Manual, a person must do it; do not tick it from an automated run.** Production-like (the server serving the built console, so the real policy applies: `npm run -w client build`, then run the server against a **development** database, never the production one): (1) Chrome and Firefox: open a Threads post with a video; before ▶ the network tab shows no video request and no Video.js chunk; press ▶: the player appears, plays muted,
  with its controls; unmute works; fullscreen works; the console shows **no policy violation except the six `style-src-elem` ones for the library's buffering-spinner `<style>`** (plan Risk 11; a different violation means something is wrong), and the buffering spinner animates (slow the network in devtools to see it). (2) Safari on macOS and an iPhone: the same. (3) German and English interface: the controls' labels follow the language (no English button in German). (4) Type `k`, a space and `m` in the composer: the video does not react. (5) Scroll the post away while it plays and leave the page: it stops. (6) Block the chunk (devtools: block `ThreadVideo`'s file) and press ▶: the plain native video plays and the console shows `MediaGrid.loadPlayer`.
  (7) The Offers and Marketplace pages: videos still loop silently with no control. Record browser, version and what you saw.

**Checkpoint**: the web has no hls.js; Threads plays in Video.js; offers and marketplace are the generic video.

---

## Phase 13: User Story 9 — A Threads video keeps its own aspect ratio, web and Expo (Priority: P1, added 2026-12-15 (3))

**Input**: "in the Threads section the video aspect ratio should be same as the video, do not enforce the 16:9 aspect ratio for both web-application and expo client".

**Goal**: spec User Story 9. Nothing in Threads draws 16:9 today; what loses a video's shape is the crop (web: the single box's `maxHeight: 520` and the squares and 4:5 tiles with `object-cover`; app: the single item's 480 cap with `contentFit="cover"` and the 4:5 strip), and the wrong size
that a phone-recorded portrait clip is stored with. Photos are not changed.

**Independent Test**: spec US9. `npm run -w client test -- tests/member/threads-media-ratio.test.tsx tests/assets/expo-video-fit.test.ts` is green; in a browser a 720×1280 video is a tall narrow box (292 px wide at most for the 520 px height cap) and nothing of it is cut; the same on a phone at 270×480 on a 360-wide screen.

**Decisions** (plan D21–D23): the ratio comes from `aspectOf` (T073); a single video is limited in height by becoming **narrower**; a multi-item cell keeps its shape and the video is whole inside it (`contain`); `MediaCarousel` gets an `ownRatio` flag that only the Threads callers pass.

> Read first: `MediaGrid.tsx`, `expo-client/german-world-club/src/components/media-carousel.tsx` (shared with `listing-detail.tsx`, `club-offers.tsx` and, for `MediaSlide`, `offer-gallery.tsx`), `post-card.tsx` (line ~144), `quote-embed.tsx` (line ~31). If US8 is blocked by T072, do T088 on top of the file as it stands: `StreamedVideo` takes a `className`,
> so `object-contain` goes there.

- [X] T088 (done: single video: own-shape box (data-aspect, aspectRatio, maxWidth from boxWithin, no maxHeight); photo box unchanged; PHOTO_CELL/VIDEO_CELL; poster object-contain at the delivered shape; no 16/9 or aspect-video in threads) [US9] Web: give a Threads video its own box in `client/src/member/threads/MediaGrid.tsx` (after T079; one file, so not parallel with it). Replace the literal `520` with `const THREADS_MEDIA_MAX_HEIGHT = 520` (a photo keeps `maxHeight: THREADS_MEDIA_MAX_HEIGHT`: **byte-for-byte the same box as today**). Two class strings written out in full (Tailwind scans the source, never assemble a class from parts):
  `PHOTO_CELL = 'h-full w-full overflow-hidden rounded-card bg-ground object-cover'` (today's `cell`) and `VIDEO_CELL = 'h-full w-full overflow-hidden rounded-card bg-ground object-contain'`; `Item` picks by `item.kind`, and the video's poster `<img>` inside `VideoItem` (and the native fallback of T079) use `object-contain`.
  Single item that is a video: `const shape = aspectOf(item)` (T073), `const { width: maxWidth } = boxWithin(shape, { width: Infinity, height: THREADS_MEDIA_MAX_HEIGHT })`, and the box is
  `<div data-aspect={`${shape.width}/${shape.height}`} className="mt-2 overflow-hidden rounded-card" style={{ aspectRatio: `${shape.width} / ${shape.height}`, maxWidth }}>` — **no `maxHeight`** (that was the crop): a tall video becomes narrower, a short one fills the width. `data-aspect` is there because jsdom has no layout (the offers' frame does the same, `OFFER_FRAME_ATTR`).
  Two to four and five to ten items: the cells stay `aspect-square` and `aspect-[4/5] w-56`; only the video inside changes (`VIDEO_CELL`). The poster `<img>` and the player take `aspectOf(item)` for their `width`/`height` attributes. Comment **why** at each place (D21, D22). `rg -n "16 / 9|aspect-video" client/src/member/threads` must be empty.

- [X] T089 (done: 10 tests in threads-media-ratio.test.tsx; 3 mutations (old maxHeight crop, forced 16/9, item's own size) each fail it; tests/member 16 files/116 pass) [US9] Test it in `client/tests/member/threads-media-ratio.test.tsx` (read `threads-media-player.test.tsx` first for the item builders). Cases, each with its counter: (1) single 1280×720 video → `data-aspect="1280/720"` and `style.aspectRatio` `1280 / 720`, `maxWidth` `520 * 16/9` = `924px`;
  (2) single 720×1280 → `data-aspect="720/1280"`, `maxWidth` `292px`, and **`style.maxHeight` is empty** (the crop is gone); (3) single 1000×1000 → `1000/1000`; (4) **the phone case**: an item whose own `width`/`height` are 640×360 but whose `video` variants are 360×640 → `data-aspect="360/640"`, and the same item with no `video` variant → `640/360` (the fallback is real);
  (5) a single tall **photo** (1000×3000) keeps `style.maxHeight` `520px`, has no `data-aspect`, and its `<img>` is `object-cover` (photos unchanged); (6) a post with a video and a photo: the cells are still `aspect-square`, the video's poster is `object-contain`, the photo `object-cover`; five items: the tiles are `aspect-[4/5]` and the video is `object-contain`;
  (7) no rendered element has `aspect-ratio: 16 / 9`, and `MediaGrid.tsx`'s source has no `aspect-video` or `16 / 9` (counter: the offers' `OFFER_FRAME_STYLE` still does, so the scan is not blind). `npm run -w client test -- tests/member`.

- [X] T090 (done: MediaSlide fit (video only, themed bg), MediaCarousel ownRatio with boxWithin(aspectOf, {full, 480}), MEDIA_MAX_WIDTH/SINGLE_MEDIA_MAX_HEIGHT constants, aspectOf for every caller, Strip passes fit; app tsc 0, lint 13 baseline (none in media-carousel)) [US9] App: `expo-client/german-world-club/src/components/media-carousel.tsx` (lines 40–67 and 70–88). (1) `MediaSlide` gets `fit?: VideoFit` (default `'cover'`), used for a **video's** `contentFit` through `LoopingVideo`'s new prop (T075); a photo's `Image` keeps `contentFit="cover"`. Give the slide a themed background (`useThemedStyles` sheet with `theme.backgroundElement`, applied with the sized box) so the sides of a `contain` video show the card colour, not the screen's.
  (2) `MediaCarousel` gets `ownRatio?: boolean` (default `false`). Replace the two literals with named constants `MEDIA_MAX_WIDTH = 560` and `SINGLE_MEDIA_MAX_HEIGHT = 480`. Single item: take the ratio from `aspectOf(item)` instead of `item.height / item.width` (**for every caller**: the listing detail needs the phone case right too; for an image `aspectOf` is the item's own size, so nothing changes).
  When `ownRatio` and the item is a video: `const { width, height } = boxWithin(aspectOf(item), { width: full, height: SINGLE_MEDIA_MAX_HEIGHT })`, render `<MediaSlide item width height fit="contain" />` directly (no full-width wrapper: the box is as wide as the video is, left-aligned like the web's). Otherwise exactly today's wrapper and clamp.
  Strip (`Strip({ media, cell, ownRatio })`): `renderItem` passes `fit={ownRatio ? 'contain' : undefined}`. Comment **why** (D23: `MediaCarousel` is shared, so it is a flag). `npm run lint --workspace expo-client/german-world-club` (13 problems, none new; styles only in `StyleSheet.create`).

- [X] T091 (done: ownRatio passed by post-card.tsx and quote-embed.tsx only (listing-detail, club-offers untouched); app tsc 0, lint 13) [US9] Pass `ownRatio` from the two Threads callers: `post-card.tsx` (`<MediaCarousel media={post.media} />`, line ~144) and `quote-embed.tsx` (line ~31, keep its `inset`). `listing-detail.tsx` (line 49) and `club-offers.tsx` (line 288) are **not** touched. `npm run lint --workspace expo-client/german-world-club`.

- [X] T092 (done: 9 tests in expo-video-fit.test.ts (WideImage moved to aspectOf too); 3 mutations (ownRatio on listing-detail, old item.height/item.width, fit dropped) each fail it; tests/assets 8 files/71 pass) [P] [US9] Source-reading test `client/tests/assets/expo-video-fit.test.ts` (new; the app has no test runner, so rules are read from its source, like `expo-looping-video.test.ts`): (1) `post-card.tsx` and `quote-embed.tsx` render `<MediaCarousel` with `ownRatio`; `listing-detail.tsx` and `club-offers.tsx` render it without (**counter-assertion: the flag is not a default**);
  (2) `media-carousel.tsx` imports `aspectOf` and `boxWithin` from `@gwc/contracts/media`, contains `ownRatio` defaulted to `false`, and contains no `item.height / item.width` or `item.width / item.height` (the shape rule is in the contract, not rewritten here); (3) its `MediaSlide` passes `fit` to `LoopingVideo` and keeps `contentFit="cover"` for the photo.
  (The arithmetic itself is tested in the contract, T073.) `npm run -w client test -- tests/assets`.

- [ ] T093 [US9] **Manual, a person must do it; do not tick it from an automated run.** Record a portrait clip on a real iPhone **and** a real Android phone (the rotation flag is the point), post each to Threads from the app, and look at them in the web console and in the app, in the feed, in a quote embed and on a profile: each is portrait, whole, never cropped, and no wider than the 520 px / 480 point cap implies.
  Also post a landscape, a square and a 4-item post (one video) and a 6-item post: videos whole inside their cells, photos cropped as before. Record device, OS and what you saw. If a phone clip appears landscape, T074 or T073 is wrong: report with the clip's `assets.width/height` and its `video` variants.

**Checkpoint**: Threads draws a video at its own shape on both clients.

---

## Phase 14: User Story 10 — A portrait video in the marketplace and offers is shown whole, `object-fit: contain` (Priority: P2, added 2026-12-15 (3))

**Input**: "for the marketplace and offers section if a portrait video presented then it should be view like this css object-fit: contain".

**Goal**: spec User Story 10. In the 16:9 frame of every offer and listing card, gallery slide and detail, a video that is taller than wide is drawn whole (`contain`), and so is its still; landscape and square videos and every photo keep `cover`. One rule, `videoFitOf` (T073).

**Independent Test**: spec US10. `npm run -w client test -- tests/offers tests/member tests/assets` is green; on every surface a 360×640 video carries `object-contain` and a 1280×720 video, a 1000×1000 video and a 640×1000 photo carry `object-cover`.

> Read first: `client/src/offers/OfferPicture.tsx` (lines 55–100: three `h-full w-full object-cover` sites), `client/src/offers/frame.ts`, `expo-client/german-world-club/src/components/{offer-picture,media-carousel,offer-gallery,listing-detail,club-offers}.tsx`.

- [X] T094 (done: FIT_CLASS + fitClassOf in offers/frame.ts (videoFitOf), used for LoopingVideo and the still in OfferPicture; the fallback keeps object-cover; header comment updated) [US10] Web: one class map in `client/src/offers/frame.ts` (it already holds what every picture of an offer shares): `export const FIT_CLASS = { contain: 'h-full w-full object-contain', cover: 'h-full w-full object-cover' } as const` (written out in full for Tailwind) and `export const fitClassOf = (item: MediaItem | null | undefined) => FIT_CLASS[item ? videoFitOf(item) : 'cover']`
  (`videoFitOf` from `@gwc/contracts/media`). In `OfferPicture.tsx` use it for the `LoopingVideo`'s `className` (line ~72) **and** for the still `<img>` (line ~83), so a portrait video's still is whole before and after it plays and under reduced motion. The club's fallback `<img>` (line ~92) keeps `object-cover`. Update the component's header comment (one paragraph: D24, and that the same rule covers the editors' and "My listings" thumbnails because they are the same component).

- [X] T095 (done: audited: OfferGallery, Offers, Marketplace (list card) and MyListings draw through OfferPicture; OrganisationView draws only a logo image (no video) so no change; out of scope as management lists/previews: MediaPicker, Composer preview, Store.tsx editor, Marketplace.tsx:571 40px thumbnail, Avatar. No file changed) [P] [US10] Audit every other place the web draws a `MediaItem` video for a member in the marketplace or offers: `rg -n "object-cover" client/src --glob '*.tsx'`. Expected, from reading them on 2026-12-15: `OfferGallery.tsx`, `Offers.tsx`, `Marketplace.tsx` (line ~893) and `MyListings.tsx` draw through `OfferPicture` (done by T094); `MediaPicker.tsx`, `Composer.tsx` (the compose preview, line 155), `Store.tsx` (the merchant's store editor) and `Marketplace.tsx` line ~571 (a 40 px thumbnail) are management lists and previews, out of scope (spec Out of Scope);
  `member/profile/OrganisationView.tsx` is the one to read: if it draws a video's still with `object-cover`, route it through `fitClassOf`; if it only draws images, write that in the report. Any new site found goes through `fitClassOf`, never a second comparison. **Report the list**, whether or not a file changed.

- [X] T096 (done: web tests: picture.test.tsx +7 (portrait contain, phone case, landscape/square/photo cover, unplayable still, reduced motion, fallback cover, one class map), gallery +1, marketplace-video +1; 2 mutations (fitClassOf always cover; still <img> literal cover) fail 7 and 2; tests/offers+member 21 files/178 pass (one earlier run had 6 load-related timeouts, passed on rerun)) [US10] Web tests (extend `client/tests/offers/picture.test.tsx`, `gallery.test.tsx`, `list-picture.test.tsx` and `client/tests/member/marketplace-video.test.tsx`; read each file first, they have the fixtures). Cases, each with its counter: (1) a portrait video (`video` variants 360×640) with `playVideo` → the `<video>` has `object-contain` and not `object-cover`; the same item without `playVideo` → its still `<img>` has `object-contain`;
  (2) **the phone case**: item `width: 640, height: 360` with 360×640 variants → `object-contain`; (3) a 1280×720 video → `object-cover`; a 1000×1000 video → `object-cover`; a 640×1000 **photo** → `object-cover` (photos are never `contain`); (4) a portrait video whose file cannot be played (`error` fired) → the still is `object-contain`;
  (5) reduced motion (`matchMedia` stub) on a portrait video → the still, `object-contain`; (6) the gallery's current slide and the Marketplace list card carry the same class for the same item; (7) the club's fallback picture is `object-cover`. `npm run -w client test -- tests/offers tests/member`.

- [X] T097 (done: app: OfferPicture fit = videoFitOf(own) to LoopingVideo and the still Image (fallback cover); MediaSlide fit defaults to videoFitOf(item), Threads still passes contain; offer-gallery, listing-detail, club-offers write no contentFit for a video (club-offers:276 is the store cover image); app tsc 0, lint 13) [US10] App: `offer-picture.tsx` and `media-carousel.tsx`. In `OfferPicture` compute `const fit = own ? videoFitOf(own) : 'cover'` and pass it to `LoopingVideo` (`fit={fit}`) **and** to the still `Image` (`contentFit={fit}`; the fallback keeps `cover`). In `MediaSlide` (T090 added the `fit` prop) default the video's fit to `videoFitOf(item)` when the prop is absent, so `OfferGallery` (app), the Marketplace listing detail and the club store gallery get it with no change of their own;
  Threads' `ownRatio` still passes `'contain'` for every video. Read `offer-gallery.tsx`, `listing-detail.tsx` and `club-offers.tsx` and confirm in the report that none writes its own `contentFit` for a video. Update the header comments (one line each: D24). `npm run lint --workspace expo-client/german-world-club`.

- [X] T098 (done: expo-video-fit.test.ts extended to 15 tests (OfferPicture/MediaSlide use videoFitOf; no contentFit in gallery/listing detail; portrait rule defined once in the contract, scan of both clients; one VideoView); 3 mutations fail it; tests/assets 8 files/77 pass) [P] [US10] Extend `client/tests/assets/expo-video-fit.test.ts` (created by T092): (1) `offer-picture.tsx` imports `videoFitOf` from `@gwc/contracts/media`, passes `fit=` to `LoopingVideo` and `contentFit={fit}` to the still; (2) `media-carousel.tsx` imports `videoFitOf`; (3) **the rule exists once**: no file under `expo-client/german-world-club/src` or `client/src` contains `isPortraitVideo` or a comparison like `height > width` / `.height > .*\.width` on a media item (the only definition is in `packages/contracts/src/media.ts`; **counter: assert that the contract does contain it**, so the scan is not blind);
  (4) `looping-video.tsx` is still the only file with a `VideoView`. `npm run -w client test -- tests/assets`.

- [ ] T099 [US10] **Manual, a person must do it; do not tick it from an automated run.** With a portrait video on an offer and on a marketplace listing (upload from a phone, so the rotation case is real): web — Offers list, offer page, Marketplace list, listing page: the video is whole with the card colour at its sides, and still loops silently; resize to a phone width and back; with the OS reduced-motion setting on, the still is whole too.
  **Write down whether the `<video poster>` image also follows `object-fit` in Chrome, Firefox and Safari** (the still `<img>` is drawn `contain` regardless, so a difference is cosmetic, but plan D24 asks for the answer). App — offers list card, offer gallery, Marketplace card, listing detail, club store gallery on iOS and Android. A landscape video and a photo on the same screens are unchanged.

**Checkpoint**: a portrait video is whole everywhere in the marketplace and offers, on both clients.

---

## Phase 15: User Story 11 — The server stops making HLS files (Priority: P3, added 2026-12-15 (3); **gated on the owner's answer, plan D26**)

**Input**: none; a consequence of "revert the hls for the web application".

**Goal**: spec User Story 11. Do **not** start this phase until T100 is answered. It is independent of Phases 12–14 and can be done before or after them.

- [ ] T100 [US11] **Owner decision, do not tick it from an automated run.** Ask: *"The web no longer plays HLS, so the `video/m3u8` and `video/m4s` files the worker makes for every new upload are read by nothing, and cost roughly one more copy of each video in storage and in the member's stored-bytes quota. Stop making them?"*
  Recommendation: yes (nothing is deployed; stopping now is cheaper than deleting later). Write the answer and the date into plan.md under D26. **No** → leave T101–T103 unticked with the line "not approved, <date>" after each, and the server stays as it is. **Yes** → T101–T103.

- [ ] T101 [US11] Server, only if T100 is yes: stop producing HLS. `server/src/modules/media/derive-video.ts`: remove the HLS remux, `HLS_MEDIA_NAME`, `HLS_PLAYLIST_NAME`, `assertSafePlaylist`, `HlsRendition`, and `'hls'` from `VideoOutput` and `ALL_VIDEO_OUTPUTS`;
  `worker.ts`: remove the HLS savepoint block and `hls` from `VideoJobResult`; `application/backfill.ts` and `src/scripts/backfill-video-derivatives.ts`: remove the `hls` pass, make `--only hls` a usage error (exit non-zero, message names the valid values `mp4|all`), `all` = the MP4 pass; the `package.json` script names stay.
  **Keep**: migration 052 and its `CHECK` values; `storage.ts`, `application/format.ts`, `application/deliver.ts`, `controller.ts` and `modules/seo/build-page-meta.ts` keep tolerating `m3u8`/`m4s` rows that already exist (read each; delete only code that **produces** an HLS file). `npm run typecheck`; the server's `tsc --noEmit` count must not exceed **1,185** (the count after the previous commit).

- [ ] T102 [US11] Server tests, only if T100 is yes: update `server/tests/media/{video-async,backfill,range,picture-srcset}.test.ts`, `server/tests/threads/media.test.ts` and `server/tests/marketplace/media.test.ts` (the last expects variants `['m3u8','m4s','mp4','webm']` → `['mp4','webm']`): delete the tests that exist only for HLS output, keep and keep passing the byte-range tests (they use the MP4/WebM).
  Add: a new upload's variants contain no `m3u8` and no `m4s` (the counter-assertion that the change did something); `--only hls` exits non-zero; **a row that already has `m3u8`/`m4s` variants is still delivered by `GET /media/<checksum>/video.m3u8` and is never returned by `playableVideoOf` or `imageVariantsOf`** (FR-021 stays). Needs a throwaway database and an H.264-capable ffmpeg: if you have neither, say the suites are written and not run.

- [ ] T103 [US11] Contracts and the client's HLS fixtures, only if T100 is yes: remove `hlsPlaylistOf` from `packages/contracts/src/media.ts` and its tests from `media.test.ts` (keep the test that `playableVideoOf` and `imageVariantsOf` ignore `m3u8`/`m4s` rows: FR-021); update the comment at `client/tests/offers/picture.test.tsx` (~line 152) and T080 case 4 so they say a stored row may still carry them. `rg -n "hlsPlaylistOf" .` (excluding `node_modules` and `specs/`) must be empty. `npm run typecheck`, `npm run -w @gwc/contracts test`, `npm run -w client test -- tests/member tests/offers`.

---

## Phase 16: Polish & close the loop (added 2026-12-15 (3))

- [X] T104 (done: CLAUDE.md 051 paragraph: Threads streams bullet rewritten for Video.js (entry CSS, no media-src, modulePreload, spinner <style>, context-menu link, i18n, server HLS still made and unread per D26), two new bullets (aspectOf shape, portrait contain), lead-in now Eleven things, every other bullet kept) Update `CLAUDE.md` (the feature 051 paragraph starting "**Videos play by themselves, silently and in a loop (feature 051"). Rewrite the bullet "**Threads streams, still on a press.**" (it describes `StreamedVideo`, hls.js, native HLS, the `blob:` policy line and `modulePreload`): Threads is poster, then ▶ (ours), then `ThreadVideo` (Video.js v10, `@videojs/react`, its only importer; loaded on the press by a manual `import()` with a native `<video controls>` fallback; the skin's CSS is in the console's stylesheet because a lazy chunk's CSS carries no nonce);
  the policy has no `media-src` widening; `build.modulePreload: false` stays and why; the skin has no per-control settings (fullscreen, picture-in-picture and the centre ▶ come with it) and its hotkeys are focus-based. Add two bullets: **a video's shape is `aspectOf`, read from the delivered file** (a phone's portrait clip is stored landscape; `MediaItem.width/height` of a video are not to be trusted for layout; `boxWithin` is the one box arithmetic; Threads draws a video at its own ratio, a single one narrower rather than cropped, `ownRatio` on the app's shared carousel)
  and **a portrait video is `contain`** (`videoFitOf`, applied to the video and its still, app `contentFit`). Remove "hls.js" and `hlsPlaylistOf` from the bullets that mention them **only if T100 was yes**; otherwise say the server still produces the HLS pair and nothing reads it. Recount the paragraph's "Nine things" lead-in and keep every other bullet.

- [X] T105 (done: final run: typecheck contracts 0/server 1185 (baseline)/client 0/app 0; contracts 191 pass; client suite 87 files pass + the 1 known merchant-offers-admin failure (977 tests, 976 pass); client lint 59, app lint 13 (baselines); i18n+tokens ok; build ok, entry 946.73 kB/266.80 gz (+0.49 kB raw over the 946.24 baseline), Video.js only in the lazy chunk, no modulepreload; server tests/media+threads+console+marketplace on the throwaway DB: 55 files, 583 pass, 1 skipped; owner's two files and specs/050 untouched) Final run, then record it in your report: `npm run typecheck` (contracts, client, app: 0 errors; server `tsc --noEmit` not above **1,185**); `npm run -w @gwc/contracts test`; `npm run -w client test` (the whole client suite: the single known failure is `tests/console/merchant-offers-admin.test.tsx` "gives staff with the grant the merchant filter", which fails inside a directory run and passes alone, identical at the previous commit);
  `npm run -w client lint` (≤ 59), `npm run lint --workspace expo-client/german-world-club` (≤ 13), `npm run -w client test:i18n`, `npm run -w client test:tokens`, `npm run -w client build` (SC-009); `npm run -w @gwc/server test -- tests/media tests/threads tests/console tests/marketplace` against a **throwaway** database (the known pre-existing failures are the 18 listed in the previous report and are identical at HEAD; any other failure is yours).
  `git status` shows only files named in Phases 11–16, `package-lock.json` and `specs/051-…/`; `app.config.js` and `server/src/app.ts` still show the owner's changes and nothing of yours; `specs/050-city-subscription/` is untouched.

- [X] T106 (done: hand-off note delivered in the report; spike dir deleted, probe server stopped, throwaway DB container removed) Hand-off note (in your report, not a file): what was done, what was not (list every unticked manual task: T033, T049, T054, T071 from earlier phases, T087, T093, T099 here, and T100's answer), which stop condition of T072 applied, whether the German skin needed catalogue strings (T083 case B: a native read is needed), the three owner decisions still open
  (H.264 licence acceptance from US5, `app.config.js` T046, plan D26), and the sizes T086 recorded. Do not commit or push unless asked.

---

## Dependencies & Execution Order

- **Phase 1 → Phase 2** (T002 and T006 gate everything). T003 → T004. T006 → T007.
- **US1 (Phase 3)** needs T002 + T006. T008 → T009, T010. T011 after T010. T012–T014 after T008/T010. T015 last.
- **US2 (Phase 4)** needs T008 (and T010 for the listing page). T016 → T017.
- **US3 (Phase 5)** needs T016 (same file as T019: do them in order). T018 → T019 → T021. T020 is independent.
- **US4 (Phase 6)** needs only T002; independent of Phases 3–5. T022, T023 → T024 → T025, T026. T027 any time
  after T025. T028 after T025–T027. T029 last.
- **Phase 7** after the stories you are shipping.
- **US5 (Phase 8, added 2026-12-15)** is independent of US1–US3 and builds on US4's `LoopingVideo`. T034 gates T040 (and the
  owner's licence decision gates the whole phase). T035, T036, T037, T038 are four different files and run in parallel; T039 after
  T037+T038; T040 after T034; T041 after T036+T037+T040; T042 after T040+T041; T043 after T041 (it only enqueues); T044 after T035;
  T045 after T035+T044; T046 any time (it only reads and restores one file); T047, T048, T049 last, in that order.
- **US6 (Phase 9, added 2026-12-15)** is independent of every other story (no server change) and builds on US4's `OfferPicture`/`LoopingVideo`: T050 → T051 → T052 → T053 → T054. On an iPhone its videos show
  their stills until US5 has made the MP4.
- **US7 (Phase 10, added 2026-12-15)** depends on **US5** (T034 licence answer, T038 ranges, T040/T041 worker, T043 backfill, T044 `imageVariantsOf` in `MediaGrid.tsx`). T055 gates the server work; T056 ∥ T057 ∥ T062 ∥ T063
  ∥ T068 are different files; T058 after T055+T040; T059 after T041+T057+T058; T060 after T059; T061 after T043+T059; T064 after T056+T063; T065 after T064; T066 after T044+T056+T064; T067 after T066; T069, T070, T071 last.
- **Phase 11 (added 2026-12-15 (3))**: T072 (the Video.js spike) gates **Phase 12 only**; Phases 13 and 14 need none of it. T073 (contracts), T074 (server) and T075 (app) are three different files and run in parallel with T072. T073 gates T088–T098 (they all use
  `aspectOf`, `boxWithin` or `videoFitOf`); T075 gates T090 and T097; T074 gates no client task (the contract's rule makes stored and new rows right) but T093's manual check expects it.
- **US8 (Phase 12)** needs T072's answer. T076 → T077 → T078 and T083; T079 after T077; T080 after T079; T081 after T079+T080 (the importers are gone first); T082 after T076; T084 after T081 (the importer set must be exact); **T085 is a server file and needs only T072** (parallel with every web task of the phase);
  T086 after T081–T085; T087 last. If T072 hits stop-condition (a), T076–T078, T080, T082, T083 and T087's player checks are blocked and T079 becomes "native `<video controls>` only".
- **US9 (Phase 13)** needs T073 and T075. Two independent tracks: web T088 (after T079, or on the file as it stands if US8 is blocked) → T089; app T090 (after T075) → T091 → T092. T093 last.
- **US10 (Phase 14)** needs T073 and T075. Web: T094 → T095 ∥ T096. App: T097 (after T090: same file `media-carousel.tsx`) → T098 (after T092: same test file). T099 last.
- **US11 (Phase 15)** is independent of Phases 12–14 and does not start before T100's answer: T101 → T102 → T103 (T103 after T080, which holds a fixture it edits).
- **Phase 16**: T104 after the phases you ship; T105, then T106, last.

### Parallel opportunities

- Phase 2: T002 ∥ T003 ∥ T005; T006 can start as soon as T002's signature is fixed.
- After Phase 2: US1's tests T012 ∥ T013 ∥ T014 (three different files); **a second developer can take all of
  US4 (T022–T029) while the first does US1→US2→US3** — they share only `packages/contracts` (T002).
- T020, T022, T023, T027, T030, T031 touch files nothing else open touches.
- Phase 9: T050 is the only task with no predecessor; T051 → T052 → T053. A second developer can take all of it while the first does Phase 8.
- Phase 10: server track (T055 → T058 → T059 → T060, T061, with T057 ∥ T062) and web track (T063 → T064 → T065, T066 → T067) meet only at `packages/contracts` (T056) and at T071.
- Phase 8: T035 ∥ T036 ∥ T037 ∥ T038 ∥ T046; then T040 and T044 in parallel; the server track (T036–T043) and the client track
  (T044, T045) meet only at `packages/contracts` (T035).
- Phase 11: T072 ∥ T073 ∥ T074 ∥ T075 (a scratch directory, the contract, `derive-video.ts`, the app's `looping-video.tsx`).
- Phase 12: T085 (the server's policy) ∥ the web tasks; T084 ∥ T082 ∥ T083 once T081 is done. Phase 14's web and app tracks and Phase 13's two tracks are four independent lanes after T073 and T075: **a second developer can take all of US10 (T094–T098) while the first does US8**, meeting at `media-carousel.tsx` (T090 before T097) and `expo-video-fit.test.ts` (T092 before T098).

## Implementation Strategy

**MVP = Phase 1 + Phase 2 + User Story 1** (offers play their video on the web). Stop there and look at it
in a browser before continuing: it proves `LoopingVideo`, `playableVideoOf` and the "server already sends
the file" assumption, which everything else reuses. Then US2 (one line plus a test), US3 (layout), and US4
(the app) in any order. Commit per story, e.g. `feat(web): offers play their video in a loop (051)`;
the repo's history uses `feat(web|expo|server): … (NNN)`.

**Phases 11–16 (added 2026-12-15 (3)): MVP = T073 + T075 + User Story 9 (and T074).** The visible defect, a Threads video drawn in the wrong shape or cropped, is fixed with no new dependency and no policy question. Then User Story 10 (small, one rule, two clients). User Story 8 is first in
the request but is the one with an outside dependency and an unproven fit with the policy, so **T072 starts first and runs alongside the rest**; build US8 when it says go (or, on stop-condition (a), ship US8 as the native `<video controls>` and hand the owner the policy question). User Story 11 waits for the owner. Commit per story:
`feat(web): Threads video in Video.js v10 (051)`, `feat(web|expo): Threads video keeps its own aspect ratio (051)`, `feat(web|expo): portrait video contain in marketplace and offers (051)`.

## Notes

- **Phase 9 reverses one more sentence of the original scope**: spec's "Marketplace rows in the app show no picture today and keep showing none" (the *browse* list now shows one; "My listings" still shows none).
  **Phase 10 reverses** "Web Threads keeps its poster + ▶ + controls" only in how the bytes are fetched, not in what the member sees.
- **Phase 8 reverses two sentences of the original scope** (spec's "Any server, database or transcoding change" is out of scope,
  and FR-010 "No server behaviour changes"): spec.md and plan.md carry an amendment dated 2026-12-15 saying so. Everything in
  Phases 1–7 stays as shipped.

- Do not edit `specs/050-city-subscription/`; this feature's files are all under `specs/051-…/`.
- Threads on the web, editors' thumbnails, "My listings", the app's text-only marketplace rows and any
  server change are **out of scope** (spec.md). If you find yourself editing them, stop and ask.
- Each task names the file it changes; if a line number has drifted, search for the quoted text.
- **Phase 12 supersedes User Story 7 for the web** (spec.md is amended): hls.js, `StreamedVideo` and the policy's `blob:` go; the server's HLS pair stays until the owner answers T100. **Phase 13 reverses the "cropped to fill" edge case for Threads videos**, and **Phase 14 reverses it for portrait videos in the 16:9 frame** (landscape and square videos and every photo are still cropped to fill).
- **"Revert back the generic Video html for the marketplace listing and offers listing" needs no code**: the commit that added hls.js changed `MediaGrid.tsx` and none of `LoopingVideo.tsx`, `offers/*` or `Marketplace.tsx` (checked with `git diff eaa5625 89e5fb6`). T084 makes that a test, so neither library can reach them. If the request meant something more (for example removing their autoplay), it contradicts User Stories 1–3: ask.
- The ratio fix (T073, T074) is not cosmetic: before it, a portrait clip from a phone is stored 640×360 and delivered 360×640 (measured), so no amount of CSS gives it the right box.
- Out of scope, on purpose: the composer's preview thumbnails (`Composer.tsx`, the app's `compose.tsx`), "My listings" and the editors' management lists keep their fixed-shape thumbnails; photos in Threads are unchanged; no data migration of existing `assets.width/height`.
- Numbering: this amendment is **T072–T106 (35 tasks)**, User Stories 8–11 and FRs 022–029.
