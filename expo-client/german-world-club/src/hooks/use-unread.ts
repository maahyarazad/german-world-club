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
    threadsApi.unread().then((r) => setUnread(r.unread)).catch((e) => { console.error('useUnread.refresh', e instanceof ApiError ? e.problem : e); });
  }, []);
  useEffect(() => {
    refresh();
    listeners.add(setUnread);
    const timer = setInterval(refresh, UNREAD_POLL_MS);
    const sub = AppState.addEventListener('change', (state) => { if (state === 'active') refresh(); });
    // A push that arrives while the app is open: refresh the badge now rather
    // than up to a minute later (the foreground-received listener of the club's
    // other app, which sets its "has notification" dot the same way). expo-notifications
    // has no listeners on web.
    const received = Platform.OS === 'web' ? null : Notifications.addNotificationReceivedListener(() => refresh());
    return () => { clearInterval(timer); sub.remove(); received?.remove(); listeners.delete(setUnread); };
  }, [refresh]);
  return unread;
}
