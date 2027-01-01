/**
 * Modal for creating or editing a collection.
 */

import { useContext, useState, useEffect, useLayoutEffect, useMemo, useRef } from 'react';
import { useAuth } from '@clerk/expo';
import {
  Modal,
  ScrollView,
  StyleSheet,
  TouchableOpacity,
  View as RNView,
  KeyboardAvoidingView,
  Platform,
  Alert,
  useWindowDimensions,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { Text, TextScaleContext, Input, Button, useColors } from '@/components/Themed';
import { TapOutside } from '@/components/TapOutside';
import { spacing, radius, fontFamily } from '@/constants/Colors';
import { PINNED_TEXT_SCALE } from '@/lib/largeText';
import { useCreateCollection, useUpdateCollection, useDeleteCollection } from '@/hooks/useCollections';
import { Collection } from '@/types/recipe';
import { haptics } from '@/utils/haptics';

interface CreateCollectionModalProps {
  visible: boolean;
  onClose: () => void;
  editingCollection?: Collection | null;
  onDeleted?: () => void; // Called after collection is deleted (for navigation)
}

export default function CreateCollectionModal({
  visible,
  onClose,
  editingCollection,
  onDeleted,
}: CreateCollectionModalProps) {
  const colors = useColors(), insets = useSafeAreaInsets();
  const { width, fontScale } = useWindowDimensions();
  // Side by side only where each button has room for “Create” and its spinner on one line.
  const stacked = Math.min(width, 440) < 240 + 120 * fontScale * useContext(TextScaleContext);
  const [name, setName] = useState('');
  const [error, setError] = useState<string | null>(null);
  const { userId } = useAuth();
  const committedScope = useMemo(() => ({ userId, visible, id: editingCollection?.id }), [userId, visible, editingCollection?.id]);
  const scope = useRef<typeof committedScope | null>(null);
  const alive = useRef(false);
  const working = useRef(false);
  useLayoutEffect(() => {
    scope.current = committedScope;
    alive.current = true;
    working.current = false;
    return () => {
      if (scope.current === committedScope) { scope.current = null; alive.current = false; }
    };
  }, [committedScope]);

  const current = () => alive.current && visible && scope.current === committedScope;
  const requestGuard = () => { if (!current()) throw new Error('Collection editor changed; reopen it.'); };
  const close = () => { if (current()) onClose(); };

  const createMutation = useCreateCollection();
  const updateMutation = useUpdateCollection();
  const deleteMutation = useDeleteCollection();

  const isEditing = !!editingCollection;
  const isPending = createMutation.isPending || updateMutation.isPending || deleteMutation.isPending;

  // Pre-fill form when editing
  useEffect(() => {
    setError(null);
    if (editingCollection) {
      setName(editingCollection.name);
    } else {
      setName('');
    }
  }, [editingCollection?.id, visible, userId]);

  const handleSave = async () => {
    if (!current() || !name.trim() || working.current) return;
    const captured = committedScope;
    working.current = true;
    setError(null);

    try {
      if (isEditing && editingCollection) {
        await updateMutation.mutateAsync({
          collectionId: editingCollection.id,
          updates: { name: name.trim() }, requestGuard,
        });
      } else {
        await createMutation.mutateAsync({
          name: name.trim(), requestGuard,
        });
      }
      if (alive.current && scope.current === captured) onClose();
    } catch {
      if (alive.current && scope.current === captured) setError('Couldn’t save this collection. Check your connection and try again.');
    } finally {
      if (scope.current === captured) working.current = false;
    }
  };

  const handleDelete = () => {
    if (!current() || !editingCollection || isPending || working.current) return;
    const captured = committedScope;

    haptics.warning();
    Alert.alert(
      'Delete Collection',
      `Are you sure you want to delete "${editingCollection.name}"? The recipes won't be deleted, just removed from this collection.`,
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Delete',
          style: 'destructive',
          onPress: async () => {
            if (!current() || scope.current !== captured || working.current) return;
            working.current = true;
            setError(null);
            try {
              await deleteMutation.mutateAsync({ collectionId: editingCollection.id, requestGuard });
              if (!alive.current || scope.current !== captured) return;
              onClose();
              // Navigate back after deletion (if callback provided)
              onDeleted?.();
            } catch {
              if (alive.current && scope.current === captured) setError('Couldn’t delete this collection. Check your connection and try again. Your recipes won’t be deleted.');
            } finally {
              if (scope.current === captured) working.current = false;
            }
          },
        },
      ]
    );
  };

  const cancelButton = <Button key="cancel" title="Cancel" onPress={close} variant="outline" style={stacked ? undefined : styles.action} />;
  const saveButton = <Button key="save" title={isEditing ? 'Save' : 'Create'} onPress={handleSave} disabled={!name.trim() || isPending} loading={isPending} style={stacked ? undefined : styles.action} />;

  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={close}>
      <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : 'height'} style={styles.screen}>
        {/* Beside the card, not around it, so the card scrolls from anywhere and VoiceOver reaches what's in it. */}
        <TapOutside onPress={close} />
        <RNView accessibilityViewIsModal style={[styles.card, { backgroundColor: colors.background, marginTop: insets.top + spacing.sm, marginBottom: spacing.sm }]}>
          <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled" bounces={false}>
            <Text accessibilityRole="header" maxFontSizeMultiplier={PINNED_TEXT_SCALE} style={[styles.title, { color: colors.text }]}>
              {isEditing ? 'Edit collection' : 'New collection'}
            </Text>
            <Input
              value={name}
              onChangeText={(value) => { if (current() && !working.current) { setName(value); setError(null); } }}
              editable={!isPending}
              accessibilityLabel="Collection name"
              placeholder="Collection name"
              autoFocus
              returnKeyType="done"
              onSubmitEditing={() => void handleSave()}
            />
            {error && <Text accessibilityRole="alert" style={{ color: colors.error }}>{error}</Text>}
            {/* Side by side, or one above the other once the words need the room. Save comes first then, nearest the field. */}
            <RNView style={[styles.actions, stacked && styles.stacked]}>
              {stacked ? [saveButton, cancelButton] : [cancelButton, saveButton]}
            </RNView>
            {isEditing && <TouchableOpacity accessibilityRole="button" onPress={handleDelete} disabled={isPending} style={styles.delete}>
              <Text style={[styles.deleteText, { color: colors.error }]}>Delete collection</Text>
            </TouchableOpacity>}
          </ScrollView>
        </RNView>
      </KeyboardAvoidingView>
    </Modal>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: 'rgba(0, 0, 0, 0.5)', justifyContent: 'center', paddingHorizontal: 20 },
  card: { borderRadius: radius.xl, flexShrink: 1, maxWidth: 400, width: '100%', alignSelf: 'center', overflow: 'hidden' },
  content: { padding: 20, gap: 16 },
  title: { fontSize: 22, lineHeight: 28, fontFamily: fontFamily.displaySemibold },
  actions: { flexDirection: 'row', gap: spacing.sm },
  stacked: { flexDirection: 'column' },
  action: { flex: 1 },
  delete: { minHeight: 44, alignItems: 'center', justifyContent: 'center', marginVertical: -4 },
  deleteText: { fontSize: 17, lineHeight: 22, fontWeight: '600', textAlign: 'center' },
});
