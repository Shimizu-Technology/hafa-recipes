import { describe, expect, it } from 'vitest';
import { itemsToSkip, lineDetails, lineTitle, lineToAdd, allThere, linesLeftOut, mealServings, shoppingDays, shoppingDaysLabel, spokenDays } from './planGroceries';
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
      .toBe('Kelaguen, twice · Red Rice · Stew, 3 times\nAlso on your list for another meal');
  });

  it('says how much is there and how much is missing', () => {
    const rice = line({ items: [0, 1], name: 'rice', unit: 'cup', quantity: '3', sources: [{ recipe_id: 'a', recipe_title: 'Red Rice', meals: 2 }] });
    const still = { name: 'rice', unit: 'cup', quantity: '1', apart: [], missing: 0, sources: rice.sources };
    const words = (entry: object) => { const value = review([rice], { on_list: [{ line: 0, same_recipes: false, ...entry }] }); return [lineToAdd(value, 0), lineDetails(rice, value, 0)]; };
    expect(words({ still, have: '2' })).toEqual(['1 cup more rice', 'Red Rice, twice\n2 cups already on your list']);
    expect(words({ still, have: '1', have_checked: '1' })).toEqual(['1 cup more rice', 'Red Rice, twice\n1 cup already on your list, 1 cup already checked off']);
    expect(words({ still: { ...still, unit: 'cups', quantity: null, apart: ['2-3'] } })).toEqual(['2-3 cups more rice', 'Red Rice, twice\nThe rest is already on your list']);
    expect(words({ still, checked: 'all' })[1]).toBe('Red Rice, twice\nThe rest is already checked off');
    expect(words({ still, checked: 'some' })[1]).toBe('Red Rice, twice\nThe rest is already on your list, some of it checked off');
    expect(words({ same_recipes: true, checked: 'all' })[1]).toBe('Red Rice, twice\nAlready checked off');
    expect(words({ same_recipes: true, checked: 'some' })[1]).toBe('Red Rice, twice\nAlready on your list, some of it checked off');
    expect(words({ unsure: true })).toEqual(['3 cups rice', 'Red Rice, twice\nAlready on your list']);
    expect(allThere(review([rice], { on_list: [{ line: 0, same_recipes: true, checked: 'all' }] }))).toBe('Everything for these days is on your list or checked off. Check anything you need more of.');
    expect(allThere(review([rice], { on_list: [{ line: 0, same_recipes: false }] }))).toBeNull();
  });

  it('starts without water and without what these recipes already added', () => {
    const lines = [line({ items: [0, 2] }), line({ at_home: true, items: [1] }), line({ items: [3] })];
    const value = review(lines, { on_list: [{ line: 0, same_recipes: true }, { line: 2, same_recipes: false }] });
    expect(linesLeftOut(value)).toEqual([0, 1]);
    expect(itemsToSkip(value, new Set([0, 1]))).toEqual([0, 1, 2]);
  });
});

it('writes servings in plain words', () => {
  expect(mealServings({ planned_servings: 6, servings: '4' })).toBe('Serves 6');
  expect(mealServings({ planned_servings: null, servings: '4' })).toBe('Serves 4');
  expect(mealServings({ planned_servings: null, servings: '12 pieces' })).toBe('12 pieces');
  expect(mealServings({ planned_servings: null, servings: null })).toBe('Servings');
});

it('gives VoiceOver whole words for days and months', () => {
  expect(spokenDays('Add groceries, Fri to Sun')).toBe('Add groceries, Friday to Sunday');
  expect(spokenDays('Groceries for Jan 4 to May 10')).toBe('Groceries for January 4 to May 10');
  expect(spokenDays('No meals to shop for, today')).toBe('No meals to shop for, today');
});
