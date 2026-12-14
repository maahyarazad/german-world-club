# Implementation Plan: Looping video, and the marketplace in the offers' grid

**Feature**: 051 · **Branch**: `050-city-subscription` (same branch, by request) · **Spec**: [spec.md](./spec.md)

## Summary

A video stops being "still picture + ▶ → controls" and becomes an ambient, silent, looping picture.
One small component per platform owns that behaviour (`LoopingVideo` on the web, `LoopingVideo` in the
app) and the existing picture components opt into it. No server change. One shared helper in
`@gwc/contracts/media` decides which variant is the playable file. The Marketplace browse list is
re-laid-out into the grid the Offers list already uses.

## Technical Context

- **Web**: React 19, Vite, Tailwind 4, vitest + Testing Library on jsdom (no layout, no `matchMedia`,
  no `IntersectionObserver`, `HTMLMediaElement.play/pause` are not implemented: tests stub them).
- **App**: Expo SDK 57, `expo-video` 57.0.4, `expo-image`, FlashList. **No test runner of its own**: its
  rules are checked by source-reading tests in `client/tests/assets/expo-*.test.ts`. Styles in
  `StyleSheet.create` only (ESLint rejects inline style objects).
- **Server**: unchanged. `loadMediaItems` (offers) and `mediaForListings` (marketplace) already return
  every non-poster variant, including `variant: 'video'`, plus `posterUrl`.
- **Delivered file**: `out.webm`, VP9, audio not stripped (`server/src/modules/media/derive-video.ts`),
  so clients must mute.

## Where each thing is today (verified in the code)

| What | File | Today |
|---|---|---|
| Offers list card | `client/src/offers/Offers.tsx` → `OfferPicture` | `offer.thumbnail` drawn as the still (poster) |
| Offer page | `client/src/offers/OfferDetail.tsx` → `OfferGallery` | poster + ▶, then `<video controls>` |
| Marketplace list | `client/src/member/Marketplace.tsx` (~line 878) | `ul.flex.flex-col`, picture capped by `LISTING_ROW_PICTURE` |
| Listing page | `client/src/member/ListingDetail.tsx` → `OfferGallery` | same gallery as the offer page |
| Threads (web) | `client/src/member/threads/MediaGrid.tsx` | poster + ▶ (**out of scope**) |
| App: all video | `expo-client/.../components/media-carousel.tsx` `VideoItem` | poster + ▶ → `VideoView nativeControls` |
| App: offers list card | `components/club-offers.tsx` → `offer-picture.tsx` | still only |
| App: marketplace rows | `app/(member)/marketplace/index.tsx` | no picture at all (unchanged) |

## Decisions

**D1. One component per platform owns the behaviour.** Web: `client/src/components/ui/LoopingVideo.tsx`.
App: `expo-client/german-world-club/src/components/looping-video.tsx`. The existing picture components
(`OfferPicture` on both) gain an **opt-in** `playVideo` prop, default `false`. Opt-in, not default,
because `OfferPicture` also draws thumbnails in editors and in "My listings", which the spec leaves
alone; the three named web surfaces pass `playVideo`.

**D2. Which file is "the video" is `playableVideoOf(item)` in `@gwc/contracts/media`.** It returns the
`variant === 'video'` entry or `null`. Today `OfferGallery`, `MediaGrid` and the app's `VideoItem` each
write `.variants.find(v => v.variant === 'video')`; Constitution I says a rule in two places is a
defect. The poster is never a playable file (the existing contract rule, kept).

**D3. Play is driven by an effect, not by the `autoPlay` attribute** (web). The element is
`muted loop playsInline`, no `controls`, `preload="metadata"`, `poster`, `disablePictureInPicture`,
`disableRemotePlayback`, `aria-label` = the item's `alt`, `width`/`height` = the source's own
(Principle VI: explicit dimensions; no layout shift). It plays iff `active && onScreen && !reducedMotion`,
where `onScreen` is an `IntersectionObserver` (threshold 0.25; treated as on screen when the API does
not exist, which is jsdom). A page of 20 cards therefore plays only what is visible. A `play()`
rejection is logged unless it is an `AbortError` (a pause that raced it).

**D4. Unplayable means the still, never a hole.** The `<video>` `error` event calls `onUnplayable`;
`OfferPicture` remembers the asset (the same per-asset pattern as its `failedAsset`) and re-renders the
existing still path, which ends in the club's fallback picture when there is no poster either.

**D5. Reduced motion shows the still**, on both platforms (web `matchMedia`, app `AccessibilityInfo`).
This is not in the request; it is the guard that makes "no controls, plays by itself" acceptable
(WCAG 2.2.2 would otherwise need a pause control). It is one condition in one place per platform and
the first thing to delete if it is not wanted. Note for testing: a laptop with "Reduce motion" on will
show stills.

