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
- **FR-010**: No server behaviour changes. The `video` variant and `posterUrl` are already in the list
  and detail payloads of offers and listings; a server test MUST pin that, so this feature cannot
  silently rest on an assumption.
- **FR-011**: Interface strings that only labelled the removed play button MUST be removed from every
  catalogue they live in, in both languages, so the i18n parity check stays green.

### Key Entities

No new entity. `MediaItem` (`@gwc/contracts/media`): `kind`, `variants[]` (`variant: 'video'`, format
`webm`, width, height, url), `posterUrl`, `width`, `height`, `alt`.

## Out of Scope (deliberately)

- **Threads on the web** (`client/src/member/threads/MediaGrid.tsx`) keeps its poster + ▶ + controls:
  it was not named for the web. Moving it is a small follow-up (it can reuse `LoopingVideo`).
- **Editors' thumbnails** (the merchant's offer editor, store gallery editor, compose forms, "My
  listings"): they are management lists of stills with delete buttons, not content to be watched.
- **Marketplace rows in the app** show no picture today and keep showing none.
- Any server, database or transcoding change; unmuting; captions; a user setting for autoplay.

## Assumptions

- The delivered `video` derivative is VP9 in WebM (`derive-video.ts`). Browsers and platforms that
  cannot decode it take the still-picture path (FR-004); making iOS play WebM is a pre-existing question
  the old tap-to-play path already had, not part of this feature.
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
