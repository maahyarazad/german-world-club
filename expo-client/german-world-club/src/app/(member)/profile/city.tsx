import { router } from 'expo-router';
import { useEffect, useState } from 'react';
import { BackHandler, Pressable, StyleSheet, View } from 'react-native';

import { PROBLEMS } from '@gwc/contracts/errors';
import type {
  ChangeCityRequest, City, CityConfirmationStaleExtensions, CityOpenRecordsExtensions, MemberCity,
} from '@gwc/contracts/cities';

import { ApiError } from '@/api/client';
import { citiesApi } from '@/api/endpoints';
import { CityPicker } from '@/components/city-picker';
import { ThemedText } from '@/components/themed-text';
import { Button, Card, FormScreen, Loading, Message } from '@/components/ui';
import { MaxContentWidth, Spacing } from '@/constants/theme';
import { useAction } from '@/hooks/use-action';
import { useCityCatalogue } from '@/hooks/use-city-catalogue';
import { useMemberCity } from '@/hooks/use-member-city';
import { useRefreshOwnCity } from '@/hooks/use-own-city';
import { useTranslations } from '@/i18n';

const label = (c: { name: string; countryName: string }) => `${c.name}, ${c.countryName}`;

/**
 * Your city and the once-a-month way to change it (feature 050, US3). Mirrors the web
 * console's `CitySection.tsx`.
 *
 * Everything it says about whether a change is open comes from `GET /member/city`: `canChange`,
 * `reason`, `nextWindowOn`. It works none of that out. The confirmation names the current city,
 * the new one and the exact date, and the request sends back the two facts the Member was shown,
 * so a screen left open across the first of the month, or a city changed on another device
 * meanwhile, is refused as stale instead of silently applied.
 *
 * A failure is logged. What survives in state changes behaviour: `failed` keeps the confirmation
 * open for a retry, and a stale refusal replaces the facts with the ones it carries (no second
 * request: the Member decides again with the new facts in front of them).
 */
