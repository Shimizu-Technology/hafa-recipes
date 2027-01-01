import { StyleSheet, View } from 'react-native';
import { Card, Text, useColors } from '@/components/Themed';

/** Only the pieces with words in them: an import can leave a blank one. */
export function usableEquipment(equipment: readonly string[] | null | undefined): string[] {
  return (equipment ?? []).filter((item) => typeof item === 'string' && item.trim()).map((item) => item.trim());
}

/** What to get out, one piece a line, shared by the recipe page and Cook Mode. */
export function RecipeEquipmentList({ equipment, selectable = false }: { equipment: readonly string[]; selectable?: boolean }) {
  const colors = useColors();
  return <Card noPadding style={styles.card}>
    {equipment.map((item, index) => <View key={index} style={styles.row}>
      <Text selectable={selectable} style={[styles.item, { color: colors.text }]}>{item}</Text>
      {index < equipment.length - 1 && <View pointerEvents="none" style={[styles.separator, { backgroundColor: colors.hairline }]} />}
    </View>)}
  </Card>;
}

const styles = StyleSheet.create({
  card: { borderRadius: 12, overflow: 'hidden', marginBottom: 16 },
  row: { paddingHorizontal: 16, paddingVertical: 10 },
  item: { fontSize: 17, lineHeight: 24 },
  separator: { position: 'absolute', left: 16, right: 16, bottom: 0, height: StyleSheet.hairlineWidth },
});
