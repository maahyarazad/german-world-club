import { useCallback, useEffect, useState } from 'react';
import { BackHandler, Pressable, StyleSheet, View } from 'react-native';

import { router } from 'expo-router';

import { PROBLEMS } from '@gwc/contracts/errors';
import type { BlockingOffer, City, OrganisationCity, TeamMember } from '@gwc/contracts/cities';

import { ApiError } from '@/api/client';
import { merchantApi } from '@/api/endpoints';
import { CityPicker } from '@/components/city-picker';
import { Spinner } from '@/components/spinner';
import { ThemedText } from '@/components/themed-text';
import { Button, Card, Chip, FormScreen, Loading, Message } from '@/components/ui';
import { MaxContentWidth, Spacing } from '@/constants/theme';
import { useAction } from '@/hooks/use-action';
import { useCityCatalogue } from '@/hooks/use-city-catalogue';
import { useOrganisationRole } from '@/hooks/use-organisation-role';
import { useTranslations } from '@/i18n';

const label = (c: { name: string; countryName: string }) => `${c.name}, ${c.countryName}`;
const ORDER: Record<OrganisationCity['status'], number> = { authorised: 0, pending: 1, declined: 2 };

type Load = { phase: 'loading' } | { phase: 'failed' } | { phase: 'ready'; cities: OrganisationCity[] };

/**
 * A merchant organisation's cities (feature 050, US5). Mirrors the web console's `Cities.tsx`.
 *
 * The Owner asks for one or more cities at once and sees the answers here; a Manager or Staff account sees only the cities
 * assigned to them and has no way to ask. What is allowed is the server's to say: this screen shows the rows
 * it is sent, offers "Request again" only on a declined one, and sends only city ids (the organisation
 * comes from the session). The role decides what to SHOW, never what is permitted.
 *
 * A failure is logged. What survives in state changes behaviour: `failed` keeps the picker open for another
 * try, and `Load` chooses between the loader, the list and Try again.
 */
