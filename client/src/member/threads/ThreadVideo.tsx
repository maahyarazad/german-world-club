import { useEffect, useRef, type SyntheticEvent } from 'react'
import { Container, MuteButton, PlayButton, createI18n } from '@videojs/react'
import { Video, VideoPlayer } from '@videojs/react/video'
import { RestartIcon, VolumeHighIcon, VolumeOffIcon } from '@videojs/react/icons'
// The German pack, registered by importing it (a side effect): English needs none, it is the library's own text.
import '@videojs/react/i18n/locales/de/register'
import { useLocale } from '../../i18n/index'

/**
 * The player of a Threads video, built from Video.js v10's own parts (feature 051, User Story 8, plan D20):
 * the player, the media element, `MuteButton` and `PlayButton`. Nothing is hand-rolled: muting is the library's
 * mute button, and the replay is its play button, which restarts a video that has ended (`data-ended`, and its own
 * "Replay" label). Only the skin is left out: its seek bar, picture-in-picture, cast, settings and fullscreen were
 * more than a feed video needs, and its stylesheet and inline spinner `<style>` fought the console's nonce-only policy.
 * The parts are unstyled, so they are placed with the console's own classes, and no stylesheet is imported.
 *
 * This is the ONLY file in the web client that imports `@videojs/react` (`tests/components/web-video-players.test.ts`
 * fails the build for a second one), and `MediaGrid` loads it with a dynamic `import()` on the first press of a
 * video's ▶. It plays the progressive file `MediaGrid` hands it (`playableVideoOf`), never a playlist, once and muted
 * (nothing in a feed makes sound on its own); the poster is the media element's own `poster` attribute.
 * It fills the box its parent gives it; `object-contain` letterboxes a video in a cell of another shape.
 */

/**
 * The parts' labels ("Mute", "Replay", …) follow the interface's language (FR-026). `createI18n()` with no loader on
 * purpose: the default `I18nProvider` makes the bundler emit one lazy chunk per built-in locale; this one serves only
 * what has been registered.
 */
const { I18nProvider } = createI18n()

export type ThreadVideoProps = {
  /** The progressive file's url (`playableVideoOf(item).url`). */
  src: string
  /** The still: drawn until the first frame, and what the feed showed before the press. */
  poster: string | null
  /** The item's `alt`, the video's accessible name. */
  label: string
  /** The browser could not play the file: `MediaGrid` goes back to the poster, where a second press tries again. */
  onUnplayable: () => void
}

export default function ThreadVideo({ src, poster, label, onUnplayable }: ThreadVideoProps) {
  const video = useRef<HTMLVideoElement>(null)
  // Read on every render: the language can be switched while a post is open, and the controls follow.
  const { locale } = useLocale()

  // A post scrolled out of the list, or a page left, must not keep playing: the cleanup pauses. The setup plays, and
  // that half matters: React's development StrictMode mounts, cleans up and mounts again, and the cleanup's pause would
  // otherwise leave the video stopped after the first `autoPlay` had already started it (found in headless Chrome).
  useEffect(() => {
    const el = video.current
    el?.play().catch((error: unknown) => console.error('ThreadVideo.autoplay', error))
    return () => el?.pause()
  }, [])

  const failed = (event: SyntheticEvent<HTMLVideoElement>) => {
    // A failure is logged, never shown (the console's convention): what the member sees is the poster coming back.
    console.error('ThreadVideo.play', event.currentTarget.error ?? event)
    onUnplayable()
  }

  return (
    <I18nProvider locale={locale}>
      <VideoPlayer>
        <Container className="relative h-full w-full">
          {/*
            muted + autoPlay: this component only exists because ▶ was pressed, so this is that press continuing, and
              muted playback is the one browsers allow. No loop: a post's video ends, and the play button replays it.
            fallback={null}: the library's default is a "not working?" link to videojs.org inside the element.
          */}
          <Video
            ref={video}
            src={src}
            poster={poster ?? undefined}
            muted
            playsInline
            autoPlay
            preload="metadata"
            aria-label={label}
            fallback={null}
            className="h-full w-full bg-ground object-contain"
            onError={failed}
          />
          {/* Replay: the native play button, shown only once the video has ended, as a cover over all of it. */}
          <PlayButton
            render={(props, state) => (
              <button {...props} hidden={!state.ended} className="absolute inset-0 flex items-center justify-center bg-ink/50 text-text-on-dark">
                <RestartIcon width={44} height={44} />
              </button>
            )}
          />
          <MuteButton
            render={(props, state) => (
              <button {...props} className="absolute bottom-2 right-2 flex h-8 w-8 items-center justify-center rounded-full bg-ink/60 text-text-on-dark">
                {state.muted ? <VolumeOffIcon width={18} height={18} /> : <VolumeHighIcon width={18} height={18} />}
              </button>
            )}
          />
        </Container>
      </VideoPlayer>
    </I18nProvider>
  )
}
