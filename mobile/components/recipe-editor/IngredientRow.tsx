import { memo, useContext } from 'react';
import { Keyboard, StyleSheet, TouchableOpacity, useWindowDimensions, View } from 'react-native';
import Ionicons from '@/components/Icon';
import { Text, TextInput, TextScaleContext, useColors } from '@/components/Themed';
import { radius, spacing } from '@/constants/Colors';
import type { RecipeListActions } from '@/hooks/useRecipeLists';
import { iconSize } from '@/lib/largeText';
import { formatIngredientAmount, spokenQuantity } from '@/lib/quantityPresentation';
import { confirmNoAmount, hasSuggestion, ingredientLine, isBlankIngredient, isUsingSiteSuggestion, takeEstimate, toggleSiteSuggestion, type EditorIngredient, type EditorPart } from '@/lib/recipeEditor';
import { hasStatedIngredientAmount } from '@/lib/recipeTrust';
import { ClosedRow, OpenRow, type RowMoves } from './EditorRow';
import { PartButton } from './PartButton';
import { editorStyles } from './styles';

type Props = Pick<RowMoves, 'canMoveUp' | 'canMoveDown' | 'canRemove'> & {
  item: EditorIngredient;
  number: number;
  isOpen: boolean;
  isStacked: boolean;
  /** Only with more than one, for moving it to another. */
  parts?: EditorPart[];
  /** A capture has no earlier recipe to say "no amount" about. */
  canConfirmBlank: boolean;
  actions: RecipeListActions;
  onToggle: (id: string, open: boolean) => void;
  onMove: (id: string, by: -1 | 1) => void;
  onChooseUnit: (id: string) => void;
};

