import { useState } from 'react'
import type { MediaItem } from '@gwc/contracts/media'
import { playableVideoOf } from '@gwc/contracts/media'
import { useTranslations } from '../i18n/index'
import { LoopingVideo } from '../components/ui/LoopingVideo'
import { smallestUrl } from '../member/threads/MediaGrid'
import { OFFER_FALLBACK, OFFER_FRAME_ATTR, OFFER_FRAME_STYLE, fitClassOf } from './frame'

/**
 * An offer's picture in the club's 16:9 frame (feature 042, US2).
 *
 * `item` is what the server sent: `null` (a list) or no item (a detail) means the
 * offer has no usable media, and the server says so on purpose rather than
 * sending a stand-in (Principle III). What to draw instead is this component's
 * only decision: the club's bundled fallback, in the same frame, so a list of
 * offers looks complete and a merchant who has uploaded nothing is not
 * misrepresented anywhere an editor reads the media list.
 *
 * A picture that fails to load (a purged derivative, a dropped connection) gets
 * the fallback as well, instead of an empty box. The failure is remembered per
 * asset, so the next offer in a recycled card is tried afresh.
 *
 * A video is its still picture by default (feature 042). With `playVideo` it plays
 * instead (feature 051): muted, looping, no controls, through `LoopingVideo`, and only
 * while it is `active` and on screen. That is opt-in because this component also draws
 * thumbnails in editors and in "My listings", which are lists of stills to manage, not
 * pictures to watch. A video with no playable file, or one the browser cannot play,
 * is drawn as its still, which is also the reduced-motion picture. A video is drawn
 * only when it has a still to go back to (`src` is not empty): the server always makes
 * a poster, and a video with neither would otherwise leave nothing to show on failure.
 *
 * A PORTRAIT video is shown whole, `object-contain`, with the card's own colour at its sides (feature 051,
 * User Story 10): the frame is 16:9 and cropping a tall clip to a strip cut most of it away. That is
 * `fitClassOf`, and it applies to the video AND to its still, so the picture does not change shape when a
 * video starts, fails or is replaced by its still under reduced motion. Photos, landscape and square videos, and
 * the club's fallback stay `object-cover`. The editors' and "My listings" thumbnails are this same component, so
 * they follow the same rule without a line of their own.
 */
export function OfferPicture({
  item, maxWidth = 640, className = '', eager = false, playVideo = false, active = true,
}: {
  item: MediaItem | null | undefined
  /** The smallest variant at least this wide is used. */
  maxWidth?: number
  className?: string
  eager?: boolean
  /** Play a video instead of showing its still. Off unless the surface is one to watch. */
  playVideo?: boolean
  /** False while the picture is not the one in view (a gallery slide that is paged away). */
  active?: boolean
}) {
  const t = useTranslations()
  const [failedAsset, setFailedAsset] = useState<string | null>(null)
  const [failedVideo, setFailedVideo] = useState<string | null>(null)

  const src = item ? smallestUrl(item, maxWidth) || item.posterUrl || '' : ''
  const usable = Boolean(item && src && failedAsset !== item.assetId)
  const video = usable && playVideo && item ? playableVideoOf(item) : null
  // Remembered per asset, like `failedAsset`: the next video in a recycled card is tried afresh.
  const playing = Boolean(item && video && failedVideo !== item.assetId)

  return (
    <div
      data-aspect={OFFER_FRAME_ATTR}
      style={OFFER_FRAME_STYLE}
      className={`w-full overflow-hidden rounded-card bg-surface ${className}`.trim()}
    >
      {playing && item && video ? (
        <LoopingVideo
          // A fresh element per asset: nothing of the previous video (a frame, an error) carries over.
          key={item.assetId}
          src={video.url}
          poster={item.posterUrl}
          label={item.alt}
          width={item.width}
          height={item.height}
          active={active}
          eager={eager}
          className={fitClassOf(item)}
          onUnplayable={() => setFailedVideo(item.assetId)}
        />
      ) : usable && item ? (
        <img
          src={src}
          width={item.width}
          height={item.height}
          alt={item.alt}
          loading={eager ? 'eager' : 'lazy'}
          onError={() => setFailedAsset(item.assetId)}
          className={fitClassOf(item)}
        />
      ) : (
        <img
          src={OFFER_FALLBACK.src}
          width={OFFER_FALLBACK.width}
          height={OFFER_FALLBACK.height}
          alt={t.clubOffers.fallbackAlt}
          loading={eager ? 'eager' : 'lazy'}
          className="h-full w-full object-cover"
        />
      )}
    </div>
  )
}

export default OfferPicture
