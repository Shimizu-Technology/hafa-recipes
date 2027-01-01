import { describe, expect, it } from 'vitest';
import { ingredientsByStep, shortList, statesAmount, unmentionedIngredients } from './stepIngredients';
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
    expect(shown(['rice', 'salt'], ['Add the rice and a pinch of salt.'])).toEqual([['rice*', 'salt*']]);
    expect(shown(['rice', 'bananas'], ['Blend everything.', 'Serve with sliced banana.'])).toEqual([[], ['bananas*']]);
    expect(shown(['tomatoes', 'basil'], ['Roast the tomatoes.', 'Toss everything.', 'Finish with basil.'])).toEqual([['tomatoes*'], [], ['basil*']]);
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

  it('does not take a kitchen verb for an ingredient', () => {
    expect(shown(['unsalted butter, softened', 'white sugar', 'packed brown sugar', 'heavy cream'], ['Cream the butter, white sugar, and brown sugar until fluffy.']))
      .toEqual([['unsalted butter, softened', 'white sugar', 'packed brown sugar']]);
    expect(shown(['creamy peanut butter', 'all-purpose flour'], ['Preheat oven to 350°F. Butter a 9x5-inch loaf pan and lightly flour the sides.'])).toEqual([[]]);
    expect(shown(['unsalted butter', 'flour'], ['Butter and flour the pan.'])).toEqual([[]]);
    expect(shown(['toasted sesame oil'], ['Lightly oil a baking sheet and bake the tofu 25 minutes.'])).toEqual([[]]);
    expect(shown(['salmon fillets', 'red pepper flakes'], ['Cook until the salmon flakes easily. Flake the salmon if serving over pasta.'])).toEqual([['salmon fillets']]);
    expect(shown(['spaghetti', 'water', 'kosher salt'], ['Bring a large pot of cold water to a boil, salt the water generously, and cook the spaghetti.'])).toEqual([['spaghetti']]);
  });

  it('shows nothing for a word that could be something else', () => {
    expect(shown(['hot sauce'], ['Toss the wings in the sauce.', 'Pour the sauce over the chicken.'])).toEqual([[], []]);
    expect(shown(['dried herbs'], ['Scatter the herbs over the soup.'])).toEqual([[]]);
    expect(shown(['warm water', 'white rice'], ['Rinse the rice in cold water until the water runs clear, then drain.', 'Add the rice and the water.']))
      .toEqual([['white rice*'], ['warm water*', 'white rice*']]);
    expect(shown(['salmon fillets', 'half-and-half'], ['Cut the salmon fillets in half.'])).toEqual([['salmon fillets']]);
    expect(shown(['zest of 1 orange', 'juice of 1 lemon'], ['Slice the orange thinly.', 'Garnish with lemon wedges.', 'Stir in the orange zest and lemon juice.']))
      .toEqual([[], [], ['zest of 1 orange*', 'juice of 1 lemon*']]);
    expect(shown(['butter at room temperature'], ['Bring the dough to room temperature.', 'Rub in the butter.'])).toEqual([[], ['butter at room temperature']]);
    expect(shown(['chicken cut into bite-sized pieces'], ['Cut the onions into pieces.', 'Brown the chicken.'])).toEqual([[], ['chicken cut into bite-sized pieces']]);
    expect(shown(['diced tomatoes with green chiles'], ['Garnish with fresh chiles.'])).toEqual([[]]);
    expect(shown(['whole cloves', 'garlic, minced'], ['Sauté 4 cloves of garlic until fragrant.'])).toEqual([['garlic, minced*']]);
    expect(shown(['pork belly, cubed', 'pork spareribs'], ['Place the pork in a large pot.'])).toEqual([[]]);
  });

  it('reads a word said twice as the same thing', () => {
    expect(shown(['sugar', 'brown sugar'], ['Heat the brown sugar in a pan until the sugar is dissolved.'])).toEqual([['brown sugar']]);
    expect(shown(['oil', 'sesame oil'], ['Toss the noodles with sesame oil until evenly coated in the oil.'])).toEqual([['sesame oil']]);
    expect(shown(['flour', 'rice flour', 'salt'], ['Whisk the rice flour, flour and salt.'])).toEqual([['flour', 'rice flour', 'salt']]);
  });

  it('marks the total for a part said anywhere in the step, or a step that uses the whole list', () => {
    expect(shown(['butter', 'garlic, minced', 'rosemary', 'thyme'], ['Mix half of the butter, garlic, rosemary, and thyme in a bowl.']))
      .toEqual([['butter*', 'garlic, minced*', 'rosemary*', 'thyme*']]);
    for (const step of ['Toss with the olive oil, reserving 2 tablespoons.', 'Brush with a drizzle of olive oil.', 'Add most of the olive oil.', 'Add the olive oil, saving half for later.']) {
      expect(shown(['olive oil'], [step])).toEqual([['olive oil*']]);
    }
    expect(shown(['ground cinnamon'], ['Preheat the oven.', 'Whisk all ingredients together.', 'Dust the top with cinnamon.'])).toEqual([[], [], ['ground cinnamon*']]);
    expect(shown(['salmon', 'oil', 'dill'], ['Lay the salmon on top, brush with the rest of the oil, and season with dill.'])).toEqual([['salmon*', 'oil*', 'dill*']]);
    expect(shown(['spaghetti'], ['Cook the spaghetti and save a cup of pasta water.'])).toEqual([['spaghetti*']]);
    // Resting dough and halving something else don't make it a part.
    expect(shown(['bread flour'], ['Knead in the flour and let it rest.'])).toEqual([['bread flour']]);
  });

  it('counts other uses when the list and the steps are in different parts, even if each step has its own copy of the list', () => {
    const list = [item('lemon juice', '1/2')];
    const result = ingredientsByStep(['Pour in the lemon juice.', 'Taste, adjust the lemon, and serve.'].map((step) => ({ step, ingredients: [...list] })), () => true);
    expect(result[0]).toEqual([{ ingredient: list[0], isTotal: true }]);
  });

  it('does not show a thing for the same word used as a verb, wherever it stands', () => {
    const none: [string[], string][] = [
      [['frozen french fries'], 'Heat the pan and fry the chicken until golden and crisp.'],
      [['chuck roast'], 'Toss the carrots and roast the carrots for 25 minutes.'],
      [['crusty bread'], 'Beat the eggs and bread the cutlets in the panko.'],
      [['bread'], 'Beat the eggs and bread the cutlets in the panko.'],
      [['hash browns'], 'Brown the chicken in a skillet, 3 minutes per side.'],
      [['dried orange peel', 'apple slices'], 'Peel the carrots and slice the onion thinly.'],
      [['hazelnut spread'], 'Spread the batter evenly into the pan.'],
      [['crushed ice', 'ice', 'rainbow sprinkles'], 'Once cool, ice the cake and sprinkle the cocoa on top.'],
      [['ice'], 'Once cool ice the cake.'],
      [['ranch dip', 'dinner rolls', 'flour wraps'], 'Dip the chicken, roll the dough and wrap the foil around the tray.'],
      [['veal chops', 'artichoke quarters'], 'Chop the onion and quarter the tomatoes.'],
      [['unsalted butter', 'flour'], 'Before baking, butter and flour the pan.'],
      [['unsalted butter', 'flour'], 'Preheat the oven and butter and flour a 9-inch pan.'],
      [['kosher salt', 'black pepper'], 'Taste, and salt to taste.'],
      [['kosher salt', 'black pepper'], 'If needed, salt and pepper before serving.'],
      [['vegetable oil'], 'Heat the skillet and oil and season before adding the fish.'],
    ];
    for (const [names, step] of none) expect([step, shown(names, [step])]).toEqual([step, [[]]]);
  });

  it('still shows those words when they are plainly the ingredient', () => {
    expect(shown(['chicken', 'olive oil', 'kosher salt', 'black pepper'], ['Rub the chicken with the oil, salt and black pepper.'])).toEqual([['chicken', 'olive oil', 'kosher salt', 'black pepper']]);
    expect(shown(['unsalted butter', 'flour'], ['Melt the butter, then whisk in the flour.'])).toEqual([['unsalted butter', 'flour']]);
    expect(shown(['heavy cream', 'crusty bread'], ['Stir in the cream and serve with bread.'])).toEqual([['heavy cream', 'crusty bread']]);
    expect(shown(['sugar', 'milk'], ['Whisk sugar and milk until smooth.'])).toEqual([['sugar', 'milk']]);
  });

  it('does not take a special butter, oil or water for the plain one', () => {
    expect(shown(['creamy peanut butter', 'toasted sesame oil', 'almond milk'], ['Grease the dish with butter, coat the skillet with oil and pour in the milk.'])).toEqual([[]]);
    expect(shown(['thick cut bacon', 'thin cut carrots'], ['Simmer until thick and glossy.', 'Roll the pastry until thin.', 'Fry the bacon and the carrots.'])).toEqual([[], [], ['thick cut bacon', 'thin cut carrots']]);
    for (const step of ['Bring a saucepan of water to a boil and blanch the broccoli.', 'Bring 4 quarts of water to a boil.', 'Steam the dumplings over a wok of water.', 'Dip your fingers in the water to seal the edges.']) {
      expect(shown(['water'], [step])).toEqual([[]]);
    }
  });

  it('shows each thing named in full, even when they share a word', () => {
    expect(shown(['white sugar', 'brown sugar'], ['Mix the white sugar with the brown sugar.'])).toEqual([['white sugar', 'brown sugar']]);
    expect(shown(['olive oil', 'sesame oil'], ['Heat the olive oil, then drizzle with sesame oil.'])).toEqual([['olive oil', 'sesame oil']]);
  });

  it('marks every amount in a step that takes part of anything', () => {
    const names = ['butter', 'garlic', 'rosemary'];
    for (const start of ['Mix 1/2 of the', 'Whisk a quarter of the', 'Melt the reserved', 'Combine half of the melted']) {
      expect([start, shown(names, [`${start} butter, minced garlic, and rosemary.`])]).toEqual([start, [['butter*', 'garlic*', 'rosemary*']]]);
    }
    for (const step of ['Toss with the olive oil, reserving 2 tablespoons of oil.', 'Add the olive oil. Reserve half for the end.', 'Finish with a glug of olive oil.']) {
      expect([step, shown(['olive oil'], [step])]).toEqual([step, [['olive oil*']]]);
    }
    expect(shown(['cinnamon', 'flour'], ['Whisk all the dry ingredients.', 'Dust with cinnamon.'])).toEqual([[], ['cinnamon*']]);
  });

  it('does not take a way of cutting, greasing or filling for an ingredient', () => {
    expect(shown(['bacon strips', 'lemon wedges', 'pineapple chunks', 'pineapple rings', 'beef round'],
      ['Slice the peppers into strips and the potatoes into wedges.', 'Cut the chicken into chunks, the onion into rings and the carrots into rounds.'])).toEqual([[], []]);
    expect(shown(['unsalted butter', 'flour'], ['Lightly butter and flour a cake pan.'])).toEqual([[]]);
    expect(shown(['olive oil'], ['Lightly oil and season the grates.'])).toEqual([[]]);
    expect(shown(['dark chocolate', 'unsalted butter', 'flour'], ['Melt the chocolate, butter and flour the pan.'])).toEqual([['dark chocolate']]);
    expect(shown(['eggs', 'crusty bread'], ['Whisk the eggs, bread and fry the cutlets.'])).toEqual([['eggs']]);
    expect(shown(['berries', 'crushed ice'], ['Wash the berries, ice and decorate the cake.'])).toEqual([['berries']]);
    expect(shown(['eggs', 'water'], ['Fill a skillet with water and poach the eggs.', 'Fill a saucepan with water.'])).toEqual([['eggs'], []]);
  });

  it('marks an amount when the step states its own', () => {
    const cases: [string, string][] = [['unsalted butter', 'Divide the butter in half and melt one piece.'], ['garlic', 'Sauté 2 cloves garlic.'],
      ['eggs', 'Beat 2 eggs in a bowl.'], ['tomato sauce', 'Pour in the tomato sauce, keeping a third for the glaze.']];
    for (const [name, step] of cases) expect([step, shown([name], [step])]).toEqual([step, [[`${name}*`]]]);
    expect(shown(['flank steak'], ['Sear the steak 2 minutes in a 12-inch pan at 450°F.'])).toEqual([['flank steak']]);
  });

  it('reads the short names cooks use', () => {
    expect(shown(['vanilla extract', 'parmesan cheese', 'broccoli florets', 'Thai basil leaves', 'natural peanut butter', 'red bell pepper'],
      ['Stir the vanilla, parmesan, broccoli, basil, peanut butter and bell pepper.'])[0]).toHaveLength(6);
    expect(shown(['yellow onion, sliced', 'green onions'], ['Simmer the onion 5 minutes.', 'Top with green onions.'])).toEqual([['yellow onion, sliced'], ['green onions']]);
    expect(shown(['red bell pepper', 'green bell pepper'], ['Add the bell pepper.'])).toEqual([[]]);
  });

  it('reads garlic as the garlic cloves, but not as garlic powder', () => {
    expect(shown(['garlic cloves', 'onion'], ['Saute the garlic and onion.'])).toEqual([['garlic cloves', 'onion']]);
    expect(shown(['garlic cloves', 'whole cloves'], ['Brown the garlic.'])).toEqual([['garlic cloves']]);
    expect(shown(['garlic cloves'], ['Add one garlic clove.', 'Add 2 garlic cloves.'])).toEqual([['garlic cloves*'], ['garlic cloves*']]);
    expect(shown(['garlic cloves', 'rice'], ['Stir the garlic powder into the rice.'])).toEqual([['rice']]);
  });

  it('does not take a verb before a number for an ingredient', () => {
    expect(shown(['eggs', 'butter'], ['Beat the eggs and butter 2 pans.', 'Beat the eggs and butter two pans.', 'Beat the eggs and butter for 2 minutes.']))
      .toEqual([['eggs*'], ['eggs*'], ['eggs*', 'butter*']]);
  });

  it.each([
    ['Serve without parmesan.', []], ['Serve without the grated parmesan or basil.', []], ['Use oil instead of butter.', ['oil']],
    ['Use oil rather than the butter.', ['oil']], ["Don't add the salt yet.", []], ['Skip the basil.', []], ['Leave out the basil.', []],
    ['Cook the garlic without burning it.', ['garlic']], ['Without burning the garlic, stir it.', ['garlic']],
    ['Cook without a lid until the butter is soft.', ['butter']], ['Do not brown the garlic.', ['garlic']],
    ['Serve without parmesan, basil, or garlic.', []], ['Omit the salt, garlic, and butter.', []], ['Do not add salt, garlic, or butter.', []],
    ['Use oil instead of butter, garlic, or basil.', ['oil']], ['Without butter, the garlic will burn.', ['garlic']], ['Skip the salt, butter the pan and add garlic.', ['garlic']],
    ['Omit the parmesan, basil, and the garlic.', []], ['Serve without the parmesan, the basil, or the garlic.', []], ['Do not add salt, garlic, or the butter.', []],
    ['Serve without the parmesan, the basil or the garlic.', []], ['Omit the parmesan, the basil and the garlic.', []], ['Without butter, the garlic and basil will burn.', ['garlic', 'basil']],
    ['Stir until there is no dry salt left, then add the garlic.', ['salt', 'garlic']],
    ['Cook in oil with no diced garlic.', ['oil']], ['Stir until no dry salt is left, then add the garlic.', ['salt', 'garlic']],
    ['Do not burn the garlic.', ['garlic']], ["Don't forget the salt.", ['salt']], ['Never overcook the garlic.', ['garlic']],
    ['Add fresh, not dried basil.', ['basil']], ['Use cold, not melted butter.', ['butter']], ['Add the basil but not the salt.', ['basil']], ['Add the basil but not salt.', ['basil']],
    ['Cook until golden; do not salt the garlic.', ['garlic']], ['Cook the garlic until no longer raw, then add butter.', ['garlic', 'butter']],
    ['Serve without parmesan, then add the basil.', ['basil']], ['Mix the oil and garlic. Do not add salt.', ['oil', 'garlic']],
  ])('shows nothing the step leaves out: %s', (step, names) => {
    expect(shown(['parmesan', 'basil', 'oil', 'butter', 'salt', 'garlic'], [step])[0].map((name) => name.replace('*', '')).sort()).toEqual([...names].sort());
  });

  it('does not take one cut of meat for another', () => {
    expect(shown(['chicken thighs'], ['Roast the chicken breasts until cooked.'])).toEqual([[]]);
    expect(shown(['chicken thighs'], ['Roast the chicken in the oven.'])).toEqual([['chicken thighs']]);
    for (const [listed, step] of [['beef steak', 'Braise the beef roast.'], ['pork roast', 'Sear the pork chops.'], ['chicken breasts', 'Roast the chicken quarters.'], ['ground beef', 'Sear the beef steaks.']]) {
      expect(shown([listed], [step])).toEqual([[]]);
    }
    expect(shown(['ground beef'], ['Brown the beef.'])).toEqual([['ground beef']]);
    expect(shown(['beef roast'], ['Rub the beef roast all over.'])).toEqual([['beef roast']]);
    expect(shown(['salmon filets'], ['Roast the salmon fillets.'])).toEqual([['salmon filets']]);
  });

  it.each([
    ['potatoes', 'Add two of the potatoes.'], ['butter', 'Melt one stick of butter.'], ['mozzarella', 'Top with several slices of mozzarella.'], ['cheese', 'Sprinkle on part of the cheese.'],
  ])('marks the total when an amount of %s is spelled out', (name, step) => {
    expect(shown([name], [step])).toEqual([[`${name}*`]]);
  });

  it('does not mark the total for a time or a side spelled out', () => {
    expect(shown(['potatoes'], ['Fry the potatoes on one side for two minutes.'])).toEqual([['potatoes']]);
  });

  it('keeps a pair on one line from getting in the way of the others', () => {
    expect(shown(['salt and pepper', 'baby spinach', 'parmesan'], ['Stir in the parmesan and spinach.', 'Season with salt and pepper.'])).toEqual([['baby spinach', 'parmesan'], ['salt and pepper']]);
    expect(shown(['mac and cheese'], ['Top with onions and cheese.'])).toEqual([[]]);
  });
});

