import { useEffect, useRef, useState, useSyncExternalStore } from 'react'

/**
 * A video drawn as a moving picture: muted, looping, no controls (feature 051).
 *
 * This is the only place the web draws an AMBIENT video, so "silent, endless, nothing to press, only
 * while it can be seen, and still under reduced motion" is decided once. A card, a gallery slide and
 * a listing all get it by passing a `video` variant's url instead of each writing a `<video>` and
 * drifting apart: it is the video of the offers and the Marketplace, and only theirs. Threads is not
 * on it, on purpose: a post's video is pressed to play and has controls, so it is `ThreadVideo`
 * (`member/threads`, Video.js, feature 051 User Story 8), loaded by the press.
 *
 * What is not here, on purpose:
 *  - `controls`. A control is a setting; the request was for none.
 *  - `autoPlay`. Playing is an effect below, because the attribute would start every card on a page
 *    at once, on screen or not, and cannot be told to stop for reduced motion.
 *  - sound. The delivered file keeps its audio track (`derive-video.ts` does not strip it), so
 *    `muted` is what keeps it silent, and nothing ever unmutes it.
 *
 * It plays only while all three hold: its slide is the current one (`active`), at least a quarter of it
 * is on screen, and the person has not asked their system for reduced motion. Otherwise it is paused,
 * and the `poster` attribute is what the browser draws: the still is the first paint, the reduced-motion
 * picture, and what a card shows between scrolling away and back. A file the browser cannot play fires
 * `error`, reported through `onUnplayable` so the caller can fall back to a still of its own choosing
 * rather than leave a broken box.
 *
 * `IntersectionObserver` and `matchMedia` are used defensively: jsdom has neither, and a browser
 * without the first plays (it cannot say whether the video is visible, and a muted loop is cheap).
 */

const REDUCED_MOTION = '(prefers-reduced-motion: reduce)'

/** The share of the element that must be on screen for it to count as being looked at. */
const VISIBLE_RATIO = 0.25

const reducedMotionQuery = () =>
  typeof window !== 'undefined' && typeof window.matchMedia === 'function'
    ? window.matchMedia(REDUCED_MOTION)
    : null

// `addEventListener` is optional on purpose: the stand-ins tests use for `matchMedia` carry `matches` only.
function subscribeToReducedMotion(notify: () => void) {
  const query = reducedMotionQuery()
  query?.addEventListener?.('change', notify)
  return () => query?.removeEventListener?.('change', notify)
}

const reducedMotionNow = () => reducedMotionQuery()?.matches ?? false

export function LoopingVideo({
  src, poster, label, width, height, active = true, eager = false, className, onUnplayable,
}: {
  /** The `video` variant's url (`playableVideoOf` in `@gwc/contracts/media`). */
  src: string
  /** The still: first paint, reduced-motion picture, and what shows if the file cannot be played. */
  poster?: string | null
  /** What the picture shows, for assistive technology: the item's `alt`. */
  label: string
  /** The source's own size, so the box is reserved before anything loads (Principle VI). */
  width: number
  height: number
  /** False while this is not the slide in view; the gallery passes it, a card leaves it true. */
  active?: boolean
  /** The first picture on a page: fetch ahead instead of only its metadata. */
  eager?: boolean
  className?: string
  onUnplayable?: () => void
}) {
  const ref = useRef<HTMLVideoElement>(null)
  // No observer to ask means no way to know, and a muted loop is cheap: play.
  const [onScreen, setOnScreen] = useState(() => typeof IntersectionObserver === 'undefined')
  const reducedMotion = useSyncExternalStore(subscribeToReducedMotion, reducedMotionNow, () => false)

  useEffect(() => {
    const el = ref.current
    if (!el || typeof IntersectionObserver === 'undefined') return
    const observer = new IntersectionObserver(
      (entries) => {
        const latest = entries[entries.length - 1]
        // The ratio is read as well as `isIntersecting`, which is true for a single visible pixel.
        if (latest) setOnScreen(latest.isIntersecting && latest.intersectionRatio >= VISIBLE_RATIO)
      },
      { threshold: VISIBLE_RATIO },
    )
    observer.observe(el)
    return () => observer.disconnect()
  }, [])

  const shouldPlay = active && onScreen && !reducedMotion

  // `src` is a dependency because a browser pauses an element whose source changes: a card recycled
  // for another listing would otherwise sit still on its first frame.
  useEffect(() => {
    const el = ref.current
    if (!el || !shouldPlay) return
    // A promise in every browser; jsdom's unimplemented `play` returns nothing.
    const started: Promise<void> | undefined = el.play()
    started?.catch((error: unknown) => {
      // A pause that raced the play (scrolled away at once) is the expected way for it to fail.
      if ((error as { name?: string } | null)?.name === 'AbortError') return
      // Autoplay can be refused (low-power mode, a data-saver setting): the poster stays, nothing breaks.
      console.error('LoopingVideo.play', error)
    })
    // Runs when playing stops being wanted and on unmount, so a video never plays on after it left.
    return () => el.pause()
  }, [shouldPlay, src])

  return (
    <video
      ref={ref}
      src={src}
      poster={poster ?? undefined}
      width={width}
      height={height}
      muted
      loop
      playsInline
      preload={eager ? 'auto' : 'metadata'}
      disablePictureInPicture
      disableRemotePlayback
      tabIndex={-1}
      aria-label={label}
      className={className}
      onError={() => onUnplayable?.()}
    />
  )
}

export default LoopingVideo
