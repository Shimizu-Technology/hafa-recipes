import { formatIngredientAmount, inflectUnit, parseQuantity } from './quantityPresentation';

type Line = { name: string; quantity: string | null; unit: string | null; notes: string | null };

const words = (text: string | null | undefined) => (text ?? '').trim().toLowerCase().replace(/\s+/g, ' ');
const LOOSE = /\b(?:to taste|as (?:needed|desired|required)|if (?:needed|desired|you like)|for (?:garnish|serving|sprinkling|dusting)|to (?:garnish|serve)|optional(?:ly)?)\b/i;
/** The list keeps 255 letters of notes. */
const NOTES_LIMIT = 255;

/**
 * Salt in the marinade and salt in the sauce are one thing to buy, so one line, where the first was. Amounts are added
 * only when they truly add up: the same unit, both stated, both needed. Anything else is written out beside the amount
 * ("plus 1 tbsp, optional"), so nothing goes missing and "optional" or "to taste" stays with the amount it was said of.
 */
export function combineGroceryLines<T extends Line>(items: readonly T[]): T[] {
  const byName = new Map<string, T[]>();
  for (const item of items) byName.set(words(item.name), [...(byName.get(words(item.name)) ?? []), item]);
  return [...byName.values()].flatMap(combine);
}

function combine<T extends Line>(items: T[]): T[] {
  if (items.length === 1) return items;
  const loose = (item: T) => LOOSE.test([item.name, item.quantity, item.notes].join(' '));
  const value = (item: T) => item.quantity === null || /estimate/i.test(item.notes ?? '') ? null : parseQuantity(item.quantity);
  // The line shows a needed amount when there is one; the looser ones are what's written beside it.
  const head = items.find((item) => value(item) !== null && !loose(item)) ?? items.find((item) => !loose(item)) ?? items[0];
  const unit = (item: T) => words(inflectUnit('1', item.unit));
  let total = value(head);
  const notes: string[] = head.notes ? [head.notes] : [], extras: string[] = [];
  const keep = (note: string | null) => { if (note && !notes.some((other) => words(other) === words(note))) notes.push(note); };
  for (const item of items) {
    if (item === head) continue;
    const amount = value(item);
    const same = loose(item) === loose(head) && (!loose(item) || words(item.notes) === words(head.notes));
    if (same && total !== null && amount !== null && unit(item) === unit(head)) { total += amount; keep(item.notes); continue; }
    if (same && item.quantity === null && head.quantity === null) { keep(item.notes); continue; }
    // "To taste" twice is once. "1-2 cloves" twice is not: both are written out.
    if (LOOSE.test(item.quantity ?? '') && words(item.quantity) === words(head.quantity) && unit(item) === unit(head) && words(item.notes) === words(head.notes)) continue;
    const text = item.quantity === null ? 'some' : LOOSE.test(item.quantity) ? `some ${item.quantity}` : formatIngredientAmount(item.quantity, item.unit);
    extras.push(`plus ${[text, item.notes && !words(text).includes(words(item.notes)) && item.notes].filter(Boolean).join(', ')}`);
  }
  // Amounts first: the list shows a line or two of this.
  const note = [...extras, ...notes].join('; ');
  if (note.length > NOTES_LIMIT) return items;
  return [{ ...head, name: items[0].name, quantity: total === null ? head.quantity : total === value(head) ? head.quantity : String(Number(total.toPrecision(12))), notes: note || null }];
}
