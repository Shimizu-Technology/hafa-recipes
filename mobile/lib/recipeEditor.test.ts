import { describe, expect, it } from 'vitest';
import {
  componentsToSave, confirmNoAmount, emptyLists, firstMissing, hasSuggestion, ingredientLine, inPart, isUsingSiteSuggestion, listsContent, listsFromDraft, listsFromRecipe, moveItem, moveToPart,
  newIngredient, newPart, newStep, nutritionInputs, nutritionInputsFromDraft, partName, removePart, restoreItem, setIngredientField, showsParts, takeEstimate, toggleSiteSuggestion, unfilledPart,
  unnamedIngredient, withoutBlankLines, type RecipeLists,
} from './recipeEditor';

const names = (lists: RecipeLists, part = 0) => inPart(lists.ingredients, lists.parts[part].id).map(item => item.name);
const twoParts = () => listsFromRecipe({ components: [
  { name: 'Chicken', ingredients: [{ name: 'chicken', quantity: 2, unit: 'lb' }, { name: 'salt' }, { name: 'rice' }], steps: ['Grill.', 'Rest.'] },
  { name: 'Finadene', notes: 'Make it first', ingredients: [{ name: 'soy sauce', quantity: '½', unit: 'cup', notes: 'dark' }, { name: 'lemon' }], steps: ['Stir.'] },
] });

describe('a draft already on a phone', () => {
  // As released 3.2.2 (commit aaeae655a) stored it: two flat lists, ids "1" or a time, and no parts.
  const released = JSON.parse('{"title":"Estufao","servings":"6","prepTime":"","cookTime":"1 hr","totalTime":"","notes":"Mom’s","tags":"","isPublic":false,"imageUri":null,'
    + '"ingredients":[{"id":"1","name":"chicken thighs","quantity":"2","unit":"lb","notes":"bone in"},{"id":"1767000000000","name":"","quantity":"1/2","unit":"cup","notes":""},{"id":"1767000000001","name":"garlic","quantity":"","unit":"","notes":""}],'
    + '"steps":[{"id":"1","text":"Brown the chicken."},{"id":"1767000000002","text":"Simmer until tender."}],'
    + '"sourceNutrition":null,"estimatedNutrition":null,"estimatedNutritionTotal":null,"nutritionBasis":"recipe_servings","nutritionAssumptions":[],"nutritionFingerprint":null}');

  it('opens as one part with every line that was typed, in order', () => {
    const lists = listsFromDraft(released);
    expect(showsParts(lists)).toBe(false);
    expect(lists.ingredients.map(({ name, quantity, unit, notes }) => [name, quantity, unit, notes])).toEqual([
      ['chicken thighs', '2', 'lb', 'bone in'], ['', '1/2', 'cup', ''], ['garlic', '', '', '']]);
    expect(lists.steps.map(step => step.text)).toEqual(['Brown the chicken.', 'Simmer until tender.']);
    expect(new Set([...lists.ingredients, ...lists.steps].map(item => item.id)).size).toBe(5);
    expect(componentsToSave(lists)).toEqual([expect.objectContaining({ name: 'Main', steps: ['Brown the chicken.', 'Simmer until tender.'] })]);
  });

  it('comes back from storage the same when it was written by this version', () => {
    const before = twoParts();
    const after = listsFromDraft(JSON.parse(JSON.stringify({ recipeComponents: before.parts, ingredients: before.ingredients, steps: before.steps })));
    expect(componentsToSave(after)).toEqual(componentsToSave(before));
    expect(after.parts).toEqual(before.parts);
  });

  it('keeps a line whose part is missing, and survives an empty one', () => {
    const lists = listsFromDraft({ recipeComponents: [{ id: 'a', name: 'Sauce', notes: '' }], ingredients: [{ componentId: 'gone', name: 'miso' }], steps: [] });
    expect(names(lists)).toEqual(['miso']);
    expect(lists.steps).toHaveLength(1);
    expect(listsFromDraft({}).ingredients).toHaveLength(1);
  });
});