export default function CitiesScreen() {
  const { t, format, formatDate } = useTranslations();
  const copy = t.merchant.cities;
  const role = useOrganisationRole();
  const isOwner = role === 'owner';

  const [load, setLoad] = useState<Load>({ phase: 'loading' });
  const [asking, setAsking] = useState(false);
  // The ids ticked in the request list (a multi-select), in the order they were ticked.
  const [chosen, setChosen] = useState<string[]>([]);
  const [failed, setFailed] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  // Removing (US7). `confirming` is the authorised city whose question is open; `blocked` and `removeFailed` are the
  // two answers that need showing: the offers that still hold the city (the person can act on that), and a failure
  // they can only retry.
  const [confirming, setConfirming] = useState<string | null>(null);
  const [blocked, setBlocked] = useState<{ cityId: string; offers: BlockingOffer[] } | null>(null);
  const [removeFailed, setRemoveFailed] = useState<string | null>(null);

  // A promise chain: every setState is in a callback, so the effect below sets none itself.
  const read = useCallback(() => {
    merchantApi.cities().then(
      (body) => setLoad({ phase: 'ready', cities: body.cities }),
      (error: unknown) => {
        console.error('CitiesScreen.load', error instanceof ApiError ? error.problem : error);
        setLoad({ phase: 'failed' });
      },
    );
  }, []);
  useEffect(() => { read(); }, [read]);

  // One city: "Request again" on a declined row. The list's selection goes through `sendMany` below. They stay apart
  // on purpose: this route answers 409 for a city already on its way, which for one row is worth hearing about, while
  // a selection of several must not fail wholesale because one of them went stale.
  const [send, sending] = useAction(
    'CitiesScreen.request',
    async (city: { id: string; name: string; countryName: string }) => {
      setFailed(false);
      const made = await merchantApi.requestCity(city.id);
      setLoad((current) => (current.phase === 'ready'
        ? { phase: 'ready', cities: [...current.cities.filter((c) => c.city.id !== made.city.id), made] }
        : current));
      setNotice(format(copy.requested, { city: label(city) }));
    },
    {
      onError: (error) => {
        console.error('CitiesScreen.request', error instanceof ApiError ? error.problem : error);
        // Another device (or a co-owner) already asked: the list is stale, so read it again.
        if (error instanceof ApiError && error.type === PROBLEMS.CITY_ALREADY_REQUESTED.type) {
          read();
          return;
        }
        setFailed(true);
      },
    },
  );

  // Several cities in one action. A city already pending or authorised is not an error: the server leaves it and
  // says so in `skipped`, so a double tap or a second device changes nothing and fails nothing.
  const [sendMany, sendingMany] = useAction(
    'CitiesScreen.requestMany',
    async (cityIds: string[]) => {
      setFailed(false);
      const result = await merchantApi.requestCities(cityIds);
      setLoad((current) => (current.phase === 'ready'
        ? {
          phase: 'ready',
          cities: [...current.cities.filter((c) => !result.requested.some((r) => r.city.id === c.city.id)), ...result.requested],
        }
        : current));
      // A skipped city is not in the answer, so its standing is read rather than guessed.
      if (result.skipped.length > 0) read();
      setAsking(false);
      setChosen([]);
      const parts: string[] = [];
      if (result.requested.length === 1) parts.push(format(copy.requested, { city: label(result.requested[0]!.city) }));
      else if (result.requested.length > 1) {
        // "; " between them: each city is already "Name, Country", and commas would read as one long place.
        parts.push(format(copy.requestedMany, { count: result.requested.length, cities: result.requested.map((r) => label(r.city)).join('; ') }));
      }
      if (result.skipped.length > 0) parts.push(format(copy.requestSkipped, { count: result.skipped.length }));
      setNotice(parts.join(' '));
    },
    {
      // The selection and the list stay as they were, so the person can try again without ticking it all over.
      onError: (error) => {
        console.error('CitiesScreen.requestMany', error instanceof ApiError ? error.problem : error);
        setFailed(true);
      },
    },
  );

  const toggle = useCallback((city: City) => {
    setFailed(false);
    setChosen((current) => (current.includes(city.id) ? current.filter((id) => id !== city.id) : [...current, city.id]));
  }, []);

  const [remove, removing] = useAction('CitiesScreen.remove', async (row: OrganisationCity) => {
    setBlocked(null);
    setRemoveFailed(null);
    try {
      await merchantApi.removeCity(row.city.id);
      setLoad((current) => (current.phase === 'ready'
        ? { phase: 'ready', cities: current.cities.filter((c) => c.city.id !== row.city.id) }
        : current));
      setConfirming(null);
      setNotice(format(copy.removed, { city: label(row.city) }));
    } catch (error) {
      console.error('CitiesScreen.remove', error instanceof ApiError ? error.problem : error);
      if (error instanceof ApiError && error.type === PROBLEMS.CITY_HAS_ACTIVE_OFFERS.type) {
        const offers = (error.problem as unknown as { offers?: BlockingOffer[] } | null)?.offers ?? [];
        setBlocked({ cityId: row.city.id, offers });
        setConfirming(null);
      } else if (error instanceof ApiError && error.type === PROBLEMS.NOT_FOUND.type) {
        // Already gone (another device, a Super Admin): the list is stale, so read it again.
        setConfirming(null);
        read();
      } else {
        setRemoveFailed(row.city.id);
      }
    }
  });

  // While choosing, Android's Back goes back a step instead of leaving the screen.
  useEffect(() => {
    if (!asking) return undefined;
    const subscription = BackHandler.addEventListener('hardwareBackPress', () => {
      if (sendingMany) return true;
      setAsking(false);
      setChosen([]);
      setFailed(false);
      return true;
    });
    return () => subscription.remove();
  }, [asking, sendingMany]);

  if (load.phase === 'loading') return <Loading />;
  if (load.phase === 'failed') {
    return (
      <FormScreen>
        <Message text={copy.loadFailed} />
        <Button label={copy.retry} variant="secondary" onPress={() => { setLoad({ phase: 'loading' }); read(); }} />
      </FormScreen>
    );
  }

  const rows = [...load.cities].sort((a, b) => ORDER[a.status] - ORDER[b.status] || a.city.name.localeCompare(b.city.name));
  const taken = new Set(rows.map((r) => r.city.id));

  if (isOwner && asking) {
    return (
      <View style={styles.list}>
        <ThemedText type="subtitle">{copy.requestChoose}</ThemedText>
        <PickList taken={taken} selectedIds={chosen} onToggle={toggle} />
        {chosen.length > 0 ? (
          <ThemedText type="small" themeColor="textSecondary" accessibilityLiveRegion="polite">
            {format(copy.requestSelected, { count: chosen.length })}
          </ThemedText>
        ) : null}
        {failed ? <Message text={copy.requestFailed} /> : null}
        <Button label={copy.requestSend} disabled={chosen.length === 0} loading={sendingMany} onPress={() => { if (chosen.length > 0) void sendMany(chosen); }} />
        <Button
          label={copy.requestCancel}
          variant="secondary"
          disabled={sendingMany}
          onPress={() => { setAsking(false); setChosen([]); setFailed(false); }}
        />
      </View>
    );
  }

  return (
    <FormScreen>
      <ThemedText themeColor="textSecondary">{isOwner ? copy.intro : copy.introAssigned}</ThemedText>
      {notice ? <Message tone="success" text={notice} /> : null}
      {isOwner ? <Button label={copy.request} onPress={() => { setNotice(null); setFailed(false); setAsking(true); }} /> : null}
      {rows.length === 0 ? (
        <Card><ThemedText themeColor="textSecondary">{isOwner ? copy.empty : copy.noneAssigned}</ThemedText></Card>
      ) : null}
      {rows.map((row) => (
        <Card key={row.city.id}>
          <ThemedText type="smallBold">{label(row.city)}</ThemedText>
          <ThemedText type="small" themeColor="textSecondary">
            {format(copy.requestedOn, { date: formatDate(row.requestedAt) })}
            {row.decidedAt ? ` · ${format(copy.decidedOn, { date: formatDate(row.decidedAt) })}` : ''}
          </ThemedText>
          {/* The word carries the meaning, not a colour. */}
          <ThemedText type="small">{copy.status[row.status]}</ThemedText>
          {row.status === 'authorised' ? (
            <ThemedText type="small" themeColor="textSecondary">{format(copy.activeOffers, { count: row.activeOfferCount })}</ThemedText>
          ) : null}
          {isOwner && row.status === 'declined' ? (
            <Button label={copy.requestAgain} variant="secondary" loading={sending} onPress={() => void send(row.city)} />
          ) : null}
          {/* A waiting request or a declined one is cheap to take back: no question. An authorised city has
              assignments and a history, so it asks first. */}
          {isOwner && row.status === 'pending' ? (
            <Button label={copy.cancelRequest} variant="secondary" loading={removing} onPress={() => void remove(row)} />
          ) : null}
          {isOwner && row.status === 'declined' ? (
            <Button label={copy.remove} variant="secondary" loading={removing} onPress={() => void remove(row)} />
          ) : null}
          {isOwner && row.status === 'authorised' && confirming !== row.city.id ? (
            <Button
              label={copy.remove}
              variant="secondary"
              onPress={() => { setNotice(null); setBlocked(null); setRemoveFailed(null); setConfirming(row.city.id); }}
            />
          ) : null}
          {isOwner && confirming === row.city.id ? (
            <View style={styles.gap}>
              <ThemedText>{format(copy.removeConfirm, { city: label(row.city) })}</ThemedText>
              <Button label={format(copy.removeConfirmYes, { city: row.city.name })} variant="danger" loading={removing} onPress={() => void remove(row)} />
              <Button label={copy.removeKeep} variant="secondary" disabled={removing} onPress={() => setConfirming(null)} />
            </View>
          ) : null}
          {blocked?.cityId === row.city.id ? (
            <View style={styles.gap}>
              <Message text={format(copy.removeBlocked, { city: label(row.city) })} />
              {blocked.offers.map((offer) => (
                <Pressable
                  key={offer.id}
                  accessibilityRole="link"
                  onPress={() => router.push({ pathname: '/my-offer/[id]' as never, params: { id: offer.id } })}
                >
                  <ThemedText type="smallBold">{offer.title}</ThemedText>
                </Pressable>
              ))}
            </View>
          ) : null}
          {removeFailed === row.city.id ? <Message text={copy.removeFailed} /> : null}
        </Card>
      ))}
      {isOwner ? (
        <TeamSection
          authorised={rows.filter((r) => r.status === 'authorised').map((r) => r.city)}
          onStale={read}
        />
      ) : null}
    </FormScreen>
  );
}

