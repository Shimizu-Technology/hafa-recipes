import { describe, expect, it } from 'vitest';
import { cookAmount, countedName, formatGroceryReviewAmount, formatIngredientAmount, formatQuantity, inflectUnit, joinAmountAndUnit, spokenQuantity } from './quantityPresentation';
import { scaleQuantity } from '@/hooks/useScaledServings';

describe('display-only cooking quantities', () => {
  it.each([
    ['0.5', '½'], ['0.333', '⅓'], ['0.667', '⅔'], ['0.25', '¼'], ['0.75', '¾'],
    ['0.125', '⅛'], ['0.375', '⅜'], ['0.625', '⅝'], ['0.875', '⅞'],
    ['1.5', '1½'], ['2.333', '2⅓'], ['1 1/2', '1½'], ['1½', '1½'],
    ['0.1667', '⅙'], ['0.8333', '⅚'], ['0.26', '¼'], ['0.27', '0.27'], ['0.29', '0.29'], ['3.44', '3.4'], ['25.43', '25'], ['0.001', '0.001'],
    ['1–2', '1–2'], ['a pinch', 'a pinch'], ['1-2', '1-2'], ['1/0', '1/0'],
  ])('formats %s as %s', (input, expected) => expect(formatQuantity(input, 'cup')).toBe(expected));
  it.each(['g', 'kg', 'ml', 'l', 'grams', 'Litres', 'mL'])('keeps %s decimal', unit => {
    expect(formatQuantity('1.5', unit)).toBe('1.5');
    expect(formatQuantity('125', unit)).toBe('125');
    expect(formatQuantity('1/4', unit)).toBe('0.25');
  });
  it('shows a scaled amount that rounds to a half as a fraction', () => {
    expect(formatQuantity(String(2.5 * 7 / 12), 'tbsp')).toBe('1½');
    expect(formatQuantity('0.49', 'cup')).toBe('½');
    expect(formatQuantity('1.42', 'cup')).toBe('1.4');
    expect(formatQuantity('10.5', 'cup')).toBe('10½');
    expect(formatQuantity(String(2.5 * 7 / 12), 'g')).toBe('1.458');
  });
  it('preserves absence and gives naturally separated VoiceOver fractions', () => {
    expect(formatQuantity(null)).toBeNull();
    expect(formatIngredientAmount('1.5', 'tsp')).toBe('1½ tsp');
    expect(spokenQuantity('1½ tsp salt, ¼ cup oil')).toBe('1 and 1/2 tsp salt, 1/4 cup oil');
  });
});

it('snaps volume approximations and inflects known cooking units', () => {
  expect(formatIngredientAmount('0.146', 'cups')).toBe('2 tbsp + 1 tsp');
  expect(formatIngredientAmount('0.875', 'cups')).toBe('⅞ cup');
  expect(formatIngredientAmount('1', 'cups')).toBe('1 cup');
  expect(formatIngredientAmount('1.5', 'cup')).toBe('1½ cups');
  expect(formatIngredientAmount('0.146', 'g')).toBe('0.146 g');
  expect(formatIngredientAmount('0.146', 'custom')).toBe('0.15 custom');
  expect(formatGroceryReviewAmount(null, '', ' filling of choice ')).toBe('Amount varies · filling of choice');
  expect(formatGroceryReviewAmount('1', 'cups', ' flour ')).toBe('1 cup flour');
});

it('keeps small amounts honest when a fraction would be far off', () => {
  expect(formatIngredientAmount('0.1', 'cup')).toBe('0.1 cup');
  expect(formatIngredientAmount('0.13', 'cup')).toBe('⅛ cup');
});

it('adds the unit to an already scaled amount without formatting it twice', () => {
  const scaled = scaleQuantity('1.42', 1, 'cup');
  expect(joinAmountAndUnit(scaled, 'cup')).toBe('1.4 cups');
  expect(formatGroceryReviewAmount('1.42', 'cup', 'milk')).toBe('1.4 cups milk');
  expect(joinAmountAndUnit('½', 'cups')).toBe('½ cup');
});

