import { Image } from 'expo-image';
import { useMemo } from 'react';
import { FlashList } from '@shopify/flash-list';
import { StyleSheet, View, useWindowDimensions } from 'react-native';

import { aspectOf, boxWithin, imageVariantsOf, videoFitOf, type MediaItem, type VideoFit } from '@gwc/contracts/media';

import { LoopingVideo } from '@/components/looping-video';
import { Spacing } from '@/constants/theme';
import { useThemedStyles, type AppTheme } from '@/hooks/use-themed-styles';
import { mediaUrl } from '@/lib/media-url';

/**
 * A post's photos and videos (feature 010, US1).
 *
 * The server sends derivatives only, as paths; the app prefixes its API
 * origin. Every item keeps the source's aspect ratio, so the list does not
 * jump as images decode. A video plays by itself, muted and looping, with no
 * controls (feature 051): it is `LoopingVideo`, the one place the app draws
 * one, and nothing in a feed makes sound on its own (FR-004).
 *
 * `ownRatio` (feature 051, User Story 9) is for Threads: a video there is shown in the shape it has and is
 * never cropped, so a phone clip is a tall column and not a 16:9 strip. It is a flag, not the new behaviour,
 * because this carousel is shared: the listing detail and the store gallery draw their media here too, and
 * what shape THEIR video should take is a different decision (User Story 10) that was not asked for here.
 */

/** The widest a media box gets on a tablet or a wide phone; below it, the screen minus the card's padding. */
const MEDIA_MAX_WIDTH = 560;
/** The tallest a single item's box gets (a taller photo is cropped to it, a taller video gets narrower with `ownRatio`). */
const SINGLE_MEDIA_MAX_HEIGHT = 480;

// Defined in `lib/media-url.ts` so `looping-video.tsx` can use it without importing this file back.
export { mediaUrl };

/** The smallest image variant at least `width` pixels wide, else the largest. */
export function imageUrl(item: MediaItem, width: number) {
  // By the variant's name, not its format: a video also has an `mp4` (feature 051).
  const images = imageVariantsOf(item);
  const pick = images.find((v) => v.width >= width) ?? images[images.length - 1];
  return mediaUrl(pick?.url ?? item.posterUrl ?? '');
}

/**
 * One photo or video at a given size. Exported for the offer gallery
 * (`offer-gallery.tsx`), so muted looping playback and the recycled-cell key
 * have one implementation. `active` (default true) is false for a slide that is not the
 * visible one, which pauses its video; swiping back plays it again.
 */
export function MediaSlide({ item, width, height, active = true, fit, interactive = false }: {
  item: MediaItem;
  width: number;
  height: number;
  active?: boolean;
  /**
   * How a VIDEO sits in its box: `cover` fills and crops, `contain` shows all of it. Absent, it is `videoFitOf(item)`
   * (feature 051, User Story 10): a portrait video is whole and the rest fill, so the offer gallery, the listing
   * detail and the store gallery get it without a line of their own. Threads passes `contain` for every video. A photo
   * is always `cover`: nothing asked for that to change.
   */
  fit?: VideoFit;
  /** Threads: a video plays once with a mute toggle and a replay cover (see `LoopingVideo`). */
  interactive?: boolean;
}) {
  const sized = useMemo(() => makeSized(width, height), [width, height]);
  const themed = useThemedStyles(makeStyles);
  // key: a recycled carousel cell must not keep the previous video playing.
  // The card's own colour behind it, so the bars of a `contain` video are the card and not whatever is under the box.
  if (item.kind === 'video') return <LoopingVideo key={item.assetId} item={item} style={[sized.box, themed.bgBackgroundElement]} fit={fit ?? videoFitOf(item)} active={active} interactive={interactive} />;
  return (
    <Image
      source={imageUrl(item, width * 2)}
      accessibilityLabel={item.alt}
      style={sized.box}
      contentFit="cover"
      transition={120}
    />
  );
}

