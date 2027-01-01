import { Pressable, StyleSheet, View } from 'react-native';
import Ionicons from '@/components/Icon';
import { Text, useColors } from '@/components/Themed';
import { haptics } from '@/utils/haptics';

/** "Ask Håfa" on Import, in line at the end of the page: a white pill with a hairline and a reef sparkle. */
export function AskHafaPill({ onPress }: { onPress: () => void }) {
  const colors = useColors();
  return (
    <Pressable
      onPress={() => { haptics.medium(); onPress(); }}
      accessibilityRole="button"
      accessibilityLabel="Ask Håfa"
      accessibilityHint="Opens the cooking assistant chat"
      style={({ pressed }) => ({ maxWidth: '100%', opacity: pressed ? 0.85 : 1, transform: [{ scale: pressed ? 0.97 : 1 }] })}
    >
      <View style={[styles.pill, { backgroundColor: colors.backgroundElevated, borderColor: colors.border }]}>
        <Ionicons name="sparkles" size={22} color={colors.actionText} />
        <Text style={[styles.label, { color: colors.text }]}>Ask Håfa</Text>
      </View>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  pill: { minHeight: 48, borderRadius: 24, paddingHorizontal: 18, paddingVertical: 8, gap: 8, flexDirection: 'row', alignItems: 'center', borderWidth: StyleSheet.hairlineWidth },
  label: { flexShrink: 1, fontSize: 16, lineHeight: 21, fontWeight: '600' },
});
