import { StyleSheet, useWindowDimensions, View as RNView } from 'react-native';
import Ionicons from '@/components/Icon';

import { RecipeHero } from '@/components/RecipeHero';
import { RecipeDetailScroll } from '@/components/RecipeDetailChrome';
import { Skeleton } from '@/components/Skeleton';
import { Text, useColors } from '@/components/Themed';
import { fontFamily, fontSize, fontWeight, layout, radius, spacing } from '@/constants/Colors';
import type { RecipePreview } from '@/lib/recipePreview';
import { recipeFacts } from '@/lib/recipeDetailPresentation';

/**
 * Cold-load view for a recipe already seen in a list: the photo, title and
 * summary appear at once, with the body as a skeleton. It offers no recipe
 * actions; those appear only once the full recipe (and its ownership) loads.
 */
export function RecipeDetailPreview({ preview }: { preview: RecipePreview }) {
  const colors = useColors();
  const { width } = useWindowDimensions();
  const scaleFontSize = (size: number) => size; // Shared Text applies the app preference.
  const sourceUrl = preview.sourceUrl ?? '';
  const facts = recipeFacts(preview.servings ?? null, { total: preview.totalTime });

  return (
    <RecipeDetailScroll
      title={preview.title}
      expectHero={Boolean(preview.thumbnailUrl?.trim())}
      contentContainerStyle={styles.scrollContent}
      hero={<RecipeHero
        photoOnly
        recipeTitle={preview.title}
        sourceUrl={sourceUrl}
        thumbnailUrl={preview.thumbnailUrl}
        onOpenSource={() => {}}
        interactive={false}
      />}
    >
      <RNView style={styles.content}>
        <Text
          accessibilityRole="header"
          fitWidth={width - layout.margin * 2}
          style={[styles.title, { color: colors.text, fontSize: scaleFontSize(28), lineHeight: scaleFontSize(34) }]}
        >
          {preview.title}
        </Text>
        {facts.length > 0 && (
          <RNView style={styles.metaRow}>
            {facts.map((fact) => (
              <RNView key={fact.label} style={[styles.metaItem, { backgroundColor: colors.chipBackground, borderColor: colors.chipBorder }]}>
                <Ionicons name={fact.icon} size={16} color={colors.chipForeground} />
                <Text style={[styles.metaLabel, { color: colors.chipForeground }]}>
                  <Text style={[styles.metaValue, { color: colors.chipForeground }]}>{fact.value}</Text>{` ${fact.label}`}
                </Text>
              </RNView>
            ))}
          </RNView>
        )}
        <RNView
          accessible
          accessibilityLabel="Loading recipe details"
          accessibilityState={{ busy: true }}
          style={styles.body}
        >
          <RNView style={styles.tabRow}>
            {[96, 72, 92].map((width) => (
              <Skeleton key={width} width={width} height={36} borderRadius={radius.full} />
            ))}
          </RNView>
          {['70%', '55%', '80%', '62%', '48%', '74%'].map((width, index) => (
            <RNView key={index} style={styles.lineRow}>
              <Skeleton width={20} height={20} borderRadius={radius.full} />
              <Skeleton width={width} height={16} />
            </RNView>
          ))}
        </RNView>
      </RNView>
    </RecipeDetailScroll>
  );
}

const styles = StyleSheet.create({
  scrollContent: { flexGrow: 1 },
  content: { padding: spacing.md },
  title: { fontSize: fontSize.xxl, fontFamily: fontFamily.display, marginBottom: spacing.md },
  metaRow: { flexDirection: 'row', flexWrap: 'wrap', columnGap: 8, rowGap: 8, marginTop: spacing.md, marginBottom: spacing.md },
  metaItem: { flexDirection: 'row', alignItems: 'center', gap: 5, paddingHorizontal: 10, paddingVertical: 5, borderRadius: 10, borderWidth: 1 },
  metaValue: { fontWeight: fontWeight.semibold },
  metaLabel: { flexShrink: 1, fontSize: 14, lineHeight: 19 },
  body: { marginTop: spacing.md, gap: spacing.md },
  tabRow: { flexDirection: 'row', gap: spacing.sm, marginBottom: spacing.sm },
  lineRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.md },
});
