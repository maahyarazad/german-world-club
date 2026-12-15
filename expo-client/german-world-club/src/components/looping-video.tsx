import { Image } from 'expo-image';
import { useVideoPlayer, VideoView } from 'expo-video';
import { useEffect, useMemo, useState } from 'react';
import { StyleSheet, View, type StyleProp, type ViewStyle } from 'react-native';

import { APP_VIDEO_FORMATS, playableVideoOf, type MediaItem, type VideoFit } from '@gwc/contracts/media';

import { VideoControls } from '@/components/video-controls';
import { useReduceMotion } from '@/hooks/use-reduce-motion';
import { useScreenFocused } from '@/hooks/use-screen-focused';
import { mediaUrl } from '@/lib/media-url';

/**
 * A video drawn as a moving picture: muted, looping, nothing to press (feature 051).
 *
 * This is the ONLY place the app puts a `VideoView` (`client/tests/assets/expo-looping-video.test.ts`
 * fails the build for a second one), so what a video may and may not show is decided once. Everything
 * the native player would offer by default is switched off, each for a reason:
 *
 *  - `nativeControls={false}`: no play button, scrubber, timecode or duration. A control is a setting,
 *    and the request was for none.
 *  - `fullscreenOptions.enable = false`: the docs say the native controls are "always enabled in
 *    fullscreen mode", so leaving fullscreen on would hand them back by the side door.
 *  - `allowsPictureInPicture={false}` and `showsTimecodes={false}`: the same, for the other two windows
 *    onto the player.
 *  - `muted`: the delivered file keeps its audio track, and nothing in a feed makes sound on its own.
 *  - `loop`: an ambient picture does not end.
 *  - `keepScreenOnWhilePlaying = false`: its default is TRUE, which on an endless loop would keep a
 *    phone awake for as long as a feed is open.
 *
 * It plays only while its slide is the current one (`active`), its screen is the one in front, and the
 * person has not asked the system to reduce motion. Otherwise it is paused or not drawn, and the still
 * (`posterUrl`) is what shows: also first, until the video has a frame of its own, so there is no black
 * flash; and again if the platform cannot play the file (`onUnplayable` tells the caller, which may
 * fall back to its own still). The app is offered the H.264 + AAC MP4 first (`APP_VIDEO_FORMATS`), which
 * both phones decode in hardware, and the VP9 WebM only when an asset predates the MP4: iOS cannot be
 * assumed to decode that one, and then this is a still, as the old tap-to-play was a failed tap.
 *
 * The wrapper takes no touches (`pointerEvents="none"`): a tap on a card reaches the card, and a swipe
 * over a gallery slide reaches the gallery's scroller. Nothing here is pressable, so nothing swallows them.
 * `playableVideoOf` is the one rule for which file is played.
 *
 * `fit` is how the picture sits in a box that is not its own shape (feature 051, User Story 10): `cover`
 * fills and crops, as before; `contain` shows the whole of a portrait video in the club's 16:9 frame, and
 * Threads' boxes use it so a video is never cut. It is applied to the still AND to the video: a still that
 * stayed `cover` while the video was `contain` would jump the moment the first frame rendered. The caller
 * decides (`videoFitOf` in `@gwc/contracts/media` is the rule for the marketplace and offers).
 */

/** Module-level, not inline: it is a constant, and an inline object would be recreated every render. */
const NO_FULLSCREEN = { enable: false } as const;

export function LoopingVideo({ item, style, fit = 'cover', active = true, interactive = false, onUnplayable }: {
  item: MediaItem;
  style: StyleProp<ViewStyle>;
  /** `cover` (the default) fills the box; `contain` shows the whole picture inside it. */
  fit?: VideoFit;
  /** Threads: plays once (no loop), with a mute toggle and a replay cover at the end. Everyone else stays ambient. */
  interactive?: boolean;
  /** False while this is not the slide in view; a card or a post leaves it true. */
  active?: boolean;
  /** The platform could not play the file: the caller may draw a still of its own. */
  onUnplayable?: () => void;
}) {
  const video = playableVideoOf(item, APP_VIDEO_FORMATS);
  // A string, so the effects below depend on the file and not on the identity of an object that is
  // new on every render. `null` is an item with no playable file: it gets a player with nothing to play.
  const source = video ? mediaUrl(video.url) : null;
  // `progressive`, said outright: a delivery URL ends in the file's own extension today, but nothing in
  // the player should be left to guess whether a path is a stream. No `useCaching`: the platform's HTTP
  // cache already holds an immutable, content-addressed file, and a second cache is a second thing to purge.
  const playerSource = useMemo(() => (source ? { uri: source, contentType: 'progressive' as const } : null), [source]);
  const focused = useScreenFocused();
  const reduceMotion = useReduceMotion();
  const [failed, setFailed] = useState(false);
  const [rendered, setRendered] = useState(false);

  const player = useVideoPlayer(playerSource, (p) => {
    p.loop = true;
    // Threads plays once, so a replay cover can show at the end; every other video stays an endless loop.
    if (interactive) p.loop = false;
    p.muted = true;
    p.keepScreenOnWhilePlaying = false;
  });

  const shouldPlay = source !== null && active && focused && !reduceMotion && !failed;
  useEffect(() => {
    if (source === null) return;
    if (shouldPlay) player.play();
    else player.pause();
  }, [player, source, shouldPlay]);

  useEffect(() => {
    const subscription = player.addListener('statusChange', ({ status, error }) => {
      if (status !== 'error') return;
      console.error('LoopingVideo.status', error);
      setFailed(true);
      onUnplayable?.();
    });
    return () => subscription.remove();
  }, [player, onUnplayable]);

  const drawsVideo = source !== null && !failed && !reduceMotion;

  return (
    <View style={[style, styles.clip]} pointerEvents={interactive ? 'box-none' : 'none'} accessible={!interactive} accessibilityRole="image" accessibilityLabel={item.alt}>
      {/* Under the video and removed on its first frame; the whole picture when there is no video to draw. */}
      {(!drawsVideo || !rendered) && (
        <Image source={item.posterUrl ? mediaUrl(item.posterUrl) : undefined} style={StyleSheet.absoluteFill} contentFit={fit} />
      )}
      {drawsVideo && (
        <VideoView
          player={player}
          style={StyleSheet.absoluteFill}
          nativeControls={false}
          fullscreenOptions={NO_FULLSCREEN}
          allowsPictureInPicture={false}
          showsTimecodes={false}
          contentFit={fit}
          onFirstFrameRender={() => setRendered(true)}
        />
      )}
      {interactive && drawsVideo ? <VideoControls player={player} /> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  // The caller's `borderRadius` clips the video too, which a radius on the wrapper alone does not.
  clip: { overflow: 'hidden' },
});