export function MediaCarousel({ media, inset = Spacing.three * 2, ownRatio = false }: {
  media: readonly MediaItem[];
  inset?: number;
  /** Threads: a video keeps its own shape and is never cropped (see the header). Default off: other callers are unchanged. */
  ownRatio?: boolean;
}) {
  const themed = useThemedStyles(makeStyles);
  const { width: screen } = useWindowDimensions();
  if (media.length === 0) return null;
  const full = Math.min(screen - inset, MEDIA_MAX_WIDTH);

  if (media.length === 1) {
    const item = media[0]!;
    // `aspectOf`, for every caller and not only Threads: a phone clip is stored as a landscape frame with a rotation
    // flag while the delivered file is portrait (plan D21), so `item.height / item.width` was the wrong shape for it
    // on the listing detail as well. For a photo `aspectOf` is the item's own size, so nothing changes there.
    const shape = aspectOf(item);
    if (ownRatio && item.kind === 'video') {
      // The video's own box: as wide as the card allows, up to the width at which it is SINGLE_MEDIA_MAX_HEIGHT tall,
      // so a tall clip is a narrow column and a short one fills the width. No full-width wrapper: the box is as wide
      // as the video is, left-aligned like the web's, and the slide carries the card colour itself.
      const own = boxWithin(shape, { width: full, height: SINGLE_MEDIA_MAX_HEIGHT });
      // Centred in the card: a tall clip's box is narrower than the card, and sits in the middle of it.
      return <View style={styles.centered}><MediaSlide item={item} width={own.width} height={own.height} fit="contain" interactive /></View>;
    }
    const height = Math.min(full * (shape.height / shape.width), SINGLE_MEDIA_MAX_HEIGHT);
    return <View style={themed.bgBackgroundElementRadius12}><MediaSlide item={item} width={full} height={height} /></View>;
  }
  return <Strip media={media} cell={Math.round(full * 0.72)} ownRatio={ownRatio} />;
}

/** The scrolling row of several items. Its own component so its height can be a sheet made from `cell`. */
function Strip({ media, cell, ownRatio }: { media: readonly MediaItem[]; cell: number; ownRatio: boolean }) {
  const height = Math.round(cell * 1.25);
  const sized = useMemo(() => makeStrip(height), [height]);
  return (
    // A horizontal FlashList takes its height from the container, so it is given the tallest cell's.
    <View style={sized.row}>
      <FlashList
        horizontal
        data={media as MediaItem[]}
        keyExtractor={(m) => m.assetId}
        showsHorizontalScrollIndicator={false}
        snapToInterval={cell + Spacing.one}
        decelerationRate="fast"
        ItemSeparatorComponent={() => <View style={styles.widthOne} />}
        // The cells keep their one size (a strip needs it); with `ownRatio` a video in one is shown whole inside it.
        renderItem={({ item }) => <MediaSlide item={item} width={cell} height={height} fit={ownRatio ? 'contain' : undefined} interactive={ownRatio} />}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  radius12: { borderRadius: 12 },
  centered: { alignItems: 'center' },
  widthOne: { width: Spacing.one },
});

const makeStyles = (theme: AppTheme) =>
  StyleSheet.create({
    bgBackgroundElementRadius12: { backgroundColor: theme.backgroundElement, borderRadius: 12 },
    bgBackgroundElement: { backgroundColor: theme.backgroundElement },
  });

/**
 * A full-width, rounded image that keeps the file's own aspect ratio (a merchant's
 * gallery photo, an offer's thumbnail). The ratio is data, so the style is made per
 * ratio instead of being written inline in a list.
 */
export function WideImage({ item, width = 400 }: { item: MediaItem; width?: number }) {
  // `aspectOf` like the carousel: for a photo it is the item's own size, and the shape of a video is the delivered file's.
  const shape = aspectOf(item);
  const ratio = useMemo(() => makeRatio(shape.width / shape.height), [shape.width, shape.height]);
  return <Image source={{ uri: imageUrl(item, width) }} accessibilityLabel={item.alt} style={ratio.image} />;
}

const makeRatio = (aspectRatio: number) =>
  StyleSheet.create({
    image: { width: '100%', borderRadius: 8, aspectRatio },
  });

const makeSized = (width: number, height: number) =>
  StyleSheet.create({
    box: { width, height, borderRadius: 12 },
  });

const makeStrip = (height: number) =>
  StyleSheet.create({
    row: { height },
  });
