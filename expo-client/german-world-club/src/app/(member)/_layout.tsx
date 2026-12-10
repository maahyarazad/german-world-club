import { NativeTabs } from 'expo-router/unstable-native-tabs';
import { Platform, StyleSheet } from 'react-native';

import { useTheme } from '@/hooks/use-theme';
import { useThemedStyles, type AppTheme } from '@/hooks/use-themed-styles';
import { OwnCityProvider } from '@/hooks/use-own-city';
import { useUnread } from '@/hooks/use-unread';
import { useTranslations } from '@/i18n';

/**
 * An approved member: the Phase 1 functions as native tabs (§ "Core Server
 * Functions and Identities"), plus Offers (035). Activity (010) is reached from
 * Profile. Each tab is its own
 * stack, so moving between tabs keeps your place in each.
 *
 * Marketplace (008 US6, built in feature 017) sits beside Threads, as on the
 * web. That makes five tabs — the most a Material bottom bar holds — so the
 * next top-level function needs a home other than a sixth tab.
 */
export default function MemberTabs() {
  const theme = useTheme();
  const { t } = useTranslations();
  const unread = useUnread();
  const themed = useThemedStyles(makeStyles);
  // Feature 034: on Android an inactive tab's icon and label fall back to a Material
  // system colour that follows the phone's theme, not ours, so in the app's dark theme
  // they were drawn nearly the colour of the bar and only the selected tab showed. Setting
  // the inactive colours from our own tokens fixes it. Android only: iOS already renders
  // these tabs correctly and must not change.
  const androidColors =
    Platform.OS === 'android'
      ? {
          iconColor: { default: theme.textSecondary, selected: theme.tint },
          labelStyle: { default: themed.labelInactive, selected: themed.labelSelected },
        }
      : { labelStyle: { selected: themed.labelSelected } };
  return (
    <OwnCityProvider>
    <NativeTabs
      backgroundColor={theme.background}
      indicatorColor={theme.backgroundSelected}
      {...androidColors}>
      <NativeTabs.Trigger name="threads">
        <NativeTabs.Trigger.Label>{t.tabs.threads}</NativeTabs.Trigger.Label>
        <NativeTabs.Trigger.Icon sf={{ default: 'bubble.left.and.bubble.right', selected: 'bubble.left.and.bubble.right.fill' }} md="forum" />
      </NativeTabs.Trigger>
      <NativeTabs.Trigger name="marketplace">
        <NativeTabs.Trigger.Label>{t.tabs.marketplace}</NativeTabs.Trigger.Label>
        <NativeTabs.Trigger.Icon sf={{ default: 'bag', selected: 'bag.fill' }} md="storefront" />
      </NativeTabs.Trigger>
      <NativeTabs.Trigger name="offers">
        <NativeTabs.Trigger.Label>{t.tabs.offers}</NativeTabs.Trigger.Label>
        <NativeTabs.Trigger.Icon sf={{ default: 'tag', selected: 'tag.fill' }} md="sell" />
      </NativeTabs.Trigger>
      <NativeTabs.Trigger name="events">
        <NativeTabs.Trigger.Label>{t.tabs.events}</NativeTabs.Trigger.Label>
        <NativeTabs.Trigger.Icon sf={{ default: 'calendar', selected: 'calendar' }} md="event" />
      </NativeTabs.Trigger>
      <NativeTabs.Trigger name="profile">
        <NativeTabs.Trigger.Label>{t.tabs.profile}</NativeTabs.Trigger.Label>
        <NativeTabs.Trigger.Icon sf={{ default: 'person.crop.circle', selected: 'person.crop.circle.fill' }} md="account_circle" />
        {/* Activity lives under Profile now, so its unread count badges this tab. */}
        <NativeTabs.Trigger.Badge hidden={unread === 0}>{unread > 99 ? '99+' : String(unread)}</NativeTabs.Trigger.Badge>
      </NativeTabs.Trigger>
    </NativeTabs>
    </OwnCityProvider>
  );
}

const makeStyles = (theme: AppTheme) =>
  StyleSheet.create({
    labelInactive: { color: theme.textSecondary },
    labelSelected: { color: theme.tint },
  });
