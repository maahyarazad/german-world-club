import Ionicons from '@expo/vector-icons/Ionicons';
import { useEvent, useEventListener } from 'expo';
import type { VideoPlayer } from 'expo-video';
import { useState } from 'react';
import { Pressable, StyleSheet } from 'react-native';

import { useTranslations } from '@/i18n';

// An icon font draws nothing until it has loaded; start the load at import time, as HeaderIconButton does.
Ionicons.loadFont().catch((error) => console.error('VideoControls.loadFont', error));

/** A module-level setter: the player is a mutable native object, and the lint rule refuses assigning to a hook's value inline. */
const setMuted = (p: VideoPlayer, value: boolean) => {
  p.muted = value;
};

/**
 * What a Threads video offers on top of `LoopingVideo` (feature 051): a mute toggle, and a "replay" cover
 * once it has played to the end. expo-video (SDK 57) has neither natively: the native controls document no
 * mute button, and there is no end-of-playback overlay, only `player.replay()` and the `playToEnd` event.
 * So both are ours. This is its own file because `looping-video.tsx` is deliberately free of anything pressable.
 * The feed starts silent (nothing makes sound on its own); a tap on the speaker is the member's choice.
 */
export function VideoControls({ player }: { player: VideoPlayer }) {
  const { t } = useTranslations();
  const { muted } = useEvent(player, 'mutedChange', { muted: player.muted });
  const [ended, setEnded] = useState(false);
  useEventListener(player, 'playToEnd', () => setEnded(true));

  const replay = () => {
    setEnded(false);
    player.replay();
    player.play();
  };

  return (
    <>
      {ended ? (
        <Pressable style={styles.cover} onPress={replay} accessibilityRole="button" accessibilityLabel={t.threads.videoReplay}>
          <Ionicons name="reload" size={44} color="#FFFFFF" />
        </Pressable>
      ) : (
        <Pressable
          style={styles.mute}
          hitSlop={8}
          onPress={() => setMuted(player, !muted)}
          accessibilityRole="button"
          accessibilityLabel={muted ? t.threads.videoUnmute : t.threads.videoMute}
        >
          <Ionicons name={muted ? 'volume-mute' : 'volume-high'} size={18} color="#FFFFFF" />
        </Pressable>
      )}
    </>
  );
}

const styles = StyleSheet.create({
  // Over the whole video, so a tap anywhere on it replays.
  cover: { ...StyleSheet.absoluteFill, alignItems: 'center', justifyContent: 'center', backgroundColor: 'rgba(0,0,0,0.5)' },
  mute: { position: 'absolute', right: 8, bottom: 8, width: 32, height: 32, borderRadius: 16, alignItems: 'center', justifyContent: 'center', backgroundColor: 'rgba(0,0,0,0.55)' },
});
