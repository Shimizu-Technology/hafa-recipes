import { useContext } from 'react';
import { TextScaleContext } from '@/components/Themed';
import { Alert, StyleSheet, TouchableOpacity, View, useWindowDimensions } from 'react-native';
import Ionicons from '@/components/Icon';
import { cookAmount, countedName, spokenQuantity } from '@/lib/quantityPresentation';
import { Card, Text, useColors } from '@/components/Themed';
import { largestScale } from '@/lib/largeText';
import { getCookingNotes, getIngredientAmount } from '@/lib/recipeTrust';
import { getMissingQuantityLabel } from '@/lib/recipeReviewPresentation';
import type { Ingredient } from '@/types/recipe';

type Props = {
  title?: string;
  /** A line under the title about every amount in the group. */
  caption?: string;
  ingredients: Ingredient[];
  scaleFactor: number;
  isScaled: boolean;
  scaleFontSize: (size: number) => number;
  checked?: (index: number) => boolean;
  onToggle?: (index: number) => void;
  showCosts?: boolean;
  selectable?: boolean;
  /** A line under one ingredient, such as what its amount covers. */
  remark?: (index: number) => string | undefined;
};

const quiet = { accessible: false, accessibilityElementsHidden: true, importantForAccessibility: 'no-hide-descendants' as const };

