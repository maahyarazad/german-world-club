# Feature Specification: Looping video, and the marketplace in the offers' grid

**Feature number**: 051 (a spec directory only: the work is done on the **existing branch
`050-city-subscription`**, by request, so no new git branch is created)
**Created**: 2026-12-11
**Status**: Draft
**Input** (the user's words): "Videos in the marketplace browsing should be played as a video, not an
image with the play button. So it should be a video tag with infinite loop, no settings, and the same
should be applied to the offers browsing and also when you open an offer. If there is a video
presented. And also for the marketplace browsing, use the same grid like offers and view it as the
grid for the marketplace browsing. These are all for the web application. For the Expo application,
make sure all the videos play like video infinite loop, no settings. User cannot see the settings and
the duration of the video."

## What changes, in one paragraph

Today a video is drawn as its still picture with a ▶ button; a press swaps in a `<video controls>`
(web) or a `VideoView nativeControls` (app). After this feature a video that a member is shown plays
by itself, **muted, looping forever, with no controls of any kind**: no play button, no scrubber, no
timecode or duration, no fullscreen or picture-in-picture button. On the web that is a plain `<video>`
element on the Offers list, the offer's page and the Marketplace list; the Marketplace list also moves
into the same three-column card grid the Offers list uses. In the Expo app every video the app shows
behaves the same way.

## User Scenarios & Testing

### User Story 1 — Offers play their video (web) (Priority: P1) 🎯 MVP

A member browsing Offers sees an offer whose first picture is a video **playing**, and the same video
playing when they open the offer.

**Why this priority**: it is the most visible change, and it builds the one shared video component the
other web stories reuse.

**Independent Test**: serve an offer whose lead media is a ready video. Offers list: its card shows a
`<video>` that is muted, looping, has no `controls` attribute and no ▶ button. Open the offer: the
gallery slide for that video does the same; paging to another slide stops it; paging back plays it again.

**Acceptance Scenarios**:

1. **Given** an offer whose lead media is a video, **When** the member opens the Offers list, **Then**
   its card plays the video in the 16:9 frame, muted and looping, and shows no control and no time.
2. **Given** the same offer opened, **When** its gallery shows the video's slide, **Then** it plays
   likewise; **When** the member pages away, **Then** it stops; **When** they page back, **Then** it plays again.
3. **Given** an offer whose lead media is an image, **Then** its card and slide are exactly what they
   are today (an `<img>`, no `<video>` element).
4. **Given** a browser that cannot play the delivered file, **Then** the still picture is shown, as today.

### User Story 2 — Marketplace listings play their video (web) (Priority: P1)

A member browsing the Marketplace sees a listing whose first media is a video playing, and sees it
playing when they open that listing.

**Independent Test**: serve a listing whose `media[0]` is a ready video; the browse card and the listing
page both show a muted, looping, control-less `<video>`; a listing with a photo still shows its `<img>`.

**Acceptance Scenarios**:

1. **Given** a listing whose first media is a video, **When** the member browses the Marketplace,
   **Then** its card plays that video, looping, with no controls and no ▶.
2. **Given** that listing opened (`/konsole/mitglied/marktplatz/:id`), **Then** its gallery plays the
   video the same way (it is the offers' gallery, so this follows from User Story 1).
3. **Given** a listing with no photo, **Then** the offers' fallback picture is shown, as today.

### User Story 3 — The Marketplace list is the offers' grid (web) (Priority: P2)

The Marketplace browse list stops being a single column of rows and becomes the same responsive card
grid the Offers list is: one column on a phone, two from the `sm` breakpoint, three from `lg`, with the
16:9 picture at the top of each card.

**Independent Test**: render the Marketplace with three listings; the list element carries the same
grid classes as the Offers list (from one shared definition), each card starts with the 16:9 frame at
full card width, and "Send request" still works and is not inside a link.

**Acceptance Scenarios**:

1. **Given** three or more listings, **When** the member browses, **Then** they are laid out in the same
   columns, gaps and breakpoints as the Offers list.
2. **Given** a card, **Then** the picture is at its top, the title links to the listing, and the request
   control sits at its bottom, aligned across a row of cards.
3. **Given** "My listings", **Then** it is unchanged (a single column of rows with the capped picture).

### User Story 4 — Every video in the app loops, with no controls (Expo) (Priority: P2)

In the Expo app every video plays automatically, muted and looping forever, and the member cannot see
or open the player's settings, scrubber, timecode or duration.

**Independent Test** (the app has no test runner, so: a source-reading test plus a manual device check):
`VideoView` is used in exactly one component, with `nativeControls={false}`, fullscreen and
picture-in-picture off and the player set to loop and muted; no screen still has a ▶ button or
poster-until-tapped logic.

**Acceptance Scenarios**:

1. **Given** a Threads post, a quoted post, a marketplace listing, an offer's gallery, an offers-list
   card or a store gallery that contains a video, **When** it is on screen, **Then** the video plays
   muted and loops, with nothing to press and no time shown.
2. **Given** a gallery slide that is swiped away, or a screen another screen has been pushed over,
   **Then** its video pauses; **When** it is visible again, **Then** it plays.
3. **Given** a video the platform cannot play, **Then** the still picture is shown instead.

### User Story 5 — The app plays an MP4 on iOS and Android (Priority: P1) — *added 2026-12-15*

**Input**: "in `modules/media/worker.ts` we need to process mp4 type for expo-client (iOS and Android). `.mp4` (H.264 + AAC):
works everywhere, hardware-accelerated on both platforms. Use this for bundled assets and remote files alike. I've also
added changes to `app.config.js`; check them against the Expo video docs. Add this task to the same branch and ticket."

Today every uploaded video is transcoded to VP9 WebM only. Android can play that; iOS cannot, so on an iPhone every video
in User Story 4 falls back to its still picture. After this story each video also exists as an MP4 (H.264 video, AAC audio,
`yuv420p`, metadata at the front of the file), the app plays that file, and the web keeps playing the WebM.

**Independent Test**: upload a short clip; when it is `ready` its `variants` hold both a `video/webm` and a `video/mp4`;
the MP4 is served with `Content-Type: video/mp4` and answers `Range` requests with `206`; on an iPhone and on an Android phone
the app plays it looping; a video uploaded before this story gains its MP4 from a backfill and keeps working meanwhile.

**Acceptance Scenarios**:

1. **Given** a new video upload, **When** its job finishes, **Then** the asset is `ready` with a `video/webm`, a `video/mp4` and
   the poster, and the member's stored-bytes counter equals the sum of every file kept.
2. **Given** a video that has no audio track or an odd pixel width, **Then** the MP4 is still made (even dimensions, never larger
   than the source).
3. **Given** the MP4 step fails for a new upload, **Then** the asset ends `failed` with a reason (never stuck `processing`);
   **given** it fails for an asset that was already `ready`, **Then** the asset stays `ready` exactly as it was.
4. **Given** a request for `video.mp4` with a `Range` header, **Then** the server answers `206` with the slice (iOS refuses to
   play a progressive MP4 otherwise); a malformed or multi-range header is ignored and the whole file is sent.
5. **Given** an item with both files, **Then** the web plays the WebM and the app plays the MP4; an item with only one plays that one.
6. **Given** the app's picture components, **Then** no MP4 or WebM is ever handed to an image control as a picture.

**Requirements**:

- **FR-012**: The video job MUST produce an H.264 (`high` profile, `yuv420p`) + AAC-LC MP4 with its `moov` atom first, no metadata,
  never wider than the source, and store it as the `video` variant in format `mp4` beside the WebM.
- **FR-013**: The transcode passes MUST share one deadline that stays under the queue's job expiry (600 s).
- **FR-014**: `playableVideoOf` MUST take the preferred formats as a parameter; the app prefers `mp4`, the web `webm`.
  "Is this variant an image?" MUST be decided by `imageVariantsOf`, never by a format name.
- **FR-015**: `GET /media/:checksum/:variant.:ext` MUST honour a single `Range` (`206` / `416`) and send `Accept-Ranges: bytes`.
- **FR-016**: Videos that were `ready` before this story MUST be able to gain an MP4 without being re-derived or re-charged for
  their WebM, and without ever leaving `ready`.
- **FR-017**: The `expo-video` plugin in `app.config.js` MUST NOT enable picture-in-picture or background playback (FR-007, FR-008);
  playing an MP4 needs no plugin option.

### User Story 6 — The app's Marketplace list shows each listing's photo or video (Priority: P1) — *added 2026-12-15*

**Input**: "In the Expo client add the thumbnail video or media (it could be photo or video) for the marketplace listing where
user post their listing in this FlashList" (the list in `app/(member)/marketplace/index.tsx`).

Each card in the app's Marketplace list starts with the listing's lead media in the club's 16:9 frame, the way an offer's card does
and the way the web's Marketplace card already does.

**Independent Test**: a listing with a photo, one with a video and one with neither: the first card shows the photo, the second plays
the video muted and looping with nothing to press, the third shows the club's fallback picture; the whole card still opens the listing.

**Acceptance Scenarios**:

1. **Given** a listing whose first media is a photo, **Then** its card starts with that photo in the 16:9 frame.
2. **Given** a listing whose first media is a video, **Then** its card plays it muted and looping (US4's rules: no controls, paused
   off-screen, still under reduced motion, the still when the platform cannot play it).
3. **Given** a listing with no media, **Then** its card starts with the club's fallback picture.
4. **Given** a recycled list cell, **Then** it never shows the previous listing's picture.
5. **Given** "My listings" and the compose and edit forms, **Then** they are unchanged.

- **FR-018**: The Marketplace list card in the app MUST draw `OfferPicture` with the listing's lead media, `recyclingKey` and `playVideo`;
  the read of a listing's media off the wire MUST be one helper (`lib/listing-media.ts`), not a cast at each use.

### User Story 7 — Threads videos stream with hls.js on the web (Priority: P2) — *added 2026-12-15*

**Input**: "in the web application use https://github.com/video-dev/hls.js/ to stream the videos in the Thread section".

Depends on User Story 5 (the MP4 it is made from, byte ranges, the worker's missing-outputs logic).

**Independent Test**: a freshly uploaded clip has an HLS playlist and one fragmented-MP4 media file among its variants; the Threads
video plays after ▶ with `video.m3u8` and ranged `video.m4s` requests in the network tab; an older video plays its progressive file.

**Acceptance Scenarios**:

1. **Given** a video with an HLS rendition, **When** the member presses ▶ in Threads, **Then** it streams (hls.js; natively on Safari and iOS)
   and plays muted with controls; before the press nothing is downloaded.
2. **Given** a browser with neither native HLS nor Media Source, or an hls.js failure it cannot recover from, **Then** the progressive
   file plays, as today.
3. **Given** a video made before this story, **Then** it plays its progressive file until the backfill gives it HLS.
4. **Given** the HLS step fails for a new upload, **Then** the asset is still `ready` with its other files.
5. **Given** a member leaves the page, **Then** the hls.js instance is destroyed.

- **FR-019**: The video job MUST be able to produce an HLS rendition (a VOD playlist and one fragmented-MP4 file addressed by byte
  ranges) by remuxing the MP4, store them as `video/m3u8` and `video/m4s`, and never let their failure change an asset's state.
- **FR-020**: Only `StreamedVideo` imports `hls.js`, dynamically; the server's CSP MUST allow `blob:` media sources and nothing else more.
- **FR-021**: `playableVideoOf` and `imageVariantsOf` MUST never return an `m3u8` or `m4s` variant; `hlsPlaylistOf` is the one rule for the stream.

### Edge Cases

- **Reduced motion.** With the operating system's reduced-motion preference on, no video moves: the
  still picture is shown (web `prefers-reduced-motion`, app `AccessibilityInfo`). This is not a visible
  setting; it is the usual guard for content that moves by itself.
- **Many videos on one page.** A page of 20 cards must not download and decode 20 videos at once: on
  the web only a video that is on screen plays.
- **A video that is still processing** is never delivered (the server returns only `ready` assets), so
  there is nothing to play and nothing changes.
- **No poster.** A video with no poster and no playable file shows the club's fallback picture, as an
  image with nothing to show does today.
- **Sound.** Always muted. The delivered file may carry audio; the clients never unmute it.
- **A video's own aspect ratio** differs from the frame's 16:9 in cards and slides: it is cropped to
  fill (`object-cover`), exactly as pictures are.

## Requirements

### Functional Requirements

- **FR-001**: Where the web shows an offer's lead media in the Offers list and a listing's lead media
  in the Marketplace list, a video MUST be drawn as a `<video>` element that plays automatically,
  muted, looping forever, inline, with **no `controls` attribute** and no ▶ button.
- **FR-002**: The same MUST hold for every slide of the offer page and of the marketplace listing page
  (one shared gallery component). Only the current slide plays.
- **FR-003**: On the web a video MUST play only while it is on screen and its slide is current, and
  MUST NOT play under a reduced-motion preference (the still picture shows).
- **FR-004**: The still picture (`posterUrl`) MUST remain the first paint, the reduced-motion picture
  and the fallback when the file cannot be played; a file that cannot be played MUST NOT produce a
  broken box.
- **FR-005**: The web Marketplace browse list MUST use the same grid as the Offers list, defined once
  and imported by both, with cards that put the 16:9 picture first.
- **FR-006**: A Marketplace card MUST NOT nest interactive content inside a link: the title and the
  picture link to the listing and "Send request" stays outside both.
- **FR-007**: In the Expo app every `MediaItem` of kind `video` that the app shows to be watched MUST
  play automatically, muted, looping, with `nativeControls` off, fullscreen off, picture-in-picture
  off, no timecode and no ▶ button.
- **FR-008**: In the app a video MUST pause when its gallery slide is not the current one, when its
  screen is not focused and when the app is backgrounded, and MUST NOT keep the screen awake.
- **FR-009**: Which file of a `MediaItem` is the playable video MUST be decided in one place,
  `@gwc/contracts/media`, and used by both clients (Constitution I).
- **FR-010**: No server behaviour changes *for User Stories 1–4* (User Story 5, below, is the one server change). The `video` variant and `posterUrl` are already in the list
  and detail payloads of offers and listings; a server test MUST pin that, so this feature cannot
  silently rest on an assumption.
- **FR-011**: Interface strings that only labelled the removed play button MUST be removed from every
  catalogue they live in, in both languages, so the i18n parity check stays green.

### Key Entities

No new entity. `MediaItem` (`@gwc/contracts/media`): `kind`, `variants[]` (`variant: 'video'`, format
`webm`, width, height, url), `posterUrl`, `width`, `height`, `alt`.

## Out of Scope (deliberately)

- **Threads on the web** (`client/src/member/threads/MediaGrid.tsx`) keeps its poster + ▶ + controls:
  it was not named for the web. (**Amended 2026-12-15: User Story 7 changes how its bytes arrive (HLS through hls.js), not what the member sees; it still does not loop by itself.**)
- **Editors' thumbnails** (the merchant's offer editor, store gallery editor, compose forms, "My
  listings"): they are management lists of stills with delete buttons, not content to be watched.
- ~~**Marketplace rows in the app** show no picture today and keep showing none.~~ (**amended 2026-12-15: the browse list in the app shows each listing's lead photo or video, User Story 6**; "My listings" in the app keeps no picture.)
- ~~Any server, database or transcoding change~~ (**amended 2026-12-15: User Story 5 adds an MP4 derivative**); unmuting; captions; a user setting for autoplay.

## Assumptions

- The delivered `video` derivative is VP9 in WebM (`derive-video.ts`). Browsers and platforms that
  cannot decode it take the still-picture path (FR-004). ~~Making iOS play it is not part of this feature~~
  (**amended 2026-12-15: it is, as User Story 5**, which adds an H.264 + AAC MP4 next to the WebM).
- Tailwind 4 (`line-clamp-*` is built in) and `expo-video` 57.0.4 (already installed and configured, so
  no native rebuild is needed).
- `FR-040` of the marketplace feature ("a browse page never autoplays") and `FR-004` of Threads
  ("nothing in a feed makes sound on its own") are the rules this reverses or narrows: silence is kept,
  autoplay is now wanted. The comments that state them are updated in the polish phase.

## Success Criteria

- **SC-001**: On the Offers list, the offer page, the Marketplace list and the listing page, a ready
  video is visible playing without a single click, and no element with a play, pause, seek or time
  control exists in the DOM.
- **SC-002**: On a page of 20 video cards at most the cards on screen are playing at any moment.
- **SC-003**: The Marketplace list and the Offers list share one grid definition; changing it changes both.
- **SC-004**: No `VideoView` in the app has controls, and a source-reading test fails the build if one
  appears.
- **SC-005**: Every existing test still passes, and each rule above has a test with a counter-assertion
  (an image still renders an image; a card without a playable file still shows its still).
