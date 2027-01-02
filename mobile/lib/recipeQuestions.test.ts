import { expect, it } from 'vitest';
import { recipeQuestions } from './recipeQuestions';

const ask = (names: string[], more: object = {}, picked?: { making: number; written: number }) =>
  recipeQuestions({ extracted: { tags: [], servings: 4, components: [{ name: 'Main', steps: [], ingredients: names.map(name => ({ name, quantity: null, unit: null })) }], ...more } as any }, picked);
const DAIRY = 'Make this dairy-free';

it.each(['unsalted butter', 'heavy cream', 'Parmesan', 'whole milk', 'cream cheese', 'sour cream', 'buttermilk', 'Greek yogurt'])('offers dairy-free for %s', name => {
  expect(ask(['rice', name])).toContain(DAIRY);
});

it.each(['coconut milk', 'unsweetened almond milk', 'peanut butter', 'cream of tartar', 'butternut squash', 'butter lettuce', 'butter beans', 'vegan butter', 'dairy-free cream cheese', 'chicken'])('does not for %s', name => {
  expect(ask(['rice', name])).not.toContain(DAIRY);
});

it('believes a recipe that says it is dairy-free or vegan', () => {
  expect(ask(['butter'], { tags: ['Dairy-Free'] })).not.toContain(DAIRY);
  expect(ask(['cheese'], { tags: ['vegan'] })).not.toContain(DAIRY);
});

it('leaves out 8 servings when it is already for 8', () => {
  expect(ask(['rice'])).toContain('Scale for 8 servings');
  expect(ask(['rice'], { servings: 8 })).not.toContain('Scale for 8 servings');
  expect(ask(['rice'], {}, { making: 8, written: 4 })).not.toContain('Scale for 8 servings');
  expect(ask(['rice'], { servings: 8 }, { making: 4, written: 8 })).toContain('Scale for 8 servings');
});
