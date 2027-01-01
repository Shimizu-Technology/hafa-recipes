import { formatIngredientAmount } from '@/lib/quantityPresentation';
import { isRecipePathVerified, type IngredientFieldReview } from '@/lib/recipeFieldReview';
import { hasStatedIngredientAmount } from '@/lib/recipeTrust';
import type { QuantityEstimate, SiteSuggestion } from '@/types/recipe';

/**
 * What Write your own and Edit Recipe hold while a recipe is being typed: its parts, and the ingredients and steps in
 * them. Each list keeps one order for the whole recipe; the order within a part is the order of that part's own items.
 */
export interface EditorPart { id: string; name: string; notes: string }

export interface EditorIngredient {
  id: string;
  componentId: string;
  name: string;
  quantity: string;
  unit: string;
  notes: string;
  estimatedCost?: number | null;
  quantityEstimate?: QuantityEstimate | null;
  siteSuggestion?: SiteSuggestion | null;
  /** The fields as they were before a site suggestion was used, for an exact undo. */
  beforeSiteSuggestion?: Pick<EditorIngredient, 'quantity' | 'unit' | 'confirmedNoAmount' | 'reviewedFields'> | null;
  confirmedNoAmount?: boolean;
  reviewedFields: IngredientFieldReview;
}

export interface EditorStep { id: string; componentId: string; text: string; reviewed: boolean }

export interface RecipeLists { parts: EditorPart[]; ingredients: EditorIngredient[]; steps: EditorStep[] }

export type IngredientField = 'name' | 'quantity' | 'unit' | 'notes';
type Item = { id: string; componentId: string };

const MAIN = 'Main';
let count = 0;
/** Two things added in the same millisecond still get their own id. */
const newId = (kind: string) => `${kind}-${Date.now().toString(36)}-${++count}`;
const text = (value: unknown) => value == null ? '' : String(value);

export const newPart = (name = ''): EditorPart => ({ id: newId('component'), name, notes: '' });
export const newStep = (componentId: string, value = ''): EditorStep => ({ id: newId('step'), componentId, text: value, reviewed: false });
export const newIngredient = (componentId: string, from: Partial<EditorIngredient> = {}): EditorIngredient => ({
  name: '', quantity: '', unit: '', notes: '', estimatedCost: null,
  ...from,
  id: newId('ingredient'), componentId,
  reviewedFields: { ...(from.reviewedFields ?? { name: false, quantity: false, unit: false }) },
});

/** A new recipe: one part nobody has to think about, with a line ready in each list. */
export function emptyLists(): RecipeLists {
  const part = newPart(MAIN);
  return { parts: [part], ingredients: [newIngredient(part.id)], steps: [newStep(part.id)] };
}

/** There is always a part, and a line to type on in each list. */
function complete({ parts, ingredients, steps }: RecipeLists): RecipeLists {
  const all = parts.length ? parts : [newPart(MAIN)];
  return {
    parts: all,
    ingredients: ingredients.length ? ingredients : [newIngredient(all[0].id)],
    steps: steps.length ? steps : [newStep(all[0].id)],
  };
}

/** A saved or captured recipe, in parts or in the older two flat lists. `evidence` is what was already checked. */
export function listsFromRecipe(extracted: any, evidence?: unknown): RecipeLists {
  const source: any[] = extracted?.components?.length ? extracted.components
    : [{ name: MAIN, ingredients: extracted?.ingredients ?? [], steps: extracted?.steps ?? [] }];
  const checked = (path: string) => isRecipePathVerified(evidence, path);
  const parts = source.map((part, index) => ({ ...newPart(part.name || `Part ${index + 1}`), notes: part.notes || '' }));
  return complete({
    parts,
    ingredients: source.flatMap((part, at) => (part.ingredients ?? []).map((item: any, index: number) => {
      const path = `components.${at}.ingredients.${index}`;
      return newIngredient(parts[at].id, {
        name: item.name || '', quantity: text(item.quantity), unit: item.unit || '', notes: item.notes || '',
        quantityEstimate: item.quantityEstimate, siteSuggestion: item.siteSuggestion, estimatedCost: item.estimatedCost ?? null,
        reviewedFields: { name: checked(`${path}.name`), quantity: checked(`${path}.quantity`), unit: checked(`${path}.unit`) },
      });
    })),
    steps: source.flatMap((part, at) => (part.steps ?? []).map((value: string, index: number) =>
      ({ ...newStep(parts[at].id, text(value)), reviewed: checked(`components.${at}.steps.${index}`) }))),
  });
}