describe('reading a recipe', () => {
  it('takes parts as they are and the older flat lists as one part', () => {
    expect(names(twoParts(), 1)).toEqual(['soy sauce', 'lemon']);
    expect(twoParts().ingredients[0].quantity).toBe('2');
    const flat = listsFromRecipe({ ingredients: [{ name: 'rice' }], steps: ['Cook.'] });
    expect([flat.parts.length, names(flat), flat.steps[0].text]).toEqual([1, ['rice'], 'Cook.']);
    expect(names(listsFromRecipe({}))).toEqual(['']);
  });

  it('saves back what it read', () => {
    expect(componentsToSave(twoParts())).toMatchObject([
      { name: 'Chicken', notes: null, ingredients: [{ name: 'chicken', quantity: '2', unit: 'lb' }, { name: 'salt', quantity: null }, { name: 'rice' }], steps: ['Grill.', 'Rest.'] },
      { name: 'Finadene', notes: 'Make it first', ingredients: [{ name: 'soy sauce', notes: 'dark' }, { name: 'lemon' }], steps: ['Stir.'] },
    ]);
  });
});

describe('moving', () => {
  it('goes one place at a time inside its own part, and stops at the ends', () => {
    const lists = twoParts(), [chicken, , rice, soy, lemon] = lists.ingredients;
    expect(names({ ...lists, ingredients: moveItem(lists.ingredients, rice.id, -1) })).toEqual(['chicken', 'rice', 'salt']);
    expect(moveItem(lists.ingredients, chicken.id, -1)).toBe(lists.ingredients);
    expect(moveItem(lists.ingredients, rice.id, 1)).toBe(lists.ingredients);
    expect(moveItem(lists.ingredients, soy.id, -1)).toBe(lists.ingredients);
    expect(names({ ...lists, ingredients: moveItem(lists.ingredients, lemon.id, -1) }, 1)).toEqual(['lemon', 'soy sauce']);
  });

  it('skips over other parts’ lines when a new one was added at the end of the list', () => {
    const lists = twoParts(), added = newIngredient(lists.parts[0].id, { name: 'pepper' });
    const moved = { ...lists, ingredients: moveItem([...lists.ingredients, added], added.id, -1) };
    expect([names(moved), names(moved, 1)]).toEqual([['chicken', 'salt', 'pepper', 'rice'], ['soy sauce', 'lemon']]);
  });

  it('moves whole parts and steps, and sends an item to the end of another part', () => {
    const lists = twoParts();
    expect(componentsToSave({ ...lists, parts: moveItem(lists.parts, lists.parts[1].id, -1) }).map(part => part.name)).toEqual(['Finadene', 'Chicken']);
    expect(componentsToSave({ ...lists, steps: moveItem(lists.steps, lists.steps[0].id, 1) })[0].steps).toEqual(['Rest.', 'Grill.']);
    expect(names({ ...lists, ingredients: moveToPart(lists.ingredients, lists.ingredients[1].id, lists.parts[1].id) }, 1)).toEqual(['soy sauce', 'lemon', 'salt']);
    expect(moveToPart(lists.steps, lists.steps[0].id, lists.parts[0].id)).toBe(lists.steps);
  });
});

describe('taking a part out', () => {
  it('keeps its lines in the part before it, or the one after for the first', () => {
    const lists = twoParts(), [first, second] = lists.parts;
    const last = removePart(lists, second.id, true);
    expect([last.parts.length, names(last), last.steps.map(step => step.text)]).toEqual([1, ['chicken', 'salt', 'rice', 'soy sauce', 'lemon'], ['Grill.', 'Rest.', 'Stir.']]);
    const start = removePart(lists, first.id, true);
    expect([start.parts[0].name, names(start)]).toEqual(['Finadene', ['chicken', 'salt', 'rice', 'soy sauce', 'lemon']]);
  });
  it('takes everything when asked to, and never the last part', () => {
    const lists = twoParts(), one = removePart(lists, lists.parts[0].id, false);
    expect(names(one)).toEqual(['soy sauce', 'lemon']);
    expect(removePart(one, one.parts[0].id, false)).toBe(one);
  });
});

