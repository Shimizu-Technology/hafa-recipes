import { StyleSheet } from 'react-native';
import { fontSize, fontWeight, radius, spacing } from '@/constants/Colors';

/** One look for Write your own and Edit recipe. */
export const editorStyles = StyleSheet.create({
  section: { marginBottom: spacing.xl },
  sectionTitle: { fontSize: fontSize.lg, fontWeight: fontWeight.semibold },
  sectionTitleAlone: { marginBottom: spacing.sm },
  sectionHint: { fontSize: 15, lineHeight: 20, marginBottom: spacing.sm },
  label: { fontSize: fontSize.sm, fontWeight: fontWeight.medium, marginBottom: spacing.xs },
  input: { borderWidth: 1, borderRadius: radius.md, minHeight: 48, paddingHorizontal: 14, paddingVertical: 12, fontSize: fontSize.md, textAlignVertical: 'top' },
  tall: { minHeight: 100 },
  row: { flexDirection: 'row', gap: spacing.md },
  stacked: { flexDirection: 'column' },
  half: { flex: 1 },
  card: { borderRadius: radius.lg, overflow: 'hidden' },
});
