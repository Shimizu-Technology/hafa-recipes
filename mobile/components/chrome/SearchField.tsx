import { TextInput } from '@/components/Themed';
import { Pressable, StyleSheet, useWindowDimensions, View } from 'react-native';
import Ionicons from '@/components/Icon';
import { useRouter } from 'expo-router';
import { LIST_HEADER_TEXT_SCALE, Text, useColors } from '@/components/Themed';
import { PINNED_TEXT_SCALE } from '@/lib/largeText';
import { MIN_TOUCH } from '@/components/chrome/touch';

const FILTER_CIRCLE = 40;

/** A 44pt white search field with a hairline, for filtering the list it sits above. */
export function SearchField({ value, onChangeText, placeholder, accessibilityLabel }: { value: string; onChangeText: (text: string) => void; placeholder: string; accessibilityLabel?: string }) {
  const colors = useColors();
  const { fontScale } = useWindowDimensions();
  return <View style={[styles.field, { backgroundColor: colors.backgroundElevated, borderColor: colors.border }]}>
    <Ionicons name="search" size={18} color={colors.textMuted} />
    {/* iOS keeps drawing the hint for the old text size, cut off, so a new size gets a new field. */}
    <TextInput key={fontScale} value={value} onChangeText={onChangeText} placeholder={placeholder} placeholderTextColor={colors.textMuted}
      accessibilityLabel={accessibilityLabel ?? placeholder} returnKeyType="search" autoCorrect={false} clearButtonMode="never"
      maxFontSizeMultiplier={LIST_HEADER_TEXT_SCALE} style={[styles.input, { color: colors.text }]} testID="search-field" />
    {value.length > 0 && <Pressable onPress={() => onChangeText('')} accessibilityRole="button" accessibilityLabel="Clear search" style={styles.clearTarget}>
      <Ionicons name="close-circle" size={18} color={colors.textMuted} />
    </Pressable>}
  </View>;
}

/** The same field look, opening the Search screen (My recipes and Discover together). */
export function SearchLauncher({ placeholder = 'Search recipes' }: { placeholder?: string }) {
  const colors = useColors();
  const router = useRouter();
  return <Pressable onPress={() => router.push('/search')} accessibilityRole="search" accessibilityLabel={placeholder} accessibilityHint="Opens search"
    testID="search-launcher" style={({ pressed }) => [styles.field, { backgroundColor: colors.backgroundElevated, borderColor: colors.border, opacity: pressed ? 0.7 : 1 }]}>
    <Ionicons name="search" size={18} color={colors.textMuted} />
    <Text maxFontSizeMultiplier={LIST_HEADER_TEXT_SCALE} style={[styles.placeholder, { color: colors.textMuted }]}>{placeholder}</Text>
  </Pressable>;
}

/** A 40pt round filter visual inside a full 44pt pressable target, with an accent count when filters are on. */
export function FilterButton({ count, onPress, expanded }: { count: number; onPress: () => void; expanded?: boolean }) {
  const colors = useColors();
  return <Pressable onPress={onPress} accessibilityRole="button" accessibilityLabel={count ? `Filter, ${count} on` : 'Filter'} accessibilityState={expanded === undefined ? undefined : { expanded }} testID="filter-button"
    style={({ pressed }) => [styles.filterTarget, { opacity: pressed ? 0.7 : 1 }]}>
    <View style={[styles.filterCircle, { backgroundColor: count ? colors.accentTint : colors.backgroundElevated, borderColor: count ? 'transparent' : colors.border }]}>
      <Ionicons name="options-outline" size={20} color={count ? colors.actionText : colors.text} />
      {count > 0 && <View style={[styles.badge, { backgroundColor: colors.tint }]}>
        <Text maxFontSizeMultiplier={PINNED_TEXT_SCALE} style={[styles.badgeText, { color: colors.onTint }]}>{count}</Text>
      </View>}
    </View>
  </Pressable>;
}

/** Search field and filter button on one row. */
export function SearchRow({ children }: { children: React.ReactNode }) {
  return <View style={styles.row}>{children}</View>;
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center', gap: 8, marginBottom: 12 },
  field: { flex: 1, minHeight: MIN_TOUCH, borderRadius: 10, borderWidth: StyleSheet.hairlineWidth, flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 12 },
  input: { flex: 1, fontSize: 17, paddingVertical: 8 },
  placeholder: { flex: 1, fontSize: 17, lineHeight: 22 },
  clearTarget: { minWidth: MIN_TOUCH, minHeight: MIN_TOUCH, marginRight: -12, alignItems: 'center', justifyContent: 'center' },
  filterTarget: { minWidth: MIN_TOUCH, minHeight: MIN_TOUCH, alignItems: 'center', justifyContent: 'center' },
  filterCircle: { width: FILTER_CIRCLE, height: FILTER_CIRCLE, borderRadius: FILTER_CIRCLE / 2, borderWidth: StyleSheet.hairlineWidth, alignItems: 'center', justifyContent: 'center' },
  badge: { position: 'absolute', top: -2, right: -2, minWidth: 18, minHeight: 18, borderRadius: 9, paddingHorizontal: 4, alignItems: 'center', justifyContent: 'center' },
  badgeText: { fontSize: 11, lineHeight: 13, fontWeight: '700' },
});