/**
 * A draft from this phone. Drafts of a recipe being written used to hold two flat lists, with "1", "2" for ids and no
 * parts; they become one part with every line that was typed. Anything in a part that isn't there goes in the first one.
 */
export function listsFromDraft(saved: { recipeComponents?: EditorPart[]; ingredients?: Partial<EditorIngredient>[]; steps?: Partial<EditorStep>[] }): RecipeLists {
  const parts = saved.recipeComponents?.length
    ? saved.recipeComponents.map(part => ({ id: part.id, name: text(part.name), notes: text(part.notes) })) : [newPart(MAIN)];
  const home = (id?: string) => parts.some(part => part.id === id) ? id! : parts[0].id;
  return complete({
    parts,
    ingredients: (saved.ingredients ?? []).map(item => newIngredient(home(item.componentId), {
      ...item, name: text(item.name), quantity: text(item.quantity), unit: text(item.unit), notes: text(item.notes),
    })),
    steps: (saved.steps ?? []).map(step => ({ ...newStep(home(step.componentId), text(step.text)), reviewed: !!step.reviewed })),
  });
}

export const inPart = <T extends Item>(items: T[], componentId: string) => items.filter(item => item.componentId === componentId);

/** One place up or down among the items of its own part. At either end nothing changes. */
export function moveItem<T extends { id: string; componentId?: string }>(items: T[], id: string, by: -1 | 1): T[] {
  const from = items.findIndex(item => item.id === id);
  if (from < 0) return items;
  let to = from + by;
  while (items[to] && items[to].componentId !== items[from].componentId) to += by;
  if (!items[to]) return items;
  const next = [...items];
  [next[from], next[to]] = [next[to], next[from]];
  return next;
}

/** Another part takes the item at its end. A page amount was matched within one part, so it doesn't follow. */
export function moveToPart<T extends Item>(items: T[], id: string, componentId: string): T[] {
  const item = items.find(one => one.id === id);
  if (!item || item.componentId === componentId) return items;
  return [...items.filter(one => one.id !== id), { ...item, componentId, ...('siteSuggestion' in item ? { siteSuggestion: null, beforeSiteSuggestion: null } : {}) }];
}

/** How much is written in a part, for asking before it goes. */
export const partContents = (lists: RecipeLists, id: string) => ({
  ingredients: inPart(lists.ingredients, id).filter(hasWords).length,
  steps: inPart(lists.steps, id).filter(step => step.text.trim()).length,
});

/** Takes a part out. With `keep`, what's in it goes to the end of the part before it, or to the start of the one after. */
export function removePart(lists: RecipeLists, id: string, keep: boolean): RecipeLists {
  const at = lists.parts.findIndex(part => part.id === id);
  if (at < 0 || lists.parts.length === 1) return lists;
  const into = lists.parts[at - 1] ?? lists.parts[at + 1];
  const merge = <T extends Item>(items: T[], written: (item: T) => boolean) => {
    const others = items.filter(item => item.componentId !== id);
    if (!keep) return others;
    const moved = inPart(items, id).filter(written).map(item => ({ ...item, componentId: into.id, ...('siteSuggestion' in item ? { siteSuggestion: null, beforeSiteSuggestion: null } : {}) }));
    return at > 0 ? [...others, ...moved] : [...moved, ...others];
  };
  return complete({ parts: lists.parts.filter(part => part.id !== id), ingredients: merge(lists.ingredients, hasWords), steps: merge(lists.steps, step => !!step.text.trim()) });
}

/** One plain part needs no heading: nobody asked for parts. */
export const showsParts = ({ parts }: Pick<RecipeLists, 'parts'>) => parts.length > 1 || !!parts[0]?.notes.trim() || ![MAIN.toLowerCase(), ''].includes(parts[0]?.name.trim().toLowerCase() ?? '');
export const partName = (parts: EditorPart[], id: string) => {
  const at = parts.findIndex(part => part.id === id);
  return parts[at]?.name.trim() || (at > 0 ? `Part ${at + 1}` : MAIN);
};

function hasWords(item: EditorIngredient) { return [item.name, item.quantity, item.unit, item.notes].some(value => value.trim()); }
/** An amount or a note without a name would be left out of the saved recipe, so it's asked for instead. */
export const unnamedIngredient = (ingredients: EditorIngredient[]) => ingredients.find(item => hasWords(item) && !item.name.trim());
/** A part that was named or noted and never filled would be left out too. */
export const unfilledPart = (lists: RecipeLists) => lists.parts.length < 2 ? undefined : lists.parts.find(part => {
  const { ingredients, steps } = partContents(lists, part.id);
  return !ingredients && !steps && !!(part.notes.trim() || (part.name.trim() && part.name.trim() !== MAIN));
});
/** "2 cups rice", as it reads on the recipe. */
export const ingredientLine = (item: Pick<EditorIngredient, 'name' | 'quantity' | 'unit'>) =>
  [hasStatedIngredientAmount(item.quantity) ? formatIngredientAmount(item.quantity.trim(), item.unit.trim()) : item.unit.trim(), item.name.trim()].filter(Boolean).join(' ');

