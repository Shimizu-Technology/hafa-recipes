import { expect, it } from 'vitest';
import { withCookingPlace } from './cookingContext';

const place = { step: 2, total: 6, text: 'Simmer until thick.' }, doubled = { making: 8, written: 4 };

it('puts the step and the servings in front of the question', () => {
  expect(withCookingPlace('How long?', place)).toBe('[Cooking this recipe now, on step 2 of 6: "Simmer until thick."]\n\nHow long?');
  expect(withCookingPlace('How long?', place, doubled)).toBe('[Cooking this recipe now, on step 2 of 6, making 8 servings, scaled from the recipe\'s 4: "Simmer until thick."]\n\nHow long?');
  expect(withCookingPlace('How long?', undefined, { making: 1, written: 4 })).toBe("[I'm making 1 serving, scaled from the recipe's 4. The recipe's own amounts are for 4.]\n\nHow long?");
  expect(withCookingPlace('How long?')).toBe('How long?');
});

it('cuts the step before the question, then leaves it out but still says the servings, and never passes the limit', () => {
  const long = { ...place, text: 'x'.repeat(5_000) };
  const cut = withCookingPlace('How long?', long);
  expect(cut).toHaveLength(4_000);
  expect(cut.endsWith('…"]\n\nHow long?')).toBe(true);
  const question = 'q'.repeat(3_890);
  expect(withCookingPlace(question, place, doubled)).toBe(`[I'm making 8 servings, scaled from the recipe's 4. The recipe's own amounts are for 4.]\n\n${question}`);
  expect(withCookingPlace('q'.repeat(3_990), place, doubled)).toBe('q'.repeat(3_990));
});
