import { expect, it } from 'vitest';
import { equipmentFromText, equipmentText } from './recipeEquipment';

it('reads one piece a line, without blanks or pasted bullets, and keeps sizes', () => {
  expect(equipmentFromText('Large pot\n\n- Baking sheet\n• 9 × 13 inch dish\n2. Whisk\n  9 x 13 inch pan ')).toEqual(['Large pot', 'Baking sheet', '9 × 13 inch dish', 'Whisk', '9 x 13 inch pan']);
  expect(equipmentText(['Large pot', ' ', 'Whisk'])).toBe('Large pot\nWhisk');
  expect([equipmentText(null), equipmentFromText('')]).toEqual(['', []]);
});
