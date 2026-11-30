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
  loadPushDeviceId, loadPushRegistration, savePushAsked, savePushDeviceId, savePushRegistration,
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
 * While permission is granted it registers on every cold start, whenever the
 * token rotates and whenever the member changes language, because the server
 * picks each notification's language from what the device last said.
 *
 * Nothing on web (the web face is `client/`) or on a simulator that cannot
 * receive remote pushes.
 */

export const pushSupported = Platform.OS !== 'web' && Device.isDevice;

/**
 * How long a registration the server already has is trusted before the app
 * says it again. The call also refreshes `last_seen_at`, re-binds the row to
 * the current session and clears a `disabled_reason`, so it cannot be skipped
 * for ever; a day keeps those fresh without a request on every start.
 */
const REREGISTER_AFTER_MS = 24 * 60 * 60 * 1000;

/**
 * Fetch the Expo token and tell the server. Returns the server's device id.
 *
 * The call is skipped when the token, the language and the server's device id
 * are all unchanged and the last registration is under a day old. `force`
 * (the member switching notifications on in Settings) always calls.
 */
export async function registerThisDevice(locale: PushLocale, { force = false } = {}): Promise<string | null> {
  if (!pushSupported) {
    console.log('registerThisDevice: skipped', Platform.OS === 'web' ? 'web' : 'not-a-device');
    return null;
  }
  // Android needs the channel the server names (`default`) to exist, and
  // Expo's docs require it BEFORE the token is requested. It used to be made
  // only on the first-ask path, so a device that already held permission
  // (every Android 12 or older phone, a reinstall that kept the grant) never
  // created it. Idempotent, and a no-op on iOS.
  await ensureAndroidChannel();
  // expoConfig first, then easConfig: an EAS build always has one of them, and
  // guessing with `undefined` fails with an error that does not name the cause.
  const projectId = (Constants.expoConfig?.extra?.eas?.projectId ?? Constants.easConfig?.projectId) as
    | string
    | undefined;
  if (!projectId) throw new Error('Missing EAS projectId: cannot request an Expo push token');
  const { data: token } = await Notifications.getExpoPushTokenAsync({ projectId });
  if (!force) {
    const cached = await loadPushRegistration();
    const knownDevice = await loadPushDeviceId();
    if (
      cached && knownDevice &&
      cached.token === token && cached.locale === locale &&
      Date.now() - cached.at < REREGISTER_AFTER_MS
    ) {
      console.log('registerThisDevice: unchanged, skipped', tokenPreview(token), locale);
      return knownDevice;
    }
  }
  const device = await pushApi.devices.register({
    token,
    // The app registers Expo tokens only; Android reaches FCM through Expo (R8).
    provider: 'expo',
    platform: Platform.OS === 'ios' ? 'ios' : 'android',
    locale,
  });
  await savePushDeviceId(device.id);
  await savePushRegistration({ token, locale, at: Date.now() });
  // The preview only: the token addresses this phone (feature 011's rule).
  console.log('registerThisDevice: registered', tokenPreview(token), locale);
  return device.id;
}

/** The registration calls below are best-effort; a failure is logged, not shown. */
const reportRegistrationFailure = (err: unknown) => {
  console.error('registerThisDevice', err instanceof ApiError ? err.problem : err);
  return null;
};

/**
 * Ask for permission with the explanation already shown. Records that the app
 * asked whatever the answer, so the member is not asked again on next launch.
 */
export async function requestAndRegister(locale: PushLocale): Promise<boolean> {
  await ensureAndroidChannel();
  const result = await Notifications.requestPermissionsAsync();
  await savePushAsked();
  if (result.granted) await registerThisDevice(locale).catch(reportRegistrationFailure);
  return result.granted;
}

export function useDeviceRegistration() {
  const { state } = useSession();
  const { locale } = useTranslations();
  const isMember = state.status === 'member';
  // The listener below outlives renders; it must read the current language.
  const localeRef = useRef(locale);
  localeRef.current = locale;
  // Asked at most once per signed-in stretch of this process, so a language
  // change does not re-prompt, but a fresh sign-in does.
  const askedThisSession = useRef(false);

  useEffect(() => {
    if (!isMember) {
      askedThisSession.current = false;
      return;
    }
    if (!pushSupported) return;
    (async () => {
      let permission = await Notifications.getPermissionsAsync();
      // The OS prompt directly, on sign-in, whenever the system will still show
      // it (`canAskAgain`). This used to wait behind a flag saved forever after
      // the first ask, so one earlier "Not now" (or a failed first run) meant
      // the member was never asked again. When the OS will not ask any more
      // (a refusal on iOS), the member turns it on in Profile → Notifications.
      if (!permission.granted && permission.canAskAgain && !askedThisSession.current) {
        askedThisSession.current = true;
        await ensureAndroidChannel();
        permission = await Notifications.requestPermissionsAsync();
      }
      // Granted: register on every cold start, sign-in and language change,
      // because the server picks each notification's language from what the
      // device last said. This is what stores the token in the database.
      if (permission.granted) await registerThisDevice(locale).catch(reportRegistrationFailure);
    })().catch(reportRegistrationFailure);
  }, [isMember, locale]);

  useEffect(() => {
    if (!isMember || !pushSupported) return;
    // The native token rotated (reinstall, OS restore). The Expo token is
    // derived from it, so fetch that again and re-register.
    const subscription = Notifications.addPushTokenListener(() => {
      void registerThisDevice(localeRef.current).catch(reportRegistrationFailure);
    });
    return () => subscription.remove();
  }, [isMember]);
}