export default function CityScreen() {
  const { t, format, formatDate } = useTranslations();
  const copy = t.city;
  const own = useMemberCity();
  const refreshOwnCity = useRefreshOwnCity();

  // The facts a refusal or a success carried, which are newer than what was read on load.
  const [newer, setNewer] = useState<MemberCity | null>(null);
  const [picking, setPicking] = useState(false);
  const [chosen, setChosen] = useState<City | null>(null);
  const [failed, setFailed] = useState(false);
  const [notice, setNotice] = useState<{ tone: 'success' | 'info'; text: string } | null>(null);

  const facts = newer ?? own.memberCity;

  const [apply, applying] = useAction(
    'CityScreen.change',
    async () => {
      if (!chosen || !facts) return;
      setFailed(false);
      const body: ChangeCityRequest = {
        cityId: chosen.id,
        confirm: { fromCityId: facts.city?.id ?? null, nextWindowOn: facts.nextWindowOn },
      };
      const next = await citiesApi.change(body);
      setNewer(next);
      setPicking(false);
      setChosen(null);
      setNotice({ tone: 'success', text: format(copy.changed, { city: label(chosen) }) });
      // The rest of the member area names the city from the tabs' copy.
      refreshOwnCity();
    },
    {
      onError: (error) => {
        console.error('CityScreen.change', error instanceof ApiError ? error.problem : error);
        if (error instanceof ApiError && error.type === PROBLEMS.CITY_CONFIRMATION_STALE.type) {
          const current = (error.problem as unknown as Partial<CityConfirmationStaleExtensions> | null)?.current;
          if (current) setNewer(current);
          else own.refresh();
          setPicking(false);
          setChosen(null);
          setNotice({ tone: 'info', text: copy.stale });
          return;
        }
        if (error instanceof ApiError && error.type === PROBLEMS.CITY_OPEN_RECORDS.type) {
          // A listing went live after this screen was read. The refusal names it, so the screen can say
          // which, and the Member is back on the blocked state with the list in front of them.
          const openRecords = (error.problem as unknown as Partial<CityOpenRecordsExtensions> | null)?.openRecords;
          if (facts && openRecords) setNewer({ ...facts, canChange: false, reason: 'open-records', openRecords });
          else own.refresh();
          setPicking(false);
          setChosen(null);
          return;
        }
        setFailed(true);
      },
    },
  );

  // While choosing, Android's Back goes back a step instead of leaving the screen.
  useEffect(() => {
    if (!picking) return undefined;
    const subscription = BackHandler.addEventListener('hardwareBackPress', () => {
      if (applying) return true;
      if (chosen) { setChosen(null); setFailed(false); } else setPicking(false);
      return true;
    });
    return () => subscription.remove();
  }, [picking, chosen, applying]);

  if (own.failed && !newer) {
    return (
      <FormScreen>
        <Message text={copy.section.loadFailed} />
        <Button label={copy.gate.retry} variant="secondary" onPress={own.refresh} />
      </FormScreen>
    );
  }
  // Never a "no city" state for a Member whose answer is simply on its way.
  if (!facts) return <Loading />;

  const current = facts.city;
  // A calendar date the server stated: noon UTC, so no time zone can move it to another day.
  const date = formatDate(`${facts.nextWindowOn}T12:00:00Z`);
  const blocked =
    facts.reason === 'month-used' ? format(copy.section.blockedMonthUsed, { date })
    : facts.reason === 'open-records' ? copy.section.blockedOpenRecords
    : null;

  if (picking && chosen) {
    return (
      <FormScreen title={copy.confirm.title}>
        <ThemedText>{format(copy.confirm.body, { from: current ? label(current) : '', to: label(chosen) })}</ThemedText>
        {/* FR-019: said before the change is spent, with the date, not "a month". */}
        <ThemedText type="smallBold">{format(copy.confirm.warning, { date })}</ThemedText>
        {failed ? <Message text={copy.changeFailed} /> : null}
        <Button label={format(copy.confirm.apply, { city: chosen.name })} loading={applying} onPress={() => void apply()} />
        <Button
          label={copy.confirm.cancel}
          variant="secondary"
          disabled={applying}
          onPress={() => { setChosen(null); setFailed(false); }}
        />
      </FormScreen>
    );
  }

  if (picking) {
    return (
      <View style={styles.list}>
        <ThemedText type="subtitle">{copy.section.chooseTitle}</ThemedText>
        <PickList
          currentId={current?.id ?? null}
          onChoose={(city) => { setFailed(false); setChosen(city); }}
        />
        <Button label={copy.confirm.cancel} variant="secondary" onPress={() => setPicking(false)} />
      </View>
    );
  }

  return (
    <FormScreen>
      <Card>
        {current ? <ThemedText type="smallBold">{label(current)}</ThemedText> : null}
        {blocked ? <ThemedText type="small" themeColor="textSecondary">{blocked}</ThemedText> : null}
      </Card>
      {notice ? <Message tone={notice.tone} text={notice.text} /> : null}
      {facts.reason === 'open-records' && facts.openRecords.length > 0 ? (
        <Card>
          <ThemedText type="smallBold">{copy.openRecords.heading}</ThemedText>
          {/* Only id, title and category reach this screen: enough to name a listing, nothing of its body. */}
          {facts.openRecords.map((record) => (
            <Pressable
              key={record.id}
              accessibilityRole="link"
              onPress={() => router.push(`/marketplace/edit/${record.id}`)}
            >
              <ThemedText>{record.title}</ThemedText>
              <ThemedText type="small" themeColor="textSecondary">
                {(t.marketplace.categories as Record<string, string>)[record.category] ?? record.category}
              </ThemedText>
            </Pressable>
          ))}
          {/* Where they can close them: the Marketplace's own-listings screen. */}
          <Button label={copy.openRecords.manage} variant="secondary" onPress={() => router.push('/marketplace/mine')} />
        </Card>
      ) : null}
      <Button
        label={copy.section.change}
        variant="secondary"
        disabled={!facts.canChange}
        onPress={() => { setNotice(null); setPicking(true); }}
      />
    </FormScreen>
  );
}

/** The catalogue is fetched only when the Member asks to change: most visits to this screen never do. */
function PickList({ currentId, onChoose }: { currentId: string | null; onChoose: (city: City) => void }) {
  const { t } = useTranslations();
  const catalogue = useCityCatalogue();

  if (catalogue.failed) {
    return (
      <View style={styles.gap}>
        <Message text={t.city.gate.loadFailed} />
        <Button label={t.city.gate.retry} variant="secondary" onPress={catalogue.reload} />
      </View>
    );
  }
  if (catalogue.loading) return <Loading />;
  return (
    <CityPicker
      cities={catalogue.cities}
      selected={currentId}
      disabledIds={new Set(currentId ? [currentId] : [])}
      onSelect={onChoose}
    />
  );
}

const styles = StyleSheet.create({
  // The list fills the screen, so the picker's FlashList has a bounded height; FormScreen's
  // ScrollView would render all 250 rows at once.
  list: {
    flex: 1,
    paddingHorizontal: Spacing.four,
    paddingTop: Spacing.three,
    paddingBottom: Spacing.three,
    gap: Spacing.three,
    width: '100%',
    maxWidth: MaxContentWidth,
    alignSelf: 'center',
  },
  gap: { gap: Spacing.three },
});
