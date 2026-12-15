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


## Amendment 2026-12-15 (3) — User Stories 8, 9, 10 (and 11, gated)

Three jobs from one request: **(1)** Threads videos on the web play in Video.js v10 and hls.js goes, with the marketplace and offers keeping the generic `<video>`; **(2)** a Threads video keeps its own aspect
ratio on the web and in the app; **(3)** a portrait video in the marketplace and offers is drawn `object-fit: contain`. Nothing here changes the server except one small, optional-to-the-clients fix
(D21) and one decision the owner has not made (D26).

**D20. Video.js v10 is `@videojs/react`, loaded on the first press, behind our own poster.** Package `@videojs/react@^10.9.0` (Apache-2.0); components `VideoPlayer`, `VideoSkin`, `Video` from
`@videojs/react/video`, stylesheet `@videojs/react/video/skin.css`. The npm package `video.js` is a shim that points at it and throws for Video.js 8 patterns: **do not add it to `client/package.json` and never import it** (it still appears in the tree, version-locked, as `@videojs/core`'s own dependency). A progressive WebM/MP4 needs no engine
package (its docs: a native `<video>` for those loads none), so the optional peers (hls.js, dash, mux, youtube…) are not installed. The feed keeps *our* poster + ▶ button (cheap, no JavaScript, nothing downloaded);
the press does `import('./ThreadVideo')` and mounts the player already playing (`autoPlay`, `muted`, `playsInline`: muted autoplay is the documented-as-allowed case, and the press is a user gesture anyway).
It is a **manual `import()` with a `.catch`, not `React.lazy`**: the console has no error boundary (`rg ErrorBoundary client/src` is empty), so a rejected lazy import would unmount the whole app; a rejected `import()` here
falls back to a plain `<video controls muted>` with the same file, which is also the "generic video" the request asked the marketplace and offers to keep. One importer: only `ThreadVideo.tsx` imports `@videojs/react`.
No `loop`, no unmuting, and the player is never given an HLS URL: `playableVideoOf` is still the one rule for the file.

**D21. A video's shape is read from its delivered file, never from `MediaItem.width/height`.** Evidence (2026-12-15, bundled ffmpeg 6.0): a 640×360 H.264 clip remuxed with `-display_rotation:v 90` — what a phone writes for a portrait
recording — gives `probeVideo` → `{ width: 640, height: 360 }`, stored in `assets.width/height` and sent as `MediaItem.width/height`, while the WebM, MP4 and poster `deriveVideo` writes are all **360×640** (ffmpeg rotates on decode).
`probeVideo` reads the first `WxH` in `ffmpeg -i`'s report and ignores the `displaymatrix: rotation of N degrees` line under it. So `aspectOf(item)` in `@gwc/contracts/media` answers with the size of `playableVideoOf(item)` and falls
back to `item.width/height` (an image, or a video with no file yet), `isPortraitVideo` and `videoFitOf` build on it, and `boxWithin(ratio, limit)` is the one "largest box of this shape inside this limit" so the web's `max-width` and the
app's width/height are the same arithmetic. The server also stops writing the wrong size for **new** uploads (T074: swap on a ±90° rotation). Existing rows are not migrated: the clients' rule makes them right, and a data fix would
rewrite rows served immutably. (Variants of one video differ by at most one pixel: the MP4's width is rounded down to even.)

**D22. Threads on the web: a single video's box has its own ratio; a multi-item cell keeps its shape and the video is whole inside it.** Single: `aspectRatio: w / h`, `width: 100%`, `maxWidth: boxWithin(…, { height: 520 }).width`: a tall video
becomes narrower instead of being cut (today `maxHeight: 520` on a box that has the ratio is what crops it). A photo keeps today's box exactly. Two to four / five to ten: the cells stay squares and 4:5 tiles; a video's poster and player use
`object-contain` on the cell's `bg-ground`, a photo keeps `object-cover`. *Not taken: giving each cell its video's ratio* — a 2-column grid of mixed ratios is ragged, and Threads' own does not.

**D23. Threads in the app: `MediaCarousel` gets `ownRatio`, passed only by the Threads callers.** `MediaCarousel` and `MediaSlide` are shared with the listing detail and the club store gallery, so a flag, not a change of default.
With `ownRatio`, a single video is `boxWithin(aspectOf(item), { width: full, height: 480 })` with `contentFit="contain"`, and the strip's videos are `contain` in their 4:5 cells. `post-card.tsx` and `quote-embed.tsx` pass it; nothing else does.
Every single-item carousel reads its ratio from `aspectOf`, so the rotation case is right in the listing detail too.

**D24. Portrait is `videoFitOf(item) === 'contain'`, applied to the video and to its still.** One function in the contract: a video whose delivered file is taller than wide → `'contain'`, anything else (landscape, square, every photo) → `'cover'`.
Web: `OfferPicture` puts `object-contain` or `object-cover` on the `<video>` and on the still `<img>` of a video, so it does not crop as a still and then jump to whole when it plays (whether the `<video poster>` attribute also follows `object-fit`
is written down by the manual check T099; the still `<img>` is the first paint and the reduced-motion picture either way). The frame's `bg-surface` is the bar colour. App: `OfferPicture` and `MediaSlide` pass `fit` to `LoopingVideo`, which gives it to `VideoView` **and** to the still `Image` under it (both were hard-coded `cover`).
`OfferGallery` (app) and the web gallery need no change of their own: they draw `MediaSlide` and `OfferPicture`.

**D25. Marketplace and offers stay on the generic `<video>`, and a test says so.** Verified: `git diff eaa5625 89e5fb6 -- client/src/components/ui/LoopingVideo.tsx client/src/offers client/src/member/Marketplace.tsx`
shows no change; the HLS work touched `MediaGrid.tsx` alone among those files. So "revert back the generic video" needs no code there; what it needs is a guard, `client/tests/components/web-video-players.test.ts` (T084), that fails
if `@videojs/*`, `hls.js` or `ThreadVideo` enters any of them. (If the request meant something further, such as removing `LoopingVideo`'s autoplay, it contradicts User Stories 1–3 and is out of scope.)

**D26. Server HLS — OWNER DECISION, default: do nothing.** Without hls.js, the worker's `video/m3u8` + `video/m4s` pair has no reader. It costs roughly one more copy of every video in storage and in the member's stored-bytes counter (Risk 5),
and it is code to maintain (`derive-video.ts`, `worker.ts`, the backfill's `--only hls`, `hlsPlaylistOf`, six server test files). The request said "for the web application", so the tasks that remove it (User Story 11, T100–T103)
are **not started** until the owner answers. **Recommendation: remove it**, nothing is deployed, and it is cheaper to stop making bytes now than to delete them later. Whatever the answer: migration 052's `CHECK` values stay (narrowing a `CHECK` would fail on any row that already holds them), delivery and `build-page-meta.ts` keep tolerating `m3u8`/`m4s` rows that exist, and `playableVideoOf`/`imageVariantsOf` never return them (FR-021).

**D27. The Content-Security-Policy goes back to what it was, and Video.js must prove it fits it.** Remove `'media-src': ["'self'", 'blob:']` (added only for hls.js; a progressive file is `'self'`). Video.js's own CSP guide recommends `style-src 'self' 'unsafe-inline'` and says
`'unsafe-inline'` is "required for some player UI"; this server's policy allows styles by nonce alone. **Nothing weakens that policy for a player**: T072 measures what breaks, and if the skin is visibly broken the answer is the owner's
(Risk 6), with the native `<video controls>` as the fallback that needs no answer. React sets inline styles through the CSSOM (`el.style.x = …`), which a nonce-only policy allows; markup with a `style=""` attribute or an injected `<style>` is what it refuses.

**D28. The skin's stylesheet ships in the console's own stylesheet, not with the lazy chunk.** A CSS file belonging to a lazily loaded chunk is attached at run time as a `<link rel="stylesheet">` with no nonce, which a nonce-only `style-src` refuses (T072 checks
this on the real policy). So `@videojs/react/video/skin.css` is imported in `client/src/konsole.tsx` beside `spinner.css`, costing the console its size in CSS (recorded by T072, T082) and nothing in JavaScript. `build.modulePreload: false` stays: the lazy chunk is still loaded
by a nonced script, and Vite's un-nonced `modulepreload` link would still be refused; its comment is reworded (it no longer says "no CSS and no other chunk behind it").

**Files** (added to the lists above). Contracts: `packages/contracts/src/media.ts`, `media.test.ts`. Server: `src/modules/media/derive-video.ts` (`probeVideo`), `src/plugins/02-security-headers.ts`, `tests/helpers/media.ts`, `tests/media/probe-rotation.test.ts` (NEW),
`tests/console/shell-csp.test.ts`; and only if D26 is approved: `src/modules/media/{derive-video,worker}.ts`, `application/backfill.ts`, `src/scripts/backfill-video-derivatives.ts` and the HLS assertions of `tests/{media,threads,marketplace}`.
Web: `client/src/member/threads/{ThreadVideo.tsx (NEW), MediaGrid.tsx}`, `client/src/offers/OfferPicture.tsx`, `client/src/konsole.tsx`, `client/vite.config.ts`, `client/package.json` (`@videojs/react` in, `hls.js` out), `package-lock.json`,
`client/src/components/ui/{StreamedVideo.tsx (DELETED), LoopingVideo.tsx (comment)}`, and tests `client/tests/member/{thread-video, threads-media-player (replaces threads-media-hls), threads-media-ratio}.test.tsx`,
`client/tests/components/web-video-players.test.ts` (NEW; `streamed-video.test.tsx` DELETED), `client/tests/offers/picture.test.tsx`, `client/tests/assets/{expo-looping-video, expo-video-fit}.test.ts`.
App: `expo-client/german-world-club/src/components/{looping-video, media-carousel, offer-picture, post-card, quote-embed}.tsx`. `CLAUDE.md` (the 051 paragraph).

**Risk 6 (new): Video.js against a nonce-only `style-src`.** Its CSP guide says some player UI needs `'unsafe-inline'`, and it documents no nonce support. The skin may render unstyled or lose controls under this policy. T072 settles it before any code is written; an owner decision follows if it does.
**Risk 7 (new): weight.** The docs give no size for the React package or a skin (only a marketing "51 kB" for the whole of v10). It is loaded on the first press and its CSS is in the console's stylesheet; T072 and T082 record the real numbers.
**Risk 8 (new): the German skin.** Video.js ships "more than 50 locales" but its docs list none and show `de` only in an example. If there is no `de` pack, the skin's labels come from `translations` overrides built from the club's catalogue (T083, case B), so a German interface never shows English controls.
**Risk 9 (new): a packaged skin cannot be trimmed.** Fullscreen, picture-in-picture, the large centre play button and the keyboard shortcuts (focus-based: they act while the player has focus, so typing in the composer is unaffected) come with it. The native `controls` it replaces had the first two; the third is a second large ▶ drawn after ours,
which is why the player mounts already playing.
**Risk 10 (new): Video.js 10 is new.** 10.9.0 is stable, its repository moved to `videojs/video.js` and the old `videojs/v10` one is archived; the 8.x API does not apply. The version is pinned by the lockfile and the first thing to read when something differs is the installed typings, not documentation from memory.

**R-videojs result (T072, 2026-12-15) — Video.js 10.9.0 runs under this server's policy; one cosmetic part of it is refused. Stop-condition (a) did not apply; (b) applied and D28 stands; (c) did not apply.**
Measured in headless Chrome (puppeteer-core driving the installed Chrome) against a Fastify server that registers `@fastify/helmet` with the directives of `02-security-headers.ts` (without the hls.js-only `media-src`) and stamps nonces with the same three regexes as `withCspNonces`.
The policy it ran under, printed from a real response: `default-src 'self'; base-uri 'self'; font-src 'self' https: data:; form-action 'self'; frame-ancestors 'none'; img-src 'self' data:; object-src 'none'; script-src 'nonce-…'; script-src-attr 'none'; style-src 'nonce-…'; upgrade-insecure-requests`
(no `'self'` and no `'unsafe-inline'` in `style-src`; nothing for media, so it falls back to `default-src 'self'`).

- **API read from the installed typings** (`node_modules/@videojs/react/dist/dev`), not from documentation: `import { VideoPlayer, VideoSkin, Video } from '@videojs/react/video'`; `VideoPlayer` takes `poster` (and `title`, `defaultPlaybackRates`) and renders no element of its own; `VideoSkin` takes `style`, `className`, `children`, `renderPoster`, `renderThumbnail`;
  **`Video` extends `VideoHTMLAttributes<HTMLVideoElement>`** (so `src`, `muted`, `playsInline`, `autoPlay`, `preload`, `aria-label`, `onError` are all typed and reach the element, confirmed in the DOM), forwards `ref` to the `<video>`, adds `mediaRef`, and **`fallback`**: its default renders a "Video player not working?" link to videojs.org inside the `<video>`, so ThreadVideo passes `fallback={null}`.
  `I18nProvider` takes `locale`, `translations`, `langRootRef`. Licence `Apache-2.0` (package.json and LICENSE). Peer dependencies: `react`/`react-dom` `^18 || ^19`, plus ~20 `@videojs/*-video` engine packages, **all optional and none needed for a progressive file** (none installed). `package.json` is **not** in the package's `exports`: read it with `fs`, `require('@videojs/react/package.json')` throws.
- **Locale**: a `de` pack exists (50+ shipped). `import '@videojs/react/i18n/locales/de/register'` registers it; `createI18n()` from `@videojs/react/i18n` **with no loader** emits none of the built-in packs (7 build files, against 60 with the default `I18nProvider`, which makes one lazy chunk per locale) and the German labels still appear ("Vollbild", "Ton einschalten", "10 Sekunden vorspulen"): the skin reads the shared registry. T083 uses that.
- **Size** (Vite 8, `modulePreload: false`, React shared with the entry): the player chunk is **307 kB raw / 85.9 kB gzip** (Video.js core, the skin, the `de` pack, `react-compiler-runtime`); the skin stylesheet is **107 kB raw / 12.0 kB gzip**. React itself is not in either.
- **Layout**: `VideoSkin style={{ width: '100%', height: '100%', '--media-object-fit': 'contain' }}` **fills a fixed-size parent** (300×300 and 200×350 boxes: the skin root and the `<video>` both measured the box) and `object-fit` on both the `<video>` and the poster `<img>` is `contain`: a portrait clip letterboxes in a square, a landscape clip in a tall box. Stop-condition (c) did not apply; no `aspectRatio` on the skin is needed.
- **Playback**: `autoPlay muted playsInline` started playback without a gesture (`paused === false`, `currentTime` advancing, `readyState` 4) for a WebM and an MP4; `muted` is true on the element.
- **CSP, build (b), skin CSS imported by the entry (so it arrives in the nonced `<link>`)**: the skin is fully styled and every control is there (German labels, seek bar, mute, settings, picture-in-picture, fullscreen). **Six `style-src-elem` violations** are raised, all for one thing: an inline `<style>` the library renders inside its buffering-spinner `<svg>` (`@keyframes media-spinner-fade` and `.media-spinner__segment`, 290 bytes, no nonce, the library has no nonce option: `grep nonce` over `@videojs/*` finds nothing).
  `skin.css` does not define those keyframes, so **the only visible effect is that the buffering spinner does not animate** (and six console errors per mounted player). `style=""` attributes (112 on the page) raised **no** violation: they are set through the CSSOM, as D27 said. The context-menu `<a>` to `videojs.org/?utm_source=player…` is in the DOM, hidden, inside the skin (Risk 11).
- **CSP, build (a), skin CSS imported from the lazy module**: **refused** ("Loading the stylesheet … violates … style-src") **and Vite then rejects the dynamic import** ("Unable to preload CSS"), so the player never mounts. D28 stands: the skin CSS goes in the entry, and the native `<video controls>` fallback (T079) is what catches this failure mode too.
- **Not widening the policy**: the console's refusal message suggests `'sha256-20mtW7QL/m+GnGSlicaFajrhxQFmju52t2iGt9eIJ9A='` for the spinner's `<style>`. That would allow exactly that one 290-byte stylesheet and nothing else, but it is a change to a security control and the hash changes with every Video.js upgrade: **an owner decision, not taken** (Risk 11). What the tasks do without a decision: our own stylesheet carries the same keyframes (T082), so the spinner animates, and the six console lines are expected and documented (T087 looks for them and for nothing else).

**Risk 11 (new, from T072): two small things come with the skin that no setting removes.** (1) The buffering spinner's `<style>` is refused by the policy: cosmetic, six console errors per player, fixable by the owner with one `style-src` hash. (2) A hidden "Video.js 10.9.0" link to videojs.org sits in the skin's context menu (right-click): the only link out of the club in the player's markup. Neither blocks the story; both are on the hand-off list.