describe('what would be left out of a save', () => {
  it('finds an amount without a name, and a named part with nothing in it', () => {
    const lists = emptyLists(), id = lists.parts[0].id;
    expect(unnamedIngredient(lists.ingredients)).toBeUndefined();
    const amount = newIngredient(id, { quantity: '2', unit: 'cups' });
    expect(unnamedIngredient([...lists.ingredients, amount])).toBe(amount);
    const sauce = newPart('Sauce');
    expect(unfilledPart({ ...lists, parts: [...lists.parts, sauce], ingredients: [newIngredient(sauce.id)] })).toBe(sauce);
    expect(unfilledPart({ ...lists, parts: [...lists.parts, sauce], steps: [newStep(sauce.id, 'Stir.')] })).toBeUndefined();
    expect(unfilledPart(lists)).toBeUndefined();
  });
  it('asks for the first thing missing, and says where it is', () => {
    const both = { needsIngredient: true, needsStep: true }, empty = emptyLists();
    expect(firstMissing(' ', empty, both)).toMatchObject({ what: 'Add a title', key: 'title' });
    expect(firstMissing('Rice', empty, both)).toMatchObject({ what: 'Add an ingredient', key: `name:${empty.ingredients[0].id}` });
    expect(firstMissing('Rice', empty, { needsIngredient: false, needsStep: false })).toBeNull();
    const amount = newIngredient(empty.parts[0].id, { quantity: '2', unit: 'cups' });
    expect(firstMissing('Rice', { ...empty, ingredients: [amount] }, both)).toMatchObject({ what: 'Name this ingredient', why: '“2 cups” needs a name before it’s saved.', id: amount.id });
    const lists = twoParts();
    expect(firstMissing('Chicken', { ...lists, steps: [newStep(lists.parts[0].id)] }, both)).toMatchObject({ what: 'Add a step' });
    const side = newPart('Side');
    expect(firstMissing('Chicken', { ...lists, parts: [...lists.parts, side] }, both)).toMatchObject({ what: '“Side” is empty', id: side.id, key: `part:${side.id}` });
    expect(firstMissing('Chicken', lists, both)).toBeNull();
  });
  it('names a part that has no name by its place', () => {
    const parts = [newPart(''), newPart(' ')];
    expect(parts.map(part => partName(parts, part.id))).toEqual(['Main', 'Part 2']);
  });
});

it('reads an ingredient the way the recipe shows it', () => {
  expect(ingredientLine({ name: 'rice', quantity: '1/2', unit: 'cup' })).toBe('½ cup rice');
  expect(ingredientLine({ name: 'salt', quantity: 'unknown', unit: '' })).toBe('salt');
});

describe('suggested amounts', () => {
  const item = () => newIngredient('a', { name: 'water', unit: 'cup', siteSuggestion: { quantity: '3', unit: null, site: 'cookingsite.example' }, quantityEstimate: { quantity: '2', unit: 'cups', reason: '' } });
  it('uses a page amount as shown and puts back exactly what was there', () => {
    const used = toggleSiteSuggestion(item());
    expect([used.quantity, used.unit, isUsingSiteSuggestion(used), hasSuggestion(used)]).toEqual(['3', '', true, false]);
    expect(toggleSiteSuggestion(used)).toMatchObject({ quantity: '', unit: 'cup', reviewedFields: { quantity: false, unit: false } });
  });
  it('fills an estimate only when it’s taken, and a typed amount or a plain no ends it', () => {
    expect(hasSuggestion(item())).toBe(true);
    expect(takeEstimate(item())).toMatchObject({ quantity: '2', unit: 'cups', quantityEstimate: null });
    expect(setIngredientField(item(), 'quantity', '4')).toMatchObject({ quantityEstimate: null, reviewedFields: { quantity: true } });
    expect(setIngredientField(item(), 'name', 'stock').siteSuggestion).toBeNull();
    expect(confirmNoAmount(item())).toMatchObject({ quantity: '', confirmedNoAmount: true });
  });
});

