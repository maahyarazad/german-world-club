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

1. **iOS and WebM.** *(Resolved by D10–D14, 2026-12-15.)* AVPlayer cannot play the VP9 WebM, so before User Story 5 an iPhone
   showed only stills (D4). An MP4 derivative is now made and preferred by the app.
2. **Players in lists.** FlashList mounts only on-screen cells, so a list creates a handful of native
   players, each created and released as cells recycle. Not measurable here: T033 asks for a look on a
   real phone, and if scrolling stutters the fallback is to play only the first video card of a list.
3. **Data use.** `preload="metadata"` and on-screen-only playback bound it on the web; the app downloads
   what it plays. A looping 4–5 MB clip on mobile data is the cost of the feature as requested.

## Amendment 2026-12-15 — User Story 5: an MP4 for the app (same branch, same feature)

**D10. Two files per video, not one replacement.** The WebM stays (web, smaller) and an MP4 (H.264 + AAC) is added as a second
`video` variant, format `mp4`. `asset_variants` is keyed `(asset_id, variant, format)`, so it fits; the only schema change is
widening the `format` CHECK (migration `052`). No new table, no new column.

**D11. The choice is a parameter of the one rule.** `playableVideoOf(item, prefer)`; `DEFAULT_VIDEO_FORMATS = ['webm','mp4']`
(web, unchanged) and `APP_VIDEO_FORMATS = ['mp4','webm']`. `imageVariantsOf(item)` replaces four `format !== 'webm'` filters that
would otherwise treat an MP4 as a picture.

**D12. The delivery route learns byte ranges.** iOS's AVPlayer will not play a progressive MP4 without `206` support; the route
read the whole buffer and answered `200` only. Single range, ignore anything else (RFC 9110), content-addressed so `If-Range` is
moot.

**D13. Old videos get an MP4 by backfill, and never lose `ready`.** The worker derives only what is missing; for an already-`ready`
asset a failure is logged and nothing changes. `npm run -w server media:backfill-mp4` is a dry run unless `--apply`; the owner picks
the moment (a transcode is minutes of CPU inside the API process, `teamSize: 1`).

**D14. `app.config.js` stays as feature 051 left it.** The working-tree change adding `supportsBackgroundPlayback` and
`supportsPictureInPicture` to the `expo-video` plugin is unrelated to MP4 and contradicts FR-007/FR-008 (see tasks T046); it needs a
new native build, adds an iOS background-audio mode and an Android foreground service, and is recommended to be reverted. Owner decides.

**R-mp4 (licence).** H.264 is an encumbered codec and `libx264` is GPL. It runs only as a subprocess of `ffmpeg-static`, as VP9 does
today. Same class of question as HEIC (feature 037, R12); the owner accepts it in T034 before the phase proceeds.

**R-mp4 result (T034, 2026-12-15).** `ffmpeg-static` 5.3.0 (declared `GPL-3.0-or-later`) is ffmpeg 6.0 and lists `libx264` (H.264), the native `aac`
encoder, `libvpx-vp9`, `libopus`, and the `mp4` and `hls` muxers, so no other encoder is needed and none is substituted. **Acceptance of H.264 encoding
is the owner's and has not been given in words**: `/speckit-implement` was run after the question was put, which this record does not treat as the answer.
The phase is implemented on that footing; **nothing may be merged or deployed until the owner says yes** (a no means: remove the MP4 and HLS passes, the
worker keeps WebM only, and iOS stays on stills).

**Files added to the list above**: `server/migrations/052_asset_variants_mp4.sql`, `server/src/scripts/backfill-video-mp4.ts`,
`server/src/modules/media/{worker,derive-video,storage,controller}.ts`, `application/{deliver,format}.ts`,
`modules/seo/build-page-meta.ts`, `server/tests/media/{range,video-async,picture-srcset}.test.ts`, `tests/helpers/media.ts`,
`packages/contracts/src/media.ts`, the app's `looping-video.tsx`, `media-carousel.tsx`, `offer-picture.tsx`, web `MediaGrid.tsx`,
`app.config.js` (revert only), `CLAUDE.md`.

## Amendment 2026-12-15 (2) — User Stories 6 and 7

