import { StyleSheet, useWindowDimensions, View } from 'react-native';
import { Card, Text, useColors } from '@/components/Themed';

/** What to get out, one piece a line, shared by the recipe page and Cook Mode. */
export function RecipeEquipmentList({ equipment, selectable = false }: { equipment: readonly string[]; selectable?: boolean }) {
  const colors = useColors();
  const { width } = useWindowDimensions();
  return <Card noPadding style={styles.card}>
    {equipment.map((item, index) => <View key={index} style={styles.row}>
      <Text selectable={selectable} fitWidth={width - 64} style={[styles.item, { color: colors.text }]}>{item}</Text>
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
