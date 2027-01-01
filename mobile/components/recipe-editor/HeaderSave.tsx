import { ActivityIndicator, StyleSheet, TouchableOpacity, View } from 'react-native';
import { Text, useColors } from '@/components/Themed';
import { fontSize, fontWeight, spacing } from '@/constants/Colors';

/** Save in the top bar of Write your own and Edit recipe. The word stays laid out under the spinner, so the bar doesn't shift. */
export function HeaderSave({ title, busy, disabled, onPress }: {
  /** "Publish" where a tap would put a new recipe in Discover. */
  title: 'Save' | 'Publish';
  busy: boolean;
  disabled?: boolean;
  onPress: () => void;
}) {
  const colors = useColors(), off = busy || !!disabled;
  return <TouchableOpacity accessibilityRole="button" accessibilityLabel={title} accessibilityState={{ busy, disabled: off }} onPress={onPress} disabled={off} style={styles.button}>
    <Text numberOfLines={1} maxFontSizeMultiplier={1.3} style={[styles.text, { color: disabled && !busy ? colors.textMuted : colors.actionText }, busy && styles.hidden]}>{title}</Text>
    {busy && <View style={styles.spinner}><ActivityIndicator size="small" color={colors.actionText} /></View>}
  </TouchableOpacity>;
}

const styles = StyleSheet.create({
  button: { minHeight: 44, minWidth: 44, justifyContent: 'center', paddingHorizontal: spacing.md },
  text: { fontSize: fontSize.md, fontWeight: fontWeight.semibold },
  hidden: { opacity: 0 },
  spinner: { position: 'absolute', top: 0, right: 0, bottom: 0, left: 0, alignItems: 'center', justifyContent: 'center' },
});
