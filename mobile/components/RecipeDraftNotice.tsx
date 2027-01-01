import { Alert, StyleSheet, View } from 'react-native';
import { Text, Button, useColors } from '@/components/Themed';
import { radius, spacing } from '@/constants/Colors';

/** `form`: a page that's typed into says where the draft lives from the start, so the first letter doesn't push the field down. */
export function RecipeDraftNotice({ draft, form = false, edits }: {
  form?: boolean;
  /** The draft is changes to a recipe that's already saved, and the recipe may have changed since. */
  edits?: { isOutdated: boolean };
  draft: { hasContent?: boolean; available: unknown; name?: string; error: string | null; resume: () => void; discard: () => Promise<void> };
}) {
  const colors = useColors();
  // Changes are asked about on the way out; a line here at the first letter would push the field down.
  const saysWhere = !edits && (form || draft.hasContent);
  if (!draft.available && !draft.error && !saysWhere) return null;
  // There is no way back from this one, and it sits beside Resume.
  const askToDiscard = () => Alert.alert(edits ? 'Delete these changes?' : 'Delete this draft?', edits ? 'The recipe stays as it’s saved.' : draft.name ? `“${draft.name}” is deleted for good.` : 'The saved draft is deleted for good.', [
    { text: edits ? 'Keep changes' : 'Keep draft', style: 'cancel' },
    { text: edits ? 'Delete changes' : 'Delete draft', style: 'destructive', onPress: () => { void draft.discard(); } },
  ]);
  return <View style={[styles.notice, !!draft.available && [styles.card, { backgroundColor: colors.backgroundSecondary }]]}>
    {saysWhere && !draft.available && <Text style={[styles.detail, { color: colors.textSecondary }]}>Your draft stays on this device. It’s cleared when you sign out.</Text>}
    {!!draft.available && <>
      <Text accessibilityRole="header" style={styles.title}>{edits ? 'You have changes you didn’t save' : draft.name ? `Draft: ${draft.name}` : 'You have a saved draft'}</Text>
      <Text style={[styles.detail, { color: colors.textSecondary }]}>{edits ? 'Only on this device. They’re cleared when you sign out.' : 'Only on this device. It’s cleared when you sign out.'}</Text>
      {edits?.isOutdated && <Text style={[styles.detail, { color: colors.textSecondary }]}>The recipe was changed after them. If you save these, the recipe as it is now stays in Version history.</Text>}
    </>}
    {!!draft.error && <Text accessibilityRole="alert" style={[styles.detail, { color: colors.error }]}>{draft.error}</Text>}
    {!!draft.available && <>
      <Button title={edits ? 'Continue with them' : 'Resume draft'} onPress={draft.resume} />
      <Button title={edits ? 'Delete changes' : 'Discard draft'} variant="secondary" onPress={askToDiscard} />
    </>}
  </View>;
}

const styles = StyleSheet.create({
  notice: { gap: spacing.sm, marginBottom: spacing.md },
  card: { padding: spacing.md, borderRadius: radius.lg },
  title: { fontSize: 17, lineHeight: 22, fontWeight: '600' },
  detail: { fontSize: 15, lineHeight: 20 },
});
