import { useEffect, useRef } from 'react'
// A type-only import is erased from the bundle: hls.js itself is reached through `import()` below and
// nowhere else, so it is its own chunk and the console's first load does not grow (feature 051, US7).
import type HlsClass from 'hls.js'

/**
 * A video the member pressed play on, streamed (feature 051, US7).
 *
 * This is the only place the web attaches hls.js, so "native first, hls.js second, the progressive file
 * last, one instance per element, destroyed with it" is decided once. Threads' `MediaGrid` uses it;
 * `LoopingVideo` deliberately does not, because an ambient loop of a short clip needs no streaming.
 *
 * Source, in this order:
 *  1. no `playlist`: the progressive file, exactly as before this feature;
 *  2. the browser plays HLS itself (Safari, iOS): the playlist, and hls.js is never even downloaded;
 *  3. Media Source Extensions: hls.js, loaded on demand;
 *  4. neither: the progressive file.
 *
 * `enableWorker: false` is deliberate. The CSP has no `worker-src` and was not widened for one, and a
 * clip this short gains nothing from a worker.
 *
 * A failure is logged, never shown (CLAUDE.md: clients report to the console), and it is also never a
 * dead video: a stream that fails for good, or an hls.js chunk that cannot be loaded (offline, blocked
 * by the policy), puts the progressive file in its place, so the person sees the video play, or the old
 * file play. A fatal network error is retried once and a fatal media error is recovered once, which is
 * what hls.js documents; anything else, or the same thing twice, is the end of the stream.
 *
 * It plays from an effect and not from `autoPlay`, like `LoopingVideo`: the attribute would start
 * playing before hls.js has attached its source. The element is muted, so a browser allows it.
 */
export function StreamedVideo({
  playlist, fallback, poster, label, width, height, className,
}: {
  /** The HLS playlist's url (`hlsPlaylistOf` in `@gwc/contracts/media`), or null when the asset has none. */
  playlist: string | null
  /** The progressive file's url (`playableVideoOf`), used whenever streaming is not available or fails. */
  fallback: string | null
  poster?: string | null
  /** What the video shows, for assistive technology: the item's `alt`. */
  label: string
  /** The source's own size, so the box is reserved before anything loads. */
  width: number
  height: number
  className?: string
}) {
  const ref = useRef<HTMLVideoElement>(null)

  useEffect(() => {
    const video = ref.current
    if (!video) return
    // Every run starts from a clean element: a changed `playlist` re-runs this on the same <video>.
    video.removeAttribute('src')

    // Set by the cleanup below. The dynamic import is asynchronous, and a component that unmounted (or
    // changed its playlist) while the chunk loaded must create nothing.
    let cancelled = false
    let hls: HlsClass | null = null

    const play = () => {
      // A promise in every browser; jsdom's unimplemented `play` returns nothing.
      const started: Promise<void> | undefined = video.play()
      started?.catch((error: unknown) => {
        // A source swapped or destroyed under a pending play is the expected way for it to fail.
        if ((error as { name?: string } | null)?.name === 'AbortError') return
        console.error('StreamedVideo.play', error)
      })
    }

    const playFallback = () => {
      if (!fallback) return
      video.src = fallback
      play()
    }

    if (!playlist) {
      playFallback()
      return
    }

    // Safari and iOS play HLS themselves, and a download of hls.js there would be pure waste.
    if (video.canPlayType('application/vnd.apple.mpegurl')) {
      video.src = playlist
      play()
      return
    }

    void (async () => {
      let Hls: typeof HlsClass
      try {
        ;({ default: Hls } = await import('hls.js'))
      } catch (error) {
        if (cancelled) return
        console.error('StreamedVideo.import', error)
        playFallback()
        return
      }
      if (cancelled) return

      try {
        if (!Hls.isSupported()) {
          playFallback()
          return
        }
        const instance = new Hls({ enableWorker: false, autoStartLoad: true })
        hls = instance
        let retriedNetwork = false
        let recoveredMedia = false
        instance.on(Hls.Events.ERROR, (_event, data) => {
          if (!data.fatal) {
            console.error('StreamedVideo.hls', data)
            return
          }
          if (data.type === Hls.ErrorTypes.NETWORK_ERROR && !retriedNetwork) {
            retriedNetwork = true
            instance.startLoad()
            return
          }
          if (data.type === Hls.ErrorTypes.MEDIA_ERROR && !recoveredMedia) {
            recoveredMedia = true
            instance.recoverMediaError()
            return
          }
          console.error('StreamedVideo.hls', data)
          instance.destroy()
          if (hls === instance) hls = null
          if (!cancelled) playFallback()
        })
        instance.loadSource(playlist)
        instance.attachMedia(video)
        play()
      } catch (error) {
        console.error('StreamedVideo.hls', error)
        hls?.destroy()
        hls = null
        playFallback()
      }
    })()

    return () => {
      cancelled = true
      hls?.destroy()
      hls = null
    }
  }, [playlist, fallback])

  return (
    <video
      ref={ref}
      poster={poster ?? undefined}
      width={width}
      height={height}
      muted
      controls
      playsInline
      preload="none"
      aria-label={label}
      className={className}
    />
  )
}

export default StreamedVideo
