import { View } from 'react-native';
import { Text, TextInput, useColors } from '@/components/Themed';

/** What to get out, one piece a line, in Write your own and Edit Recipe. */
export function EquipmentField({ value, onChangeText, styles }: {
  value: string;
  onChangeText: (value: string) => void;
  /** The form's own label and box. */
  styles: { section: object; label: object; input: object[] };
}) {
  const colors = useColors();
  return <View style={styles.section}>
    <Text style={[styles.label, { color: colors.text }]}>Equipment</Text>
    <TextInput style={styles.input} value={value} onChangeText={onChangeText} multiline textAlignVertical="top"
      accessibilityLabel="Equipment, one item per line" placeholder={'One item per line\nLarge pot\nBaking sheet'} placeholderTextColor={colors.textMuted} />
  </View>;
}
