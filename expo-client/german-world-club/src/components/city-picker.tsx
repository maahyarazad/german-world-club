import { useMemo, useState } from 'react';
import { FlashList } from '@shopify/flash-list';
import { Pressable, StyleSheet, View } from 'react-native';

import { groupCitiesByRegion, matchesCity } from '@gwc/contracts/cities';
import type { City } from '@gwc/contracts/cities';

import { ThemedText } from '@/components/themed-text';
import { TextField } from '@/components/ui';
import { Spacing } from '@/constants/theme';
import { useTranslations } from '@/i18n';
import { useThemedStyles, type AppTheme } from '@/hooks/use-themed-styles';

/**
 * The club's city list, searchable and grouped by region (feature 050), modelled on
 * `country-picker.tsx`.
 *
 * The search box sits OUTSIDE the list and the list is never swapped for a loader around it:
 * a text field that unmounts on a keystroke loses focus and closes the keyboard (the offers
 * search rule). What matches, and how the regions are ordered, is `@gwc/contracts/cities`,
 * the same functions the web console's picker uses. It decides nothing about what is allowed:
 * a city in `disabledIds` is shown in its place and cannot be chosen.
 *
 * One component, two modes. Single (the default: `selected` and `onSelect`) is the Member's first
 * choice and swap, a radio list. Multi (`mode="multi"`, `selectedIds` and `onToggle`) is an Owner
 * asking for several cities at once, a checkbox list like the web console's. The picker only reports
 * a press; the parent keeps the selection, and the search text lives here, so a city ticked before
 * searching is still ticked after it.
 *
 * The parent must give it a bounded height (a `flex: 1` area, never a ScrollView): a list
 * inside a scrolling form would render every row at once.
 */
type Row =
  | { kind: 'header'; key: string; region: City['region'] }
  | { kind: 'city'; key: string; city: City };

type Shared = {
  cities: readonly City[];
  disabledIds?: ReadonlySet<string>;
};

export type CityPickerProps =
  | (Shared & { mode?: 'single'; selected?: string | null; onSelect: (city: City) => void })
  | (Shared & { mode: 'multi'; selectedIds: readonly string[]; onToggle: (city: City) => void });

export function CityPicker(props: CityPickerProps) {
  const { cities, disabledIds } = props;
  const themed = useThemedStyles(makeStyles);
  const { t, locale } = useTranslations();
  const [query, setQuery] = useState('');

  const multi = props.mode === 'multi';
  const selectedIds = props.mode === 'multi' ? props.selectedIds : undefined;
  const selected = props.mode === 'multi' ? undefined : props.selected;
  // One set for the whole list, so a row asks "am I ticked?" in constant time.
  const chosen = useMemo<ReadonlySet<string>>(
    () => new Set(selectedIds ?? (selected ? [selected] : [])),
    [selectedIds, selected],
  );

  const rows = useMemo<Row[]>(
    () => groupCitiesByRegion(cities.filter((city) => matchesCity(city, query))).flatMap(({ region, cities: inRegion }) => [
      { kind: 'header', key: `region:${region}`, region } as const,
      ...inRegion.map((city) => ({ kind: 'city', key: city.id, city }) as const),
    ]),
    [cities, query],
  );

  return (
    <View style={styles.flex1}>
      <TextField
        label={t.city.search}
        value={query}
        onChangeText={setQuery}
        autoCorrect={false}
        autoCapitalize="none"
      />
      <FlashList
        data={rows}
        // Rows read the selection and the language, which are not in `data`; without this a pick would not repaint.
        extraData={`${[...chosen].join(',')}:${locale}`}
        keyExtractor={(row) => row.key}
        getItemType={(row) => row.kind}
        keyboardShouldPersistTaps="handled"
        ListEmptyComponent={<ThemedText themeColor="textSecondary" style={styles.empty}>{t.city.noMatches}</ThemedText>}
        renderItem={({ item }) => {
          if (item.kind === 'header') {
            return (
              <ThemedText type="smallBold" themeColor="textSecondary" style={styles.header} accessibilityRole="header">
                {t.city.region[item.region]}
              </ThemedText>
            );
          }
          const { city } = item;
          const disabled = disabledIds?.has(city.id) === true;
          const isSelected = chosen.has(city.id);
          return (
            <Pressable
              accessibilityRole={multi ? 'checkbox' : 'radio'}
              accessibilityState={multi ? { checked: isSelected, disabled } : { selected: isSelected, disabled }}
              disabled={disabled}
              onPress={() => (props.mode === 'multi' ? props.onToggle(city) : props.onSelect(city))}
              style={[styles.row, themed.borderColorBorder, isSelected && themed.bgBackgroundSelected, disabled && styles.disabled]}>
              <ThemedText style={styles.flex1}>
                {city.name}
                <ThemedText themeColor="textSecondary">{`, ${city.countryName}`}</ThemedText>
              </ThemedText>
              {isSelected ? <ThemedText style={themed.colorTint}>✓</ThemedText> : null}
            </Pressable>
          );
        }}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  flex1: { flex: 1, gap: Spacing.two },
  header: { paddingTop: Spacing.three, paddingBottom: Spacing.one, paddingHorizontal: Spacing.two },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingVertical: 14,
    paddingHorizontal: Spacing.two,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  disabled: { opacity: 0.5 },
  empty: { paddingVertical: Spacing.three, paddingHorizontal: Spacing.two },
});

const makeStyles = (theme: AppTheme) =>
  StyleSheet.create({
    borderColorBorder: { borderColor: theme.border },
    colorTint: { color: theme.tint },
    bgBackgroundSelected: { backgroundColor: theme.backgroundSelected },
  });
