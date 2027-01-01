import { Modal, ScrollView, StyleSheet, View as RNView } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Chip, IconButton, Text, useColors } from '@/components/Themed';
import { TapOutside } from '@/components/TapOutside';
import { radius, spacing } from '@/constants/Colors';

export const UNITS = ['cup', 'tbsp', 'tsp', 'oz', 'lb', 'g', 'kg', 'ml', 'L', 'piece', 'slice', 'clove', 'can', 'package', 'pinch', 'dash', 'to taste'];

/** The common units, all in view at once. Anything else is typed in the field beside it. */
export function UnitPicker({ visible, value, onChoose, onClose }: {
  visible: boolean;
  value: string;
  onChoose: (unit: string) => void;
  onClose: () => void;
}) {
  const colors = useColors(), insets = useSafeAreaInsets();
  const choose = (unit: string) => { onChoose(unit); onClose(); };
  return <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose}>
    <RNView style={styles.page}>
      <TapOutside onPress={onClose} />
      <RNView accessibilityViewIsModal style={[styles.sheet, { backgroundColor: colors.background, borderColor: colors.hairline }]}>
        <RNView style={styles.header}>
          <Text accessibilityRole="header" style={styles.title}>Unit</Text>
          <IconButton icon="close" accessibilityLabel="Close units" onPress={onClose} />
        </RNView>
        <ScrollView contentContainerStyle={[styles.units, { paddingBottom: insets.bottom + spacing.lg }]}>
          {UNITS.map(unit => <Chip key={unit} label={unit} accessibilityRole="radio" selected={unit === value.trim()} onPress={() => choose(unit)} />)}
          <Chip label="No unit" accessibilityRole="radio" selected={!value.trim()} onPress={() => choose('')} />
        </ScrollView>
      </RNView>
    </RNView>
  </Modal>;
}

const styles = StyleSheet.create({
  page: { flex: 1, justifyContent: 'flex-end', backgroundColor: 'rgba(0,0,0,0.4)' },
  sheet: { maxHeight: '85%', borderTopLeftRadius: radius.xxl, borderTopRightRadius: radius.xxl, borderWidth: StyleSheet.hairlineWidth, borderBottomWidth: 0 },
  header: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm, paddingLeft: 20, paddingRight: 12, paddingTop: spacing.md, paddingBottom: spacing.sm },
  title: { flex: 1, fontSize: 20, lineHeight: 26, fontWeight: '600' },
  units: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm, paddingHorizontal: 20 },
});
