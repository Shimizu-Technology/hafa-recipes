/** Words and choices for Plan's grocery review. */
import { formatIngredientAmount, joinAmountAndUnit } from '@/lib/quantityPresentation';
import type { MealPlanEntry, PlanGroceryLine, PlanGroceryReview } from '@/types/recipe';

const SHORT_DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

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

/** "Dinner, serves 4" */
export function mealDetails(entry: Pick<MealPlanEntry, 'planned_servings' | 'servings'>, mealLabel: string): string {
  const stated = String(entry.planned_servings ?? entry.servings ?? '').trim();
  if (!stated) return mealLabel;
  return /^\d+$/.test(stated) ? `${mealLabel}, serves ${stated}` : `${mealLabel}, ${stated}`;
}

/** Lines that start unticked: what every kitchen has, and what these same recipes already put on the list. */
export function linesLeftOut(review: PlanGroceryReview): number[] {
  const alreadyAdded = new Set((review.on_list ?? []).filter((entry) => entry.same_recipes).map((entry) => entry.line));
  return review.lines.flatMap((line, index) => (line.at_home || alreadyAdded.has(index) ? [index] : []));
}

/** The review positions behind the unticked lines, which is what the API leaves out. */
export function itemsToSkip(review: PlanGroceryReview, leftOut: ReadonlySet<number>): number[] {
  return review.lines.flatMap((line, index) => (leftOut.has(index) ? line.items : [])).sort((a, b) => a - b);
}

/** "3½ cups rice". Amounts that can't be added, such as "2-3", are listed next to the sum so none goes missing. */
export function lineTitle(line: PlanGroceryLine, review: PlanGroceryReview): string {
  const amounts = line.quantity ? [formatIngredientAmount(line.quantity, line.unit)] : [];
  if (line.uncombined > 0) {
    line.items.forEach((position) => {
      const { quantity } = review.items[position];
      if (quantity && !/^(?:\d+(?:\.\d+)?|\d+\/\d+|\d+ \d+\/\d+|\d*\s*[⅛¼⅓⅜½⅝⅔¾⅞])$/.test(quantity.trim())) amounts.push(joinAmountAndUnit(quantity.trim(), line.unit));
    });
  }
  return [amounts.join(' + '), line.name.trim()].filter(Boolean).join(' ');
}

/** Which recipes need it, then anything to check about the amount. */
export function lineDetails(line: PlanGroceryLine, review: PlanGroceryReview, index: number): string {
  const sources = line.sources.map(({ recipe_title, meals }) => {
    const title = recipe_title.trim() || 'Untitled recipe';
    return meals > 2 ? `${title}, ${meals} times` : meals === 2 ? `${title}, twice` : title;
  }).join(' · ');
  const hasAmount = Boolean(line.quantity) || line.uncombined > 0;
  const notes = [
    review.on_list?.some((entry) => entry.line === index) ? 'Already on your list' : null,
    line.missing > 0 ? (hasAmount ? 'Plus some with no amount given' : 'No amount given') : null,
    line.items.some((position) => review.items[position].unscaled) ? 'Not adjusted for servings' : null,
  ].filter(Boolean);
  return [sources, ...notes].join('\n');
}