**D15. The app's Marketplace card uses `OfferPicture`, unchanged.** It already has the recycling key, the club fallback, the per-asset
failure memory and the opt-in `playVideo`; the card passes `leadMediaOf(item)`, `recyclingKey={item.id}` and `playVideo`, at the top of the
`Card`, like an offer's. The cast of `Listing.media` (declared `ListingMedia[]`, sent as `MediaItem[]`) becomes one helper, `lib/listing-media.ts`,
mirroring the web's `listing-media.ts`; fixing the shared `Listing` type is a separate contract change (server, web helper and admin screens read it).
`mine.tsx` and the forms are untouched. No server change: the browse payload already carries `media` (`marketplace/controller.ts:109`).

**D16. HLS is one rendition in one file.** `-c copy` remux of the MP4 into a VOD playlist plus a single fragmented-MP4 file addressed by
`#EXT-X-BYTERANGE`; stored as `video/m3u8` and `video/m4s`. One row per stored file keeps the delivery model and the content-addressing; per-segment rows
would be dozens per video. No adaptive-bitrate ladder (clips are at most 25 MB). Costs about one more copy of the video in stored bytes (charged to the member).

**D17. HLS is optional; the MP4 is not.** A failed HLS step logs and leaves the asset `ready`; every client has a progressive fallback, and the backfill
retries it. The MP4 stays all-or-nothing for a new upload (D13), because the app has nothing to fall back to on iOS.

**D18. Web only, and Threads looks the same.** `StreamedVideo` (the one `hls.js` importer, dynamic): native HLS first, hls.js with its worker off second, the progressive
file last, one instance per element, destroyed with it. `MediaGrid` keeps poster, ▶, muted and controls. The app is not changed: it plays the MP4.

**D19. The CSP gets `media-src 'self' blob:`.** The server serves the console under helmet's `default-src 'self'`; hls.js attaches a `blob:` MediaSource URL, which that blocks.
`enableWorker: false` avoids needing `worker-src` too. Nothing else is loosened.

**Files added to the list above**: `expo-client/…/src/{lib/listing-media.ts (NEW), app/(member)/marketplace/index.tsx, components/listing-detail.tsx}`;
`client/src/components/ui/StreamedVideo.tsx` (NEW), `client/src/member/threads/MediaGrid.tsx`, `client/package.json` and the lockfile (`hls.js`);
`server/src/plugins/02-security-headers.ts`, `server/migrations/053_asset_variants_hls.sql` (or folded into 052), `server/src/modules/media/{derive-video,worker}.ts`,
`storage.ts`, `application/format.ts`, `modules/seo/build-page-meta.ts`, `server/src/scripts/backfill-video-derivatives.ts` (renamed from T043's),
`packages/contracts/src/media.ts`; tests under `client/tests/{components,member,assets}` and `server/tests/{media,threads,console}`; `CLAUDE.md`.

**Risk 4 (new): the HLS output of ffmpeg is unproven here.** T055 exists to prove the `single_file` fMP4 playlist before anything is built on it.
**Risk 5 (new): stored-bytes growth.** A video now stores webm + mp4 + m4s + playlist + poster (+ the original): roughly 2.5× the old derivative bytes. Members' quota (`MEDIA_ACCOUNT_QUOTA_BYTES`) is charged for all of it.

**R-hls (T055, 2026-12-15) — proven with the bundled ffmpeg 6.0 on a 10 s clip with audio.** The MP4 pass is T040's flags; the remux is:

    ffmpeg -y -i out.mp4 -c copy -f hls -hls_segment_type fmp4 -hls_flags single_file -hls_playlist_type vod \
           -hls_time 4 -hls_fmp4_init_filename video.m4s video.m3u8

It writes exactly two files, `video.m3u8` (330 bytes) and **`video.m4s`**: ffmpeg names the single media file after `-hls_fmp4_init_filename`, so the
playlist already says `video.m4s` and no rename or string replacement is needed (T058 still guards it). Playlist: `#EXT-X-VERSION:7`, `#EXT-X-PLAYLIST-TYPE:VOD`,
`#EXT-X-MAP:URI="video.m4s",BYTERANGE="1372@0"`, then `#EXTINF` / `#EXT-X-BYTERANGE:length@offset` / `video.m4s` per segment (4 s, 4 s, 2 s: cut on the keyframes the MP4 pass
forces every 2 s), then `#EXT-X-ENDLIST`; the ranges are contiguous and end at the file's length (215,615 bytes, against 217,709 for the MP4). The init range starts with `ftyp`;
**a media range starts with a `sidx` box, then `moof`** (not `moof` first: T060 asserts that). `ffmpeg -i video.m3u8 -f null -` decodes it end to end. No ladder, one rendition.

