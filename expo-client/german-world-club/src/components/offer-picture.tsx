import { Image } from 'expo-image';
import { useState } from 'react';
import { StyleSheet } from 'react-native';

import { imageVariantsOf, playableVideoOf, videoFitOf, type MediaItem } from '@gwc/contracts/media';
import { OFFER_MEDIA_ASPECT } from '@gwc/contracts/offers';

import { LoopingVideo } from '@/components/looping-video';
import { imageUrl } from '@/components/media-carousel';
import { useTranslations } from '@/i18n';
import { useThemedStyles, type AppTheme } from '@/hooks/use-themed-styles';

/**
 * An offer's picture in the club's 16:9 frame (feature 042, US2).
 *
 * `item` is what the server sent: `null` (a list card) or no item means the offer
 * has no usable media. The server says so on purpose instead of sending a
 * stand-in (Principle III), so what to draw instead is this component's only
 * decision: the club's fallback, which is bundled with the app, so it appears
 * at once and offline. A picture that fails to load gets the fallback too,
 * instead of an empty box.
 *
 * The ratio is the shared contract's (`OFFER_MEDIA_ASPECT`), the same number the
 * web client uses.
 *
 * A video is its still by default. With `playVideo` it plays instead (feature 051): muted,
 * looping, no controls, through `LoopingVideo`. That is opt-in because this component also
 * draws the merchant's editor, which is a list of stills to manage and not a picture to watch;
 * the offers list card opts in. A video the platform cannot play, or that has no playable file,
 * is drawn as its still, as before.
 *
 * A PORTRAIT video is shown whole (`contain`) in the 16:9 frame, on the card colour behind it, and every
 * other picture fills it (`cover`), as before (feature 051, User Story 10): `videoFitOf` decides, from
 * the delivered file's shape, and it is applied to the video AND to its still, so the picture does not
 * change shape when a video starts or fails. The club's fallback is always `cover`.
 */

const FALLBACK = require('../../assets/offer-fallback.webp');

/** width / height of the offer frame, for the gallery's own sizing. */
export const OFFER_ASPECT_RATIO = OFFER_MEDIA_ASPECT.width / OFFER_MEDIA_ASPECT.height;

/**
 * Whether the item has anything to draw. `imageUrl()` cannot tell us: for an item
 * with no variants and no poster it still returns the API origin, a non-empty
 * string that is not a picture.
 */
function hasPicture(item: MediaItem) {
  return imageVariantsOf(item).length > 0 || Boolean(item.posterUrl);
}

export function OfferPicture({ item, width = 640, recyclingKey, playVideo = false, active = true }: {
  item: MediaItem | null | undefined;
  /** The smallest variant at least this wide (in pixels) is used. */
  width?: number;
  /** In a recycling list: a changed key blanks the cell instead of flashing the previous offer's picture. */
  recyclingKey?: string;
  /** Play a video instead of showing its still. Off unless the surface is one to watch. */
  playVideo?: boolean;
  /** False while the picture is not the one in view; a card leaves it true. */
  active?: boolean;
}) {
  const themed = useThemedStyles(makeStyles);
  const { t } = useTranslations();
  // Remembered per asset, so a recycled card showing another offer is tried afresh.
  const [failedAsset, setFailedAsset] = useState<string | null>(null);
  // The same per-asset memory for a video the platform could not play.
  const [failedVideo, setFailedVideo] = useState<string | null>(null);

  const own = item && hasPicture(item) && failedAsset !== item.assetId ? item : null;
  // One rule, in the contract: `contain` for a portrait video, `cover` for everything else (and for no item at all).
  const fit = own ? videoFitOf(own) : 'cover';

  // Only an item that also has a still to go back to is played: `own` is null without one.
  if (playVideo && own && playableVideoOf(own) && failedVideo !== own.assetId) {
    return (
      <LoopingVideo
        key={own.assetId}
        item={own}
        style={themed.frame}
        fit={fit}
        active={active}
        onUnplayable={() => setFailedVideo(own.assetId)}
      />
    );
  }

  return (
    <Image
      source={own ? { uri: imageUrl(own, width) } : FALLBACK}
      accessibilityLabel={own ? own.alt : t.clubOffers.fallbackAlt}
      contentFit={fit}
      recyclingKey={recyclingKey}
      onError={() => { if (item) setFailedAsset(item.assetId); }}
      style={themed.frame}
    />
  );
}

const makeStyles = (theme: AppTheme) =>
  StyleSheet.create({
    frame: { width: '100%', aspectRatio: OFFER_ASPECT_RATIO, borderRadius: 8, backgroundColor: theme.backgroundElement },
  });
