import { useState } from 'react'
import { hlsPlaylistOf, imageVariantsOf, playableVideoOf, type MediaItem } from '@gwc/contracts/media'
import { useTranslations } from '../../i18n/index'
import { StreamedVideo } from '../../components/ui/StreamedVideo'

/**
 * A post's photos and videos (feature 010, US1).
 *
 * One item fills the width, two to four sit in a grid, five to ten scroll
 * sideways — the layout Threads uses. Every element carries the source's
 * width and height, so the feed does not shift as media decodes (§10.9).
 * Only derivatives are ever referenced: the server sends nothing else.
 *
 * A video shows its poster until the member presses play, and then streams
 * and plays MUTED, with controls: nothing in a feed starts making sound on its
 * own (FR-004). How it streams is `StreamedVideo`'s decision (HLS through
 * hls.js, or natively on Safari, or the progressive file), so a page of posts
 * downloads nothing of it, nor hls.js, until a video is pressed (feature 051, US7).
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

function VideoItem({ item, className }: { item: MediaItem; className: string }) {
  const t = useTranslations()
  const [playing, setPlaying] = useState(false)
  // The two rules for which file is played live in the contract, not here (FR-009).
  const playlist = hlsPlaylistOf(item)?.url ?? null
  const fallback = playableVideoOf(item)?.url ?? null
  // A video with no playable file at all keeps showing its poster: pressing ▶ starts nothing, as before.
  if (playing && (playlist || fallback)) {
    return (
      <StreamedVideo
        playlist={playlist}
        fallback={fallback}
        poster={item.posterUrl}
        label={item.alt}
        width={item.width}
        height={item.height}
        className={className}
      />
    )
  }
  return (
    <button type="button" onClick={() => setPlaying(true)} className={`relative ${className}`} aria-label={t.memberThreads.playVideo}>
      {item.posterUrl && (
        <img src={item.posterUrl} alt={item.alt} width={item.width} height={item.height} className="h-full w-full object-cover" loading="lazy" />
      )}
      <span className="absolute inset-0 flex items-center justify-center">
        <span className="rounded-full bg-ink/70 px-3 py-1 text-[18px] text-text-on-dark" aria-hidden>▶</span>
      </span>
    </button>
  )
}

function Item({ item, className, sizes }: { item: MediaItem; className: string; sizes: string }) {
  if (item.kind === 'video') return <VideoItem item={item} className={className} />
  return (
    <img
      src={smallestUrl(item, 800)}
      srcSet={srcSetOf(item)}
      sizes={sizes}
      alt={item.alt}
      width={item.width}
      height={item.height}
      loading="lazy"
      className={className}
    />
  )
}

export function MediaGrid({ media }: { media: readonly MediaItem[] }) {
  if (media.length === 0) return null
  const cell = 'h-full w-full overflow-hidden rounded-card bg-ground object-cover'

  if (media.length === 1) {
    const item = media[0]!
    return (
      <div className="mt-2 overflow-hidden rounded-card" style={{ aspectRatio: `${item.width} / ${item.height}`, maxHeight: 520 }}>
        <Item item={item} className={cell} sizes="(min-width: 768px) 560px, 100vw" />
      </div>
    )
  }
  if (media.length <= 4) {
    return (
      <div className="mt-2 grid grid-cols-2 gap-1">
        {media.map((item) => (
          <div key={item.assetId} className="aspect-square">
            <Item item={item} className={cell} sizes="(min-width: 768px) 280px, 50vw" />
          </div>
        ))}
      </div>
    )
  }
  return (
    <div className="mt-2 flex snap-x snap-mandatory gap-1 overflow-x-auto pb-1">
      {media.map((item) => (
        <div key={item.assetId} className="aspect-[4/5] w-56 shrink-0 snap-start">
          <Item item={item} className={cell} sizes="224px" />
        </div>
      ))}
    </div>
  )
}

export default MediaGrid
