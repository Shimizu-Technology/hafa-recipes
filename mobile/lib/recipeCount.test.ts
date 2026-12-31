import { describe, expect, it } from 'vitest';

import { formatRecipeCount, formatAddedRecipeCount } from './recipeCount';

describe('formatRecipeCount', () => {
  it('pluralizes the library total', () => {
    expect(formatRecipeCount(0)).toBe('0 recipes');
    expect(formatRecipeCount(1)).toBe('1 recipe');
    expect(formatRecipeCount(24)).toBe('24 recipes');
  });

  it('shows the filtered share only when it differs from the total', () => {
    expect(formatRecipeCount(24, 5)).toBe('5 of 24 recipes');
    expect(formatRecipeCount(24, 24)).toBe('24 recipes');
  });

  it('describes the added total for Settings', () => {
    expect(formatAddedRecipeCount(9)).toBe('9 recipes added by you');
    expect(formatAddedRecipeCount(1)).toBe('1 recipe added by you');
  });
});
