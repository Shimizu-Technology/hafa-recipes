import { describe, expect, it } from 'vitest';
import { recipeCost, recipeLoadError, canRetainRecipeOnError, recipeDetailView, recipeFacts, recipeTags, formatTagLabel, mergeFilterTags } from './recipeDetailPresentation';

describe('recipe detail cost and unavailable states', () => {
  it('scales the batch total while keeping the cost of one portion stable', () => {
    expect(recipeCost(12, 4, 2)).toEqual({ total: 24, perServing: 3 });
    expect(recipeCost(0, 4, 2)).toEqual({ total: 0, perServing: 0 });
  });
  it.each([null, undefined, 0, -1, NaN])('never invents a serving cost or batch scaling for %s', servings => {
    expect(recipeCost(12, servings, 2)).toEqual({ total: 12, perServing: null });
  });
  it.each([null, undefined, -1, Infinity, NaN])('keeps unavailable or invalid cost distinct from zero: %s', total => {
    expect(recipeCost(total, 4)).toBeNull();
  });
  it('offers retry for connection/server failures but does not imply a missing or inaccessible recipe will retry', () => {
    expect(recipeLoadError(new Error('offline'))).toMatchObject({ canRetry: true, title: 'Couldn’t load this recipe' });
    expect(recipeLoadError({ response: { status: 503 } })).toMatchObject({ canRetry: true });
    expect(recipeLoadError({ response: { status: 404 } })).toMatchObject({ canRetry: false, title: 'Recipe not found' });
    expect(recipeLoadError({ response: { status: 403 } })).toMatchObject({ canRetry: false, title: 'Recipe unavailable' });
    expect(recipeLoadError({ response: { status: 401 } })).toMatchObject({ title: 'Sign in to open this recipe' });
  });
  it('retains cached content for transient failures and hides it when access is denied or the recipe was removed', () => {
    expect(canRetainRecipeOnError(new Error('offline'))).toBe(true);
    for (const status of [503, 408, 429]) expect(canRetainRecipeOnError({ response: { status } })).toBe(true);
    for (const status of [401, 403, 404, 410]) expect(canRetainRecipeOnError({ response: { status } })).toBe(false);
  });
});

describe('recipe detail loading transition', () => {
  const view = (state: Partial<Parameters<typeof recipeDetailView>[0]>) => recipeDetailView({
    isLoading: false, hasPreview: false, hasRecipe: false, error: null, ...state,
  });

  it('shows the cached preview while loading, then the full recipe once it arrives', () => {
    expect(view({ isLoading: true, hasPreview: true })).toBe('preview');
    expect(view({ isLoading: false, hasPreview: false, hasRecipe: true })).toBe('recipe');
  });

  it('falls back to the spinner when no list has shown the recipe', () => {
    expect(view({ isLoading: true })).toBe('loading');
  });

  it('never lets the preview mask a failed load', () => {
    expect(view({ hasPreview: true, error: new Error('offline') })).toBe('unavailable');
    expect(view({ hasPreview: true, hasRecipe: true, error: { response: { status: 403 } } })).toBe('unavailable');
    expect(view({ hasRecipe: true, error: new Error('offline') })).toBe('recipe');
  });
});

describe('disabled and offline detail states', () => {
  const state = { isLoading: false, hasPreview: false, hasRecipe: false, error: null };
  it('shows waiting content for a disabled pending/idle query, never a fabricated load error', () => {
    expect(recipeDetailView(state)).toBe('loading');
    expect(recipeDetailView({ ...state, hasPreview: true })).toBe('preview');
  });
  it('shows explicit offline recovery with no recipe and retains an authorized offline recipe', () => {
    expect(recipeDetailView({ ...state, isOffline: true })).toBe('offline');
    expect(recipeDetailView({ ...state, isOffline: true, hasRecipe: true })).toBe('recipe');
    expect(recipeDetailView({ ...state, isOffline: true, hasRecipe: true, error: { response: { status: 403 } } })).toBe('unavailable');
  });
});

describe('recipe detail facts and tags', () => {
  it('lists only stated facts, preferring total over cook time', () => {
    expect(recipeFacts(null, {})).toEqual([]);
    expect(recipeFacts(null, { prep: ' ', total: null })).toEqual([]);
    expect(recipeFacts(1, { prep: '10 min', cook: '15 min', total: '25 min' }).map(fact => `${fact.value} ${fact.label}`))
      .toEqual(['1 serving', '10 min prep', '25 min total']);
    expect(recipeFacts(4, { cook: '15 min' }).map(fact => fact.label)).toEqual(['servings', 'cook']);
  });

  it('humanises slugs and drops duplicates', () => {
    expect(recipeTags(['peanut-butter-cookies', 'three_ingredient', 'Easy', 'easy', ' ', 'Dinner']).map(({ label }) => label))
      .toEqual(['Peanut butter cookies', 'Three ingredient', 'Easy', 'Dinner']);
    expect(recipeTags(undefined)).toEqual([]);
  });

  it('shows CHamoru with capital C and H wherever chamoru appears as a word', () => {
    expect(recipeTags(['chamoru', 'CHamoru', 'traditional-chamoru', 'guam']).map(({ label }) => label)).toEqual([
      'CHamoru',
      'Traditional CHamoru',
      'Guam',
    ]);
    expect(formatTagLabel('chamoru')).toBe('CHamoru');
    expect(formatTagLabel('gluten-free-option')).toBe('Gluten free option');
  });

  it('merges popular tags, recipe tags beyond ten, and selected tags without changing stored tag values', () => {
    const popular = Array.from({ length: 10 }, (_, i) => ({ tag: `tag-${i + 1}`, count: 10 - i }));
    const recipes = [
      { tags: ['chamoru', 'gluten free option'] },
      { tags: ['CHamoru', 'tag-1'] },
    ];
    const merged = mergeFilterTags(popular, recipes, ['quick-dinner']);
    expect(merged.map((t) => t.tag)).toContain('gluten free option');
    expect(merged.map((t) => t.tag)).toContain('chamoru');
    expect(merged.map((t) => t.tag)).toContain('quick-dinner');
    expect(merged.find((t) => t.tag === 'chamoru')).toEqual({ tag: 'chamoru', count: 2 });
  });
});
