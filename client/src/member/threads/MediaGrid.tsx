import { useState, type ComponentType } from 'react'
import { aspectOf, boxWithin, imageVariantsOf, playableVideoOf, type MediaItem } from '@gwc/contracts/media'
import { useTranslations } from '../../i18n/index'
import { Spinner } from '../../components/ui/Spinner'
// A type only: nothing of Video.js is imported here, it arrives by the `import()` in `loadPlayer` below.
import type { ThreadVideoProps } from './ThreadVideo'

/**
 * A post's photos and videos (feature 010, US1).
 *
 * One item fills the width, two to four sit in a grid, five to ten scroll
 * sideways — the layout Threads uses. Every element carries the source's
 * width and height, so the feed does not shift as media decodes (§10.9).
 * Only derivatives are ever referenced: the server sends nothing else.
 *
 * A video shows its poster until the member presses play, and then plays
 * MUTED in a player with controls: nothing in a feed makes sound on its
 * own (FR-004). The player is Video.js v10 (feature 051, User Story 8), in `ThreadVideo`, and it is
 * loaded by the press, so a page of posts downloads neither a video nor the library until somebody
 * asks for one. If the library cannot be loaded, the same file plays in the browser's own
 * `<video controls>`: the video must not depend on a chunk that failed to arrive.
 */

export function srcSetOf(item: MediaItem) {
  // `imageVariantsOf`, not a format test: a video also has an `mp4`, and the stream's files (feature 051).
  return imageVariantsOf(item)
    .map((v) => `${v.url} ${v.width}w`)
    .join(', ')
}

export function smallestUrl(item: MediaItem, atLeast = 0) {
  const images = imageVariantsOf(item)
  return (images.find((v) => v.width >= atLeast) ?? images[images.length - 1])?.url ?? item.posterUrl ?? ''
}

/**
 * A manual `import()` with a `.catch`, not `React.lazy`: the console has no error boundary, so a lazy
 * component whose chunk fails to load (offline, blocked, a stale deploy) would throw during render and
 * unmount the whole app. The browser caches the module, so a second video costs nothing.
 */
const loadPlayer = () => import('./ThreadVideo')

/**
 * The tallest a single post's media may be, and what a photo is held to today (`maxHeight` on its box: a taller photo
 * is cropped, and that is unchanged). A VIDEO is not cropped to it: its box takes the video's own shape and gets
 * NARROWER instead (`boxWithin`, below), so what the video shows is the whole of it (feature 051, US9, D22).
 */
const THREADS_MEDIA_MAX_HEIGHT = 520

/**
 * Two class strings written out in full: Tailwind reads the source for class names, so one assembled from parts
 * would never be generated. A photo fills its cell and crops (today's behaviour). A video letterboxes: in a single box
 * that already has the video's own shape `contain` changes nothing, and in a grid cell of another shape (a square,
 * a 4:5 card) it keeps the whole picture instead of cutting a portrait clip into a landscape strip (D21, D22).
 */
const PHOTO_CELL = 'h-full w-full overflow-hidden rounded-card bg-ground object-cover'
const VIDEO_CELL = 'h-full w-full overflow-hidden rounded-card bg-ground object-contain'

type Stage = 'poster' | 'loading' | 'player' | 'native'

