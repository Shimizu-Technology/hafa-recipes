import { expect, it } from 'vitest';
import { combineIngredients } from './combineIngredients';
import type { Ingredient } from '@/types/recipe';

const item = (name: string, quantity: string | null, unit: string | null = null, more: Partial<Ingredient> = {}) => ({ name, quantity, unit, ...more }) as Ingredient;

it('adds up an ingredient two parts of the recipe use, where it first appears', () => {
  expect(combineIngredients([item('Salt', '1', 'tsp', { notes: 'for the rub', estimatedCost: 0.1 }), item('Rice', '2', 'cups'), item('salt ', '1/2', 'tsp', { notes: 'for the sauce', estimatedCost: 0.05 }), item('Rice', '1/3', 'cup')])).toEqual([
    { name: 'Salt', quantity: '1.5', unit: 'tsp', notes: 'for the rub; for the sauce', estimatedCost: expect.closeTo(0.15) },
    { name: 'Rice', quantity: '2.33333333333', unit: 'cups', notes: null, estimatedCost: undefined },
  ]);
});

it('keeps apart what can’t be added exactly, so no amount goes missing', () => {
  const apart = [item('Salt', '1', 'tsp'), item('Salt', '1', 'tbsp'), item('Salt', null), item('Salt', '1-2', 'tsp'), item('Salt', null, null, { quantityEstimate: { quantity: '1', unit: 'tsp', reason: '' } })];
  expect(combineIngredients(apart)).toEqual(apart);
  // No amount twice is still no amount once.
  expect(combineIngredients([item('Pepper', null), item('pepper', null)])).toHaveLength(1);
});
