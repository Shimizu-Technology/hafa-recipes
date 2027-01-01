import { useContext, type ReactNode } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, View, useWindowDimensions } from 'react-native';
import Ionicons from '@/components/Icon';
import { Text, TextScaleContext, useColors } from '@/components/Themed';
import type { macrosAtAGlance } from '@/lib/nutritionPresentation';
import { radius } from '@/constants/Colors';

type Props = {
  macros: ReturnType<typeof macrosAtAGlance>;
  expanded: boolean;
  onToggle: () => void;
  /** On your own recipe without nutrition: asks for an estimate. */
  onEstimate?: () => void;
  busy?: boolean;
  error?: string | null;
  /** The full panel, in the same card, while it's open. */
  children?: ReactNode;
};

/** Calories, protein, carbs and fat before the ingredients. A tap opens the full panel under them, in the same card. */
export function RecipeMacros({ macros, expanded, onToggle, onEstimate, busy = false, error, children }: Props) {
  const colors = useColors();
  const { width, fontScale } = useWindowDimensions();
  const textScale = useContext(TextScaleContext);
  if (!macros) {
    if (!onEstimate) return null;
    return <View style={styles.none}>
      <Pressable onPress={onEstimate} disabled={busy} accessibilityRole="button" accessibilityLabel="Estimate nutrition"
        accessibilityState={{ disabled: busy, busy }} style={({ pressed }) => [styles.estimate, pressed && styles.pressed]}>
        {busy ? <ActivityIndicator size="small" color={colors.actionText} /> : <Ionicons name="nutrition-outline" size={20} color={colors.actionText} />}
        <Text style={[styles.estimateText, { color: colors.actionText }]}>{busy ? 'Estimating nutrition…' : 'Estimate nutrition'}</Text>
      </Pressable>
      {error ? <Text accessibilityRole="alert" style={[styles.caption, { color: colors.error }]}>{error}</Text> : null}
    </View>;
  }
  // Two rows of two once four no longer fit side by side.
  const scale = fontScale * textScale;
  const wide = scale < 1.35;
  // "Calories" is about 54 points wide at normal size; once half the card can't hold it, each gets its own line.
  const lines = (width - 72) / 2 < 54 * scale;
  const spoken = macros.values.map(({ key, label, value, unit }) => `${label} ${value.replace('<1', 'under 1')}${key === 'calories' ? '' : unit === 'g' ? ' grams' : ` ${unit}`}`).join(', ');
  return <View style={[styles.card, { backgroundColor: colors.backgroundElevated, borderColor: colors.border }]}>
    <Pressable onPress={onToggle} accessibilityRole="button" accessibilityLabel={spoken ? `Nutrition, ${macros.caption.replace(' · ', ', ')}. ${spoken}` : macros.caption}
      accessibilityHint={expanded ? 'Hides the full nutrition' : 'Shows the full nutrition'} accessibilityState={{ expanded }}
      style={({ pressed }) => [styles.summary, pressed && styles.pressed]}>
      {macros.values.length > 0 && <View style={styles.values}>
        {macros.values.map(({ key, label, value, unit }) => <View key={key} style={lines ? styles.line : { flexBasis: wide ? 0 : '45%', flexGrow: 1 }}>
          <Text style={[styles.value, { color: colors.text }]}>{value}{key === 'calories' ? '' : `\u00A0${unit}`}</Text>
          <Text style={[styles.label, { color: colors.textSecondary }]}>{label}</Text>
        </View>)}
      </View>}
      <View style={styles.captionRow}>
        <Text style={[styles.caption, styles.fill, { color: macros.outOfDate ? colors.warning : colors.textSecondary }]}>{macros.caption}</Text>
        <Ionicons name={expanded ? 'chevron-up' : 'chevron-down'} size={18} color={colors.textMuted} />
      </View>
    </Pressable>
    {expanded && <View style={[styles.panel, { borderTopColor: colors.hairline }]}>{children}</View>}
  </View>;
}

const styles = StyleSheet.create({
  card: { borderRadius: radius.md, borderWidth: StyleSheet.hairlineWidth, marginBottom: 12, overflow: 'hidden' },
  summary: { paddingHorizontal: 16, paddingTop: 12, paddingBottom: 10, gap: 6, minHeight: 44, justifyContent: 'center' },
  values: { flexDirection: 'row', flexWrap: 'wrap', columnGap: 8, rowGap: 8 },
  line: { width: '100%', flexDirection: 'row', flexWrap: 'wrap', alignItems: 'baseline', columnGap: 8 },
  value: { fontSize: 20, lineHeight: 26, fontWeight: '600', fontVariant: ['tabular-nums'] },
  label: { fontSize: 13, lineHeight: 18 },
  captionRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  caption: { fontSize: 13, lineHeight: 18 },
  fill: { flex: 1 },
  panel: { borderTopWidth: StyleSheet.hairlineWidth, paddingHorizontal: 16, paddingTop: 12 },
  none: { marginBottom: 4 },
  estimate: { minHeight: 44, flexDirection: 'row', alignItems: 'center', gap: 8, alignSelf: 'flex-start' },
  estimateText: { fontSize: 15, lineHeight: 20, fontWeight: '600', flexShrink: 1 },
  pressed: { opacity: 0.7 },
});
