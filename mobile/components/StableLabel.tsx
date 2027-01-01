import { StyleSheet, View, type StyleProp, type TextStyle } from 'react-native';
import { Text } from '@/components/Themed';

/**
 * A button label that always takes the width of its widest state, so swapping "Save note" for
 * "Saving…" never resizes the button or slides its neighbours under a second tap (UI-07).
 */
export function StableLabel({ label, states, style, maxFontSizeMultiplier }: {
  label: string;
  /** Every label this control can show, including `label`. */
  states: string[];
  style?: StyleProp<TextStyle>;
  maxFontSizeMultiplier?: number;
}) {
  return (
    <View>
      {states.map((state) => (
        <Text key={state} maxFontSizeMultiplier={maxFontSizeMultiplier} style={[style, styles.sizer]} numberOfLines={1} accessible={false}
          accessibilityElementsHidden importantForAccessibility="no-hide-descendants">{state}</Text>
      ))}
      <Text maxFontSizeMultiplier={maxFontSizeMultiplier} style={[style, styles.shown]}>{label}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  // Zero-height copies still measure their width, which is all the sizer needs.
  sizer: { height: 0, opacity: 0, overflow: 'hidden' },
  shown: { textAlign: 'center' },
});
