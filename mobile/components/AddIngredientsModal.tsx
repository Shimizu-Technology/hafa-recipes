/**
 * Modal for selecting which ingredients to add to grocery list
 */

import { PINNED_TEXT_SCALE } from '@/lib/largeText';
import { useContext, useState, useEffect } from 'react';
import {
  StyleSheet,
  Modal,
  TouchableOpacity,
  ScrollView,
  View as RNView,
  useWindowDimensions,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useSheetTop } from '@/hooks/useSheetTop';
import Ionicons from '@/components/Icon';
import { cookAmount, countedName, spokenQuantity } from '@/lib/quantityPresentation';

import { Text, TextScaleContext, View, useColors } from './Themed';
import { Ingredient } from '@/types/recipe';
import { layout, spacing, fontSize, fontWeight, radius } from '@/constants/Colors';
import { scaleIngredient } from '@/hooks/useScaledServings';
import {
  getIngredientAmount,
  getCookingNotes,
  hasStatedIngredientAmount,
  MISSING_AMOUNT_LABEL,
  normalizeIngredientUnit,
} from '../lib/recipeTrust';

/** The same as the API's `_normalize_ingredient_name`, whose names come back as the missing ones. */
const nameKey = (name: string) => name.toLowerCase().replace(/ß/g, 'ss').replace(/[^\p{L}\p{N}_]+/gu, ' ').trim();

interface AddIngredientsModalProps {
  visible: boolean;
  onClose: () => void;
  onConfirm: (selectedIngredients: Ingredient[]) => void;
  ingredients: Ingredient[];
  /** Ticked when it opens: everything by default, or only these names. */
  ticked?: readonly string[];
  recipeTitle: string;
  isLoading?: boolean;
  scaleFactor?: number;
  currentServings?: number;
  originalServings?: number;
}

