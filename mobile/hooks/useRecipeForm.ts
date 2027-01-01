import { useEffect, useRef, useState } from 'react';
import { Alert } from 'react-native';
import { useRecipeLists } from '@/hooks/useRecipeLists';
import { api, type NutritionEstimateValues } from '@/lib/api';
import { hasNutritionValues } from '@/lib/nutritionPresentation';
import { equipmentFromText } from '@/lib/recipeEquipment';
import { componentsToSave, firstMissing, isBlankIngredient, listsFromDraft, nutritionInputs, nutritionInputsFromDraft, type RecipeLists } from '@/lib/recipeEditor';
import type { Nutrition } from '@/types/recipe';

const WORDS = ['title', 'servings', 'prepTime', 'cookTime', 'totalTime', 'notes', 'equipment', 'tags'] as const;
export type RecipeWords = Record<(typeof WORDS)[number], string>;
export const noWords: RecipeWords = { title: '', servings: '', prepTime: '', cookTime: '', totalTime: '', notes: '', equipment: '', tags: '' };

export interface HeldNutrition {
  perServing: NutritionEstimateValues | null;
  total: NutritionEstimateValues | null;
  basis: 'source' | 'recipe_servings' | 'whole_recipe';
  assumptions: string[];
  model: string | null;
  /** The ingredients and servings it was worked out from. */
  inputs: string | null;
  /** Estimated on this page, rather than saved with the recipe before. */
  isNew: boolean;
}
export const noNutrition: HeldNutrition = { perServing: null, total: null, basis: 'recipe_servings', assumptions: [], model: null, inputs: null, isNew: false };

/** Zero is a real value; a missing one isn't. */
const numbers = (values: object | null | undefined): NutritionEstimateValues | null =>
  values ? Object.fromEntries(Object.entries(values).filter(([, value]) => typeof value === 'number')) : null;
export function nutritionFrom(nutrition: Nutrition | null | undefined, lists: RecipeLists, servings: string, model: string | null = null): HeldNutrition {
  if (!nutrition) return { ...noNutrition, model };
  return {
    perServing: hasNutritionValues(nutrition.perServing) ? numbers(nutrition.perServing) : null, total: numbers(nutrition.total),
    basis: nutrition.servingBasis ?? 'recipe_servings', assumptions: nutrition.assumptions ?? [], model,
    inputs: nutritionInputs(lists.ingredients, servings), isNew: false,
  };
}

const tagList = (tags: string) => tags.split(',').map(tag => tag.trim()).filter(Boolean);

