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

## Dependencies & Execution Order

- **Phase 1 → Phase 2** (T002 and T006 gate everything). T003 → T004. T006 → T007.
- **US1 (Phase 3)** needs T002 + T006. T008 → T009, T010. T011 after T010. T012–T014 after T008/T010. T015 last.
- **US2 (Phase 4)** needs T008 (and T010 for the listing page). T016 → T017.
- **US3 (Phase 5)** needs T016 (same file as T019: do them in order). T018 → T019 → T021. T020 is independent.
- **US4 (Phase 6)** needs only T002; independent of Phases 3–5. T022, T023 → T024 → T025, T026. T027 any time
  after T025. T028 after T025–T027. T029 last.
- **Phase 7** after the stories you are shipping.

### Parallel opportunities

- Phase 2: T002 ∥ T003 ∥ T005; T006 can start as soon as T002's signature is fixed.
- After Phase 2: US1's tests T012 ∥ T013 ∥ T014 (three different files); **a second developer can take all of
  US4 (T022–T029) while the first does US1→US2→US3** — they share only `packages/contracts` (T002).
- T020, T022, T023, T027, T030, T031 touch files nothing else open touches.

## Implementation Strategy

**MVP = Phase 1 + Phase 2 + User Story 1** (offers play their video on the web). Stop there and look at it
in a browser before continuing: it proves `LoopingVideo`, `playableVideoOf` and the "server already sends
the file" assumption, which everything else reuses. Then US2 (one line plus a test), US3 (layout), and US4
(the app) in any order. Commit per story, e.g. `feat(web): offers play their video in a loop (051)`;
the repo's history uses `feat(web|expo|server): … (NNN)`.

## Notes

- Do not edit `specs/050-city-subscription/`; this feature's files are all under `specs/051-…/`.
- Threads on the web, editors' thumbnails, "My listings", the app's text-only marketplace rows and any
  server change are **out of scope** (spec.md). If you find yourself editing them, stop and ask.
- Each task names the file it changes; if a line number has drifted, search for the quoted text.