**D6. The app's player is built to be ambient.** `loop = true`, `muted = true`,
`keepScreenOnWhilePlaying = false` (its default is `true`, which would keep a phone awake on a looping
video), `nativeControls={false}`, `fullscreenOptions={{ enable: false }}` (the docs: native controls
are "always enabled in fullscreen mode", so fullscreen must be off too), `allowsPictureInPicture={false}`,
`showsTimecodes={false}`, `contentFit="cover"`. The poster `Image` sits under the `VideoView` and is
removed on `onFirstFrameRender`, so there is no black flash. The wrapper has `pointerEvents="none"`,
so a tap on a card opens the card and a swipe over a slide scrolls the gallery (there is no longer a
Pressable on the video to swallow them). Play/pause follows `active` (gallery page), screen focus
(`useFocusEffect`) and reduced motion; `staysActiveInBackground` stays at its default `false`.

**D7. The grid is defined once.** `OFFER_GRID = 'grid gap-4 sm:grid-cols-2 lg:grid-cols-3'` in
`client/src/offers/frame.ts` (beside `OFFER_FRAME_STYLE`, which is the same kind of "one definition so
the two cannot drift" constant), used by `Offers.tsx` and `Marketplace.tsx`.

**D8. A Marketplace card is a `Card`, not a link.** The Offers card is one big `<Link>`. A listing card
holds "Send request" (a button and a modal), and a button inside an anchor is invalid and would navigate
on press. So: the **title** is a link (as now), the **picture** is a second link to the same place marked
`tabIndex={-1} aria-hidden` (one stop for keyboard and screen-reader users), and `ListingRequest` sits in
a `mt-auto` footer so buttons line up across a row. The body is clamped to three lines
(`line-clamp-3`) so one long description does not make a whole row tall. No `hover:border-navy`: the card
as a whole is not clickable.

**D9. Dead strings go.** `clubOffers.gallery.play` (web) and `threads.playVideo` (app) only labelled the
removed button; delete them in `de` and `en` together. `memberThreads.playVideo` (web) stays: Threads is
out of scope.

## Constitution Check

- **I. One rule set**: the playable-file rule is in `@gwc/contracts` (D2). No business rule moves.
- **II / IV / V**: no route, table, job or dependency is added or changed.
- **III. Published state matches real state**: nothing is substituted server-side; the clients' fallback
  picture path is the existing one (D4).
- **VI. The server shapes what leaves it**: only the delivered `video` derivative is played, never an
  original; every `<video>` carries explicit dimensions; no new query (a test pins that the existing
  payloads carry the variant, FR-010).
- **Quality gates**: each new rule has a test with a counter-assertion (tasks T004, T005, T007, T012–T014,
  T017, T021, T028).

Also checked against CLAUDE.md: client failures are `console.error('<Component>.<function>', …)` and are
not stored; web catalogues stay in parity (`npm run -w client test:i18n`); app styles stay in
`StyleSheet.create` (the `fullscreenOptions` object is a module constant, not a style); comments say why;
no colour literal is added (`check-tokens`).

## Project Structure (files touched)

```text
packages/contracts/src/media.ts (+ media.test.ts)      playableVideoOf; two comments
server/tests/offers/helpers.ts, main-media.test.ts      test-only: a playable variant is seeded and pinned
server/tests/marketplace/media.test.ts                  test-only: browse + detail carry the variant
server/src/modules/marketplace/application/media.ts     comment only
client/src/components/ui/LoopingVideo.tsx               NEW
client/src/offers/{OfferPicture,OfferGallery,Offers,frame}.ts(x)
client/src/member/{Marketplace.tsx,listing-media.ts}
client/src/i18n/{de,en}.ts                              remove clubOffers.gallery.play
client/tests/components/looping-video.test.tsx          NEW
client/tests/offers/{picture,gallery,list-picture}.test.tsx
client/tests/member/{marketplace-video,marketplace-grid}.test.tsx   NEW
client/tests/assets/expo-looping-video.test.ts          NEW (source-reading)
expo-client/german-world-club/src/
  components/{looping-video(NEW),media-carousel,offer-picture,offer-gallery,club-offers,spinner}.tsx
  hooks/{use-reduce-motion(NEW),use-screen-focused(NEW)}.ts
  i18n/{de,en}.ts                                       remove threads.playVideo
CLAUDE.md                                               record the new rules
```

## Risks (named, not solved here)

1. **iOS and WebM.** If AVPlayer cannot play the VP9 WebM derivative, the app and Safari show the still
   (D4) exactly as they would have failed to play after a tap before. Whether to also emit an H.264 MP4
   derivative is a separate media-pipeline decision; this feature neither needs nor blocks it.
2. **Players in lists.** FlashList mounts only on-screen cells, so a list creates a handful of native
   players, each created and released as cells recycle. Not measurable here: T033 asks for a look on a
   real phone, and if scrolling stutters the fallback is to play only the first video card of a list.
3. **Data use.** `preload="metadata"` and on-screen-only playback bound it on the web; the app downloads
   what it plays. A looping 4–5 MB clip on mobile data is the cost of the feature as requested.