/** Everything typed in Write your own and Edit recipe, what's saved from it, and the draft that keeps it. */
export function useRecipeForm(initial: () => { words: RecipeWords; lists: RecipeLists; nutrition: HeldNutrition }) {
  const [start] = useState(initial);
  const [words, setWords] = useState(start.words);
  const [nutrition, setNutrition] = useState(start.nutrition);
  const [busy, setBusy] = useState<{ tags?: boolean; nutrition?: boolean }>({});
  const editor = useRecipeLists(() => start.lists);
  const inputs = nutritionInputs(editor.ingredients, words.servings);
  const now = useRef({ inputs, mounted: false });
  now.current.inputs = inputs;
  useEffect(() => { now.current.mounted = true; return () => { now.current.mounted = false; }; }, []);

  const named = editor.ingredients.filter(item => item.name.trim());
  const setWord = (key: keyof RecipeWords, value: string) => setWords(current => ({ ...current, [key]: value }));
  /** Adds to what's typed: a suggestion never takes a tag away. */
  const suggestTags = async () => {
    setBusy(current => ({ ...current, tags: true }));
    try {
      const { tags } = await api.suggestTags(words.title.trim() || 'Untitled Recipe', named.map(item => item.name.trim()));
      setWords(current => {
        const typed = tagList(current.tags), known = new Set(typed.map(tag => tag.toLowerCase()));
        return { ...current, tags: [...typed, ...tags.filter(tag => !known.has(tag.trim().toLowerCase()))].join(', ') };
      });
    } catch {
      if (now.current.mounted) Alert.alert('Couldn’t suggest tags', 'Please try again in a moment.');
    } finally { setBusy(current => ({ ...current, tags: false })); }
  };
  const estimateNutrition = async () => {
    const asked = inputs, servings = words.servings ? Number(words.servings) : null;
    setBusy(current => ({ ...current, nutrition: true }));
    try {
      const response = await api.estimateNutrition(named.map(item => [item.quantity, item.unit, item.name].map(value => value.trim()).filter(Boolean).join(' ')), servings);
      if (!now.current.mounted) return;
      if (now.current.inputs !== asked) { Alert.alert('The recipe changed', 'The ingredients or servings changed during the estimate. Estimate again.'); return; }
      setNutrition({
        perServing: hasNutritionValues(response.nutrition) ? response.nutrition : null, total: response.total ?? null,
        basis: response.servingBasis ?? (servings ? 'recipe_servings' : 'whole_recipe'), assumptions: response.assumptions ?? [], model: response.model ?? null,
        inputs: asked, isNew: true,
      });
    } catch {
      if (now.current.mounted) Alert.alert('Couldn’t estimate nutrition', 'Please try again in a moment.');
    } finally { setBusy(current => ({ ...current, nutrition: false })); }
  };

  /** What both screens send. */
  const toSave = () => {
    const components = componentsToSave(editor.lists), tags = tagList(words.tags);
    return {
      title: words.title.trim(),
      servings: words.servings ? parseInt(words.servings, 10) : null,
      prep_time: words.prepTime.trim() || null, cook_time: words.cookTime.trim() || null, total_time: words.totalTime.trim() || null,
      components, ingredients: components.flatMap(part => part.ingredients), steps: components.flatMap(part => part.steps),
      equipment: equipmentFromText(words.equipment), notes: words.notes.trim() || null, tags: tags.length ? tags : null,
    };
  };
  const draft = {
    ...words, recipeComponents: editor.parts, ingredients: editor.ingredients, steps: editor.steps,
    estimatedNutrition: nutrition.perServing, estimatedNutritionTotal: nutrition.total, nutritionBasis: nutrition.basis, nutritionAssumptions: nutrition.assumptions,
    nutritionModel: nutrition.model, nutritionFingerprint: nutrition.inputs, nutritionIsNew: nutrition.isNew,
  };
  /** Puts a draft back, from this version or an older one that held less. */
  const restore = (saved: Partial<typeof draft>) => {
    setWords(current => Object.fromEntries(WORDS.map(key => [key, typeof saved[key] === 'string' ? saved[key] : current[key]])) as RecipeWords);
    editor.reset(listsFromDraft(saved));
    if (saved.estimatedNutrition !== undefined || saved.estimatedNutritionTotal !== undefined) setNutrition({
      perServing: saved.estimatedNutrition ?? null, total: saved.estimatedNutritionTotal ?? null, basis: saved.nutritionBasis ?? 'recipe_servings',
      assumptions: saved.nutritionAssumptions ?? [], model: saved.nutritionModel ?? null, inputs: nutritionInputsFromDraft(saved.nutritionFingerprint), isNew: !!saved.nutritionIsNew,
    });
  };
  /** Says what's missing, and OK leads to it. */
  const asksForMissing = (needs: Parameters<typeof firstMissing>[2]) => {
    const missing = firstMissing(words.title, editor.lists, needs);
    if (missing) Alert.alert(missing.what, missing.why, [{ text: 'OK', onPress: () => editor.actions.open(missing.id, missing.key) }]);
    return !!missing;
  };
  const hasSteps = editor.steps.some(step => step.text.trim());
  return {
    words, setWord, editor, nutrition, draft, restore, toSave, asksForMissing, suggestTags, estimateNutrition,
    hasNutrition: hasNutritionValues(nutrition.perServing) || hasNutritionValues(nutrition.total),
    isNutritionStale: nutrition.inputs !== inputs,
    hasIngredients: named.length > 0, hasSteps,
    /** Whether there's anything at all to lose. */
    hasAnything: hasSteps || Object.values(words).some(text => text.trim()) || editor.ingredients.some(item => !isBlankIngredient(item)) || editor.parts.length > 1 || !!editor.parts[0].notes.trim(),
    isSuggesting: !!busy.tags, isEstimating: !!busy.nutrition,
  };
}
export type RecipeForm = ReturnType<typeof useRecipeForm>;
