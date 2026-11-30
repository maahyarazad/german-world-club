import * as Crypto from 'expo-crypto';
import * as SecureStore from 'expo-secure-store';

import type { Principal } from '@gwc/contracts/auth';

/**
 * What the app keeps between launches, in the platform keychain/keystore.
 *
 * The refresh token is a credential that outlives the app process (90 days on
 * the mobile face), so it belongs in SecureStore and nowhere else — not in
 * AsyncStorage, which is a plain file on disk.
 */

const KEYS = {
  session: 'gwc.session',
  deviceId: 'gwc.device-id',
  locale: 'gwc.locale',
  pushAsked: 'gwc.push-asked',
  pushDevice: 'gwc.push-device',
  pushToken: 'gwc.push-token',
} as const;

export type StoredSession = {
  accessToken: string;
  refreshToken: string;
  principal: Principal;
};

export async function loadSession(): Promise<StoredSession | null> {
  const raw = await SecureStore.getItemAsync(KEYS.session);
  if (!raw) return null;
  try {
    return JSON.parse(raw) as StoredSession;
  } catch {
    // A corrupt entry is a signed-out app, not a crash on launch.
    await SecureStore.deleteItemAsync(KEYS.session);
    return null;
  }
}

export const saveSession = (session: StoredSession) =>
  SecureStore.setItemAsync(KEYS.session, JSON.stringify(session));

export const clearSession = () => SecureStore.deleteItemAsync(KEYS.session);

/**
 * This installation's device id, minted once and kept.
 *
 * The server keys a member's device on it (feature 026): each install is one
 * entry in their device list, a phone it has proven with an SMS code is *known*,
 * and ending it from the list forgets it. So it must be stable across launches
 * and must not be derived from anything that identifies the person — a random
 * UUID is exactly that.
 *
 * Known limit: SecureStore's default keychain class can be restored from an
 * encrypted iOS backup, so a phone restored from another phone's backup carries
 * the same id and the server sees one device, not two.
 */
export async function deviceId(): Promise<string> {
  const existing = await SecureStore.getItemAsync(KEYS.deviceId);
  if (existing) return existing;
  const minted = Crypto.randomUUID();
  await SecureStore.setItemAsync(KEYS.deviceId, minted);
  return minted;
}

export const loadLocale = () => SecureStore.getItemAsync(KEYS.locale);
export const saveLocale = (locale: string) => SecureStore.setItemAsync(KEYS.locale, locale);

/**
 * Whether this installation has already asked for notification permission
 * (feature 011, FR-002). The app asks once; after that the only way back is
 * Profile → Notifications, so a "Not now" is respected rather than repeated on
 * every launch.
 */
export const loadPushAsked = async () => (await SecureStore.getItemAsync(KEYS.pushAsked)) === '1';
export const savePushAsked = () => SecureStore.setItemAsync(KEYS.pushAsked, '1');

/** The server's id for this phone's push registration, kept so sign-out can remove it. */
export const loadPushDeviceId = () => SecureStore.getItemAsync(KEYS.pushDevice);
export const savePushDeviceId = (id: string) => SecureStore.setItemAsync(KEYS.pushDevice, id);
export const clearPushDeviceId = () => SecureStore.deleteItemAsync(KEYS.pushDevice);

/**
 * The last push registration the server accepted from this phone: the Expo
 * token (kept here so the next start can tell it has not changed), the language
 * it was registered with, and when. Stored as one JSON value under one key, so
 * clearing it is one delete. Never logged: the token addresses this phone.
 */
export type PushRegistration = { token: string; locale: string; at: number };
export async function loadPushRegistration(): Promise<PushRegistration | null> {
  try {
    const raw = await SecureStore.getItemAsync(KEYS.pushToken);
    const parsed = raw ? JSON.parse(raw) : null;
    return parsed && typeof parsed.token === 'string' && typeof parsed.at === 'number' ? parsed : null;
  } catch {
    return null; // unreadable means "not cached": register again
  }
}
export const savePushRegistration = (value: PushRegistration) =>
  SecureStore.setItemAsync(KEYS.pushToken, JSON.stringify(value));
export const clearPushRegistration = () => SecureStore.deleteItemAsync(KEYS.pushToken);
