import { useContext } from 'react';
import { StyleSheet, useWindowDimensions, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { ScalePressable } from '@/components/Animated';
import Ionicons from '@/components/Icon';
import { Text, TextScaleContext, useColors } from '@/components/Themed';
import { layout, radius, spacing } from '@/constants/Colors';

/** A pinned bar stays one line at every text size, like the system's own bars. */
const MAX_TEXT_SCALE = 1.6;

type Props = {
  /** "Start cooking", or "Add instructions" on your own recipe without steps. */
  primary?: { title: string; onPress: () => void };
  /** For a recipe that isn't yours. */
  save?: { saved: boolean; busy: boolean; onPress: () => void };
};

/** The recipe page's main actions, pinned under the scroll so they are in reach from any section. */
export function RecipeCookBar({ primary, save }: Props) {
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const { width, fontScale } = useWindowDimensions();
  const textScale = useContext(TextScaleContext);
  if (!primary && !save) return null;
  // On the narrowest phones with larger text, the bookmark alone leaves "Start cooking" its room.
  const iconOnly = Boolean(primary) && width < 360 && fontScale * textScale >= 1.2;
  return <View style={[styles.bar, { backgroundColor: colors.background, borderTopColor: colors.hairline, paddingBottom: Math.max(insets.bottom, spacing.sm) }]}>
    {save && <ScalePressable onPress={save.onPress} disabled={save.busy} accessibilityRole="button"
      accessibilityLabel={save.saved ? 'Saved. Remove from your library' : 'Save recipe'}
      accessibilityState={{ selected: save.saved, disabled: save.busy, busy: save.busy }}
      style={[styles.button, styles.save, !primary && styles.fill, { backgroundColor: colors.backgroundElevated, borderColor: colors.border }]}>
      <Ionicons name={save.saved ? 'bookmark' : 'bookmark-outline'} size={20} color={colors.text} />
      {/* The wider word sets the width, so nothing moves when it changes. */}
      {!iconOnly && <View>
        <Text accessible={false} numberOfLines={1} maxFontSizeMultiplier={MAX_TEXT_SCALE} style={[styles.label, { color: colors.text }, !save.saved && styles.hidden]}>Saved</Text>
        {!save.saved && <Text numberOfLines={1} maxFontSizeMultiplier={MAX_TEXT_SCALE} style={[styles.label, styles.over, { color: colors.text }]}>Save</Text>}
      </View>}
    </ScalePressable>}
    {primary && <ScalePressable onPress={primary.onPress} accessibilityRole="button" accessibilityLabel={primary.title}
      style={[styles.button, styles.fill, { backgroundColor: colors.tint }]}>
      <Text numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.6} maxFontSizeMultiplier={MAX_TEXT_SCALE} style={[styles.label, { color: colors.onTint }]}>{primary.title}</Text>
    </ScalePressable>}
  </View>;
}

const styles = StyleSheet.create({
  bar: { flexDirection: 'row', gap: 8, paddingHorizontal: layout.margin, paddingTop: 8, borderTopWidth: StyleSheet.hairlineWidth },
  button: { minHeight: 52, borderRadius: radius.md, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8, paddingHorizontal: 12, paddingVertical: 8 },
  save: { borderWidth: StyleSheet.hairlineWidth },
  fill: { flex: 1 },
  label: { fontSize: 17, lineHeight: 24, fontWeight: '600' },
  hidden: { opacity: 0 },
  over: { position: 'absolute', left: 0 },
});
