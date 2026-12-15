import { router } from 'expo-router';
import { Pressable, StyleSheet, View } from 'react-native';

import type { QuotedPost } from '@gwc/contracts/threads';

import { MediaCarousel } from '@/components/media-carousel';
import { PostBody } from '@/components/post-body';
import { ThemedText } from '@/components/themed-text';
import { Spacing } from '@/constants/theme';
import { useThemedStyles, type AppTheme } from '@/hooks/use-themed-styles';
import { useTranslations } from '@/i18n';

/**
 * The quoted post inside a quote (US2). `unavailable` is a tombstone: the
 * server sends nothing of a quoted post that is no longer visible, so there is
 * nothing else this could show (SC-005).
 */
export function QuoteEmbed({ quoted }: { quoted: QuotedPost }) {
  const themed = useThemedStyles(makeStyles);
  const { t } = useTranslations();
  if (quoted.unavailable) {
    return <View style={themed.box}><ThemedText type="small" themeColor="textSecondary">{t.threads.unavailable}</ThemedText></View>;
  }
  const { post } = quoted;
  return (
    <Pressable style={themed.box} onPress={() => router.push({ pathname: '/threads/[id]', params: { id: post.id } })}>
      <ThemedText type="smallBold">
        {post.author.displayName ?? '—'}{post.author.handle ? `  @${post.author.handle}` : ''}
      </ThemedText>
      <PostBody body={post.body} mentions={post.mentions} />
      {/* ownRatio: a quoted post's video is a Threads video too (feature 051, US9). */}
      <MediaCarousel media={post.media} inset={Spacing.three * 2 + Spacing.two * 2 + 2} ownRatio />
    </Pressable>
  );
}

const makeStyles = (theme: AppTheme) =>
  StyleSheet.create({
    box: { borderWidth: 1, borderColor: theme.border, borderRadius: 12, padding: Spacing.two, gap: Spacing.one },
  });
