import { router, useLocalSearchParams } from 'expo-router';
import { useCallback, useEffect, useState } from 'react';
import { View, StyleSheet } from 'react-native';

import { MAX_OFFER_MEDIA, NEW_OFFER_KINDS } from '@gwc/contracts/offers';
import type { CreateOfferRequest, MerchantOffer, OfferCategory } from '@gwc/contracts/offers';
import { PROBLEMS } from '@gwc/contracts/errors';
import type { OrganisationCity } from '@gwc/contracts/cities';

import { ApiError } from '@/api/client';
import { merchantApi } from '@/api/endpoints';
import { DatePartsField } from '@/components/date-parts-field';
import { OfferPicture } from '@/components/offer-picture';
import { ThemedText } from '@/components/themed-text';
import { Button, Chip, FormScreen, Loading, Message, TextField } from '@/components/ui';
import { UploadProgress } from '@/components/upload-progress';
import { Spacing } from '@/constants/theme';
import { useMediaUpload } from '@/hooks/use-media-upload';
import { useOrganisationRole } from '@/hooks/use-organisation-role';
import { useTranslations } from '@/i18n';
import { checkPicked } from '@/lib/media-limits';
import { pickMedia } from '@/lib/pick-media';

type Form = {
  title: string; description: string; categoryId: string; benefitKind: string
  benefitValue: string; regularPrice: string; memberPrice: string
  validFrom: string; validUntil: string; conditions: string; remaining: string; perPerson: string
};
const EMPTY: Form = {
  title: '', description: '', categoryId: '', benefitKind: 'percentage', benefitValue: '', regularPrice: '', memberPrice: '',
  validFrom: '', validUntil: '', conditions: '', remaining: '', perPerson: '1',
};
const isoDate = (iso: string) => iso.slice(0, 10);
const intOrNull = (v: string) => (v.trim() === '' ? null : Math.round(Number(v)));
const numberOrNull = (v: string) => (v.trim() === '' ? null : Number(v));
const fromOffer = (o: MerchantOffer): Form => ({
  title: o.title, description: o.description ?? '', categoryId: o.categoryId, benefitKind: o.benefit.kind,
  benefitValue: o.benefit.value === null ? '' : String(o.benefit.value),
  regularPrice: o.regularPriceCents === null ? '' : String(o.regularPriceCents),
  memberPrice: o.memberPriceCents === null ? '' : String(o.memberPriceCents),
  validFrom: isoDate(o.validFrom), validUntil: isoDate(o.validUntil), conditions: o.conditions ?? '',
  remaining: o.remaining === null ? '' : String(o.remaining), perPerson: o.perPersonLimit === null ? '' : String(o.perPersonLimit),
});

/**
 * Creating or editing one offer on the phone (feature 035). The category list
 * comes from the server; the dates are entered as day, month and year (the app
 * has no date-picker module, and adding one would mean a new build); prices are
 * in cents, as the server stores them. Images and videos can be added once the
 * offer exists, at most ten, each under its merchant limit.
 */