type TeamLoad = { phase: 'loading' } | { phase: 'failed' } | { phase: 'ready'; team: TeamMember[] };

/**
 * Which cities each Manager and Staff account may author offers in (feature 050, US6). Owner only: the
 * screen never renders it for anyone else, and the server refuses the calls whatever the screen does.
 *
 * Lists Managers and Staff, not the Owner (who holds every authorised city and cannot be assigned any), and
 * offers only authorised cities. The chips come from the standings' own city references, so no catalogue is
 * read. `onStale` is for the one refusal that means this screen is out of date (a city stopped being
 * assignable since it was read): standings and team are read again instead of being patched by guesswork.
 */
function TeamSection({ authorised, onStale }: { authorised: { id: string; name: string; countryName: string }[]; onStale: () => void }) {
  const { t, format } = useTranslations();
  const copy = t.merchant.cities.team;
  const [load, setLoad] = useState<TeamLoad>({ phase: 'loading' });
  const [editing, setEditing] = useState<TeamMember | null>(null);
  const [ticked, setTicked] = useState<string[]>([]);
  const [failed, setFailed] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  const read = useCallback(() => {
    merchantApi.team().then(
      (body) => setLoad({ phase: 'ready', team: body.team }),
      (error: unknown) => {
        console.error('TeamSection.load', error instanceof ApiError ? error.problem : error);
        setLoad({ phase: 'failed' });
      },
    );
  }, []);
  useEffect(() => { read(); }, [read]);

  const nameOf = (m: TeamMember) => m.displayName ?? copy.unnamed;

  const [save, saving] = useAction(
    'TeamSection.save',
    async () => {
      if (!editing) return;
      setFailed(false);
      const saved = await merchantApi.assignCities(editing.id, ticked);
      setLoad((current) => (current.phase === 'ready'
        ? { phase: 'ready', team: current.team.map((m) => (m.id === saved.id ? saved : m)) }
        : current));
      setNotice(format(copy.saved, { name: nameOf(editing) }));
      setEditing(null);
    },
    {
      onError: (error) => {
        console.error('TeamSection.save', error instanceof ApiError ? error.problem : error);
        if (error instanceof ApiError && error.type === PROBLEMS.CITY_NOT_ASSIGNABLE.type) {
          setEditing(null);
          setLoad({ phase: 'loading' });
          read();
          onStale();
          return;
        }
        setFailed(true);
      },
    },
  );

  // The section's own small loader: the full-screen one would add a screen's worth of padding inside the scroll.
  if (load.phase === 'loading') return <View style={styles.sectionLoader}><Spinner /></View>;
  if (load.phase === 'failed') {
    return (
      <View style={styles.gap}>
        <Message text={copy.loadFailed} />
        <Button label={copy.retry} variant="secondary" onPress={() => { setLoad({ phase: 'loading' }); read(); }} />
      </View>
    );
  }

  const people = load.team.filter((m) => m.role !== 'owner');
  const names = new Map(authorised.map((c) => [c.id, `${c.name}, ${c.countryName}`]));
  const canAssign = authorised.length > 0;

  return (
    <View style={styles.gap}>
      <ThemedText type="subtitle">{copy.title}</ThemedText>
      <ThemedText themeColor="textSecondary">{copy.intro}</ThemedText>
      {notice ? <Message tone="success" text={notice} /> : null}
      {!canAssign && people.length > 0 ? <ThemedText themeColor="textSecondary">{copy.noneAuthorised}</ThemedText> : null}
      {people.length === 0 ? <Card><ThemedText themeColor="textSecondary">{copy.empty}</ThemedText></Card> : null}
      {people.map((member) => (
        <Card key={member.id}>
          <ThemedText type="smallBold">{nameOf(member)}</ThemedText>
          <ThemedText type="small" themeColor="textSecondary">{copy.roles[member.role as 'manager' | 'staff']}</ThemedText>
          <ThemedText type="small">
            {member.cityIds.length === 0 ? copy.noCities : member.cityIds.map((id) => names.get(id) ?? id).join(' · ')}
          </ThemedText>
          {canAssign && editing?.id !== member.id ? (
            <Button
              label={copy.edit}
              variant="secondary"
              onPress={() => { setNotice(null); setFailed(false); setTicked(member.cityIds); setEditing(member); }}
            />
          ) : null}
          {editing?.id === member.id ? (
            <View style={styles.gap}>
              <ThemedText type="smallBold">{format(copy.editTitle, { name: nameOf(member) })}</ThemedText>
              <View style={styles.chips}>
                {authorised.map((c) => (
                  <Chip
                    key={c.id}
                    multi
                    label={c.name}
                    selected={ticked.includes(c.id)}
                    onPress={() => setTicked((cur) => (cur.includes(c.id) ? cur.filter((x) => x !== c.id) : [...cur, c.id]))}
                  />
                ))}
              </View>
              {failed ? <Message text={copy.saveFailed} /> : null}
              <Button label={copy.save} loading={saving} onPress={() => void save()} />
              <Button label={copy.cancel} variant="secondary" disabled={saving} onPress={() => { setEditing(null); setFailed(false); }} />
            </View>
          ) : null}
        </Card>
      ))}
    </View>
  );
}

/** The catalogue is fetched only when the Owner asks to request: most visits to this screen never do. */
function PickList({ taken, selectedIds, onToggle }: { taken: ReadonlySet<string>; selectedIds: readonly string[]; onToggle: (city: City) => void }) {
  const { t } = useTranslations();
  const catalogue = useCityCatalogue('merchant');

  if (catalogue.failed) {
    return (
      <View style={styles.gap}>
        <Message text={t.city.gate.loadFailed} />
        <Button label={t.city.gate.retry} variant="secondary" onPress={catalogue.reload} />
      </View>
    );
  }
  if (catalogue.loading) return <Loading />;
  // The same multi-select idea as the web page; a searchable list, because the catalogue is 250 cities.
  return <CityPicker mode="multi" cities={catalogue.cities} selectedIds={selectedIds} disabledIds={taken} onToggle={onToggle} />;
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
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: Spacing.two },
  sectionLoader: { alignItems: 'center', paddingVertical: Spacing.three },
});
