import { expect, it } from 'vitest';
import { combineGroceryLines } from './combineIngredients';

const item = (name: string, quantity: string | null, unit: string | null = null, notes: string | null = null) => ({ name, quantity, unit, notes });

it('adds up what two parts of the recipe use, where it first appears', () => {
  expect(combineGroceryLines([item('Salt', '1', 'tsp', 'for the rub'), item('Rice', '2', 'cups'), item('salt ', '1/2', 'tsp', 'for the sauce'), item('Rice', '1/3', 'cup'), item('Egg', '1')])).toEqual([
    item('Salt', '1.5', 'tsp', 'for the rub; for the sauce'), item('Rice', '2.33333333333', 'cups'), item('Egg', '1'),
  ]);
});

it('shows both amounts on one line when the units don’t add up', () => {
  expect(combineGroceryLines([item('Garlic', '2', 'cloves'), item('Garlic', '1', 'tbsp', 'minced')])).toEqual([item('Garlic', '2', 'cloves', 'plus 1 tbsp, minced')]);
  expect(combineGroceryLines([item('Salt', '1', 'tsp'), item('Salt', '1-2', 'tsp')])).toEqual([item('Salt', '1', 'tsp', 'plus 1-2 tsp')]);
  expect(combineGroceryLines([item('Salt', '1', 'tsp'), item('Salt', null)])).toEqual([item('Salt', '1', 'tsp', 'plus some')]);
  // An amount that can't be added is still bought twice, whatever its unit.
  expect(combineGroceryLines([item('Garlic', '1-2', 'cloves'), item('Garlic', '1-2', 'cloves')])).toEqual([item('Garlic', '1-2', 'cloves', 'plus 1-2 cloves')]);
  expect(combineGroceryLines([item('Salt', '1-2', 'tsp'), item('Salt', '1-2', 'tbsp')])).toEqual([item('Salt', '1-2', 'tsp', 'plus 1-2 tbsp')]);
});

it('never lets optional or to taste spread to the needed amount, or the other way round', () => {
  // The same unit, but one of them optional: 3 tbsp would say the wrong thing either way.
  expect(combineGroceryLines([item('Butter', '1', 'tbsp', 'optional'), item('Butter', '2', 'tbsp')])).toEqual([item('Butter', '2', 'tbsp', 'plus 1 tbsp, optional')]);
  expect(combineGroceryLines([item('Salt', 'to taste', null, 'to taste'), item('Salt', '1', 'tsp', 'for the rub')])).toEqual([item('Salt', '1', 'tsp', 'plus some to taste; for the rub')]);
  expect(combineGroceryLines([item('Pepper', null), item('Pepper', 'to taste', null, 'to taste')])).toEqual([item('Pepper', null, null, 'plus some to taste')]);
  // Both optional for the same reason do add up.
  expect(combineGroceryLines([item('Nuts', '1', 'cup', 'optional'), item('nuts', '1', 'cup', 'Optional')])).toEqual([item('Nuts', '2', 'cups', 'optional')].map((line) => ({ ...line, unit: 'cup' })));
});

it('doesn’t add an AI estimate to a stated amount', () => {
  expect(combineGroceryLines([item('Milk', '1', 'cup', 'AI estimate'), item('Milk', '2', 'cups')])).toEqual([item('Milk', '2', 'cups', 'plus 1 cup, AI estimate')]);
});

it('says nothing twice, and leaves lines apart rather than cut a note short', () => {
  expect(combineGroceryLines([item('Pepper', null), item('pepper', null)])).toEqual([item('Pepper', null)]);
  expect(combineGroceryLines([item('Salt', 'to taste', null, 'to taste'), item('Salt', 'to taste', null, 'to taste')])).toEqual([item('Salt', 'to taste', null, 'to taste')]);
  const long = [item('Flour', '1', 'cup', 'a'.repeat(200)), item('Flour', '1', 'cup', 'b'.repeat(200))];
  expect(combineGroceryLines(long)).toEqual(long);
});
