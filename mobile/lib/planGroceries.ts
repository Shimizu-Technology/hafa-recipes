/** Words and choices for Plan's grocery review. */
import { formatIngredientAmount, joinAmountAndUnit } from '@/lib/quantityPresentation';
import type { MealPlanEntry, PlanGroceryLine, PlanGroceryReview } from '@/types/recipe';

const SHORT_DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

const SPOKEN: Record<string, string> = {
  Sun: 'Sunday', Mon: 'Monday', Tue: 'Tuesday', Wed: 'Wednesday', Thu: 'Thursday', Fri: 'Friday', Sat: 'Saturday',
  Jan: 'January', Feb: 'February', Mar: 'March', Apr: 'April', Jun: 'June', Jul: 'July', Aug: 'August', Sep: 'September', Oct: 'October', Nov: 'November', Dec: 'December',
};

/** VoiceOver reads "Fri" as a word, so it gets "Friday". */
export const spokenDays = (label: string) => label.replace(/\b[A-Z][a-z]{2}\b/g, (word) => SPOKEN[word] ?? word);

const dayNumber = (date: Date) => Date.UTC(date.getFullYear(), date.getMonth(), date.getDate());

/** The days still worth shopping for in a week: all of a coming week, the rest of this one, none of a past one. */
export function shoppingDays(weekStart: Date, today: Date): { start: Date; end: Date } | null {
  const end = new Date(weekStart.getFullYear(), weekStart.getMonth(), weekStart.getDate() + 6);
  if (dayNumber(end) < dayNumber(today)) return null;
  return { start: dayNumber(weekStart) < dayNumber(today) ? today : weekStart, end };
}

/** "today", "Fri to Sun", or "Jan 4 to Jan 10" for another week. */
export function shoppingDaysLabel({ start, end }: { start: Date; end: Date }, today: Date): string {
  if (dayNumber(start) === dayNumber(end)) return dayNumber(start) === dayNumber(today) ? 'today' : SHORT_DAYS[start.getDay()];
  if (dayNumber(start) === dayNumber(today)) return `${SHORT_DAYS[start.getDay()]} to ${SHORT_DAYS[end.getDay()]}`;
  return `${MONTHS[start.getMonth()]} ${start.getDate()} to ${MONTHS[end.getMonth()]} ${end.getDate()}`;
}

/** "Serves 4", or the recipe's own words such as "12 pieces". */
export function mealServings(entry: Pick<MealPlanEntry, 'planned_servings' | 'servings'>): string {
  const stated = String(entry.planned_servings ?? entry.servings ?? '').trim();
  if (!stated) return 'Servings';
  return /^\d+$/.test(stated) ? `Serves ${stated}` : stated;
}

const onList = (review: PlanGroceryReview, index: number) => review.on_list?.find((entry) => entry.line === index);

/** Enough is on the list already, or it's there in an amount nobody can compare. */
export const alreadyThere = (review: PlanGroceryReview, index: number) => Boolean(onList(review, index)?.same_recipes || onList(review, index)?.unsure);

/** Lines that start unticked: what every kitchen has, and what's already on the list. */
export function linesLeftOut(review: PlanGroceryReview): number[] {
  return review.lines.flatMap((line, index) => (line.at_home || alreadyThere(review, index) ? [index] : []));
}

/**
 * What a review would add. A cook's own ticks hold while this stays the same: someone checking an item off in the store
 * keeps them, and something new on the list starts from the suggested ones again.
 */
export function reviewKey(review: PlanGroceryReview): string {
  const added = review.lines.map((_, index) => {
    const still = onList(review, index)?.still;
    return [alreadyThere(review, index), still ? [still.quantity, still.apart, still.missing] : null];
  });
  return `${review.preview_token}:${JSON.stringify(added)}`;
}

/** What the sheet says under its heading when there's nothing left to add, or null. */
export function allThere(review: PlanGroceryReview): string | null {
  const indexes = review.lines.map((_, index) => index);
  if (!indexes.some((index) => alreadyThere(review, index)) || !indexes.every((index) => review.lines[index].at_home || alreadyThere(review, index))) return null;
  const where = review.on_list?.some((entry) => entry.checked) ? 'on your list or checked off' : 'already on your list';
  return `Everything for these days is ${where}. Check anything you need more of.`;
}

/** What's on the list already, next to what this line would add. `said`: the heading covers the plain case. */
function onListWords(review: PlanGroceryReview, index: number, said: boolean): string | null {
  const entry = onList(review, index);
  if (!entry) return null;
  if (entry.still) {
    const { unit } = review.lines[index];
    const parts = [
      entry.have ? `${formatIngredientAmount(entry.have, unit)} already on your list` : null,
      entry.have_checked ? `${formatIngredientAmount(entry.have_checked, unit)} already checked off` : null,
    ].filter(Boolean);
    if (parts.length) return parts.join(', ');
    return entry.checked === 'all' ? 'The rest is already checked off'
      : `The rest is already on your list${entry.checked ? ', some of it checked off' : ''}`;
  }
  if (entry.checked) return entry.checked === 'all' ? 'Already checked off' : 'Already on your list, some of it checked off';
  if (entry.same_recipes || entry.unsure) return said ? null : 'Already on your list';
  return 'Also on your list for another meal';
}

/** The review positions behind the unticked lines, which is what the API leaves out. */
export function itemsToSkip(review: PlanGroceryReview, leftOut: ReadonlySet<number>): number[] {
  return review.lines.flatMap((line, index) => (leftOut.has(index) ? line.items : [])).sort((a, b) => a - b);
}

/** "3½ cups rice", or "1 more onion" when some is on the list already. Amounts that can't be added, such as "2-3", are listed next to the sum so none goes missing. */
export function lineTitle(line: Pick<PlanGroceryLine, 'name' | 'unit' | 'quantity' | 'apart'>, more = false): string {
  const amounts = line.quantity ? [formatIngredientAmount(line.quantity, line.unit)] : [];
  line.apart.forEach((amount) => amounts.push(joinAmountAndUnit(amount.trim(), line.unit)));
  return [amounts.join(' + '), more ? 'more' : '', line.name.trim()].filter(Boolean).join(' ');
}

/** What a line would add, in words. */
export function lineToAdd(review: PlanGroceryReview, index: number): string {
  const still = onList(review, index)?.still;
  return still ? lineTitle(still, true) : lineTitle(review.lines[index]);
}

/** Which recipes need it, then anything to check about the amount. `allOnList`: the sheet already says so for every line. */
export function lineDetails(whole: PlanGroceryLine, review: PlanGroceryReview, index: number, allOnList = false): string {
  const line = { ...whole, ...onList(review, index)?.still };
  // Two recipes can share a name, such as someone's own copy of a saved one.
  const meals = new Map<string, number>();
  line.sources.forEach((source) => {
    const title = source.recipe_title.trim() || 'Untitled recipe';
    meals.set(title, (meals.get(title) ?? 0) + source.meals);
  });
  const sources = [...meals].map(([title, count]) => (count > 2 ? `${title}, ${count} times` : count === 2 ? `${title}, twice` : title)).join(' · ');
  const hasAmount = Boolean(line.quantity) || line.apart.length > 0;
  const notes = [
    onListWords(review, index, allOnList),
    line.missing > 0 ? (hasAmount ? 'Plus some with no amount given' : 'No amount given') : null,
    whole.items.some((position) => review.items[position].unscaled) ? 'Not adjusted for servings' : null,
  ].filter(Boolean);
  return [sources, ...notes].join('\n');
}
