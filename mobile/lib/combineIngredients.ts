import type { Ingredient } from '@/types/recipe';
import { inflectUnit, parseQuantity } from './quantityPresentation';
import { hasStatedIngredientAmount } from './recipeTrust';

const words = (text: string | null | undefined) => (text ?? '').trim().toLowerCase().replace(/\s+/g, ' ');

/**
 * Salt in the marinade and salt in the sauce are one thing to buy. The same name in the same unit becomes one line, where
 * the first was, with the amounts added. Anything that can't be added exactly ("to taste", "1-2", another unit, an
 * estimate) stays a line of its own, so no amount goes missing.
 */
export function combineIngredients(ingredients: readonly Ingredient[]): Ingredient[] {
  const lines: Ingredient[] = [], at = new Map<string, number>();
  for (const item of ingredients) {
    const stated = hasStatedIngredientAmount(item.quantity), value = stated ? parseQuantity(item.quantity!) : null;
    const key = item.quantityEstimate || (stated && value === null) ? null : [words(item.name), words(inflectUnit('1', item.unit)), stated].join('|');
    const index = key === null ? undefined : at.get(key);
    if (index === undefined) {
      if (key !== null) at.set(key, lines.length);
      lines.push(item);
      continue;
    }
    const first = lines[index], notes = [first.notes, item.notes].filter((note, place, all) => note && words(note) !== 'null' && all.findIndex(one => words(one) === words(note)) === place);
    lines[index] = {
      ...first,
      quantity: value === null ? first.quantity : String(Number((parseQuantity(first.quantity!)! + value).toPrecision(12))),
      // The list keeps 255 letters.
      notes: notes.join('; ').slice(0, 255) || null,
      estimatedCost: first.estimatedCost == null && item.estimatedCost == null ? first.estimatedCost : (first.estimatedCost ?? 0) + (item.estimatedCost ?? 0),
    };
  }
  return lines;
}