export default function AddIngredientsModal({
  visible,
  onClose,
  onConfirm,
  ingredients,
  ticked,
  recipeTitle,
  isLoading = false,
  scaleFactor = 1,
  currentServings,
  originalServings,
}: AddIngredientsModalProps) {
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const sheetTop = useSheetTop();
  const { width, fontScale } = useWindowDimensions(), textScale = useContext(TextScaleContext);
  
  // Track which ingredients are selected (all selected by default)
  const [selected, setSelected] = useState<Set<number>>(new Set());
  
  // Track if we've already initialized for this modal open
  const [initialized, setInitialized] = useState(false);

  // Reset selection ONLY when modal opens (not when ingredients reference changes)
  useEffect(() => {
    if (visible && !initialized) {
      // Select all by default when modal first opens
      const names = ticked && new Set(ticked.map(nameKey));
      setSelected(new Set(ingredients.flatMap((item, index) => !names || names.has(nameKey(item.name)) ? [index] : [])));
      setInitialized(true);
    } else if (!visible) {
      // Reset initialization flag when modal closes
      setInitialized(false);
    }
  }, [visible, initialized, ingredients.length]);

  const toggleItem = (index: number) => {
    setSelected((prev) => {
      const newSet = new Set(prev);
      if (newSet.has(index)) {
        newSet.delete(index);
      } else {
        newSet.add(index);
      }
      return newSet;
    });
  };

  const selectAll = () => {
    setSelected(new Set(ingredients.map((_, index) => index)));
  };

  const deselectAll = () => {
    setSelected(new Set());
  };

  const handleConfirm = () => {
    // Filter selected ingredients and apply scaling
    const selectedIngredients = ingredients
      .filter((_, index) => selected.has(index))
      .map((ing) => ({
        ...scaleIngredient(ing, scaleFactor),
        // Scale quantity for grocery list
        quantity: hasStatedIngredientAmount(ing.quantity)
          ? scaleIngredient(ing, scaleFactor).quantity!
          : null,
        unit: normalizeIngredientUnit(ing.unit),
        // Scale cost estimate
        estimatedCost: ing.estimatedCost ? ing.estimatedCost * scaleFactor : ing.estimatedCost,
      }));
    onConfirm(selectedIngredients);
  };
  
  const isScaled = scaleFactor !== 1;

  const selectedCount = selected.size;
  const allSelected = selectedCount > 0 && selectedCount === ingredients.length;
  const stacked = width < 360 || fontScale * textScale >= 1.3;

  const title = (
    <RNView style={[styles.headerTitleContainer, stacked && styles.headerTitleAbove]}>
      <Text maxFontSizeMultiplier={PINNED_TEXT_SCALE} style={[styles.headerTitle, { color: colors.text }]}>Add ingredients</Text>
      <Text maxFontSizeMultiplier={PINNED_TEXT_SCALE} style={[styles.headerSubtitle, { color: colors.textMuted }]} numberOfLines={1}>{recipeTitle}</Text>
      {/* On its own line: after a long title it was the part cut off. */}
      {isScaled && !!currentServings && <Text maxFontSizeMultiplier={PINNED_TEXT_SCALE} style={[styles.headerSubtitle, { color: colors.textMuted }]}>{currentServings} servings</Text>}
    </RNView>
  );

  return (
    <Modal
      visible={visible}
      animationType="slide"
      presentationStyle="pageSheet"
      onRequestClose={onClose}
    >
      <View style={[styles.container, { paddingTop: sheetTop }]}>
        {/* Header */}
        <RNView style={[styles.header, stacked && styles.headerStacked, { borderBottomColor: colors.hairline }]}>
          {/* Large text or a narrow phone leaves no room for a title between the two buttons, so it goes above them. */}
          {stacked && title}
          <TouchableOpacity accessibilityRole="button" onPress={onClose} style={styles.headerButton}>
            <Text maxFontSizeMultiplier={PINNED_TEXT_SCALE} style={[styles.headerButtonText, { color: colors.actionText }]}>Cancel</Text>
          </TouchableOpacity>
          {!stacked && title}
          <TouchableOpacity
            accessibilityRole="button"
            accessibilityLabel={`Add ${selectedCount} ${selectedCount === 1 ? 'ingredient' : 'ingredients'} to the grocery list`}
            accessibilityState={{ disabled: selectedCount === 0 || isLoading, busy: isLoading }}
            onPress={handleConfirm} 
            style={[styles.headerButton, styles.headerButtonEnd]}
            disabled={selectedCount === 0 || isLoading}
          >
            <Text maxFontSizeMultiplier={PINNED_TEXT_SCALE} style={[
              styles.headerButtonText, 
              { color: selectedCount === 0 ? colors.textMuted : colors.actionText }
            ]}>
              {isLoading ? 'Adding...' : `Add (${selectedCount})`}
            </Text>
          </TouchableOpacity>
        </RNView>

        {/* Select All / Deselect All */}
        <RNView style={[styles.selectAllRow, { borderBottomColor: colors.hairline }]}>
          <TouchableOpacity accessibilityRole="button" onPress={allSelected ? deselectAll : selectAll} style={styles.selectAll}>
            <Text maxFontSizeMultiplier={PINNED_TEXT_SCALE} style={[styles.selectAllText, { color: colors.actionText }]}>
              {allSelected ? 'Deselect all' : 'Select all'}
            </Text>
          </TouchableOpacity>
          <Text maxFontSizeMultiplier={PINNED_TEXT_SCALE} style={[styles.countText, { color: colors.textMuted }]}>
            {selectedCount} of {ingredients.length} selected
          </Text>
        </RNView>

        {/* Ingredient List */}
        <ScrollView 
          style={styles.list}
          contentContainerStyle={[styles.listContent, { paddingBottom: insets.bottom + spacing.xl }]}
        >
          {/* One grouped list with leading checks, not a stack of outlined boxes. */}
          <RNView style={[styles.sheet, { backgroundColor: colors.backgroundElevated, borderColor: colors.hairline }]}>
          {ingredients.map((ingredient, index) => {
            const isSelected = selected.has(index);
            const amount = getIngredientAmount(ingredient);
            const hasAmount = hasStatedIngredientAmount(amount.quantity);
            const shown = cookAmount(amount.quantity, amount.unit, scaleFactor), name = countedName(ingredient.name, shown.quantity, shown.unit);
            const cookingNotes = getCookingNotes(ingredient.notes);
            const cost = ingredient.estimatedCost != null && ingredient.estimatedCost > 0 ? <Text style={[styles.ingredientCost, { color: isScaled ? colors.actionText : colors.textMuted }]}>
                    ${(ingredient.estimatedCost * scaleFactor).toFixed(2)}
                  </Text> : null;
            return (
              <TouchableOpacity
                accessibilityRole="checkbox"
                accessibilityState={{ checked: isSelected }}
                key={index}
                style={[
                  styles.ingredientRow,
                  index > 0 && { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.hairline },
                ]}
                onPress={() => toggleItem(index)}
                activeOpacity={0.7}
              >
                <Ionicons
                  name={isSelected ? 'checkmark-circle' : 'ellipse-outline'}
                  size={24}
                  color={isSelected ? colors.actionText : colors.textMuted}
                />
                <RNView style={styles.ingredientContent}>
                  <Text accessibilityLabel={spokenQuantity([...(hasAmount && !amount.isSaid ? [shown.quantity, shown.unit] : []), name].filter(Boolean).join(' '))} style={[styles.ingredientName, { color: colors.text }]}>
                    {hasAmount && !amount.isSaid && (
                      <Text style={isScaled ? { color: colors.actionText, fontWeight: fontWeight.semibold } : {}}>
                        {`${[shown.quantity, shown.unit].filter(Boolean).join(' ')} `}
                      </Text>
                    )}
                    {name}
                  </Text>
                  {(amount.isEstimate || !hasAmount) && (
                    <Text style={[styles.missingAmount, { color: colors.warning }]}>
                      {amount.isEstimate ? 'AI estimate' : MISSING_AMOUNT_LABEL}
                    </Text>
                  )}
                  {cookingNotes && (
                    <Text style={[styles.ingredientNotes, { color: colors.textMuted }]}>
                      {cookingNotes}
                    </Text>
                  )}
                  {stacked && cost}
                </RNView>
                {!stacked && cost}
              </TouchableOpacity>
            );
          })}
          </RNView>
        </ScrollView>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: layout.margin,
    paddingVertical: spacing.md,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  headerStacked: { flexWrap: 'wrap', rowGap: spacing.xs },
  headerTitleAbove: { flex: 0, alignItems: 'flex-start', width: '100%', paddingHorizontal: 0 },
  headerButtonEnd: { alignItems: 'flex-end' },
  headerButton: {
    maxWidth: '100%',
    minWidth: 80,
    minHeight: 44,
    justifyContent: 'center',
  },
  headerButtonText: {
    fontSize: fontSize.md,
    fontWeight: fontWeight.medium,
  },
  headerTitleContainer: {
    flex: 1,
    paddingHorizontal: spacing.sm,
    alignItems: 'center',
  },
  headerTitle: {
    textAlign: 'center',
    fontSize: fontSize.lg,
    fontWeight: fontWeight.semibold,
  },
  headerSubtitle: {
    fontSize: fontSize.xs,
    marginTop: 2,
  },
  selectAllRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    columnGap: spacing.md,
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingHorizontal: layout.margin,
    paddingVertical: spacing.xs,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  selectAll: { minHeight: 44, maxWidth: '100%', justifyContent: 'center' },
  selectAllText: {
    fontSize: fontSize.md,
    fontWeight: fontWeight.medium,
  },
  countText: {
    fontSize: fontSize.sm,
  },
  list: {
    flex: 1,
  },
  listContent: {
    padding: layout.margin,
  },
  sheet: {
    borderRadius: radius.lg,
    borderWidth: StyleSheet.hairlineWidth,
    overflow: 'hidden',
  },
  ingredientRow: {
    flexDirection: 'row',
    alignItems: 'center',
    padding: spacing.md,
    minHeight: 52,
    gap: spacing.md,
  },
  ingredientContent: {
    flex: 1,
  },
  ingredientName: {
    fontSize: fontSize.md,
  },
  ingredientNotes: {
    fontSize: fontSize.sm,
    marginTop: 2,
    fontStyle: 'italic',
  },
  missingAmount: {
    fontSize: fontSize.xs,
    fontWeight: fontWeight.medium,
    marginTop: 2,
  },
  ingredientCost: {
    fontSize: fontSize.sm,
  },
});
