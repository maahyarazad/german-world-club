import { useEffect, useRef, type CSSProperties, type SyntheticEvent } from 'react'
import { Video, VideoPlayer, VideoSkin } from '@videojs/react/video'
import { createI18n } from '@videojs/react/i18n'
// The German pack, registered by importing it (a side effect): it is in this chunk, so the controls never flash
// English first. English needs no pack, it is the library's own text.
import '@videojs/react/i18n/locales/de/register'
import { useLocale } from '../../i18n/index'

/**
 * The player of a Threads video, Video.js v10 (feature 051, User Story 8, plan D20).
 *
 * This is the ONLY file in the web client that imports `@videojs/react` (`tests/components/web-video-players.test.ts`
 * fails the build for a second one), and `MediaGrid` loads it with a dynamic `import()` on the first press of a
 * video's ▶, so a feed of posts downloads neither the library nor a video until somebody asks for one. It imports
 * no stylesheet on purpose: the skin's CSS ships in the console's own stylesheet (`konsole.tsx`), because a
 * stylesheet attached by a lazy chunk carries no nonce, which the console's policy refuses, and Vite then rejects
 * the import itself (plan D28, measured in T072).
 *
 * It plays the progressive file `MediaGrid` hands it (`playableVideoOf`: WebM, else MP4), never a playlist, and it
 * fills the box its parent gives it. The parent owns the SHAPE of that box (a video's own ratio, or a grid cell,
 * User Story 9): `contain` only keeps a rounding pixel from cropping, and letterboxes a video that sits in a cell
 * of another shape. The poster follows the same setting, so a still never crops and then jumps to whole.
 */

/**
 * The player's own labels ("Vollbild", "Ton einschalten", …) follow the interface's language (FR-026). `createI18n()`
 * with no loader on purpose: the library's default `I18nProvider` makes the bundler emit one lazy chunk per built-in
 * locale, about fifty build files for two languages; this one serves only what has been registered (T072: 7 build
 * files against 60, and the same German labels). The club's catalogues are unchanged: these strings are the library's.
 */
const { I18nProvider } = createI18n()

/**
 * A constant, not an object built each render. React sets these through the CSSOM (`el.style.x = …`), which the
 * console's nonce-only `style-src` allows: only a `style=""` attribute in markup or an injected `<style>` is refused.
 */
const SKIN_STYLE = { width: '100%', height: '100%', '--media-object-fit': 'contain' } as CSSProperties

export type ThreadVideoProps = {
  /** The progressive file's url (`playableVideoOf(item).url`). */
  src: string
  /** The still: the player draws it until the first frame, and it is what the feed showed before the press. */
  poster: string | null
  /** The item's `alt`, the video's accessible name. */
  label: string
  /** The browser could not play the file: `MediaGrid` goes back to the poster, where a second press tries again. */
  onUnplayable: () => void
}

export default function ThreadVideo({ src, poster, label, onUnplayable }: ThreadVideoProps) {
  const video = useRef<HTMLVideoElement>(null)
  // Read on every render, not once: the language can be switched while a post is open, and the player follows.
  const { locale } = useLocale()

  // The docs say nothing about what an unmount does to playback, so it is not left to them: a post scrolled out
  // of the list, or a page left, must not keep playing.
  useEffect(() => {
    const el = video.current
    return () => el?.pause()
  }, [])

  const failed = (event: SyntheticEvent<HTMLVideoElement>) => {
    // A failure is logged, never shown (the console's convention): what the member sees is the poster coming back.
    console.error('ThreadVideo.play', event.currentTarget.error ?? event)
    onUnplayable()
  }

  return (
    <I18nProvider locale={locale}>
      <VideoPlayer poster={poster ?? undefined}>
        <VideoSkin style={SKIN_STYLE}>
          {/*
            muted: nothing in a feed makes sound on its own (Threads FR-004); the skin's own control unmutes.
            autoPlay: this component only exists because ▶ was pressed, so this is that press continuing, and muted
              playback is the one browsers allow. It is not the ambient autoplay `LoopingVideo` refuses to use.
            no loop: a post's video ends. no controls attribute: the skin draws them.
            fallback={null}: its default is a "Video player not working?" link to videojs.org inside the element, and
              the club's markup carries no link out.
          */}
          <Video
            ref={video}
            src={src}
            muted
            playsInline
            autoPlay
            preload="metadata"
            aria-label={label}
            fallback={null}
            onError={failed}
          />
        </VideoSkin>
      </VideoPlayer>
    </I18nProvider>
  )
}
