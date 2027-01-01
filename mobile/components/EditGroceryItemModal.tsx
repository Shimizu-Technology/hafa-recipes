import { PINNED_TEXT_SCALE } from '@/lib/largeText';
import { TextInput } from '@/components/Themed';
/**
 * Modal for editing a grocery item
 */

import { useState, useEffect, useRef } from 'react';
import {
  StyleSheet,
  ScrollView,
  useWindowDimensions,
  Modal,
  TouchableOpacity,
  KeyboardAvoidingView,
  Platform,
  View as RNView,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { Text, View, useColors } from './Themed';
import { GroceryItem } from '@/types/recipe';
import { spacing, fontSize, fontWeight, radius } from '@/constants/Colors';

interface EditGroceryItemModalProps {
  visible: boolean;
  onClose: () => void;
  onSave: (updates: { name: string; quantity: string; unit: string; notes: string }) => void;
  item: GroceryItem | null;
  isLoading?: boolean;
  /** Deletes the item; the list offers Undo. */
  onDelete?: () => void;
}

export default function EditGroceryItemModal({
  visible,
  onClose,
  onSave,
  item,
  isLoading = false,
  onDelete,
}: EditGroceryItemModalProps) {
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const { fontScale } = useWindowDimensions();
  const largeText = fontScale >= 1.3;

  const [name, setName] = useState('');
  const [quantity, setQuantity] = useState('');
  const [unit, setUnit] = useState('');
  const [notes, setNotes] = useState('');
  // Return moves through the fields in order.
  const quantityRef = useRef<TextInput>(null);
  const unitRef = useRef<TextInput>(null);
  const notesRef = useRef<TextInput>(null);

  // Reset form when modal opens with new item
  useEffect(() => {
    if (visible && item) {
      setName(item.name);
      setQuantity(item.quantity || '');
      setUnit(item.unit || '');
      setNotes(item.notes || '');
    }
  }, [visible, item]);

  const handleSave = () => {
    if (!name.trim()) return;
    onSave({
      name: name.trim(),
      quantity: quantity.trim(),
      unit: unit.trim(),
      notes: notes.trim(),
    });
  };

  const canSave = name.trim().length > 0;

  return (
    <Modal
      visible={visible}
      animationType="slide"
      presentationStyle="pageSheet"
      onRequestClose={onClose}
    >
      {/* On iOS the scroll view insets itself for the keyboard; padding here
          miscounts inside a page sheet and hides the bottom of the form. */}
      <KeyboardAvoidingView
        style={styles.flex}
        behavior={Platform.OS === 'ios' ? undefined : 'height'}
      >
        {/* A page sheet already starts below the status bar, so no top inset. */}
        <View style={styles.container}>
          {/* Remeasure native text when Dynamic Type changes inside an open sheet. */}
          <RNView key={fontScale} style={[styles.header, largeText && styles.stackedHeader, { borderBottomColor: colors.border }]}>
            {largeText && <Text maxFontSizeMultiplier={PINNED_TEXT_SCALE} accessibilityRole="header" style={styles.headerTitle}>Edit item</Text>}
            <RNView style={[styles.headerActions, { minHeight: Math.max(44, Math.ceil(22 * fontScale)) }]}>
              <TouchableOpacity accessibilityRole="button" accessibilityLabel="Cancel editing item" onPress={onClose} style={styles.headerButton}>
                <Text maxFontSizeMultiplier={PINNED_TEXT_SCALE} style={[styles.headerButtonText, { color: colors.actionText }]}>Cancel</Text>
              </TouchableOpacity>
              {!largeText && <Text maxFontSizeMultiplier={PINNED_TEXT_SCALE} accessibilityRole="header" style={[styles.headerTitle, { color: colors.text }]}>Edit item</Text>}
              <TouchableOpacity
                accessibilityRole="button"
                accessibilityLabel="Save item"
                onPress={handleSave}
                style={styles.headerButton}
                disabled={!canSave || isLoading}
              >
                <Text maxFontSizeMultiplier={PINNED_TEXT_SCALE} style={[
                  styles.headerButtonText,
                  { color: canSave ? colors.actionText : colors.textMuted }
                ]}>
                  {isLoading ? 'Saving…' : 'Save'}
                </Text>
              </TouchableOpacity>
            </RNView>
          </RNView>

          {/* Form */}
          <ScrollView keyboardShouldPersistTaps="handled" automaticallyAdjustKeyboardInsets keyboardDismissMode="interactive" contentContainerStyle={[styles.form, { paddingBottom: insets.bottom + spacing.lg }]}>
            {/* Name (Required) */}
            <RNView style={styles.inputGroup}>
              <Text key={fontScale} style={[styles.label, { color: colors.textSecondary }]}>
                Name
              </Text>
              <TextInput
                style={[
                  styles.input,
                  {
                    color: colors.text,
                    backgroundColor: colors.card,
                    borderColor: colors.border,
                  }
                ]}
                value={name}
                onChangeText={setName}
                placeholder="e.g., Chicken breast"
                placeholderTextColor={colors.textMuted}
                accessibilityLabel="Name"
                returnKeyType="next"
                submitBehavior="submit"
                onSubmitEditing={() => quantityRef.current?.focus()}
                autoFocus
              />
            </RNView>

            {/* Quantity & Unit Row */}
            <RNView style={[styles.row, largeText && styles.stackedRow]}>
              <RNView style={[styles.inputGroup, !largeText && styles.halfWidth]}>
                <Text key={fontScale} style={[styles.label, { color: colors.textSecondary }]}>
                  Quantity
                </Text>
                <TextInput
                  style={[
                    styles.input,
                    {
                      color: colors.text,
                      backgroundColor: colors.card,
                      borderColor: colors.border,
                    }
                  ]}
                  ref={quantityRef}
                  value={quantity}
                  onChangeText={setQuantity}
                  placeholder="e.g., 2"
                  placeholderTextColor={colors.textMuted}
                  keyboardType="default"
                  accessibilityLabel="Quantity"
                  returnKeyType="next"
                  submitBehavior="submit"
                  onSubmitEditing={() => unitRef.current?.focus()}
                />
              </RNView>

              <RNView style={[styles.inputGroup, !largeText && styles.halfWidth]}>
                <Text key={fontScale} style={[styles.label, { color: colors.textSecondary }]}>
                  Unit
                </Text>
                <TextInput
                  style={[
                    styles.input,
                    {
                      color: colors.text,
                      backgroundColor: colors.card,
                      borderColor: colors.border,
                    }
                  ]}
                  ref={unitRef}
                  value={unit}
                  onChangeText={setUnit}
                  placeholder="e.g., lbs"
                  placeholderTextColor={colors.textMuted}
                  accessibilityLabel="Unit"
                  returnKeyType="next"
                  submitBehavior="submit"
                  onSubmitEditing={() => notesRef.current?.focus()}
                />
              </RNView>
            </RNView>

            {/* Notes */}
            <RNView style={styles.inputGroup}>
              <Text key={fontScale} style={[styles.label, { color: colors.textSecondary }]}>
                Notes
              </Text>
              <TextInput
                style={[
                  styles.input,
                  styles.notesInput,
                  {
                    color: colors.text,
                    backgroundColor: colors.card,
                    borderColor: colors.border,
                  }
                ]}
                ref={notesRef}
                value={notes}
                onChangeText={setNotes}
                accessibilityLabel="Notes"
                placeholder="e.g., organic, boneless"
                placeholderTextColor={colors.textMuted}
                multiline
                numberOfLines={2}
              />
            </RNView>

            {/* Recipe source (read-only) */}
            {item?.recipe_title && (
              <RNView style={styles.inputGroup}>
                <Text key={fontScale} style={[styles.label, { color: colors.textSecondary }]}>
                  From recipe
                </Text>
                <Text style={[styles.recipeTitle, { color: colors.textMuted }]}>
                  {item.recipe_title}
                </Text>
              </RNView>
            )}

            {onDelete && (
              <TouchableOpacity
                accessibilityRole="button"
                accessibilityLabel="Delete item"
                onPress={onDelete}
                disabled={isLoading}
                style={[styles.deleteButton, { backgroundColor: colors.card, borderColor: colors.border }]}
              >
                <Text style={[styles.deleteText, { color: colors.destructive }]}>Delete item</Text>
              </TouchableOpacity>
            )}
          </ScrollView>
        </View>
      </KeyboardAvoidingView>
    </Modal>
  );
}

const styles = StyleSheet.create({
  flex: {
    flex: 1,
  },
  container: {
    flex: 1,
  },
  header: {
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.md,
    borderBottomWidth: 1,
  },
  headerActions: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: spacing.md },
  stackedHeader: { gap: spacing.md },
  stackedRow: { flexDirection: 'column', gap: 0 },
  headerButton: {
    minWidth: 44, minHeight: 44, justifyContent: 'center', flexShrink: 1,
  },
  headerButtonText: {
    fontSize: fontSize.md,
    fontWeight: fontWeight.medium,
  },
  headerTitle: {
    flexShrink: 1,
    fontSize: fontSize.lg,
    fontWeight: fontWeight.semibold,
  },
  form: {
    padding: spacing.lg,
  },
  inputGroup: {
    marginBottom: spacing.lg,
  },
  label: {
    flexShrink: 1,
    fontSize: fontSize.sm,
    fontWeight: fontWeight.medium,
    marginBottom: spacing.sm,
  },
  input: {
    borderWidth: 1,
    borderRadius: radius.md,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.md,
    fontSize: fontSize.md,
  },
  notesInput: {
    minHeight: 80,
    textAlignVertical: 'top',
  },
  row: {
    flexDirection: 'row',
    gap: spacing.md,
  },
  halfWidth: {
    flex: 1,
  },
  // Shaped like the fields above so the sheet stays uniform.
  deleteButton: {
    minHeight: 50,
    borderWidth: 1,
    borderRadius: radius.md,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
    alignItems: 'center',
    justifyContent: 'center',
  },
  deleteText: {
    fontSize: fontSize.md,
    fontWeight: fontWeight.semibold,
  },
  recipeTitle: {
    fontSize: fontSize.md,
    fontStyle: 'italic',
  },
});

