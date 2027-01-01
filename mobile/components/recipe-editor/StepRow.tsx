import { memo } from 'react';
import { Keyboard } from 'react-native';
import { TextInput, useColors } from '@/components/Themed';
import type { RecipeListActions } from '@/hooks/useRecipeLists';
import type { EditorPart, EditorStep } from '@/lib/recipeEditor';
import { ClosedRow, OpenRow, type RowMoves } from './EditorRow';
import { PartButton } from './PartButton';
import { editorStyles } from './styles';

export const StepRow = memo(function StepRow({ step, number, isOpen, parts, canMoveUp, canMoveDown, canRemove, actions, onToggle, onMove }: Pick<RowMoves, 'canMoveUp' | 'canMoveDown' | 'canRemove'> & {
  step: EditorStep;
  number: number;
  isOpen: boolean;
  parts?: EditorPart[];
  actions: RecipeListActions;
  onToggle: (id: string, open: boolean) => void;
  onMove: (id: string, by: -1 | 1) => void;
}) {
  const colors = useColors();
  const { id } = step, noun = `step ${number}`;
  const does = { canMoveUp, canMoveDown, canRemove, onMove: (by: -1 | 1) => onMove(id, by), onRemove: () => actions.remove('steps', id) };
  if (!isOpen) return <ClosedRow number={`${number}.`} text={step.text.trim()} accessibilityLabel={`Step ${number}, ${step.text.trim()}`} onOpen={() => onToggle(id, true)} moves={does} />;
  return <OpenRow title={`Step ${number}`} noun={noun} onDone={canRemove || step.text.trim() ? () => { Keyboard.dismiss(); onToggle(id, false); } : undefined} moves={does}
    extra={parts && <PartButton parts={parts} partId={step.componentId} noun={noun} onChoose={partId => actions.toPart('steps', id, partId)} />}>
    <TextInput style={[editorStyles.input, { color: colors.text, backgroundColor: colors.background, borderColor: colors.border, minHeight: 88 }]}
      value={step.text} onChangeText={text => actions.setStep(id, text)} onFocus={() => actions.open(id)} ref={input => actions.register(`step:${id}`, input)}
      multiline placeholder="Describe this step" placeholderTextColor={colors.textMuted} accessibilityLabel={`Step ${number}`} />
  </OpenRow>;
});
