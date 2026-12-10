import { router } from 'expo-router';
import { useEffect, useState } from 'react';
import { View, StyleSheet } from 'react-native';

import type { Listing } from '@gwc/contracts/marketplace';
import type { MediaItem } from '@gwc/contracts/media';

import { ApiError } from '@/api/client';
import { marketplaceApi } from '@/api/endpoints';
import { MediaCarousel } from '@/components/media-carousel';
import { ThemedText } from '@/components/themed-text';
import { Button, FormScreen, Loading } from '@/components/ui';
import { Spacing } from '@/constants/theme';
import { useTranslations } from '@/i18n';
import { CityBadge } from '@/components/city-badge';
import { useSession } from '@/session/session';

/**
 * A marketplace listing, read-only. Opened from the Marketplace tab (feature 017),
 * which is also where a listing notification lands (feature 011) now that Activity
 * has no screen of its own for it. No edit actions. Feature 020 adds "Send request" — not on the
 * member's own listing, and only when the listing can be contacted; the server
 * decides regardless.
 * A listing that is gone, hidden or not the member's to see answers 404 and
 * stays on the spinner rather than showing a stale copy.
 */
export function ListingDetail({ id }: { id: string }) {
  const { t, format, formatMoney } = useTranslations();
  const [listing, setListing] = useState<Listing | null>(null);
  const { state } = useSession();
  const memberId = state.status === 'member' ? state.principal.id : null;

  useEffect(() => {
    marketplaceApi.listing(id).then(setListing, (e) => console.error('ListingDetail.load', e instanceof ApiError ? e.problem : e));
  }, [id]);

  if (!listing) return <Loading />;

  // The server sends each listing photo as a delivered MediaItem (derivatives
  // only), while `Listing.media` in @gwc/contracts still names the older
  // ListingMedia shape. The cast is the one place that drift is crossed; the
  // contract should be corrected rather than a local type declared here.
  const media = listing.media as unknown as readonly MediaItem[];
  const priceMinor = listing.details.price_minor;
  const currency = listing.details.currency;
  const price = typeof priceMinor === 'number' && typeof currency === 'string' ? formatMoney(priceMinor, currency) : null;

  return (
    <FormScreen title={listing.title}>
      {media.length > 0 ? <MediaCarousel media={media} /> : null}
      {price ? (
        <View style={styles.gapOne}>
          <ThemedText type="smallBold">{t.listing.price}</ThemedText>
          <ThemedText type="subtitle">{price}</ThemedText>
        </View>
      ) : null}
      {listing.city ? <CityBadge cities={[listing.city]} /> : null}
      <ThemedText>{listing.body}</ThemedText>
      {listing.owner?.displayName ? (
        <ThemedText type="small" themeColor="textSecondary">{format(t.listing.by, { name: listing.owner.displayName })}</ThemedText>
      ) : null}
      {memberId && listing.owner?.id !== memberId && listing.contact?.available ? (
        <Button label={t.requests.send} onPress={() => router.push(`/marketplace/request/${listing.id}`)} />
      ) : null}
    </FormScreen>
  );
}

const styles = StyleSheet.create({
  gapOne: { gap: Spacing.one },
});