describe('lines nobody typed on', () => {
  it('go when they’re left, but each list keeps one to type on', () => {
    const lists = twoParts(), blank = newIngredient(lists.parts[1].id), step = newStep(lists.parts[0].id);
    const added = { ...lists, ingredients: [...lists.ingredients, blank], steps: [...lists.steps, step] };
    expect(withoutBlankLines(added).ingredients).toEqual(lists.ingredients);
    expect(withoutBlankLines(added, step.id).steps.at(-1)).toBe(step);
    expect(withoutBlankLines(lists)).toBe(lists);
    const empty = emptyLists();
    expect(withoutBlankLines({ ...empty, steps: [...empty.steps, newStep(empty.parts[0].id)] }).steps).toHaveLength(1);
  });
  it('aren’t a change, and a move is', () => {
    const lists = twoParts(), content = listsContent(lists, false);
    expect(listsContent({ ...lists, ingredients: [...lists.ingredients, newIngredient(lists.parts[0].id)] }, false)).toBe(content);
    expect(listsContent(twoParts(), false)).toBe(content);
    expect(listsContent({ ...lists, ingredients: moveItem(lists.ingredients, lists.ingredients[0].id, 1) }, false)).not.toBe(content);
    // Out to another part and back again is no change either.
    const last = inPart(lists.ingredients, lists.parts[0].id).at(-1)!, away = moveToPart(lists.ingredients, last.id, lists.parts[1].id);
    expect(listsContent({ ...lists, ingredients: away }, false)).not.toBe(content);
    expect(listsContent({ ...lists, ingredients: moveToPart(away, last.id, lists.parts[0].id) }, false)).toBe(content);
    // Looking at a field counts only where a review saves it.
    const seen = { ...lists, steps: lists.steps.map(one => ({ ...one, reviewed: true })) };
    expect([listsContent(seen, false) === content, listsContent(seen, true) === listsContent(lists, true)]).toEqual([true, false]);
  });
});

it('puts a removed line back where it was, or in the first part when its own has gone, and only once', () => {
  const lists = twoParts(), salt = lists.ingredients[1], without = lists.ingredients.filter(item => item !== salt), order = (at: number) => inPart(lists.ingredients, lists.parts[at].id).map(item => item.id);
  const back = restoreItem(without, salt, order(0), lists.parts);
  expect(back).toEqual(lists.ingredients);
  expect(restoreItem(back, salt, order(0), lists.parts)).toBe(back);
  const soy = lists.ingredients[3], one = removePart(lists, lists.parts[1].id, false);
  expect(names({ ...one, ingredients: restoreItem(one.ingredients, soy, order(1), one.parts) })).toEqual(['chicken', 'salt', 'rice', 'soy sauce']);
  // The amount the recipe's own page gives was for the part it was in.
  const found = { ...soy, siteSuggestion: { quantity: '2', unit: 'tbsp' } as typeof soy.siteSuggestion };
  expect(restoreItem(one.ingredients, found, order(1), one.parts).at(-1)).toMatchObject({ name: 'soy sauce', siteSuggestion: null, beforeSiteSuggestion: null });
  expect(restoreItem(lists.ingredients.filter(item => item !== soy), found, order(1), lists.parts)).toContain(found);
  // Everything around it can move first: another part's line joins this one, or the part before goes.
  const rest = { ...lists, ingredients: lists.ingredients.filter(item => item !== soy) }, last = rest.parts[1].id;
  const own = (ingredients: typeof lists.ingredients) => inPart(restoreItem(ingredients, soy, order(1), lists.parts), last).map(item => item.name);
  const before = inPart(lists.ingredients, last).map(item => item.name);
  expect(own(moveToPart(rest.ingredients, salt.id, last))).toEqual([...before, 'salt']);
  expect(own(removePart(rest, lists.parts[0].id, false).ingredients)).toEqual(before);
});

describe('what a nutrition estimate was worked out from', () => {
  it('ignores order and blank lines, and sees a changed amount', () => {
    const lists = twoParts(), inputs = nutritionInputs(lists.ingredients, '4');
    expect(nutritionInputs([...lists.ingredients].reverse().concat(newIngredient('a')), ' 4')).toBe(inputs);
    expect(nutritionInputs(lists.ingredients.map(item => setIngredientField(item, 'quantity', '9')), '4')).not.toBe(inputs);
    expect(nutritionInputs(lists.ingredients, '6')).not.toBe(inputs);
  });
  it('reads how 3.2.2 drafts named them, so an estimate from before still counts', () => {
    const old = JSON.stringify({ ingredients: [{ name: 'rice', quantity: '2', unit: 'cups' }, { name: 'salt', quantity: '', unit: '' }], servings: '4' });
    expect(nutritionInputsFromDraft(old)).toBe(nutritionInputs(listsFromDraft({ ingredients: [{ id: '1', name: 'rice', quantity: '2', unit: 'cups' }, { id: '2', name: 'salt' }] }).ingredients, '4'));
    expect(nutritionInputsFromDraft(nutritionInputs([], '4'))).toBe(nutritionInputs([], '4'));
    expect([nutritionInputsFromDraft(null), nutritionInputsFromDraft('{')]).toEqual([null, null]);
  });
});