describe('what the steps say', () => {
  it('lists salt and water where the step plainly uses them', () => {
    expect(shown(['rice', 'achiote (annatto) seeds', 'water', 'sea salt'], [
      'Soak the achiote seeds in the water for 10 minutes, rub them to release the color, then strain.',
      'Stir in the rice for 2 minutes, add the achiote water and salt, and bring to a boil.',
    ])).toEqual([['achiote (annatto) seeds*', 'water*'], ['rice', 'sea salt']]);
    expect(shown(['cucumbers', 'salt'], ['Salt the cucumbers and let them drain for 20 minutes.'])).toEqual([['cucumbers', 'salt']]);
    // Poured away after, so it may not be the water on the list.
    expect(shown(['beans', 'water'], ['Soak the beans in the water overnight, then drain.'])).toEqual([['beans']]);
    expect(shown(['salt'], ['Salt the rim of each glass.'])).toEqual([[]]);
  });

  it('names what no step mentions, once each, and nothing when a step uses everything', () => {
    const ingredients = ['eggs', 'salt to taste', 'garlic, minced', 'Salt to taste'].map((name) => item(name));
    const unsaid = (step: string) => shortList(unmentionedIngredients([{ step, ingredients }], ingredients.slice(0, 3)));
    expect(unsaid('Beat the eggs.')).toBe('salt and garlic');
    expect(unsaid('Beat the eggs with the garlic.')).toBe('salt');
    expect(unsaid('Whisk everything together.')).toBe('');
    expect(shortList(['oil', 'salt'], 'or')).toBe('oil or salt');
    expect(shortList(['a', 'b', 'c', 'd', 'e', 'f', 'g'])).toBe('a, b, c, d, e and 2 more');
  });

  it('never says a step leaves out what it may be naming by a shorter name', () => {
    const unsaid = (names: string[], step: string) => unmentionedIngredients([{ step, ingredients: names.map((name) => item(name)) }], names.map((name) => item(name)));
    expect(unsaid(['soy sauce', 'garlic', 'coarsely ground black pepper', 'vegetable oil', 'smoked paprika'],
      'Whisk the soy sauce, garlic and pepper with a little oil.')).toEqual(['smoked paprika']);
    expect(unsaid(['garlic', 'coarsely ground black pepper'], 'Whisk the garlic, pepper and chiles.')).toEqual([]);
    expect(unsaid(['soy sauce', 'fish sauce'], 'Stir in the soy sauce.')).toEqual(['fish sauce']);
  });

  it('knows a step that states an amount from one with only a time or a temperature', () => {
    for (const step of ['Add 2 cups of rice.', 'Beat two eggs.', 'Stir in ½ cup sugar.']) expect(statesAmount(step)).toBe(true);
    for (const step of ['Rest on the rack for 15 minutes.', 'Grill at 300°F.', 'Simmer 10 to 12 minutes.', 'Add the rice.', 'Use a 9-inch pan.']) expect(statesAmount(step)).toBe(false);
  });
});
