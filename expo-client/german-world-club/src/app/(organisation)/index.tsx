import { router } from 'expo-router';
import { useEffect, useState } from 'react';
import { View, StyleSheet } from 'react-native';

import type { OrganisationProfile } from '@gwc/contracts/profile';

import { profileApi } from '@/api/endpoints';
import { ThemedText } from '@/components/themed-text';
import { Button, Card, FormScreen, Loading } from '@/components/ui';
import { useTranslations } from '@/i18n';
import { useSession } from '@/session/session';
import { ApiError } from '@/api/client';

export default function OrganisationHome() {
  const { t } = useTranslations();
  const { state, signOut } = useSession();
  const [profile, setProfile] = useState<OrganisationProfile | null>(null);
  // Whether loading failed — not the problem itself, which goes to the console.
  // It stops the spinner, so the screen (and its sign-out) is still reachable.
  const [loadFailed, setLoadFailed] = useState(false);
  const kind = state.status === 'organisation' ? (state.principal.kind as 'merchant' | 'partner') : null;

  useEffect(() => {
    if (kind) profileApi.organisation(kind).then(setProfile, (e) => {
      console.error('OrganisationHome.load', e instanceof ApiError ? e.problem : e);
      setLoadFailed(true);
    });
  }, [kind]);

  if (!profile && !loadFailed) return <Loading />;

  return (
    <FormScreen title={profile?.organisation.name}>
      {profile ? (
        <Card>
          <View style={styles.gap2}>
            <ThemedText type="small" themeColor="textSecondary">{t.profile.email}</ThemedText>
            <ThemedText>{profile.email}</ThemedText>
          </View>
          <View style={styles.gap2}>
            <ThemedText type="small" themeColor="textSecondary">{t.profile.role}</ThemedText>
            <ThemedText>{profile.displayName ? `${profile.displayName} · ${profile.role}` : profile.role}</ThemedText>
          </View>
        </Card>
      ) : null}
      <Button label={t.profile.publicProfile} onPress={() => router.push('/public-profile')} variant="secondary" />
      {/* Merchant offers, redeemable by any account (feature 035). A merchant also has its own. */}
      <Button label={t.clubOffers.entry} onPress={() => router.push('/club-offers' as never)} variant="secondary" />
      {kind === 'merchant' ? (
        <>
          <Button label={t.merchant.storeEntry} onPress={() => router.push('/store' as never)} variant="secondary" />
          <Button label={t.merchant.offersEntry} onPress={() => router.push('/my-offers' as never)} variant="secondary" />
          {/* Feature 050: where the offers may run, and the answer to a city asked for. */}
          <Button label={t.merchant.citiesEntry} onPress={() => router.push('/cities' as never)} variant="secondary" />
          <Button label={t.merchant.reportEntry} onPress={() => router.push('/report' as never)} variant="secondary" />
        </>
      ) : null}
      <Button label={t.referrals.entry} onPress={() => router.push('/referrals')} variant="secondary" />
      <Button label={t.common.signOut} onPress={signOut} variant="danger" />
    </FormScreen>
  );
}

const styles = StyleSheet.create({
  gap2: { gap: 2 },
});