export default function OfferEditor() {
  const { t, format, locale } = useTranslations();
  const { id } = useLocalSearchParams<{ id: string }>();
  const creating = id === 'new';
  const [offer, setOffer] = useState<MerchantOffer | null>(null);
  const [categories, setCategories] = useState<OfferCategory[] | null>(null);
  const [form, setForm] = useState<Form>(EMPTY);
  const [loading, setLoading] = useState(!creating);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ text: string; tone: 'danger' | 'success' } | null>(null);
  const upload = useMediaUpload('merchant');
  // Only to choose which empty state to say (request a city, or ask the owner). The server decides what is allowed.
  const isOwner = useOrganisationRole() === 'owner';
  // The cities this account may place an offer in: an Owner's every authorised one, anyone else's only the ones
  // assigned to them (the server sends exactly that list). `null` until the answer, `'failed'` after a failure.
  const [standing, setStanding] = useState<OrganisationCity[] | 'failed' | null>(null);
  const [cityIds, setCityIds] = useState<string[]>([]);

  const loadStanding = useCallback(() => {
    merchantApi.cities().then((r) => setStanding(r.cities), (e) => {
      console.error('OfferEditor.cities', e instanceof ApiError ? e.problem : e);
      setStanding('failed');
    });
  }, []);
  useEffect(() => { loadStanding(); }, [loadStanding]);

  useEffect(() => {
    merchantApi.categories().then((r) => setCategories(r.items), (e) => console.error('OfferEditor.categories', e instanceof ApiError ? e.problem : e));
  }, []);
  useEffect(() => {
    if (creating) return;
    merchantApi.offers().then((r) => {
      const found = r.items.find((o) => o.id === id);
      if (found) { setOffer(found); setForm(fromOffer(found)); setCityIds(found.cities.map((c) => c.id)); }
    }, (e) => console.error('OfferEditor.load', e instanceof ApiError ? e.problem : e)).finally(() => setLoading(false));
  }, [creating, id]);

  const set = <K extends keyof Form>(key: K, value: Form[K]) => setForm((f) => ({ ...f, [key]: value }));
  const noValue = form.benefitKind === 'freebie' || form.benefitKind === 'bogo';

  // An offer is always in at least one city (feature 050). Creating sends the chosen set; an edit sends it only
  // when it was changed, so a city removed from the organisation since cannot make an unrelated edit fail.
  const originalCityIds = (offer?.cities ?? []).map((c) => c.id);
  const citiesChanged = cityIds.length !== originalCityIds.length || cityIds.some((c) => !originalCityIds.includes(c));
  const body = (): Omit<CreateOfferRequest, 'cityIds'> => ({
    title: form.title.trim(),
    description: form.description.trim() || null,
    categoryId: form.categoryId || null,
    benefitKind: form.benefitKind as CreateOfferRequest['benefitKind'],
    benefitValue: noValue ? null : numberOrNull(form.benefitValue),
    regularPriceCents: noValue ? null : intOrNull(form.regularPrice),
    memberPriceCents: noValue ? null : intOrNull(form.memberPrice),
    // The start of the first day and the end of the last: a date, not a time.
    validFrom: new Date(`${form.validFrom}T00:00:00`).toISOString(),
    validUntil: new Date(`${form.validUntil}T23:59:59`).toISOString(),
    conditions: form.conditions.trim() || null,
    remaining: intOrNull(form.remaining),
    perPersonLimit: intOrNull(form.perPerson),
  });

  const save = async () => {
    setBusy(true);
    setMessage(null);
    try {
      if (creating) {
        const created = await merchantApi.createOffer({ ...body(), cityIds });
        router.replace({ pathname: '/my-offer/[id]' as never, params: { id: created.id } });
        return;
      }
      const next = await merchantApi.updateOffer(offer!.id, { ...body(), version: offer!.version, ...(citiesChanged ? { cityIds } : {}) });
      setOffer(next);
      setCityIds(next.cities.map((c) => c.id));
      setMessage({ text: t.merchant.saved, tone: 'success' });
    } catch (e) {
      console.error('OfferEditor.save', e instanceof ApiError ? e.problem : e);
      if (e instanceof ApiError && e.status === 409) setMessage({ text: t.merchant.conflict, tone: 'danger' });
      else if (e instanceof ApiError) {
        // A refusal about the cities names them, because the person can fix exactly those (FR-029).
        const ids = (e.problem as unknown as { cityIds?: string[] } | null)?.cityIds ?? [];
        const known = new Map([...offerCityNames(standing), ...(offer?.cities ?? []).map((c) => [c.id, c] as const)]);
        const named = ids.map((c) => { const found = known.get(c); return found ? `${found.name}, ${found.countryName}` : c; }).join('; ');
        const copy = t.merchant.offers.cities.refusals;
        const text =
          e.type === PROBLEMS.CITY_NOT_AUTHORISED.type ? format(copy.notAuthorised, { cities: named })
          : e.type === PROBLEMS.CITY_NOT_ASSIGNED.type ? format(copy.notAssigned, { cities: named })
          : e.type === PROBLEMS.CITY_UNKNOWN.type ? format(copy.unknown, { cities: named })
          : e.type === PROBLEMS.OFFER_CITY_REQUIRED.type ? copy.required
          : null;
        if (text) setMessage({ text, tone: 'danger' });
      }
    } finally {
      setBusy(false);
    }
  };

  const setMedia = async (assetIds: string[]) => {
    if (!offer) return;
    setBusy(true);
    try {
      setOffer(await merchantApi.setOfferMedia(offer.id, assetIds));
    } catch (e) {
      console.error('OfferEditor.setMedia', e instanceof ApiError ? e.problem : e);
    } finally {
      setBusy(false);
    }
  };

  const addMedia = async () => {
    if (!offer) return;
    const { denied, items, unsupported } = await pickMedia({ limit: 1, videos: true, quality: 0.6 });
    if (denied) return setMessage({ text: t.merchant.limits.permission, tone: 'danger' });
    const [item] = items;
    if (!item) {
      if (unsupported.length > 0) setMessage({ text: t.upload.unsupportedFormat, tone: 'danger' });
      return;
    }
    const check = checkPicked(item);
    if (check !== 'ok') {
      return setMessage({ text: check === 'video-too-large' ? t.merchant.limits.videoTooLarge : t.merchant.limits.imageTooLarge, tone: 'danger' });
    }
    setMessage(null);
    const asset = await upload.start(item, `${offer.title} ${offer.media.length + 1}`);
    if (asset) await setMedia([...offer.media.map((m) => m.assetId), asset.id]);
  };

  if (loading || !categories || standing === null) return <Loading />;
  // What the chips list: the cities this account may place an offer in, plus any the offer already holds that are
  // no longer on that list (a city removed since), ticked and marked so they can be moved off.
  const usable = standing === 'failed' ? [] : standing.filter((s) => s.status === 'authorised').map((s) => s.city);
  const usableIds = new Set(usable.map((c) => c.id));
  const lapsed = (offer?.cities ?? []).filter((c) => !usableIds.has(c.id));
  const readOnly = offer?.canEdit === false;
  const toggleCity = (id: string) => setCityIds((current) => (current.includes(id) ? current.filter((c) => c !== id) : [...current, id]));
  const canSave = form.title.trim() !== '' && form.categoryId !== '' && form.validFrom !== '' && form.validUntil !== '' &&
    cityIds.length > 0;
  const uploading = upload.state.phase === 'uploading' || upload.state.phase === 'processing';

  return (
    <FormScreen title={creating ? t.merchant.offers.new : t.merchant.offers.edit}>
      <Message text={message?.text} tone={message?.tone} />
      {readOnly ? <Message tone="info" text={t.merchant.offers.cities.readOnly} /> : null}
      {/* A read-only offer: the fields take no touch. The server refuses the change whatever the screen allows. */}
      <View style={styles.gapTwo} pointerEvents={readOnly ? 'none' : 'auto'}>
      <TextField label={t.merchant.offers.fieldTitle} value={form.title} maxLength={160} onChangeText={(v) => set('title', v)} />
      <TextField label={t.merchant.offers.fieldDescription} value={form.description} multiline maxLength={4000} onChangeText={(v) => set('description', v)} />

      <ThemedText type="smallBold">{t.merchant.offers.category}</ThemedText>
      <View style={styles.rowFlexWrapWrapGapTwo}>
        {categories.map((c) => (
          <Chip key={c.id} label={locale === 'de' ? c.nameDe : c.nameEn} selected={form.categoryId === c.id} onPress={() => set('categoryId', c.id)} />
        ))}
      </View>

      <ThemedText type="smallBold">{t.merchant.offers.kind}</ThemedText>
      <View style={styles.rowFlexWrapWrapGapTwo}>
        {NEW_OFFER_KINDS.map((k) => (
          <Chip key={k} label={t.merchant.offers.kinds[k]} selected={form.benefitKind === k} onPress={() => set('benefitKind', k)} />
        ))}
      </View>

      {!noValue ? (
        <>
          <TextField label={t.merchant.offers.value} value={form.benefitValue} keyboardType="decimal-pad" onChangeText={(v) => set('benefitValue', v)} />
          <TextField label={t.merchant.offers.regularPrice} value={form.regularPrice} keyboardType="number-pad" onChangeText={(v) => set('regularPrice', v)} />
          <TextField label={t.merchant.offers.memberPrice} value={form.memberPrice} keyboardType="number-pad" onChangeText={(v) => set('memberPrice', v)} />
        </>
      ) : null}

      <DatePartsField label={t.merchant.offers.validFrom} value={form.validFrom} onChange={(v) => set('validFrom', v)} />
      <DatePartsField label={t.merchant.offers.validUntil} value={form.validUntil} onChange={(v) => set('validUntil', v)} />
      <TextField label={t.merchant.offers.remaining} hint={t.merchant.offers.unlimitedHint} value={form.remaining} keyboardType="number-pad" onChangeText={(v) => set('remaining', v)} />
      <TextField label={t.merchant.offers.perPerson} hint={t.merchant.offers.unlimitedHint} value={form.perPerson} keyboardType="number-pad" onChangeText={(v) => set('perPerson', v)} />
      <TextField label={t.merchant.offers.conditions} value={form.conditions} multiline maxLength={2000} onChangeText={(v) => set('conditions', v)} />

      <ThemedText type="smallBold">{t.merchant.offers.cities.label}</ThemedText>
      <ThemedText type="small" themeColor="textSecondary">{t.merchant.offers.cities.hint}</ThemedText>
      {standing === 'failed' ? (
        <View style={styles.gapTwo}>
          <Message text={t.merchant.offers.cities.loadFailed} />
          <Button label={t.merchant.offers.cities.retry} variant="secondary" onPress={() => { setStanding(null); loadStanding(); }} />
        </View>
      ) : usable.length === 0 && lapsed.length === 0 ? (
        <View style={styles.gapTwo}>
          <ThemedText themeColor="textSecondary">{isOwner ? t.merchant.offers.cities.none : t.merchant.offers.cities.noneAssigned}</ThemedText>
          {isOwner ? <Button label={t.merchant.offers.cities.request} variant="secondary" onPress={() => router.push('/cities' as never)} /> : null}
        </View>
      ) : (
        <View style={styles.rowFlexWrapWrapGapTwo}>
          {[...usable, ...lapsed].map((c) => (
            <Chip
              key={c.id}
              multi
              label={usableIds.has(c.id) ? c.name : `${c.name} · ${t.merchant.offers.cities.lapsed}`}
              selected={cityIds.includes(c.id)}
              onPress={() => toggleCity(c.id)}
            />
          ))}
        </View>
      )}
      </View>
      {!readOnly ? <Button label={t.merchant.save} loading={busy} disabled={!canSave} onPress={() => void save()} /> : null}

      <ThemedText type="smallBold">{t.merchant.offers.media}</ThemedText>
      {!offer ? <ThemedText themeColor="textSecondary">{t.merchant.offers.saveFirst}</ThemedText> : (
        <View style={styles.gapTwo}>
          <ThemedText type="small" themeColor="textSecondary">{format(t.merchant.offers.mediaHint, { max: MAX_OFFER_MEDIA })}</ThemedText>
          {offer.media.map((item) => (
            <View key={item.assetId} style={styles.gapOne}>
              <OfferPicture item={item} />
              <Button label={t.merchant.galleryRemove} variant="secondary" disabled={busy || readOnly} onPress={() => {
                void setMedia(offer.media.filter((m) => m.assetId !== item.assetId).map((m) => m.assetId))
                  .then(() => merchantApi.deleteFile(item.assetId).catch(() => undefined));
              }} />
            </View>
          ))}
          <Button label={t.merchant.galleryAdd} variant="secondary" disabled={busy || readOnly || uploading || offer.media.length >= MAX_OFFER_MEDIA} onPress={() => void addMedia()} />
          <UploadProgress state={upload.state} label={t.merchant.offers.media} onCancel={upload.cancel} />
        </View>
      )}
    </FormScreen>
  );
}

/** City names from the organisation's standing, to name the ones a refusal is about. */
function offerCityNames(standing: OrganisationCity[] | 'failed' | null) {
  return (standing === 'failed' || standing === null ? [] : standing).map((s) => [s.city.id, s.city] as const);
}

const styles = StyleSheet.create({
  rowFlexWrapWrapGapTwo: { flexDirection: 'row', flexWrap: 'wrap', gap: Spacing.two },
  gapTwo: { gap: Spacing.two },
  gapOne: { gap: Spacing.one },
  width100pctRadius8: { width: '100%', borderRadius: 8 },
});
