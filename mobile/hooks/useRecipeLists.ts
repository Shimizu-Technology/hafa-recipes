import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AccessibilityInfo, type TextInput as NativeTextInput } from 'react-native';
import {
  emptyLists, inPart, moveItem, moveToPart, newIngredient, newPart, newStep, partContents, removePart, restoreItem, setIngredientField,
  withoutBlankLines, type EditorIngredient, type EditorStep, type IngredientField, type RecipeLists,
} from '@/lib/recipeEditor';
import { hideToast, showToast } from '@/lib/toast';

export type ListKind = 'ingredients' | 'steps';
/** A field by name: `name:<id>`, `quantity:<id>`, `unit:<id>`, `step:<id>`, `part:<id>`. */
type FieldKey = string;

/**
 * The parts, ingredients and steps being typed, with one of them open at a time. Everything a row calls keeps its
 * identity, so typing in one row draws only that row again, however long the recipe is.
 */
export function useRecipeLists(initial: () => RecipeLists = emptyLists) {
  const [lists, setLists] = useState(initial);
  const [openId, setOpenId] = useState<string | null>(null);
  const [focus, setFocus] = useState<{ key: FieldKey } | null>(null);
  const latest = useRef(lists), openNow = useRef(openId);
  latest.current = lists; openNow.current = openId;
  const fields = useRef(new Map<FieldKey, NativeTextInput>());
  /** The Undo on offer. It's for these lists, so it goes with them: with VoiceOver on, a toast stays until it's answered. */
  const undo = useRef<number | null>(null);
  const dropUndo = () => { if (undo.current !== null) hideToast(undo.current); undo.current = null; };
  useEffect(() => dropUndo, []);
  // After the row it's in has opened.
  useEffect(() => { if (focus) fields.current.get(focus.key)?.focus(); }, [focus]);

  const register = useCallback((key: FieldKey, input: NativeTextInput | null) => {
    if (input) fields.current.set(key, input); else fields.current.delete(key);
  }, []);

  /** Opens a row and closes the one before it, putting the cursor in `field` when there's one to put it in. */
  const open = useCallback((id: string | null, field?: FieldKey) => {
    if (openNow.current === id && !field) return;
    setLists(current => withoutBlankLines(current, id));
    setOpenId(id);
    if (field) setFocus({ key: field });
  }, []);

  const actions = useMemo(() => {
    const say = (words: string) => AccessibilityInfo.announceForAccessibility?.(words);
    const edit = (change: (item: EditorIngredient) => EditorIngredient) => (id: string) =>
      setLists(current => ({ ...current, ingredients: current.ingredients.map(item => item.id === id ? change(item) : item) }));
    const api = {
      open, register,
      goTo: (key: FieldKey) => setFocus({ key }),
      setField: (id: string, field: IngredientField, value: string) => edit(item => setIngredientField(item, field, value))(id),
      change: (id: string, change: (item: EditorIngredient) => EditorIngredient) => edit(change)(id),
      setStep: (id: string, text: string) => setLists(current => ({ ...current, steps: current.steps.map(step => step.id === id ? { ...step, text, reviewed: true } : step) })),
      setPart: (id: string, field: 'name' | 'notes', value: string) => setLists(current => ({ ...current, parts: current.parts.map(part => part.id === id ? { ...part, [field]: value } : part) })),
      addIngredient(partId: string) {
        const item = newIngredient(partId);
        setLists(current => withoutBlankLines({ ...current, ingredients: [...current.ingredients, item] }, item.id));
        setOpenId(item.id); setFocus({ key: `name:${item.id}` });
      },
      addStep(partId: string) {
        const step = newStep(partId);
        setLists(current => withoutBlankLines({ ...current, steps: [...current.steps, step] }, step.id));
        setOpenId(step.id); setFocus({ key: `step:${step.id}` });
      },
      addPart() {
        const part = newPart();
        setLists(current => ({ ...withoutBlankLines(current), parts: [...current.parts, part] }));
        setOpenId(part.id); setFocus({ key: `part:${part.id}` });
      },
      /** From an ingredient's unit: on to the next in its part, or a new one after the last. */
      next(id: string) {
        const all = latest.current.ingredients, item = all.find(one => one.id === id);
        if (!item) return;
        const own = inPart(all, item.componentId), after = own[own.indexOf(item) + 1];
        if (after) open(after.id, `name:${after.id}`);
        else if (item.name.trim()) api.addIngredient(item.componentId);
        else fields.current.get(`unit:${id}`)?.blur();
      },
      move(kind: ListKind, id: string, by: -1 | 1) {
        const moved = moveItem<EditorIngredient | EditorStep>(latest.current[kind], id, by);
        if (moved === latest.current[kind]) return;
        setLists(current => ({ ...current, [kind]: moveItem<EditorIngredient | EditorStep>(current[kind], id, by) }));
        const own = inPart(moved, moved.find(item => item.id === id)!.componentId);
        say(`Now ${own.findIndex(item => item.id === id) + 1} of ${own.length}`);
      },
      movePart: (id: string, by: -1 | 1) => setLists(current => ({ ...current, parts: moveItem(current.parts, id, by) })),
      toPart: (kind: ListKind, id: string, partId: string) => setLists(current => ({ ...current, [kind]: moveToPart<EditorIngredient | EditorStep>(current[kind], id, partId) })),
      remove(kind: ListKind, id: string) {
        const before = latest.current[kind], item = before.find(one => one.id === id);
        if (!item) return;
        const order = inPart<EditorIngredient | EditorStep>(before, item.componentId).map(one => one.id), stillOpen = openNow.current === id ? null : openNow.current;
        setLists(current => withoutBlankLines({ ...current, [kind]: current[kind].filter(one => one.id !== id) }, stillOpen));
        setOpenId(current => current === id ? null : current);
        undo.current = showToast({
          message: kind === 'steps' ? 'Step removed' : 'Ingredient removed', actionLabel: 'Undo',
          onAction: () => {
            const openId = openNow.current;
            setLists(current => withoutBlankLines({ ...current, [kind]: restoreItem<EditorIngredient | EditorStep>(current[kind], item, order, current.parts) }, openId));
          },
        });
      },
      /** What's in a part, to ask about before it goes. */
      contents: (id: string) => partContents(latest.current, id),
      removePart(id: string, keep: boolean) {
        setLists(current => removePart(current, id, keep));
        setOpenId(null);
      },
    };
    return api;
  }, [open]);

  const reset = useCallback((next: RecipeLists) => { dropUndo(); setOpenId(null); setLists(next); }, []);
  return { ...lists, lists, reset, openId, actions };
}
export type RecipeListActions = ReturnType<typeof useRecipeLists>['actions'];
export type RecipeListsState = ReturnType<typeof useRecipeLists>;
