import { ScrollView, StyleSheet, View } from 'react-native';
import { LinearGradient } from 'expo-linear-gradient';
import Ionicons from '@/components/Icon';
import { LIST_HEADER_TEXT_SCALE, Text, useColors } from '@/components/Themed';
import { MIN_TOUCH, touchInset } from '@/components/chrome/touch';
import { PressScale } from '@/components/chrome/motion';
import { layout } from '@/constants/Colors';

type IconName = React.ComponentProps<typeof Ionicons>['name'];

export const CHIP_HEIGHT = 34;

/**
 * A 34pt filter/status chip: a hairline outline at rest and an ink fill when selected, so the accent
 * stays on primary actions. An alert is a neutral chip with a small red dot, not a red chip.
 */
export function Chip({ label, onPress, selected, icon, tone = 'default', accessibilityLabel, accessibilityRole = 'button', testID }: {
  label: string;
  onPress: () => void;
  /** Present for on/off filters; omit for chips that navigate. */
  selected?: boolean;
  icon?: IconName;
  tone?: 'default' | 'alert';
  accessibilityLabel?: string;
  /** 'radio' when the row is a choice of one. */
  accessibilityRole?: 'button' | 'radio';
  testID?: string;
}) {
  const colors = useColors();
  const color = selected ? colors.onInk : colors.text;
  return <PressScale onPress={onPress} accessibilityRole={accessibilityRole} accessibilityLabel={accessibilityLabel ?? label} testID={testID}
    accessibilityState={selected === undefined ? undefined : accessibilityRole === 'radio' ? { selected, checked: selected } : { selected }}
    style={styles.target}>
    {/* The border stays when selected (in the fill colour), so the chip keeps its width (UI-07). */}
    <View style={[styles.chip, selected ? { backgroundColor: colors.ink, borderColor: colors.ink } : { borderColor: colors.border }]}>
      {tone === 'alert' && !selected && <View style={[styles.alertDot, { backgroundColor: colors.error }]} />}
      {icon && !(tone === 'alert' && !selected) && <Ionicons name={icon} size={16} color={selected ? color : colors.textSecondary} />}
      {/* Capped below the large title so controls over a list never outgrow the screen heading. */}
      <Text maxFontSizeMultiplier={LIST_HEADER_TEXT_SCALE} style={[styles.label, { color }]}>{label}</Text>
    </View>
  </PressScale>;
}

/** A chip row: horizontally scrolling by default, or wrapping across lines when `wrap` is set. */
export function ChipRow({ children, accessibilityLabel, wrap = false }: { children: React.ReactNode; accessibilityLabel?: string; wrap?: boolean }) {
  const colors = useColors();
  if (wrap) {
    return <View style={styles.wrappedRow} accessibilityLabel={accessibilityLabel}>{children}</View>;
  }
  return <View style={styles.rowWrap} accessibilityLabel={accessibilityLabel}>
    <ScrollView horizontal showsHorizontalScrollIndicator={false} style={styles.scroll} contentContainerStyle={styles.row}>{children}</ScrollView>
    <LinearGradient pointerEvents="none" colors={[`${colors.background}00`, colors.background]} start={{ x: 0, y: 0 }} end={{ x: 1, y: 0 }} style={styles.fade} />
  </View>;
}

const styles = StyleSheet.create({
  // The room above and below keeps rows apart when large text makes the chips taller than the touch target.
  target: { minHeight: MIN_TOUCH, paddingVertical: touchInset(CHIP_HEIGHT), maxWidth: '100%', justifyContent: 'center' },
  chip: { minHeight: CHIP_HEIGHT, maxWidth: '100%', borderRadius: 10, borderWidth: 1, paddingHorizontal: 14, paddingVertical: 4, flexDirection: 'row', alignItems: 'center', gap: 6 },
  label: { flexShrink: 1, fontSize: 15, lineHeight: 20, fontWeight: '500' },
  rowWrap: { marginHorizontal: -layout.margin, marginTop: -touchInset(CHIP_HEIGHT), marginBottom: 12 - touchInset(CHIP_HEIGHT) },
  wrappedRow: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: 8, marginTop: -touchInset(CHIP_HEIGHT), marginBottom: 12 - touchInset(CHIP_HEIGHT) },
  scroll: { flexGrow: 0 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: layout.margin },
  alertDot: { width: 8, height: 8, borderRadius: 4 },
  fade: { position: 'absolute', top: 0, bottom: 0, right: 0, width: 24 },
});
