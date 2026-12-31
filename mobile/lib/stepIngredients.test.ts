import { describe, expect, it } from 'vitest';
import { ingredientsByStep } from './stepIngredients';
import type { Ingredient } from '@/types/recipe';

const item = (name: string, quantity: string | null = '1', notes?: string): Ingredient => ({ name, quantity, unit: null, notes });

/** "name" for this step's own amount, "name*" when the amount covers more than this step. */
function shown(names: (string | Ingredient)[], steps: string[]): string[][] {
  const ingredients = names.map((name) => (typeof name === 'string' ? item(name) : name));
  return ingredientsByStep(steps.map((step) => ({ step, ingredients })), (ingredient) => ingredient.quantity !== null)
    .map((step) => step.map(({ ingredient, isTotal }) => `${ingredient.name}${isTotal ? '*' : ''}`));
}

describe('ingredientsByStep', () => {
  it('marks an amount as the total when another step uses it too', () => {
    expect(shown(['boneless chicken thighs', 'lemon juice', 'sea salt'], [
      'Grill the chicken over high heat.',
      'Toss the chicken with the lemon juice and salt.',
      'Taste, adjust the lemon and serve.',
    ])).toEqual([['boneless chicken thighs*'], ['boneless chicken thighs*', 'lemon juice*', 'sea salt'], []]);
  });

  it('does not take one thing for another that shares a word', () => {
    expect(shown(['lemon juice'], ['Grate the lemon.'])).toEqual([[]]);
    expect(shown(['green onions, sliced'], ['Soften the onion.'])).toEqual([[]]);
    expect(shown(['onion', 'green onions'], ['Soften the onion.', 'Top with green onions.'])).toEqual([['onion'], ['green onions']]);
    expect(shown(['water', 'achiote seeds'], ['Add the achiote water.'])).toEqual([[]]);
    expect(shown(['water'], ['Add a cup of pasta water.', 'Rinse until the water runs clear.', 'Pour in the coconut water.'])).toEqual([[], [], []]);
    expect(shown(['chicken thighs', 'chicken broth'], ['Pour in the chicken broth.', 'Add the chicken.'])).toEqual([['chicken broth'], ['chicken thighs']]);
    expect(shown(['garlic', 'onion', 'butter', 'rice'], ['Add garlic powder, onion powder, peanut butter and rice vinegar.'])).toEqual([[]]);
    expect(shown(['brown sugar'], ['Dust with powdered sugar.'])).toEqual([[]]);
    expect(shown(['bell pepper'], ['Season with salt and pepper.'])).toEqual([[]]);
    expect(shown(['soy sauce'], ['Spoon the sauce over the fish.'])).toEqual([[]]);
    expect(shown(['egg noodles'], ['Beat the egg.'])).toEqual([[]]);
  });

  it('shows neither when the step could mean two of them', () => {
    expect(shown(['white sugar', 'brown sugar'], ['Add the sugar.'])).toEqual([[]]);
    expect(shown(['unsalted butter', 'butter, for the pan'], ['Melt the butter.'])).toEqual([[]]);
    expect(shown(['salt', 'salt'], ['Add the salt.'])).toEqual([[]]);
    expect(shown(['sugar', 'brown sugar'], ['Add the sugar.', 'Beat in the sugar and brown sugar.'])).toEqual([[], ['sugar*', 'brown sugar*']]);
  });

  it('marks the total when a step takes only part of it', () => {
    expect(shown(['olive oil'], ['Heat half the oil.'])).toEqual([['olive oil*']]);
    expect(shown(['butter'], ['Add 2 tablespoons of butter.'])).toEqual([['butter*']]);
    expect(shown([item('sugar', '1', 'divided')], ['Add the sugar.'])).toEqual([['sugar*']]);
    expect(shown(['rice', 'salt'], ['Add the rice and a pinch of salt.'])).toEqual([['rice', 'salt*']]);
    expect(shown(['rice', 'bananas'], ['Blend everything.', 'Serve with sliced banana.'])).toEqual([[], ['bananas*']]);
    expect(shown(['tomatoes', 'basil'], ['Roast the tomatoes.', 'Toss everything.', 'Finish with basil.'])).toEqual([['tomatoes'], [], ['basil']]);
  });

  it('reads plurals, accents and long names', () => {
    expect(shown(['ripe mangoes, diced', "Thai chiles (donne'), minced", 'jalapeños', 'bay leaves', '2 large eggs'],
      ['Mix the mango and chilies.', 'Add a jalapeno, the bay leaf and eggs.']))
      .toEqual([['ripe mangoes, diced', "Thai chiles (donne'), minced"], ['jalapeños', 'bay leaves', '2 large eggs']]);
  });

  it('leaves out an ingredient with no stated amount', () => {
    expect(shown([item('salt', null)], ['Add the salt.'])).toEqual([[]]);
  });

  it('keeps each part of a recipe to its own list', () => {
    const chicken = [item('chicken thighs'), item('soy sauce', '1/2')];
    const dip = [item('soy sauce', '2'), item('vinegar')];
    const result = ingredientsByStep([
      { step: 'Marinate the chicken in the soy sauce.', ingredients: chicken },
      { step: 'Stir the soy sauce and vinegar.', ingredients: dip },
      { step: 'Dip the chicken and serve.', ingredients: dip },
    ], () => true);
    expect(result[0].map(({ ingredient, isTotal }) => [ingredient.name, ingredient.quantity, isTotal])).toEqual([['chicken thighs', '1', true], ['soy sauce', '1/2', false]]);
    expect(result[1].map(({ ingredient, isTotal }) => [ingredient.quantity, isTotal])).toEqual([['2', false], ['1', false]]);
    expect(result[2]).toEqual([]);
  });
});
