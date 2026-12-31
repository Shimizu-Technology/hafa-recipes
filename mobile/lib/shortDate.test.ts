import { expect, it } from 'vitest';
import { shortDate, updatedOn } from './shortDate';

it('says the day, and the year only when it isn’t this one', () => {
  const now = new Date(2027, 0, 1, 9);
  expect(shortDate(new Date(2027, 0, 1, 7, 16, 45), now)).toBe('Jan 1');
  expect(shortDate(new Date(2026, 10, 16), now)).toBe('Nov 16, 2026');
});

it('keeps a bare day on that day, wherever the phone is', () => {
  expect(shortDate('2027-01-01', new Date(2027, 0, 1))).toBe('Jan 1');
});

it('says nothing when a saved date can’t be read', () => {
  expect(shortDate('')).toBe('');
  expect(updatedOn('bad')).toBe('');
  expect(updatedOn(undefined)).toBe('');
  expect(updatedOn(new Date(2027, 0, 1), new Date(2027, 0, 2))).toBe('Updated Jan 1');
});
