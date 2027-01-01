import { Fragment, useCallback, useContext, useState, type ReactNode } from 'react';
import { Alert, Keyboard, StyleSheet, TouchableOpacity, useWindowDimensions, View } from 'react-native';
import Ionicons from '@/components/Icon';
import { Text, TextInput, TextScaleContext, useColors } from '@/components/Themed';
import { UnitPicker } from '@/components/UnitPicker';
import { layout, spacing } from '@/constants/Colors';
import type { KeepPlace } from '@/hooks/useKeepPlace';
import type { ListKind, RecipeListsState } from '@/hooks/useRecipeLists';
import { iconSize } from '@/lib/largeText';
import { inPart, isBlankIngredient, partName, showsParts, type EditorPart } from '@/lib/recipeEditor';
import { ClosedRow, OpenRow } from './EditorRow';
import { IngredientRow } from './IngredientRow';
import { StepRow } from './StepRow';
import { editorStyles } from './styles';

/**
 * The ingredients and steps of a recipe, in Write your own and Edit recipe alike. Rows are one or two lines until they're
 * tapped, and one is open at a time, so thirty ingredients still read as a list. Parts stay out of sight until there are two.
 */
export function RecipeListsEditor({ editor, place, canConfirmBlank = false, amountsNote }: {
  editor: RecipeListsState;
  place: KeepPlace;
  canConfirmBlank?: boolean;
  /** Above the ingredients: which servings these amounts are for. */
  amountsNote?: ReactNode;
}) {
  const colors = useColors();
  const { fontScale, width } = useWindowDimensions();
  const scale = fontScale * useContext(TextScaleContext), isStacked = scale >= 1.3;
  const { parts, ingredients, steps, openId, actions, lists } = editor;
  const { hold, register } = place;
  const [unitFor, setUnitFor] = useState<string | null>(null);
  // A part being renamed keeps its card while its name is empty.
  const hasParts = showsParts(lists) || parts.some(part => part.id === openId), several = parts.length > 1 ? parts : undefined;

  const onToggle = useCallback((id: string, isOpen: boolean) => {
    hold(id);
    actions.open(isOpen ? id : null, isOpen && id.startsWith('step') ? `step:${id}` : undefined);
  }, [actions, hold]);
  const moveIngredient = useCallback((id: string, by: -1 | 1) => { hold(id); actions.move('ingredients', id, by); }, [actions, hold]);
  const moveStep = useCallback((id: string, by: -1 | 1) => { hold(id); actions.move('steps', id, by); }, [actions, hold]);

  const askToRemovePart = (part: EditorPart) => {
    const name = partName(parts, part.id), held = actions.contents(part.id);
    const words = [held.ingredients && `${held.ingredients} ${held.ingredients === 1 ? 'ingredient' : 'ingredients'}`, held.steps && `${held.steps} ${held.steps === 1 ? 'step' : 'steps'}`].filter(Boolean).join(' and ');
    if (!words) { actions.removePart(part.id, false); return; }
    const at = parts.indexOf(part), into = partName(parts, (parts[at - 1] ?? parts[at + 1]).id);
    Alert.alert(`Remove “${name}”?`, `It has ${words}.`, [
      { text: 'Cancel', style: 'cancel' },
      { text: `Move them to ${into}`, onPress: () => actions.removePart(part.id, true) },
      { text: 'Remove everything in it', style: 'destructive', onPress: () => actions.removePart(part.id, false) },
    ]);
  };

  const line = <View style={[styles.line, { backgroundColor: colors.hairline }]} />;
  const card = [editorStyles.card, { backgroundColor: colors.backgroundSecondary }];
  const add = (words: string, label: string, onPress: () => void) =>
    <TouchableOpacity onPress={onPress} style={styles.add} accessibilityRole="button" accessibilityLabel={label}>
      <Ionicons name="add" size={iconSize(20, scale)} color={colors.actionText} />
      <Text style={[styles.addText, { color: colors.actionText }]}>{words}</Text>
    </TouchableOpacity>;
  const row = (id: string, index: number, content: ReactNode) => <Fragment key={id}>
    {index > 0 && line}
    <View ref={view => register(id, view)} collapsable={false}>{content}</View>
  </Fragment>;
  const movesIn = (kind: ListKind, index: number, length: number) => ({ canMoveUp: index > 0, canMoveDown: index < length - 1, canRemove: editor[kind].length > 1 });

  /** Numbers run on from one part to the next, as they do on the recipe. */
  const countBefore = (items: { componentId: string }[], partIndex: number) => parts.slice(0, partIndex).reduce((sum, part) => sum + items.filter(item => item.componentId === part.id).length, 0);

  const partHeading = (part: EditorPart, index: number) => {
    const name = partName(parts, part.id);
    const moves = { canMoveUp: index > 0, canMoveDown: index < parts.length - 1, canRemove: parts.length > 1,
      onMove: (by: -1 | 1) => { hold(part.id); actions.movePart(part.id, by); }, onRemove: () => askToRemovePart(part) };
    return <View ref={view => register(part.id, view)} collapsable={false}>
      {openId !== part.id
        ? <ClosedRow isHeading text={name} detail={part.notes.trim()} accessibilityLabel={`Part ${index + 1}, ${[name, part.notes.trim()].filter(Boolean).join(', ')}`}
          onOpen={() => { hold(part.id); actions.open(part.id); }} moves={moves} />
        : <View style={[card, styles.partCard]}><OpenRow title={`Part ${index + 1}`} noun={`part ${index + 1}`} onDone={() => { Keyboard.dismiss(); hold(part.id); actions.open(null); }} moves={moves}>
          <TextInput style={[editorStyles.input, { color: colors.text, backgroundColor: colors.background, borderColor: colors.border }]} value={part.name}
            onChangeText={value => actions.setPart(part.id, 'name', value.replace(/\s*\n\s*/g, ' '))} ref={input => actions.register(`part:${part.id}`, input)} multiline submitBehavior="blurAndSubmit"
            placeholder="Sauce, filling, side…" placeholderTextColor={colors.textMuted} accessibilityLabel={`Name for recipe part ${index + 1}`} />
          <TextInput style={[editorStyles.input, { color: colors.text, backgroundColor: colors.background, borderColor: colors.border }]} value={part.notes}
            onChangeText={value => actions.setPart(part.id, 'notes', value)} multiline
            placeholder="Optional notes for this part" placeholderTextColor={colors.textMuted} accessibilityLabel={`Notes for recipe part ${index + 1}`} />
        </OpenRow></View>}
    </View>;
  };
  /** A line nobody has typed on yet is ready to type on when it's the only one. */
  const loneIngredient = ingredients.length === 1 && isBlankIngredient(ingredients[0]), loneStep = steps.length === 1 && !steps[0].text.trim();

  return <>
    <View style={editorStyles.section}>
      <Text accessibilityRole="header" fitWidth={width - 2 * layout.margin} style={[editorStyles.sectionTitle, editorStyles.sectionTitleAlone]}>{'Ingredients\u00a0*'}</Text>
      {amountsNote}
      {parts.map((part, partIndex) => {
        const own = inPart(ingredients, part.id), before = countBefore(ingredients, partIndex);
        return <View key={part.id} style={partIndex > 0 && styles.nextPart}>
          {hasParts && partHeading(part, partIndex)}
          {own.length > 0 && <View style={card}>{own.map((item, index) => row(item.id, index,
            <IngredientRow item={item} number={before + index + 1} isOpen={openId === item.id || loneIngredient} isStacked={isStacked} parts={several} canConfirmBlank={canConfirmBlank}
              {...movesIn('ingredients', index, own.length)} actions={actions} onToggle={onToggle} onMove={moveIngredient} onChooseUnit={setUnitFor} />))}</View>}
          {add('Add ingredient', hasParts ? `Add ingredient to ${partName(parts, part.id)}` : 'Add ingredient', () => actions.addIngredient(part.id))}
        </View>;
      })}
      {add('Add a part', 'Add a part, for a sauce, filling or side', actions.addPart)}
      <Text style={[styles.hint, { color: colors.textSecondary }]}>For a sauce, filling or side with its own ingredients and steps.</Text>
    </View>

    <View style={editorStyles.section}>
      <Text accessibilityRole="header" fitWidth={width - 2 * layout.margin} style={[editorStyles.sectionTitle, editorStyles.sectionTitleAlone]}>{'Steps\u00a0*'}</Text>
      {parts.map((part, partIndex) => {
        const own = inPart(steps, part.id), before = countBefore(steps, partIndex);
        return <View key={part.id} style={partIndex > 0 && styles.nextPart}>
          {hasParts && <Text accessibilityRole="header" style={styles.partName}>{partName(parts, part.id)}</Text>}
          {own.length > 0 && <View style={card}>{own.map((step, index) => row(step.id, index,
            <StepRow step={step} number={before + index + 1} isOpen={openId === step.id || loneStep} parts={several}
              {...movesIn('steps', index, own.length)} actions={actions} onToggle={onToggle} onMove={moveStep} />))}</View>}
          {add('Add step', hasParts ? `Add step to ${partName(parts, part.id)}` : 'Add step', () => actions.addStep(part.id))}
        </View>;
      })}
    </View>
    <UnitPicker visible={unitFor !== null} value={ingredients.find(item => item.id === unitFor)?.unit ?? ''} onClose={() => setUnitFor(null)}
      onChoose={unit => { if (unitFor) actions.setField(unitFor, 'unit', unit); }} />
  </>;
}

const styles = StyleSheet.create({
  line: { height: StyleSheet.hairlineWidth, marginLeft: spacing.md },
  nextPart: { marginTop: spacing.md },
  partCard: { marginBottom: spacing.sm },
  partName: { fontSize: 17, lineHeight: 23, fontWeight: '600', marginBottom: spacing.sm },
  add: { alignSelf: 'flex-start', minHeight: 48, flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  addText: { flexShrink: 1, fontSize: 17, lineHeight: 22, fontWeight: '600' },
  hint: { fontSize: 15, lineHeight: 20 },
});