it('inflects the unit beside a separately styled amount', () => {
  expect(inflectUnit('½', 'cups')).toBe('cup');
  expect(inflectUnit('2', 'cup')).toBe('cups');
  expect(inflectUnit('a pinch', 'cups')).toBe('cups');
  expect(inflectUnit('1', 'g')).toBe('g');
});

describe('scaled amounts, in measures a cook has', () => {
  const shown = (quantity: string, unit: string | null, factor: number) => { const amount = cookAmount(quantity, unit, factor); return [amount.quantity, amount.unit].filter(Boolean).join(' '); };
  it.each([
    ['1/3', 'cup', 1 / 2, '2 tbsp + 2 tsp'], ['1 2/3', 'cups', 1 / 2, '¾ cup + 1½ tbsp'], ['1/3', 'cup', 1 / 3, '1 tbsp + 2¼ tsp'], ['1/4', 'cup', 1 / 3, '1 tbsp + 1 tsp'], ['1', 'cup', 1.2, '1 cup + 3 tbsp'],
    ['3', 'cups', 1.1, '3¼ cups + 1 tbsp'], ['1', 'tbsp', 1 / 3, '1 tsp'], ['1', 'tablespoon', 1.5, '1½ tablespoons'], ['1/4', 'tsp', 1 / 2, '⅛ tsp'], ['500', 'g', 1 / 4, '125 g'], ['1-2', 'cups', 2, '1-2 cups'],
  ])('%s %s × %f is %s', (quantity, unit, factor, expected) => expect(shown(quantity, unit, factor)).toBe(expected));
  it('leaves an amount as someone wrote it, and reads the same once it is on the grocery list', () => {
    expect(shown('0.2', 'cup', 1)).toBe('0.2 cup');
    expect(shown('1/3', 'tbsp', 1)).toBe('⅓ tbsp');
    expect(formatIngredientAmount('0.166666666667', 'cup')).toBe('2 tbsp + 2 tsp');
  });
  it('never shows an amount more than 5% off', () => {
    const glyphs: Record<string, number> = { '⅛': 1 / 8, '⅙': 1 / 6, '¼': 1 / 4, '⅓': 1 / 3, '⅜': 3 / 8, '½': 1 / 2, '⅝': 5 / 8, '⅔': 2 / 3, '¾': 3 / 4, '⅚': 5 / 6, '⅞': 7 / 8 };
    const teaspoons: Record<string, number> = { cup: 48, tbsp: 3, tsp: 1 };
    const read = (text: string) => text.split(' + ').reduce((sum, part) => {
      const [, whole, glyph, unit] = part.match(/^([\d.]*)(\D?) (\w+?)s?$/u)!;
      return sum + (Number(whole || 0) + (glyphs[glyph] ?? 0)) * teaspoons[unit];
    }, 0);
    for (const unit of ['cup', 'tbsp', 'tsp']) for (const quantity of [1 / 8, 1 / 4, 1 / 3, 1 / 2, 2 / 3, 1, 1.5, 3]) for (const servings of [4, 6, 24]) for (let chosen = 1; chosen <= 30; chosen += 1) {
      const exact = quantity * chosen / servings * teaspoons[unit], text = shown(String(quantity), unit, chosen / servings);
      expect(Math.abs(read(text) / exact - 1), `${quantity} ${unit} × ${chosen}/${servings} → ${text}`).toBeLessThanOrEqual(0.0501);
    }
  });
  it.each([
    ['onions', '1', '', 'onion'], ['yellow onions, diced', '½', null, 'yellow onion, diced'], ['large egg', '2', null, 'large eggs'], ['bay leaves', '1', null, 'bay leaf'], ['green onions (sliced)', '1', null, 'green onion (sliced)'],
    ['onions', '1', 'cup', 'onions'], ['rice', '1', null, 'rice'], ['onions', 'a few', null, 'onions'], ['onions', null, null, 'onions'],
    ['black pepper', '2', null, 'black pepper'], ['bell pepper', '2', null, 'bell peppers'], ['onions', '1.01', null, 'onion'], ['onions', '1.03', null, 'onion'], ['onions', '1.04', null, 'onions'],
  ])('%s with %s %s is %s', (name, quantity, unit, expected) => expect(countedName(name, quantity, unit)).toBe(expected));
});
