import { expect, it } from 'vitest';
import { shortDate } from './shortDate';

it('says the day, and the year only when it isn’t this one', () => {
  const now = new Date(2027, 0, 1, 9);
  expect(shortDate(new Date(2027, 0, 1, 7, 16, 45), now)).toBe('Jan 1');
  expect(shortDate(new Date(2026, 10, 16), now)).toBe('Nov 16, 2026');
});