export const IngredientRow = memo(function IngredientRow({ item, number, isOpen, isStacked, parts, canConfirmBlank, canMoveUp, canMoveDown, canRemove, actions, onToggle, onMove, onChooseUnit }: Props) {
  const colors = useColors();
  const scale = useWindowDimensions().fontScale * useContext(TextScaleContext);
  const { id } = item, noun = `ingredient ${number}`, line = ingredientLine(item);
  const does = { canMoveUp, canMoveDown, canRemove, onMove: (by: -1 | 1) => onMove(id, by), onRemove: () => actions.remove('ingredients', id) };
  const site = item.siteSuggestion, estimate = item.quantityEstimate;
  const siteAmount = site && formatIngredientAmount(site.quantity, site.unit), estimateAmount = estimate && formatIngredientAmount(estimate.quantity, estimate.unit);
  if (!isOpen) {
    const waiting = hasSuggestion(item) ? `Suggested: ${site && !hasStatedIngredientAmount(item.quantity) ? siteAmount : estimateAmount}` : undefined;
    const missing = item.name.trim() ? undefined : 'Add a name';
    return <ClosedRow text={line} detail={item.notes.trim()} waiting={waiting} missing={missing} onOpen={() => onToggle(id, true)} moves={does}
      accessibilityLabel={spokenQuantity([`Ingredient ${number}`, line, missing, item.notes.trim(), waiting].filter(Boolean).join(', '))} />;
  }
  const box = { color: colors.text, backgroundColor: colors.background, borderColor: colors.border };
  const choice = [styles.choice, { borderColor: colors.border, backgroundColor: colors.background }];
  return <OpenRow title={`Ingredient ${number}`} noun={noun} onDone={canRemove || !isBlankIngredient(item) ? () => { Keyboard.dismiss(); onToggle(id, false); } : undefined} moves={does}
    extra={parts && <PartButton parts={parts} partId={item.componentId} noun={noun} onChoose={partId => actions.toPart('ingredients', id, partId)} />}>
    <TextInput style={[editorStyles.input, box]} value={item.name} onChangeText={value => actions.setField(id, 'name', value.replace(/\s*\n\s*/g, ' '))}
      onFocus={() => actions.open(id)} ref={input => actions.register(`name:${id}`, input)}
      multiline returnKeyType="next" submitBehavior="submit" onSubmitEditing={() => actions.goTo(`quantity:${id}`)}
      placeholder="Ingredient name" placeholderTextColor={colors.textMuted} accessibilityLabel={`Ingredient ${number} name`} />
    <View style={[styles.amount, isStacked && editorStyles.stacked]}>
      <TextInput style={[editorStyles.input, !isStacked && styles.quantity, box]} value={item.quantity} onChangeText={value => actions.setField(id, 'quantity', value)}
        onFocus={() => actions.open(id)} ref={input => actions.register(`quantity:${id}`, input)}
        // Digits first, with the slash for 1/2 on the same keyboard.
        keyboardType="numbers-and-punctuation" returnKeyType="next" submitBehavior="submit" onSubmitEditing={() => actions.goTo(`unit:${id}`)}
        placeholder="Amount" placeholderTextColor={colors.textMuted} accessibilityLabel={`Ingredient ${number} amount`} />
      <View style={[styles.unit, !isStacked && editorStyles.half, { backgroundColor: colors.background, borderColor: colors.border }]}>
        <TextInput style={[styles.unitInput, { color: colors.text }]} value={item.unit} onChangeText={value => actions.setField(id, 'unit', value)}
          onFocus={() => actions.open(id)} ref={input => actions.register(`unit:${id}`, input)}
          autoCapitalize="none" returnKeyType="next" submitBehavior="submit" onSubmitEditing={() => actions.next(id)}
          placeholder="Unit" placeholderTextColor={colors.textMuted} accessibilityLabel={`Ingredient ${number} unit`} />
        <TouchableOpacity style={styles.unitButton} onPress={() => { Keyboard.dismiss(); onChooseUnit(id); }} accessibilityRole="button" accessibilityLabel={`Choose a unit for ${noun}`}>
          <Ionicons name="chevron-down" size={iconSize(16, scale)} color={colors.textMuted} />
        </TouchableOpacity>
      </View>
    </View>
    {site && (!hasStatedIngredientAmount(item.quantity) || isUsingSiteSuggestion(item)) && <View style={styles.suggestion}>
      <Text style={[styles.hint, { color: colors.textSecondary }]}
        accessibilityLabel={spokenQuantity(`Suggested amount from ${site.site}: ${siteAmount}. The post didn’t say this amount.`)}>{`From ${site.site} · ${siteAmount}`}</Text>
      <TouchableOpacity onPress={() => actions.change(id, toggleSiteSuggestion)} style={choice} accessibilityRole="checkbox" accessibilityState={{ checked: isUsingSiteSuggestion(item) }}
        accessibilityLabel={spokenQuantity(`Use ${siteAmount} from ${site.site} for ${item.name || noun}`)}>
        <Ionicons name={isUsingSiteSuggestion(item) ? 'checkbox' : 'square-outline'} size={iconSize(18, scale)} color={colors.actionText} />
        <Text style={[styles.choiceText, { color: colors.actionText }]}>Use</Text>
      </TouchableOpacity>
    </View>}
    {estimate && (!item.quantity.trim() || isUsingSiteSuggestion(item)) && <View style={styles.suggestion}>
      <Text style={[styles.hint, { color: colors.textSecondary }]}
        accessibilityLabel={spokenQuantity(`Optional AI estimate: ${estimateAmount}. Leave blank, type your own amount, or use this suggestion.`)}>{`AI estimate: ${estimateAmount} (optional suggestion)`}</Text>
      <TouchableOpacity onPress={() => actions.change(id, takeEstimate)} style={choice} accessibilityRole="button" accessibilityLabel={`Use AI estimate for ${item.name || noun}`}>
        <Text style={[styles.choiceText, { color: colors.actionText }]}>Use suggestion</Text>
      </TouchableOpacity>
      {canConfirmBlank && <TouchableOpacity onPress={() => actions.change(id, confirmNoAmount)} style={choice} accessibilityRole="button"
        accessibilityLabel={`Confirm this recipe doesn't give an amount for ${item.name || noun}`}>
        <Text style={[styles.choiceText, { color: colors.textSecondary }]}>This recipe doesn’t give an amount</Text>
      </TouchableOpacity>}
    </View>}
    {canConfirmBlank && !item.quantity.trim() && !estimate && item.confirmedNoAmount
      && <Text style={[styles.hint, { color: colors.textSecondary }]}>Confirmed: this recipe doesn’t give an amount.</Text>}
    <TextInput style={[editorStyles.input, box]} value={item.notes} onChangeText={value => actions.setField(id, 'notes', value)} onFocus={() => actions.open(id)}
      multiline placeholder="Notes (e.g., diced, room temp)" placeholderTextColor={colors.textMuted} accessibilityLabel={`Ingredient ${number} notes`} />
  </OpenRow>;
});

const styles = StyleSheet.create({
  amount: { flexDirection: 'row', gap: spacing.sm },
  quantity: { width: 112 },
  unit: { flexDirection: 'row', alignItems: 'center', borderWidth: 1, borderRadius: radius.md },
  unitInput: { flex: 1, paddingVertical: 12, paddingLeft: 14, paddingRight: spacing.xs, fontSize: 16 },
  unitButton: { minWidth: 44, minHeight: 44, alignItems: 'center', justifyContent: 'center' },
  suggestion: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: spacing.sm },
  hint: { flexShrink: 1, fontSize: 15, lineHeight: 20 },
  choice: { minHeight: 44, flexShrink: 1, flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 12, paddingVertical: spacing.xs, borderWidth: 1, borderRadius: radius.md },
  choiceText: { flexShrink: 1, fontSize: 15, lineHeight: 20, fontWeight: '600' },
});
