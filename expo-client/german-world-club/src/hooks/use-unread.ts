import { useCallback, useEffect, useState } from 'react';
import * as Notifications from 'expo-notifications';
import { AppState, Platform } from 'react-native';

import { threadsApi } from '@/api/endpoints';
import { ApiError } from '@/api/client';

/**
 * The Activity badge (010 US5). Polled while the app is in the foreground and
 * refreshed whenever it returns there, and the moment a push arrives while the
 * app is open (feature 011 delivers pushes; there is still no socket, research R8).
 */
export const UNREAD_POLL_MS = 60_000;

const listeners = new Set<(n: number) => void>();
/** Lets the Activity screen clear the badge the moment it marks items seen. */
export const publishUnread = (n: number) => listeners.forEach((l) => l(n));

export function useUnread() {
  const [unread, setUnread] = useState(0);
  const refresh = useCallback(() => {
    if (AppState.currentState !== 'active') return;
    threadsApi.unread()
      // An unchanged count returns the same value, so React skips the render
      // and the native tab badge is not touched for nothing.
      .then((r) => setUnread((prev) => (prev === r.unread ? prev : r.unread)))
      .catch((e) => { console.error('useUnread.refresh', e instanceof ApiError ? e.problem : e); });
  }, []);
  useEffect(() => {
    let cancelled = false;
    let debounce: ReturnType<typeof setTimeout> | null = null;
    const refreshIfMounted = () => { if (!cancelled) refresh(); };
    refreshIfMounted();
    listeners.add(setUnread);
    const timer = setInterval(refreshIfMounted, UNREAD_POLL_MS);
    const sub = AppState.addEventListener('change', (state) => { if (state === 'active') refreshIfMounted(); });
    // A push that arrives while the app is open: refresh the badge now rather
    // than up to a minute later. Trailing 1 s debounce, so a burst of pushes
    // is one request; the callback is wrapped because it runs from native
    // code, where a throw would not be caught by anything of ours.
    // expo-notifications has no listeners on web.
    const received = Platform.OS === 'web' ? null : Notifications.addNotificationReceivedListener(() => {
      try {
        console.log('useUnread: push received');
        if (debounce) clearTimeout(debounce);
        debounce = setTimeout(refreshIfMounted, 1000);
      } catch (error) {
        console.error('useUnread.received', error);
      }
    });
    return () => {
      cancelled = true;
      if (debounce) clearTimeout(debounce);
      clearInterval(timer);
      sub.remove();
      received?.remove();
      listeners.delete(setUnread);
    };
  }, [refresh]);
  return unread;
}
