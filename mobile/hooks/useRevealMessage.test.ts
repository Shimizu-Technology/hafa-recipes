import { describe, expect, it, vi } from 'vitest';

vi.mock('react-native', () => ({}));
import { revealOffset } from './useRevealMessage';

describe('revealOffset', () => {
  it('leaves a message alone when it already shows above the home indicator', () => {
    expect(revealOffset(500, 667, 120)).toBeNull();
  });
  it('scrolls only by the overflow, so the button above moves as little as possible', () => {
    expect(revealOffset(700, 667, 120)).toBe(120 + 700 + 48 - 667);
  });
});
