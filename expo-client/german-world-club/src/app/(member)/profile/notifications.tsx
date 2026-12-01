import * as Notifications from 'expo-notifications';
import { useFocusEffect } from 'expo-router';
import { useCallback, useState } from 'react';
import { Linking, Switch, View, StyleSheet } from 'react-native';

import type { Preferences } from '@gwc/contracts/push';

import { pushApi } from '@/api/endpoints';
import { ThemedText } from '@/components/themed-text';
import { Button, Card, FormScreen, Loading, Message } from '@/components/ui';
import { Spacing } from '@/constants/theme';
import { useTranslations } from '@/i18n';
import { disableThisDevice, enableThisDevice, isPushEnabled, pushSupported } from '@/notifications/registration';
import { clearPushToken } from '@/session/storage';
import { ApiError } from '@/api/client';

/**
 * Profile → Notifications (feature 011, FR-002, FR-006).
 *
 * Three switches, three different owners:
 *  - **this phone** is a read of SecureStore (`gwc.push-token`, feature 045):
 *    on while a token is stored. Switching it changes the server first and
 *    SecureStore second (see `notifications/registration.ts`). It needs the OS
 *    permission underneath it; when the OS says "never ask again", the only
 *    honest button is one that opens the system settings;
 *  - **offers** and **club news** are the member's preferences, stored on the
 *    server and applied there — a notification the member switched off is
 *    never sent, rather than sent and hidden.
 */
export default function NotificationSettings() {
  const { t, locale } = useTranslations();
  const [permission, setPermission] = useState<Notifications.NotificationPermissionsStatus | null>(null);
  const [on, setOn] = useState<boolean | null>(null);
  const [prefs, setPrefs] = useState<Preferences | null>(null);

  const load = useCallback(async () => {
    try {
      const [status, preferences] = await Promise.all([
        pushSupported ? Notifications.getPermissionsAsync() : Promise.resolve(null),
        pushApi.preferences.get(),
      ]);
      setPrefs(preferences);
      let enabled = await isPushEnabled();
      // A stored token for a phone the OS no longer delivers to would make the
      // switch claim "on" falsely. Local only: the member's next switch-on
      // repairs the server row.
      if (enabled && status && !status.granted) {
        await clearPushToken();
        enabled = false;
      }
      setPermission(status);
      setOn(enabled);
    } catch (e) {
      console.error('NotificationSettings.load', e instanceof ApiError ? e.problem : e);
    }
  }, []);

  // On focus: the member may come back from the system settings with a
  // different answer than they left with.
  useFocusEffect(useCallback(() => { void load(); }, [load]));

  if (!prefs) return <Loading />;

  const granted = permission?.granted === true;
  const blocked = permission !== null && !granted && !permission.canAskAgain;

  const setThisPhone = async (next: boolean) => {
    try {
      if (next && blocked) {
        // The OS will not ask again: the only honest button opens its settings.
        await Linking.openSettings();
        return;
      }
      // Server first, SecureStore second, inside these two functions.
      if (next) await enableThisDevice(locale);
      else await disableThisDevice();
      await load();
    } catch (e) {
      console.error('NotificationSettings.setThisPhone', e instanceof ApiError ? e.problem : e);
    }
  };

  const setPref = async (key: keyof Preferences, value: boolean) => {
    const next = { ...prefs, [key]: value };
    setPrefs(next);
    try {
      setPrefs(await pushApi.preferences.put(next));
    } catch (e) {
      setPrefs(prefs);
      console.error('NotificationSettings.setPref', e instanceof ApiError ? e.problem : e);
    }
  };

  const row = (label: string, hint: string | null, value: boolean, onChange: (v: boolean) => void, disabled = false) => (
    <View style={styles.rowItemsCenterGapThree}>
      <View style={styles.flex1Gap2}>
        <ThemedText>{label}</ThemedText>
        {hint ? <ThemedText type="small" themeColor="textSecondary">{hint}</ThemedText> : null}
      </View>
      <Switch value={value} onValueChange={onChange} disabled={disabled} accessibilityLabel={label} />
    </View>
  );

  return (
    <FormScreen>
      {pushSupported ? (
        <Card>
          {row(t.notifications.thisDevice, null, on === true, setThisPhone)}
          {blocked ? (
            <View style={styles.gapTwo}>
              <ThemedText type="small" themeColor="textSecondary">{t.notifications.systemDenied}</ThemedText>
              <Button label={t.notifications.openSettings} onPress={() => void Linking.openSettings()} variant="secondary" />
            </View>
          ) : null}
        </Card>
      ) : (
        <Message text={t.notifications.unsupported} tone="info" />
      )}
      <Card>
        {row(t.notifications.offers, t.notifications.offersHint, prefs.offers, (v) => setPref('offers', v))}
        {row(t.notifications.broadcasts, t.notifications.broadcastsHint, prefs.broadcasts, (v) => setPref('broadcasts', v))}
      </Card>
    </FormScreen>
  );
}

const styles = StyleSheet.create({
  rowItemsCenterGapThree: { flexDirection: 'row', alignItems: 'center', gap: Spacing.three },
  flex1Gap2: { flex: 1, gap: 2 },
  gapTwo: { gap: Spacing.two },
});
