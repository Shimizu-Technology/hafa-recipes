import { describe, expect, it } from 'vitest';
import { itemsToSkip, lineDetails, lineTitle, linesLeftOut, mealDetails, shoppingDays, shoppingDaysLabel, spokenDays } from './planGroceries';
import type { PlanGroceryLine, PlanGroceryReview } from '@/types/recipe';

const day = (date: number, month = 0) => new Date(2027, month, date, 9);

describe('the days worth shopping for', () => {
  const label = (weekStart: Date, today: Date) => {
    const days = shoppingDays(weekStart, today);
    return days && shoppingDaysLabel(days, today);
  };
  it.each([
    ['midweek', day(28, -1), day(1), 'Fri to Sun'],
    ['Monday', day(28, -1), day(28, -1), 'Mon to Sun'],
    ['Sunday, one day left', day(28, -1), day(3), 'today'],
    ['a week to come', day(4), day(1), 'Jan 4 to Jan 10'],
    ['a week across two months', day(25), day(1), 'Jan 25 to Jan 31'],
    ['a week already gone', day(21, -1), day(1), null],
  ])('%s', (_name, weekStart, today, expected) => { expect(label(weekStart, today)).toBe(expected); });

  it('starts from today, not from Monday', () => {
    expect(shoppingDays(day(28, -1), day(1))!.start.getDate()).toBe(1);
  });
});

const line = (over: Partial<PlanGroceryLine>): PlanGroceryLine => ({
  name: 'onion', unit: null, quantity: '2 1/2', missing: 0, apart: [], at_home: false, items: [0],
  sources: [{ recipe_id: 'a', recipe_title: 'Kelaguen', meals: 1 }], ...over,
});
const review = (lines: PlanGroceryLine[], over: Partial<PlanGroceryReview> = {}): PlanGroceryReview => ({
  list_id: 'l', preview_token: 't', items_added: 4, items_missing_amount: 0, items_unscaled: 0, recipes_processed: 1, lines,
  items: ['1', '1 1/2', '2-3', null].map((quantity) => ({ name: 'onion', quantity, unit: null, recipe_title: 'Kelaguen', unscaled: false })),
  ...over,
});

describe('a review line', () => {
  it('shows the sum, and any amount that could not be added next to it', () => {
    const whole = line({ items: [0, 1] });
    expect(lineTitle(whole)).toBe('2½ onion');
    const mixed = line({ items: [0, 1, 2, 3], apart: ['2-3'], missing: 1 });
    expect(lineTitle(mixed)).toBe('2½ + 2-3 onion');
    expect(lineDetails(mixed, review([mixed]), 0)).toBe('Kelaguen\nPlus some with no amount given');
    const range = line({ items: [2], quantity: null, apart: ['2-3'], unit: 'cups' });
    expect(lineTitle(range)).toBe('2-3 cups onion');
    const none = line({ items: [3], quantity: null, missing: 1 });
    expect(lineTitle(none)).toBe('onion');
    expect(lineDetails(none, review([none]), 0)).toBe('Kelaguen\nNo amount given');
  });

  it('joins two recipes that share a name', () => {
    const copies = line({ sources: [{ recipe_id: 'a', recipe_title: 'Red Rice', meals: 1 }, { recipe_id: 'b', recipe_title: 'Red Rice', meals: 2 }] });
    expect(lineDetails(copies, review([copies]), 0)).toBe('Red Rice, 3 times');
  });

  it('says which meals need it, and what is already on the list', () => {
    const shared = line({ sources: [{ recipe_id: 'a', recipe_title: 'Kelaguen', meals: 2 }, { recipe_id: 'b', recipe_title: 'Red Rice', meals: 1 }, { recipe_id: 'c', recipe_title: 'Stew', meals: 3 }] });
    expect(lineDetails(shared, review([shared], { on_list: [{ line: 0, same_recipes: false }] }), 0))
      .toBe('Kelaguen, twice · Red Rice · Stew, 3 times\nAlready on your list');
  });

  it('starts without water and without what these recipes already added', () => {
    const lines = [line({ items: [0, 2] }), line({ at_home: true, items: [1] }), line({ items: [3] })];
    const value = review(lines, { on_list: [{ line: 0, same_recipes: true }, { line: 2, same_recipes: false }] });
    expect(linesLeftOut(value)).toEqual([0, 1]);
    expect(itemsToSkip(value, new Set([0, 1]))).toEqual([0, 1, 2]);
  });
});

it('writes a meal in plain words', () => {
  expect(mealDetails({ planned_servings: 6, servings: '4' }, 'Dinner')).toBe('Dinner, serves 6');
  expect(mealDetails({ planned_servings: null, servings: '4' }, 'Dinner')).toBe('Dinner, serves 4');
  expect(mealDetails({ planned_servings: null, servings: '12 pieces' }, 'Snack')).toBe('Snack, 12 pieces');
  expect(mealDetails({ planned_servings: null, servings: null }, 'Lunch')).toBe('Lunch');
});

it('gives VoiceOver whole words for days and months', () => {
  expect(spokenDays('Add groceries, Fri to Sun')).toBe('Add groceries, Friday to Sunday');
  expect(spokenDays('Groceries for Jan 4 to May 10')).toBe('Groceries for January 4 to May 10');
  expect(spokenDays('No meals to shop for, today')).toBe('No meals to shop for, today');
});
