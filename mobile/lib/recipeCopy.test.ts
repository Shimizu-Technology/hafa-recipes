import { beforeEach, describe, expect, it, vi } from 'vitest';

const setStringAsync = vi.hoisted(() => vi.fn());
const hapticSuccess = vi.hoisted(() => vi.fn());
const showToast = vi.hoisted(() => vi.fn());

vi.mock('expo-clipboard', () => ({ setStringAsync }));
vi.mock('@/utils/haptics', () => ({ haptics: { success: hapticSuccess } }));
vi.mock('@/lib/toast', () => ({ showToast }));

import { copyRecipeText, formatIngredientsCopyText, formatStepsCopyText } from './recipeCopy';

beforeEach(() => {
  setStringAsync.mockReset().mockResolvedValue(true);
  hapticSuccess.mockReset();
  showToast.mockReset();
});

describe('formatIngredientsCopyText', () => {
  it('formats ingredients one per line with and without quantities', () => {
    const text = formatIngredientsCopyText([
      {
        name: 'Main',
        ingredients: [
          { quantity: '2', unit: 'cups', name: 'all-purpose flour' },
          { quantity: '3', unit: null, name: 'eggs' },
          { quantity: null, unit: null, name: 'kosher salt' },
          { quantity: '1', unit: 'tbsp', name: 'olive oil', notes: 'divided' },
        ],
      },
    ]);

    expect(text).toBe([
      '2 cups all-purpose flour',
      '3 eggs',
      'kosher salt',
      '1 tbsp olive oil (divided)',
    ].join('\n'));
  });

  it('scales quantities and includes headings for multi-component recipes', () => {
    const text = formatIngredientsCopyText(
      [
        {
          name: 'Marinade',
          ingredients: [
            { quantity: '0.5', unit: 'cup', name: 'soy sauce' },
            { quantity: null, unit: null, name: 'black pepper' },
          ],
        },
        {
          name: 'Garnish',
          ingredients: [{ quantity: '2', unit: 'tbsp', name: 'green onions' }],
        },
      ],
      2,
    );

    expect(text).toBe([
      'Marinade',
      '1 cup soy sauce',
      'black pepper',
      '',
      'Garnish',
      '4 tbsp green onions',
    ].join('\n'));
  });

  it('returns an empty string when there are no ingredients', () => {
    expect(formatIngredientsCopyText([])).toBe('');
    expect(formatIngredientsCopyText([{ name: 'Main', ingredients: [] }])).toBe('');
  });
});

describe('formatStepsCopyText', () => {
  it('formats steps as a numbered list', () => {
    const text = formatStepsCopyText([
      {
        name: 'Main',
        steps: ['Preheat oven to 375°F.', '  Mix dry ingredients.  ', '', 'Bake for 25 minutes.'],
      },
    ]);

    expect(text).toBe([
      '1. Preheat oven to 375°F.',
      '2. Mix dry ingredients.',
      '3. Bake for 25 minutes.',
    ].join('\n'));
  });

  it('keeps continuous numbering and headings across multiple components', () => {
    const text = formatStepsCopyText([
      { name: 'Dough', steps: ['Whisk flour and salt.', 'Knead until smooth.'] },
      { name: 'Sauce', steps: ['Simmer tomatoes for 15 minutes.'] },
    ]);

    expect(text).toBe([
      'Dough',
      '1. Whisk flour and salt.',
      '2. Knead until smooth.',
      '',
      'Sauce',
      '3. Simmer tomatoes for 15 minutes.',
    ].join('\n'));
  });

  it('returns an empty string when there are no steps', () => {
    expect(formatStepsCopyText([])).toBe('');
    expect(formatStepsCopyText([{ name: 'Main', steps: ['', '   '] }])).toBe('');
  });
});

describe('copyRecipeText', () => {
  it('copies text to the clipboard and triggers haptic and toast confirmation', async () => {
    const ok = await copyRecipeText('1. Boil water.', 'Steps copied');

    expect(ok).toBe(true);
    expect(setStringAsync).toHaveBeenCalledWith('1. Boil water.');
    expect(hapticSuccess).toHaveBeenCalledTimes(1);
    expect(showToast).toHaveBeenCalledWith({ message: 'Steps copied', tone: 'success' });
  });

  it('does not touch the clipboard when the text is empty', async () => {
    const ok = await copyRecipeText('   ', 'Ingredients copied');

    expect(ok).toBe(false);
    expect(setStringAsync).not.toHaveBeenCalled();
    expect(hapticSuccess).not.toHaveBeenCalled();
    expect(showToast).not.toHaveBeenCalled();
  });

  it('shows an error toast when copying fails', async () => {
    setStringAsync.mockRejectedValueOnce(new Error('clipboard unavailable'));

    const ok = await copyRecipeText('2 cups flour', 'Ingredients copied');

    expect(ok).toBe(false);
    expect(hapticSuccess).not.toHaveBeenCalled();
    expect(showToast).toHaveBeenCalledWith({ message: 'Couldn’t copy to clipboard', tone: 'error' });
  });
});
