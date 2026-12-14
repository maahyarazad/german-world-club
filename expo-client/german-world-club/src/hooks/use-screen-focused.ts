import { useFocusEffect } from 'expo-router';
import { useCallback, useState } from 'react';

/**
 * Whether the screen this is used on is the one in front (feature 051).
 *
 * A screen another screen is pushed over stays MOUNTED, so a looping video on it would keep playing
 * (and downloading) underneath the new one, out of sight. `useFocusEffect` is what knows the
 * difference between "mounted" and "being looked at". Starts true: a component that mounts is on the
 * screen being shown, and the first focus event would otherwise leave its first frame paused.
 */
export function useScreenFocused(): boolean {
  const [focused, setFocused] = useState(true);
  useFocusEffect(
    useCallback(() => {
      setFocused(true);
      return () => setFocused(false);
    }, []),
  );
  return focused;
}