/** The amount fields hold exactly the linked-site suggestion. */
export function isUsingSiteSuggestion(item: EditorIngredient): boolean {
  const suggestion = item.siteSuggestion;
  return !!suggestion && item.quantity.trim() === suggestion.quantity && item.unit.trim() === (suggestion.unit?.trim() ?? '');
}
/** An amount someone else worked out is waiting beside a blank one. */
export const hasSuggestion = (item: EditorIngredient) =>
  (!!item.siteSuggestion && !hasStatedIngredientAmount(item.quantity)) || (!!item.quantityEstimate && !item.quantity.trim());

export function setIngredientField(item: EditorIngredient, field: IngredientField, value: string): EditorIngredient {
  if (field === 'notes') return { ...item, notes: value };
  return {
    ...item,
    [field]: value,
    quantityEstimate: null,
    // A renamed ingredient is no longer the one the page amount was matched to.
    siteSuggestion: field === 'name' && value !== item.name ? null : item.siteSuggestion,
    // Re-entering the same value is not a change, so undo can still restore.
    beforeSiteSuggestion: value === item[field] ? item.beforeSiteSuggestion : null,
    confirmedNoAmount: field === 'quantity' ? false : item.confirmedNoAmount,
    reviewedFields: { ...item.reviewedFields, [field]: true },
  };
}

export function takeEstimate(item: EditorIngredient): EditorIngredient {
  if (!item.quantityEstimate) return item;
  const unit = item.quantityEstimate.unit?.trim() || '';
  return {
    ...item, quantity: item.quantityEstimate.quantity, unit: unit || item.unit,
    quantityEstimate: null, beforeSiteSuggestion: null, confirmedNoAmount: false,
    reviewedFields: { ...item.reviewedFields, quantity: true, ...(unit ? { unit: true } : {}) },
  };
}

/**
 * Uses a linked-site amount, or puts back what was there. The estimate stays until the save, so the card keeps its
 * layout; saving a stated amount drops both suggestions.
 */
export function toggleSiteSuggestion(item: EditorIngredient): EditorIngredient {
  const suggestion = item.siteSuggestion;
  if (!suggestion) return item;
  if (isUsingSiteSuggestion(item)) return { ...item, quantity: '', ...item.beforeSiteSuggestion, beforeSiteSuggestion: null };
  const unit = suggestion.unit?.trim() || '';
  return {
    ...item,
    beforeSiteSuggestion: { quantity: item.quantity, unit: item.unit, confirmedNoAmount: item.confirmedNoAmount, reviewedFields: item.reviewedFields },
    quantity: suggestion.quantity,
    // The amount is used as shown: a unitless suggestion clears an old unit; undo restores it.
    unit, confirmedNoAmount: false,
    reviewedFields: { ...item.reviewedFields, quantity: true, ...(unit ? { unit: true } : {}) },
  };
}

export const confirmNoAmount = (item: EditorIngredient): EditorIngredient => ({
  ...item, quantity: '', quantityEstimate: null, beforeSiteSuggestion: null, confirmedNoAmount: true,
  reviewedFields: { ...item.reviewedFields, quantity: true },
});

/** What's saved: every part with something in it, in order. Blank lines are left out. */
export function componentsToSave({ parts, ingredients, steps }: RecipeLists) {
  return parts.map(part => ({
    name: partName(parts, part.id),
    notes: part.notes.trim() || null,
    ingredients: inPart(ingredients, part.id).filter(item => item.name.trim()).map(item => ({
      name: item.name.trim(), quantity: item.quantity.trim() || null, unit: item.unit.trim() || null, notes: item.notes.trim() || null,
      quantityEstimate: item.quantity.trim() ? null : item.quantityEstimate,
      siteSuggestion: hasStatedIngredientAmount(item.quantity) ? null : item.siteSuggestion,
      estimatedCost: item.estimatedCost ?? null,
    })),
    steps: inPart(steps, part.id).map(step => step.text.trim()).filter(Boolean),
  })).filter(part => part.ingredients.length > 0 || part.steps.length > 0);
}

/**
 * Puts back an item that was just removed: beside the ones it was between (`order` is its part's, with it in), whatever has
 * moved since. If its part has gone, it ends the first one, without the amount found for it in the part it was in.
 */