/** Detail and Cook share the same amount, notes and uncertainty hierarchy. */
export function RecipeIngredientGroup({ title, caption, ingredients, scaleFactor, isScaled, scaleFontSize, checked, onToggle, showCosts = false, selectable = false, remark }: Props) {
  const colors = useColors();
  const { fontScale, width } = useWindowDimensions();
  const lineHeight = scaleFontSize(24);
  const textScale = useContext(TextScaleContext);
  // Beside a price, larger words had so little room that they broke in the middle.
  const costUnder = fontScale * textScale >= 1.3;
  // The widest words need the room more than the margin does.
  const inset = fontScale * textScale >= 2 ? 46 : 60;
  // The card's margins and the row's own; on a small phone "cucumbers," is wider than what's left.
  const wordRoom = width - 32 - (onToggle ? inset : 16) - 16;
  if (ingredients.length === 0) return null;
  return <View style={styles.group}>
    {title ? <Text selectable={selectable} accessibilityRole="header" style={[styles.title, caption ? { marginBottom: 2 } : null, { color: colors.textSecondary, fontSize: scaleFontSize(17), lineHeight: scaleFontSize(24) }]}>{title}</Text> : null}
    {caption ? <Text style={[styles.caption, { color: colors.textSecondary, fontSize: scaleFontSize(15), lineHeight: scaleFontSize(21) }]}>{caption}</Text> : null}
    <Card noPadding style={styles.card}>
      {ingredients.map((ingredient, index) => {
        const amount = getIngredientAmount(ingredient);
        const shown = cookAmount(amount.quantity, amount.unit, scaleFactor), name = countedName(ingredient.name, shown.quantity, shown.unit);
        const prefix = shown.quantity && !amount.isSaid ? `${[shown.quantity, shown.unit].filter(Boolean).join(' ')} ` : '';
        const notes = getCookingNotes(ingredient.notes);
        const largest = largestScale(scaleFontSize(17), 1, { text: `${prefix}${name}`, width: wordRoom });
        const uncertainty = getMissingQuantityLabel(null, ingredient);
        const isChecked = checked?.(index) ?? false;
        const color = isChecked ? colors.textSecondary : colors.text;
        const remarkText = remark?.(index);
        const price = showCosts && typeof ingredient.estimatedCost === 'number' ? `$${(ingredient.estimatedCost * scaleFactor).toFixed(2)}` : null;
        const why = amount.isEstimate && amount.reason;
        // One stop for VoiceOver on each ingredient: its checkbox, or its words when it has none, says the whole row.
        const said = spokenQuantity([`${prefix}${name}`, price, why ? null : uncertainty, remarkText, notes].filter(Boolean).join(', '));
        const cost = price ? <Text {...quiet} style={[styles.cost, { color: colors.textSecondary, fontSize: scaleFontSize(15), lineHeight }]}>{price}</Text> : null;
        return <View key={index} style={[styles.row, onToggle && { paddingLeft: inset }]}>
          {onToggle && <TouchableOpacity accessibilityRole="checkbox" accessibilityLabel={said}
            accessibilityState={{ checked: isChecked }} onPress={() => onToggle(index)}
            style={[styles.check, { left: inset === 60 ? 6 : 0, top: 12 + (lineHeight * Math.min(textScale * fontScale, largest ?? Infinity) - 44) / 2 }]}>
            <Ionicons name={isChecked ? 'checkmark-circle' : 'ellipse-outline'} size={24} color={isChecked ? colors.actionText : colors.textSecondary} />
          </TouchableOpacity>}
          <View style={styles.main}>
            <Text selectable={selectable} maxFontSizeMultiplier={largest} {...(onToggle ? quiet : { accessibilityLabel: said })} style={[styles.name, { color, fontSize: scaleFontSize(17), lineHeight }, isChecked && styles.checked]}>
              {prefix ? <Text style={[styles.amount, isScaled && !isChecked && { color: colors.actionText }]}>{prefix}</Text> : null}
              {name}
            </Text>
            {notes ? <Text {...quiet} selectable={selectable} style={[styles.secondary, { color: colors.textSecondary, fontSize: scaleFontSize(15), lineHeight: scaleFontSize(21) }]}>{notes}</Text> : null}
            {remarkText ? <Text {...quiet} style={[styles.secondary, { color: colors.textSecondary, fontSize: scaleFontSize(15), lineHeight: scaleFontSize(21) }]}>{remarkText}</Text> : null}
            {uncertainty ? why ? <TouchableOpacity
              accessibilityRole="button"
              accessibilityLabel={`Why this AI estimate for ${ingredient.name}?`}
              onPress={() => Alert.alert('AI estimate', why)} style={styles.estimate}>
              <Text style={[styles.secondary, { color: colors.actionText, fontSize: scaleFontSize(13), lineHeight: scaleFontSize(18) }]}>{uncertainty} · Why?</Text>
            </TouchableOpacity> : <Text {...quiet} style={[styles.secondary, { color: amount.isEstimate ? colors.textSecondary : colors.warning, fontSize: scaleFontSize(13), lineHeight: scaleFontSize(18) }]}>{uncertainty}</Text> : null}
            {costUnder && cost}
          </View>
          {!costUnder && cost}
          {index < ingredients.length - 1 && <View pointerEvents="none" style={[styles.separator, { left: onToggle ? inset : 16, backgroundColor: colors.hairline }]} />}
        </View>;
      })}
    </Card>
  </View>;
}

const styles = StyleSheet.create({
  group: { marginBottom: 16 },
  title: { fontSize: 17, lineHeight: 24, fontWeight: '600', marginBottom: 8 },
  caption: { marginBottom: 8 },
  card: { borderRadius: 12, overflow: 'hidden' },
  row: { minHeight: 48, paddingHorizontal: 16, paddingVertical: 12, flexDirection: 'row', alignItems: 'flex-start', gap: 12 },
  check: { position: 'absolute', width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
  main: { flex: 1, minWidth: 0 },
  name: { fontSize: 17, lineHeight: 24 },
  amount: { fontWeight: '600' },
  checked: { textDecorationLine: 'line-through' },
  secondary: { marginTop: 4 },
  estimate: { minHeight: 44, justifyContent: 'center', alignSelf: 'flex-start' },
  cost: { flexShrink: 0, fontVariant: ['tabular-nums'] },
  separator: { position: 'absolute', right: 16, bottom: 0, height: StyleSheet.hairlineWidth },
});
