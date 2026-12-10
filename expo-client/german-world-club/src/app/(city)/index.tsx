import { useEffect, useState } from 'react';
import { BackHandler, StyleSheet, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { PROBLEMS } from '@gwc/contracts/errors';
import type { ChangeCityRequest, City } from '@gwc/contracts/cities';

import { ApiError } from '@/api/client';
import { citiesApi } from '@/api/endpoints';
import { CityPicker } from '@/components/city-picker';
import { ThemedText } from '@/components/themed-text';
import { AsyncButton, Button, Centered, FormScreen, Loading, Message, styles as uiStyles } from '@/components/ui';
import { MaxContentWidth, Spacing } from '@/constants/theme';
import { useAction } from '@/hooks/use-action';
import { useCityCatalogue } from '@/hooks/use-city-catalogue';
import { useMemberCity } from '@/hooks/use-member-city';
import { useTranslations } from '@/i18n';
import { useSession } from '@/session/session';

/** Refusals that mean "you already have a city": it was set on another device a moment ago. */
const ALREADY_PLACED: ReadonlySet<string> = new Set([
  PROBLEMS.CITY_CONFIRMATION_STALE.type,
  PROBLEMS.CITY_UNCHANGED.type,
  PROBLEMS.CITY_CHANGE_NOT_AVAILABLE.type,
]);

/**
 * The third step after approval and profiling (feature 050), on the phone: a Member with no
 * city is asked for one and reaches nothing else until they have chosen. Mirrors the web
 * console's `CitySelection.tsx`.
 *
 * What it knows comes from the server: the catalogue, and `nextWindowOn` from
 * `GET /member/city`, which the confirmation sends back so a confirmation that no longer
 * describes reality (the month rolled over, the city was set on another device) is refused
 * rather than silently applied. It never works out a date itself.
 *
 * A failure is logged, as everywhere; one thing survives in state, `failed`, because the Member
 * cannot proceed without knowing the save did not happen. It shows a generic line, never the
 * server's text. Signing out is reachable at every step, including while the list loads.
 */
export default function CityScreen() {
  const { t, format } = useTranslations();
  const copy = t.city;
  const { signOut, refreshCity } = useSession();
  const catalogue = useCityCatalogue();
  const own = useMemberCity();
  const [chosen, setChosen] = useState<City | null>(null);
  const [failed, setFailed] = useState(false);

  const [apply, applying] = useAction(
    'CityScreen.apply',
    async () => {
      if (!chosen || !own.memberCity) return;
      setFailed(false);
      const body: ChangeCityRequest = {
        cityId: chosen.id,
        confirm: { fromCityId: null, nextWindowOn: own.memberCity.nextWindowOn },
      };
      await citiesApi.change(body);
      // The session reads the city again and, now that there is one, moves to the member area:
      // the root guard removes this group, so nothing here navigates.
      await refreshCity();
    },
    {
      onError: (error) => {
        console.error('CityScreen.apply', error instanceof ApiError ? error.problem : error);
        if (error instanceof ApiError && error.type !== null && ALREADY_PLACED.has(error.type)) {
          void refreshCity();
          return;
        }
        setFailed(true);
      },
    },
  );

  // On the confirmation, Android's Back returns to the list instead of leaving the app.
  useEffect(() => {
    if (!chosen) return undefined;
    const subscription = BackHandler.addEventListener('hardwareBackPress', () => {
      if (!applying) { setChosen(null); setFailed(false); }
      return true;
    });
    return () => subscription.remove();
  }, [chosen, applying]);

  const signOutButton = <AsyncButton name="CityScreen.signOut" label={copy.gate.signOut} variant="secondary" onAction={signOut} />;

  if (catalogue.failed || own.failed) {
    return (
      <Centered>
        <View style={styles.centeredBody}>
          <Message text={copy.gate.loadFailed} />
          <Button label={copy.gate.retry} onPress={() => { catalogue.reload(); own.refresh(); }} />
          {signOutButton}
        </View>
      </Centered>
    );
  }

  // Never a blank list, and never "choose a city" over a list that has not arrived.
  if (catalogue.loading || own.loading || !own.memberCity) {
    return (
      <Centered>
        <Loading />
        <View style={styles.centeredBody}>{signOutButton}</View>
      </Centered>
    );
  }

  // Set on another device while this screen was open: nothing to ask.
  if (own.memberCity.city !== null) {
    return (
      <Centered>
        <View style={styles.centeredBody}>
          <AsyncButton
            name="CityScreen.continue"
            label={format(copy.gate.apply, { city: own.memberCity.city.name })}
            onAction={refreshCity}
          />
          {signOutButton}
        </View>
      </Centered>
    );
  }

  if (chosen) {
    const label = `${chosen.name}, ${chosen.countryName}`;
    return (
      <FormScreen title={copy.gate.confirmTitle}>
        <ThemedText>{format(copy.gate.confirmBody, { city: label })}</ThemedText>
        {/* FR-005: the first choice is the month's change, said before it is spent. */}
        <ThemedText type="smallBold">{copy.firstChoice.confirm}</ThemedText>
        {failed ? <Message text={copy.gate.saveFailed} /> : null}
        <Button label={format(copy.gate.apply, { city: chosen.name })} loading={applying} onPress={() => void apply()} />
        <Button
          label={copy.gate.chooseAnother}
          variant="secondary"
          disabled={applying}
          onPress={() => { setChosen(null); setFailed(false); }}
        />
        {signOutButton}
      </FormScreen>
    );
  }

  return (
    <SafeAreaView edges={['top', 'bottom']} style={styles.screen}>
      <View style={styles.list}>
        <ThemedText type="title" style={uiStyles.title}>{copy.gate.title}</ThemedText>
        <ThemedText themeColor="textSecondary">{copy.gate.intro}</ThemedText>
        <CityPicker cities={catalogue.cities} selected={null} onSelect={setChosen} />
        {signOutButton}
      </View>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: 'transparent' },
  // The list fills the screen, so the picker's FlashList has a bounded height; FormScreen's
  // ScrollView would render all 250 rows at once.
  list: {
    flex: 1,
    paddingHorizontal: Spacing.four,
    paddingTop: Spacing.five,
    paddingBottom: Spacing.three,
    gap: Spacing.three,
    width: '100%',
    maxWidth: MaxContentWidth,
    alignSelf: 'center',
  },
  centeredBody: { gap: Spacing.three, width: '100%', maxWidth: MaxContentWidth, paddingHorizontal: Spacing.four },
});
