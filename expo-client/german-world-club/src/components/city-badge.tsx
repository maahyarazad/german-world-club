import { StyleSheet, View } from 'react-native';

import type { CityRef } from '@gwc/contracts/cities';

import { ThemedText } from '@/components/themed-text';
import { Spacing } from '@/constants/theme';
import { useThemedStyles, type AppTheme } from '@/hooks/use-themed-styles';

/**
 * Where something belongs (feature 050): `Name, Country` as a small tag, one per city.
 *
 * A post and a listing have one city; a store offer may have several, and all are shown,
 * wrapped, never cut down to the first (a Member deciding whether an offer is for them needs
 * the whole list, and the app has the room). City names are catalogue data and are not
 * translated. Content that pre-dates the feature has no city and draws nothing.
 */
export function CityBadge({ cities }: { cities: readonly CityRef[] }) {
  const themed = useThemedStyles(makeStyles);
  if (cities.length === 0) return null;
  return (
    <View style={styles.wrap} accessibilityRole="text">
      {cities.map((city) => (
        <View key={city.id} style={[styles.tag, themed.tagBackground]}>
          <ThemedText type="small" themeColor="textSecondary">{`${city.name}, ${city.countryName}`}</ThemedText>
        </View>
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { flexDirection: 'row', flexWrap: 'wrap', gap: Spacing.one },
  tag: { borderRadius: 6, paddingHorizontal: Spacing.two, paddingVertical: Spacing.half },
});

const makeStyles = (theme: AppTheme) =>
  StyleSheet.create({
    tagBackground: { backgroundColor: theme.backgroundElement },
  });
