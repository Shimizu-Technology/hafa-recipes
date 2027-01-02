import { useContext, useRef } from 'react';
import { StyleSheet, TouchableOpacity, useWindowDimensions, View } from 'react-native';
import Ionicons from '@/components/Icon';
import { Text, TextScaleContext, useColors } from '@/components/Themed';
import { iconSize } from '@/lib/largeText';
import { plannedLabel, plannedUnscaled, servingsLabel } from '@/lib/servingsNote';

type Props = {
  /** What the amounts on the page are for. */
  servings: number;
  /** What the recipe says it makes, or null when it doesn't say and can't be scaled. */
  written: number | null;
  /** The servings of the planned meal this was opened from. */
  planned: number | null;
  open: boolean;
  onChange: (servings: number) => void;
  onReset: () => void;
};

/** The servings the page is showing: the Scale control while it's open, and otherwise a line whenever they aren't the recipe's own. */
export function RecipeServings({ servings, written, planned, open, onChange, onReset }: Props) {
  const colors = useColors();
  const textScale = useWindowDimensions().fontScale * useContext(TextScaleContext);
  const kept = useRef(false);
  const box = { backgroundColor: colors.backgroundSecondary };
  if (written === null) return planned === null ? null
    : <View style={[styles.box, styles.line, box]}><Text style={styles.kept}>{plannedUnscaled(planned)}</Text></View>;
  const scaled = servings !== written;
  const label = servingsLabel(servings, scaled ? written : null);

  // Once it has shown, the line stays, so "Back to 4" doesn't pull the page up under the finger (UI-07). Closing Scale at the
  // recipe's own servings leaves nothing behind: the whole control goes away there anyway.
  kept.current = scaled || planned !== null || (!open && kept.current);
  if (!open) return kept.current ? <View style={[styles.box, styles.line, box]}>
    <Text style={styles.kept}>{planned !== null ? plannedLabel(planned, written) : label}</Text>
    {scaled && <TouchableOpacity style={styles.back} onPress={onReset} accessibilityRole="button" accessibilityLabel={`Go back to ${written} servings`}>
      <Text style={[styles.backText, { color: colors.actionText }]}>{`Back to ${written}`}</Text>
    </TouchableOpacity>}
  </View> : null;

  const step = (by: number, icon: 'add' | 'remove', name: string) => {
    const off = servings + by < 1;
    return <TouchableOpacity style={styles.step} onPress={() => onChange(servings + by)} disabled={off} accessibilityRole="button" accessibilityLabel={name} accessibilityState={{ disabled: off }}>
      <Ionicons name={icon} size={iconSize(24, textScale)} color={off ? colors.textMuted : colors.actionText} />
    </TouchableOpacity>;
  };
  const stacked = textScale >= 1.6;
  // Room for the longest it gets, so nothing under a finger moves when "4 servings" becomes "5 servings, up from 4" (UI-07).
  const count = <View style={stacked ? styles.countAlone : styles.countBox}>
    <Text style={[styles.count, styles.sizer]} accessible={false} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">{servingsLabel(Math.max(written * 2, 99), written)}</Text>
    <View style={styles.countShown}><Text style={styles.count} accessibilityLiveRegion="polite">{label}</Text></View>
  </View>;
  // Half only where it comes out to whole servings.
  const choices = [...(written % 2 === 0 ? [{ name: 'Half', value: written / 2 }] : []), { name: 'Original', value: written }, { name: 'Double', value: written * 2 }];
  return <View style={[styles.box, styles.scale, box]}>
    <View style={styles.steps}>
      {step(-1, 'remove', 'Decrease servings')}
      {stacked ? <View style={styles.gap} /> : count}
      {step(1, 'add', 'Increase servings')}
    </View>
    {stacked && count}
    <View style={styles.choices}>
      {choices.map(({ name, value }) => {
        const on = servings === value;
        return <TouchableOpacity key={name} onPress={() => (value === written ? onReset() : onChange(value))} accessibilityRole="radio" accessibilityState={{ checked: on }}
          accessibilityLabel={`${name}, ${value} ${value === 1 ? 'serving' : 'servings'}`} style={[styles.choice, { flexBasis: Math.ceil(80 * textScale), backgroundColor: on ? colors.tint : colors.surface2 }]}>
          <Text style={[styles.choiceText, { color: on ? colors.onTint : colors.text }]}>{name}</Text>
        </TouchableOpacity>;
      })}
    </View>
  </View>;
}

const styles = StyleSheet.create({
  box: { borderRadius: 12, marginTop: 8 },
  line: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', columnGap: 12, minHeight: 44, paddingHorizontal: 16 },
  kept: { flexShrink: 1, fontSize: 15, lineHeight: 20, fontWeight: '600', paddingVertical: 10 },
  back: { minHeight: 44, justifyContent: 'center' },
  backText: { fontSize: 15, lineHeight: 20, fontWeight: '600' },
  scale: { paddingHorizontal: 8, paddingTop: 4, paddingBottom: 12, gap: 4 },
  steps: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  step: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
  gap: { flex: 1 },
  countBox: { flex: 1 },
  countAlone: { paddingHorizontal: 8 },
  countShown: { position: 'absolute', inset: 0, justifyContent: 'center' },
  sizer: { opacity: 0 },
  count: { textAlign: 'center', fontSize: 17, lineHeight: 22, fontWeight: '600' },
  choices: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, paddingHorizontal: 8 },
  choice: { flexGrow: 1, maxWidth: '100%', minHeight: 44, paddingHorizontal: 12, paddingVertical: 10, borderRadius: 12, alignItems: 'center', justifyContent: 'center' },
  choiceText: { fontSize: 16, lineHeight: 21, fontWeight: '600' },
});
