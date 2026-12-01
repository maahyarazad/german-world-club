import Constants from 'expo-constants';
import * as Device from 'expo-device';
import * as Notifications from 'expo-notifications';
import { useEffect, useRef } from 'react';
import { Platform } from 'react-native';

import { tokenPreview } from '@gwc/contracts/push';
import type { PushLocale } from '@gwc/contracts/push';

import { ApiError } from '@/api/client';
import { pushApi } from '@/api/endpoints';
import { useTranslations } from '@/i18n';
import { useSession } from '@/session/session';
import {
  clearPushToken, loadPushDeviceId, loadPushToken, savePushDeviceId, savePushToken,
} from '@/session/storage';

import { ensureAndroidChannel } from './setup';

/**
 * Device registration (feature 011, US1, research R9).
 *
 * Only for a signed-in **member**: an applicant is never asked, and the server
 * refuses one anyway (the device routes carry no `onboarding` flag). On sign-in
 * the app shows the OS permission prompt while the system will still show it.
 * Once the OS refuses to ask again, the way back is Profile → Notifications.
 *
 * **The notification switch is `gwc.push-token` in SecureStore** (feature 045):
 * present = on, absent = off. Every change writes the server FIRST and
 * SecureStore SECOND, so a failed call cannot leave the two disagreeing about a
 * change that did not happen.
 *
 * While the switch is on it registers on every cold start, whenever the token
 * rotates and whenever the member changes language, because the server picks
 * each notification's language from what the device last said. A phone that
 * was switched off (no token, but a device id) is left alone.
 *
 * Nothing on web (the web face is `client/`) or on a simulator that cannot
 * receive remote pushes.
 */

export const pushSupported = Platform.OS !== 'web' && Device.isDevice;

/**
 * Fetch the Expo token, tell the server, and only then remember it locally.
 * Returns the server's device id. Sends `enabled: true`, so a row the member
 * had switched off is switched back on. A throw leaves SecureStore untouched.
 */
export async function registerThisDevice(locale: PushLocale): Promise<string | null> {
  if (!pushSupported) {
    console.log('registerThisDevice: skipped', Platform.OS === 'web' ? 'web' : 'not-a-device');
    return null;
  }
  const token = await currentExpoToken();
  // Database first.
  const device = await pushApi.devices.register({
    token,
    // The app registers Expo tokens only; Android reaches FCM through Expo (R8).
    provider: 'expo',
    platform: Platform.OS === 'ios' ? 'ios' : 'android',
    locale,
    enabled: true,
  });
  await savePushDeviceId(device.id);
  // SecureStore second: from here the switch reads "on".
  await savePushToken(token);
  // The preview only: the token addresses this phone (feature 011's rule).
  console.log('registerThisDevice: registered', tokenPreview(token), locale);
  return device.id;
}

/** This phone's Expo push token (creating the Android channel the server names first). */
async function currentExpoToken(): Promise<string> {
  // Android needs the channel the server names (`default`) to exist, and
  // Expo's docs require it BEFORE the token is requested. Idempotent, and a
  // no-op on iOS.
  await ensureAndroidChannel();
  // expoConfig first, then easConfig: an EAS build always has one of them, and
  // guessing with `undefined` fails with an error that does not name the cause.
  const projectId = (Constants.expoConfig?.extra?.eas?.projectId ?? Constants.easConfig?.projectId) as
    | string
    | undefined;
  if (!projectId) throw new Error('Missing EAS projectId: cannot request an Expo push token');
  const { data: token } = await Notifications.getExpoPushTokenAsync({ projectId });
  return token;
}

/** The registration calls below are best-effort; a failure is logged, not shown. */
const reportRegistrationFailure = (err: unknown) => {
  console.error('registerThisDevice', err instanceof ApiError ? err.problem : err);
  return null;
};

/**
 * Switch notifications ON for this phone: permission (asked if the system still
 * will), then the server, then SecureStore. Returns false when permission is
 * not granted, leaving everything as it was. Errors propagate to the caller.
 */
export async function enableThisDevice(locale: PushLocale): Promise<boolean> {
  if (!pushSupported) return false;
  await ensureAndroidChannel();
  let permission = await Notifications.getPermissionsAsync();
  if (!permission.granted && permission.canAskAgain) {
    permission = await Notifications.requestPermissionsAsync();
  }
  if (!permission.granted) return false;
  await registerThisDevice(locale);
  return true;
}

/**
 * Switch notifications OFF for this phone: the server row first (a row left
 * enabled would keep receiving pushes while the switch read "off"), then
 * SecureStore. The device id is kept: with no token it is what tells the
 * start-up refresh "switched off" from "new phone". A failed call rethrows
 * and leaves the token, so the switch still reads "on".
 */
export async function disableThisDevice(): Promise<void> {
  const id = await loadPushDeviceId();
  if (id) await pushApi.devices.patch(id, { enabled: false });
  await clearPushToken();
}

/** The notification switch: is a token stored for this phone? */
export const isPushEnabled = async () => (await loadPushToken()) !== null;

/** Kept for existing callers; the switch now goes through `enableThisDevice`. */
export const requestAndRegister = enableThisDevice;

/**
 * A phone registered before the switch read SecureStore has a server row but no
 * stored token. If that row is still enabled and the OS still allows pushes,
 * record the token locally (no server write: the row is already on), so the
 * switch shows "on". A row the member switched off stays off.
 */
async function reconcileLegacyDevice() {
  const id = await loadPushDeviceId();
  const permission = await Notifications.getPermissionsAsync();
  if (!id || !permission.granted) return;
  const { devices } = await pushApi.devices.list();
  if (devices.find((d) => d.id === id)?.enabled === true) await savePushToken(await currentExpoToken());
}

export function useDeviceRegistration() {
  const { state } = useSession();
  const { locale } = useTranslations();
  const isMember = state.status === 'member';
  // The listener below outlives renders; it must read the current language.
  const localeRef = useRef(locale);
  localeRef.current = locale;
  // Offered at most once per signed-in stretch of this process, so a language
  // change does not re-prompt, but a fresh sign-in does.
  const askedThisSession = useRef(false);

  useEffect(() => {
    if (!isMember) {
      askedThisSession.current = false;
      return;
    }
    if (!pushSupported) return;
    (async () => {
      // Switch ON: refresh the row on every start and language change, because
      // the server picks each notification's language from what the device
      // last said. This is also what keeps `last_seen_at` current.
      if (await isPushEnabled()) {
        await registerThisDevice(locale);
        return;
      }
      // A token-less phone with a known device id was switched off (or, for a
      // phone registered before the switch existed, never recorded locally).
      if (await loadPushDeviceId()) {
        await reconcileLegacyDevice();
        return;
      }
      // A new phone (first sign-in, or the session ended): offer notifications
      // once per sign-in, with the system prompt while it will still show.
      if (askedThisSession.current) return;
      askedThisSession.current = true;
      await enableThisDevice(locale);
    })().catch(reportRegistrationFailure);
  }, [isMember, locale]);

  useEffect(() => {
    if (!isMember || !pushSupported) return;
    // The native token rotated (reinstall, OS restore). The Expo token is
    // derived from it, so fetch that again and re-register.
    const subscription = Notifications.addPushTokenListener(() => {
      // Only while the switch is on: a switched-off phone stays off.
      void isPushEnabled()
        .then((on) => (on ? registerThisDevice(localeRef.current) : null))
        .catch(reportRegistrationFailure);
    });
    return () => subscription.remove();
  }, [isMember]);
}
