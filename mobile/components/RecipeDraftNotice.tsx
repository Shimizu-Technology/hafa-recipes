import { Alert, StyleSheet, View } from 'react-native';
import { Text, Button, useColors } from '@/components/Themed';
import { radius, spacing } from '@/constants/Colors';

/** `form`: a page that's typed into says where the draft lives from the start, so the first letter doesn't push the field down. */
export function RecipeDraftNotice({ draft, form = false }: { form?: boolean; draft: { hasContent?: boolean; available: unknown; name?: string; error: string | null; resume: () => void; discard: () => Promise<void> } }) {
  const colors = useColors();
  const saysWhere = form || draft.hasContent;
  if (!draft.available && !draft.error && !saysWhere) return null;
  // There is no way back from this one, and it sits beside Resume.
  const askToDiscard = () => Alert.alert('Delete this draft?', draft.name ? `“${draft.name}” is deleted for good.` : 'The saved draft is deleted for good.', [
    { text: 'Keep draft', style: 'cancel' },
    { text: 'Delete draft', style: 'destructive', onPress: () => { void draft.discard(); } },
  ]);
  return <View style={[styles.notice, !!draft.available && [styles.card, { backgroundColor: colors.backgroundSecondary }]]}>
    {saysWhere && !draft.available && <Text style={[styles.detail, { color: colors.textSecondary }]}>Your draft stays on this device. It’s cleared when you sign out.</Text>}
    {!!draft.available && <>
      <Text accessibilityRole="header" style={styles.title}>{draft.name ? `Draft: ${draft.name}` : 'You have a saved draft'}</Text>
      <Text style={[styles.detail, { color: colors.textSecondary }]}>Only on this device. It’s cleared when you sign out.</Text>
    </>}
    {!!draft.error && <Text accessibilityRole="alert" style={[styles.detail, { color: colors.error }]}>{draft.error}</Text>}
    {!!draft.available && <>
      <Button title="Resume draft" onPress={draft.resume} />
      <Button title="Discard draft" variant="secondary" onPress={askToDiscard} />
    </>}
  </View>;
}

const styles = StyleSheet.create({
  notice: { gap: spacing.sm, marginBottom: spacing.md },
  card: { padding: spacing.md, borderRadius: radius.lg },
  title: { fontSize: 17, lineHeight: 22, fontWeight: '600' },
  detail: { fontSize: 15, lineHeight: 20 },
});
