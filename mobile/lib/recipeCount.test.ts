import { describe, expect, it } from 'vitest';

import { formatRecipeCount, formatLibraryRecipeCount } from './recipeCount';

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
    expect(formatLibraryRecipeCount(8, 3)).toBe('11 recipes in your library');
    expect(formatLibraryRecipeCount(1, 0)).toBe('1 recipe in your library');
  });
});
