import { useContext } from 'react';
import { StyleSheet, useWindowDimensions, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { ScalePressable } from '@/components/Animated';
import Ionicons from '@/components/Icon';
import { PINNED_TEXT_SCALE, Text, TextScaleContext, useColors } from '@/components/Themed';
import { layout, radius, spacing } from '@/constants/Colors';

type Props = {
  /** "Start cooking", or "Add instructions" on your own recipe without steps. */
  primary?: { title: string; onPress: () => void };
  /** For a recipe that isn't yours. */
  save?: { saved: boolean; busy: boolean; onPress: () => void };
  /** Chat about this recipe. It sits here, not over the page, so it never covers an ingredient. */
  onAsk: () => void;
};

/** The recipe page's main actions, pinned under the scroll so they are in reach from any section. */
export function RecipeCookBar({ primary, save, onAsk }: Props) {
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const { width, fontScale } = useWindowDimensions();
  const textScale = useContext(TextScaleContext);
  const scale = Math.min(fontScale * textScale, PINNED_TEXT_SCALE);
  // With all three, larger text or a narrow phone leaves the bookmark and sparkles as icons, so "Start cooking" keeps its room.
  const iconOnly = Boolean(primary) && width < (save ? 176 + 184 * scale : 120 + 165 * scale);
  return <View style={[styles.bar, { backgroundColor: colors.background, borderTopColor: colors.hairline, paddingBottom: Math.max(insets.bottom, spacing.sm) }]}>
    {save && <ScalePressable onPress={save.onPress} disabled={save.busy} accessibilityRole="button"
      accessibilityLabel={save.saved ? 'Saved. Remove from your library' : 'Save recipe'}
      accessibilityState={{ selected: save.saved, disabled: save.busy, busy: save.busy }}
      style={[styles.button, styles.save, !primary && styles.fill, { backgroundColor: colors.backgroundElevated, borderColor: colors.border }]}>
      <Ionicons name={save.saved ? 'bookmark' : 'bookmark-outline'} size={20} color={colors.text} />
      {/* The wider word sets the width, so nothing moves when it changes. */}
      {!iconOnly && <View>
        <Text accessible={false} numberOfLines={1} maxFontSizeMultiplier={PINNED_TEXT_SCALE} style={[styles.label, { color: colors.text }, !save.saved && styles.hidden]}>Saved</Text>
        {!save.saved && <Text numberOfLines={1} maxFontSizeMultiplier={PINNED_TEXT_SCALE} style={[styles.label, styles.over, { color: colors.text }]}>Save</Text>}
      </View>}
    </ScalePressable>}
    {primary && <ScalePressable onPress={primary.onPress} accessibilityRole="button" accessibilityLabel={primary.title}
      style={[styles.button, styles.fill, { backgroundColor: colors.tint }]}>
      <Text numberOfLines={2} maxFontSizeMultiplier={PINNED_TEXT_SCALE} style={[styles.label, styles.primaryLabel, { color: colors.onTint }]}>{primary.title}</Text>
    </ScalePressable>}
    <AskBarButton onPress={onAsk} iconOnly={iconOnly} fill={!primary} accessibilityLabel="Ask Håfa about this recipe" />
  </View>;
}

/** Ask Håfa beside a screen's main button, on a recipe and on Plan. */
export function AskBarButton({ onPress, iconOnly = false, fill = false, accessibilityLabel = 'Ask Håfa' }: {
  onPress: () => void; iconOnly?: boolean; fill?: boolean; accessibilityLabel?: string;
}) {
  const colors = useColors();
  return <ScalePressable onPress={onPress} accessibilityRole="button" accessibilityLabel={accessibilityLabel}
    accessibilityHint="Opens the cooking chat"
    style={[styles.button, styles.save, fill && styles.fill, { backgroundColor: colors.backgroundElevated, borderColor: colors.border }]}>
    <Ionicons name="sparkles" size={20} color={colors.actionText} />
    {!iconOnly && <Text numberOfLines={1} maxFontSizeMultiplier={PINNED_TEXT_SCALE} style={[styles.label, { color: colors.text }]}>Ask</Text>}
  </ScalePressable>;
}

const styles = StyleSheet.create({
  bar: { flexDirection: 'row', gap: 8, paddingHorizontal: layout.margin, paddingTop: 8, borderTopWidth: StyleSheet.hairlineWidth },
  button: { minHeight: 52, borderRadius: radius.md, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8, paddingHorizontal: 12, paddingVertical: 8 },
  save: { borderWidth: StyleSheet.hairlineWidth, minWidth: 52 },
  fill: { flex: 1 },
  label: { fontSize: 17, lineHeight: 24, fontWeight: '600' },
  // Two lines before smaller words: a shrunk "Add instructions" was the hardest thing on the page to read.
  primaryLabel: { flexShrink: 1, textAlign: 'center' },
  hidden: { opacity: 0 },
  over: { position: 'absolute', left: 0 },
});
