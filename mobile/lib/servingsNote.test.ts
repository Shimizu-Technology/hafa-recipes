import { describe, expect, it } from 'vitest';

import { servingsLabel } from './servingsNote';

describe('servingsLabel', () => {
  it('says how much of the recipe is being made in words that hold for less and for more', () => {
    expect(servingsLabel(24)).toBe('24 servings');
    expect(servingsLabel(1)).toBe('1 serving');
    expect(servingsLabel(12, 24)).toBe('12 of 24 servings');
    expect(servingsLabel(48, 24)).toBe('48 servings, up from 24');
  });
});
