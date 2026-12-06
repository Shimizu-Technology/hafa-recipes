import { describe, expect, it } from 'vitest';
import { deviceChoiceToMove, newRecipesStartPublic } from './recipeDefaults';

const unchosen = { default_visibility: 'public', chosen: false } as const;
const device = (isPublic: boolean, hasExplicitVisibility = true) => ({ isPublic, hasExplicitVisibility, ready: true });

describe('what new recipes start as', () => {
  it('is public for someone who never chose, on this phone or the account', () => {
    expect(newRecipesStartPublic(unchosen, device(false, false))).toBe(true);
    expect(newRecipesStartPublic(undefined, device(false, false))).toBe(true);
  });
  it('follows the account once it has a choice, whatever this phone chose before', () => {
    expect(newRecipesStartPublic({ default_visibility: 'private', chosen: true }, device(true))).toBe(false);
    expect(newRecipesStartPublic({ default_visibility: 'public', chosen: true }, device(false))).toBe(true);
  });
  it('keeps an explicit Private from this phone until the account has a choice, offline too', () => {
    expect(newRecipesStartPublic(unchosen, device(false))).toBe(false);
    expect(newRecipesStartPublic(undefined, device(false))).toBe(false);
  });
});

describe('moving this phone\'s old choice to the account', () => {
  it('moves an explicit choice while the account has none', () => {
    expect(deviceChoiceToMove(unchosen, device(false))).toBe('private');
    expect(deviceChoiceToMove(unchosen, device(true))).toBe('public');
  });
  it('moves nothing over a choice made elsewhere, without a phone choice, or before either has loaded', () => {
    expect(deviceChoiceToMove({ default_visibility: 'public', chosen: true }, device(false))).toBeNull();
    expect(deviceChoiceToMove(unchosen, device(false, false))).toBeNull();
    expect(deviceChoiceToMove(undefined, device(false))).toBeNull();
    expect(deviceChoiceToMove(unchosen, { ...device(false), ready: false })).toBeNull();
  });
});
