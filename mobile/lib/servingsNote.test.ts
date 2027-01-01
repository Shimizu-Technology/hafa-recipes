import { describe, expect, it } from 'vitest';

import { plannedLabel, plannedUnscaled, servingsLabel, unscaledSteps } from './servingsNote';

describe('servingsLabel', () => {
  it('says how much of the recipe is being made in words that hold for less and for more', () => {
    expect(servingsLabel(24)).toBe('24 servings');
    expect(servingsLabel(1)).toBe('1 serving');
    expect(servingsLabel(12, 24)).toBe('12 of 24 servings');
    expect(servingsLabel(48, 24)).toBe('48 servings, up from 24');
    expect(servingsLabel(4, 4)).toBe('4 servings');
    expect(servingsLabel(4, null)).toBe('4 servings');
  });
});

it('says what a planned meal is for, and what the recipe makes only when that differs', () => {
  expect(plannedLabel(6, 4)).toBe('Planned for 6 · recipe makes 4');
  expect(plannedLabel(4, 4)).toBe('Planned for 4');
  expect(plannedLabel(6, null)).toBe('Planned for 6');
  expect(plannedUnscaled(6)).toBe('Planned for 6. This recipe doesn’t say how many it makes, so these are its own amounts.');
});

it('says which amounts a step is for', () => {
  expect(unscaledSteps(1, 'this step')).toBe('Amounts in this step are for 1 serving.');
  expect(unscaledSteps(4, 'the steps', 8)).toBe('Amounts in the steps are for 4 servings. The list is for 8.');
  expect(unscaledSteps(4, 'the steps', 8, true)).toBe('Amounts in the steps are for 4 servings. The list is for the 8 you planned.');
});