function VideoItem({ item, className }: { item: MediaItem; className: string }) {
  const t = useTranslations()
  const [stage, setStage] = useState<Stage>('poster')
  const [Player, setPlayer] = useState<ComponentType<ThreadVideoProps> | null>(null)
  // The rule for which file is played lives in the contract, not here (FR-009). Never a playlist.
  const file = playableVideoOf(item)?.url ?? null
  // The video's SHAPE as delivered, not `item.width/height`: those can be a phone clip's stored landscape frame while
  // the delivered files are portrait (rotation flag, plan D21), and a poster drawn at the wrong shape reserves the
  // wrong space until it loads. `aspectOf` reads the delivered file and falls back to the item for an old row.
  const shape = aspectOf(item)

  const press = () => {
    // A video with no playable file at all keeps showing its poster: pressing ▶ starts nothing, as before.
    if (!file || stage !== 'poster') return
    setStage('loading')
    loadPlayer()
      .then((module) => {
        // Read here, not inside the updater: a read that throws must land in the `.catch` below, and inside an
        // updater it would throw during render, which (with no error boundary) takes the whole page with it.
        const component = module.default
        // `() => component`: a component is a function, and `setState(fn)` would call it as an updater.
        setPlayer(() => component)
        setStage('player')
      })
      .catch((error: unknown) => {
        console.error('MediaGrid.loadPlayer', error)
        setStage('native')
      })
  }
  const backToPoster = () => setStage('poster')

  if (file && stage === 'player' && Player) {
    return (
      <div className={className}>
        <Player src={file} poster={item.posterUrl} label={item.alt} onUnplayable={backToPoster} />
      </div>
    )
  }
  if (file && stage === 'native') {
    return (
      <video
        src={file}
        poster={item.posterUrl ?? undefined}
        controls
        muted
        autoPlay
        playsInline
        preload="metadata"
        aria-label={item.alt}
        className={VIDEO_CELL}
        onError={(event) => {
          console.error('MediaGrid.nativeVideo', event.currentTarget.error ?? event)
          backToPoster()
        }}
      />
    )
  }
  return (
    <button
      type="button"
      onClick={press}
      aria-busy={stage === 'loading'}
      className={`relative ${className}`}
      aria-label={t.memberThreads.playVideo}
    >
      {item.posterUrl && (
        <img src={item.posterUrl} alt={item.alt} width={shape.width} height={shape.height} className="h-full w-full object-contain" loading="lazy" />
      )}
      <span className="absolute inset-0 flex items-center justify-center">
        {stage === 'loading' ? (
          // A waiting box shows the loader, never nothing.
          <span className="rounded-full bg-ink/70 p-2"><Spinner size="sm" className="text-text-on-dark" /></span>
        ) : (
          <span className="rounded-full bg-ink/70 px-3 py-1 text-[18px] text-text-on-dark" aria-hidden>▶</span>
        )}
      </span>
    </button>
  )
}

function Item({ item, sizes }: { item: MediaItem; sizes: string }) {
  if (item.kind === 'video') return <VideoItem item={item} className={VIDEO_CELL} />
  return (
    <img
      src={smallestUrl(item, 800)}
      srcSet={srcSetOf(item)}
      sizes={sizes}
      alt={item.alt}
      width={item.width}
      height={item.height}
      loading="lazy"
      className={PHOTO_CELL}
    />
  )
}

export function MediaGrid({ media }: { media: readonly MediaItem[] }) {
  if (media.length === 0) return null

  if (media.length === 1) {
    const item = media[0]!
    if (item.kind === 'video') {
      // A video is given the shape it has (feature 051, US9, FR-022), never 16:9 and never cropped. The box is as wide
      // as the column allows UP TO the width at which the video is exactly THREADS_MEDIA_MAX_HEIGHT tall, so a tall
      // clip gets narrower (a phone clip is a column, not a strip) and a short one fills the width. There is no
      // `maxHeight` here: that was the crop, a box whose width stayed full while its height was cut. `data-aspect` is
      // what a test reads, because jsdom has no layout (the offers' frame does the same).
      const shape = aspectOf(item)
      const { width: maxWidth } = boxWithin(shape, { width: Infinity, height: THREADS_MEDIA_MAX_HEIGHT })
      return (
        <div
          data-aspect={`${shape.width}/${shape.height}`}
          // mx-auto: a tall clip's box is narrower than the column, and it sits in the middle of it, poster and player alike.
          className="mx-auto mt-2 overflow-hidden rounded-card"
          style={{ aspectRatio: `${shape.width} / ${shape.height}`, maxWidth }}
        >
          <Item item={item} sizes="(min-width: 768px) 560px, 100vw" />
        </div>
      )
    }
    return (
      <div className="mt-2 overflow-hidden rounded-card" style={{ aspectRatio: `${item.width} / ${item.height}`, maxHeight: THREADS_MEDIA_MAX_HEIGHT }}>
        <Item item={item} sizes="(min-width: 768px) 560px, 100vw" />
      </div>
    )
  }
  // Two to ten: the cells keep their fixed shapes (a grid needs them), and a video inside one letterboxes (VIDEO_CELL).
  if (media.length <= 4) {
    return (
      <div className="mt-2 grid grid-cols-2 gap-1">
        {media.map((item) => (
          <div key={item.assetId} className="aspect-square">
            <Item item={item} sizes="(min-width: 768px) 280px, 50vw" />
          </div>
        ))}
      </div>
    )
  }
  return (
    <div className="mt-2 flex snap-x snap-mandatory gap-1 overflow-x-auto pb-1">
      {media.map((item) => (
        <div key={item.assetId} className="aspect-[4/5] w-56 shrink-0 snap-start">
          <Item item={item} sizes="224px" />
        </div>
      ))}
    </div>
  )
}

export default MediaGrid
