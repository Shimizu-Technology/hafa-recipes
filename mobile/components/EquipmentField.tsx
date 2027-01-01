import { View, type LayoutChangeEvent } from 'react-native';
import { Text, TextInput, useColors } from '@/components/Themed';

/** What to get out, one piece a line, in Write your own and Edit Recipe. */
export function EquipmentField({ value, onChangeText, styles, autoFocus = false, onLayout }: {
  value: string;
  onChangeText: (value: string) => void;
  /** Opened to fill this in, from a recipe that lists no equipment. */
  autoFocus?: boolean;
  onLayout?: (event: LayoutChangeEvent) => void;
  /** The form's own label and box. */
  styles: { section: object; label: object[]; input: object[] };
}) {
  const colors = useColors();
  return <View style={styles.section} onLayout={onLayout}>
    <Text style={[...styles.label, { color: colors.text }]}>Equipment</Text>
    <TextInput style={styles.input} value={value} onChangeText={onChangeText} multiline autoFocus={autoFocus} textAlignVertical="top"
      accessibilityLabel="Equipment, one item per line" placeholder={'One item per line\nLarge pot\nBaking sheet'} placeholderTextColor={colors.textMuted} />
  </View>;
}