export function restoreItem<T extends Item>(items: T[], item: T, order: string[], parts: EditorPart[]): T[] {
  if (items.some(one => one.id === item.id)) return items;
  const home = parts.some(part => part.id === item.componentId) ? item
    : { ...item, componentId: parts[0].id, ...('siteSuggestion' in item ? { siteSuggestion: null, beforeSiteSuggestion: null } : {}) };
  const was = order.indexOf(item.id), find = (ids: string[]) => ids.map(id => items.findIndex(one => one.id === id && one.componentId === home.componentId)).find(at => at >= 0);
  const next = find(order.slice(was + 1)), previous = find(order.slice(0, was).reverse());
  const at = next ?? (previous === undefined ? items.length : previous + 1);
  return [...items.slice(0, at), home, ...items.slice(at)];
}

export const isBlankIngredient = (item: EditorIngredient) => !hasWords(item) && !item.quantityEstimate && !item.siteSuggestion;
/** Lines nobody typed on go when they're left, so "Add ingredient" twice doesn't leave a gap. Each list keeps one. */
export function withoutBlankLines(lists: RecipeLists, except?: string | null): RecipeLists {
  const ingredients = lists.ingredients.filter(item => item.id === except || !isBlankIngredient(item));
  const steps = lists.steps.filter(step => step.id === except || step.text.trim());
  if (ingredients.length === lists.ingredients.length && steps.length === lists.steps.length) return lists;
  return complete({ parts: lists.parts, ingredients: ingredients.length ? ingredients : lists.ingredients.slice(0, 1), steps: steps.length ? steps : lists.steps.slice(0, 1) });
}

/** What the lists say, without the ids and the blank lines, for knowing whether anything changed. */
export function listsContent({ parts, ingredients, steps }: RecipeLists, withReview: boolean) {
  return JSON.stringify(parts.map(part => [
    part.name, part.notes,
    inPart(ingredients, part.id).filter(item => !isBlankIngredient(item)).map(item => [item.name, item.quantity, item.unit, item.notes,
      item.quantityEstimate ?? null, item.siteSuggestion ?? null, withReview && [item.reviewedFields, !!item.confirmedNoAmount]]),
    inPart(steps, part.id).filter(step => step.text.trim()).map(step => [step.text, withReview && step.reviewed]),
  ]));
}

/** The amounts a nutrition estimate is worked out from. Their order and blank lines don't change it. */
export const nutritionInputs = (ingredients: EditorIngredient[], servings: string) => JSON.stringify([servings.trim(),
  ingredients.filter(item => item.name.trim()).map(item => [item.name, item.quantity, item.unit].map(value => value.trim()).join('|')).sort()]);

/** An estimate saved in an older draft names its ingredients and servings in its own way. */
export function nutritionInputsFromDraft(saved: unknown): string | null {
  if (typeof saved !== 'string') return null;
  try {
    const held = JSON.parse(saved);
    return Array.isArray(held) ? saved : nutritionInputs((held.ingredients ?? []).map((item: Partial<EditorIngredient>) => newIngredient('', item)), text(held.servings));
  } catch { return null; }
}

/** What to fill in before a recipe is saved, and where. Nothing typed is ever left out without saying so. */
export function firstMissing(title: string, lists: RecipeLists, { needsIngredient, needsStep }: { needsIngredient: boolean; needsStep: boolean }): { what: string; why: string; id: string | null; key: string } | null {
  if (!title.trim()) return { what: 'Add a title', why: 'Your recipe needs one before it’s saved.', id: null, key: 'title' };
  const unnamed = unnamedIngredient(lists.ingredients), empty = unfilledPart(lists);
  if (unnamed) return { what: 'Name this ingredient', why: `“${ingredientLine(unnamed) || unnamed.notes.trim()}” needs a name before it’s saved.`, id: unnamed.id, key: `name:${unnamed.id}` };
  if (needsIngredient && !lists.ingredients.some(item => item.name.trim())) return { what: 'Add an ingredient', why: 'Your recipe needs at least one before it’s saved.', id: lists.ingredients[0].id, key: `name:${lists.ingredients[0].id}` };
  if (needsStep && !lists.steps.some(step => step.text.trim())) return { what: 'Add a step', why: 'Your recipe needs at least one before it’s saved.', id: lists.steps[0].id, key: `step:${lists.steps[0].id}` };
  if (empty) return { what: `“${partName(lists.parts, empty.id)}” is empty`, why: 'Add an ingredient or a step to it, or remove the part.', id: empty.id, key: `part:${empty.id}` };
  return null;
}
