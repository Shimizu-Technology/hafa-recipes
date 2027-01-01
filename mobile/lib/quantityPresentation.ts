/** Display-only cooking amounts. Never use the glyph form to rewrite source data. */
const fractions = [
  [1 / 8, '⅛', '1/8'], [1 / 6, '⅙', '1/6'], [1 / 4, '¼', '1/4'], [1 / 3, '⅓', '1/3'],
  [3 / 8, '⅜', '3/8'], [1 / 2, '½', '1/2'], [5 / 8, '⅝', '5/8'],
  [2 / 3, '⅔', '2/3'], [3 / 4, '¾', '3/4'], [5 / 6, '⅚', '5/6'], [7 / 8, '⅞', '7/8'],
] as const;
const metric = /^(?:g|kg|ml|l|grams?|kilograms?|millilit(?:er|re)s?|lit(?:er|re)s?)\.?$/i;

export function parseQuantity(quantity: string): number | null {
  const input = quantity.trim();
  const slash = input.match(/^(?:(\d+)\s+)?(\d+)\/(\d+)$/);
  const unicode = input.match(/^(\d+)?\s*([⅛⅙¼⅓⅜½⅝⅔¾⅚⅞])$/);
  const value = slash && Number(slash[3]) > 0
    ? Number(slash[1] || 0) + Number(slash[2]) / Number(slash[3])
    : unicode ? Number(unicode[1] || 0) + fractions.find(f => f[1] === unicode[2])![0]
      : /^\d+(?:\.\d+)?$/.test(input) ? Number(input) : NaN;
  return Number.isFinite(value) ? value : null;
}

/** A whole number or a fraction a cook reads at a glance, or nothing when the nearest is more than 5% off. */
function neatQuantity(value: number, unit?: string | null): string | null {
  const integer = Math.round(value);
  if (integer > 0 && Math.abs(value - integer) <= 0.02 + 1e-9) return String(integer);
  const whole = Math.floor(value);
  const fraction = [...fractions].sort((a, b) => Math.abs(value - whole - a[0]) - Math.abs(value - whole - b[0]))[0];
  const snapError = Math.abs(value - whole - fraction[0]);
  const tolerance = /^(?:cups?|tsp|tbsp|teaspoons?|tablespoons?|fl oz|fluid ounces?|pints?|quarts?|gallons?)\.?$/i.test(unit?.trim() ?? '') ? 0.03 : 0.02;
  return snapError <= tolerance + 1e-9 && snapError <= value * 0.05 + 1e-9 ? `${whole || ''}${fraction[1]}` : null;
}

export function formatQuantity(quantity: string | null | undefined, unit?: string | null): string | null {
  if (quantity == null) return null;
  const value = parseQuantity(quantity);
  if (value === null) return quantity; // Ranges, qualitative amounts and ambiguous imports.
  if (metric.test(unit?.trim() ?? '')) return String(Number(value < 0.001 && value > 0 ? value.toPrecision(3) : value.toFixed(3)));
  const neat = neatQuantity(value, unit);
  if (neat) return neat;
  // The fewest digits that stay within 3%: half of ⅓ was shown as 0.2.
  const digits = [0, 1, 2, 3].find(places => Math.abs(Number(value.toFixed(places)) - value) <= value * 0.03 + 1e-9);
  const decimal = Number(digits === undefined ? value.toPrecision(2) : value.toFixed(digits));
  // A scaled 1.458 rounds to 1.5; show it as ½ so it matches an unscaled 1.5.
  if (decimal < 10 && Math.abs(decimal % 1 - 0.5) < 1e-9) return `${Math.floor(decimal) || ''}½`;
  return String(decimal);
}

/** Also handles fractions inside ingredient names/notes without losing surrounding text. */
export function spokenQuantity(text: string): string {
  return text.replace(/(\d+)?([⅛⅙¼⅓⅜½⅝⅔¾⅚⅞])/g, (_, whole, glyph) =>
    `${whole ? `${whole} and ` : ''}${fractions.find(f => f[1] === glyph)![2]}`);
}

const isCup = /^cups?\.?$/i, isTbsp = /^(?:tbsps?|tablespoons?)\.?$/i;

type Amount = { quantity: string | null; unit?: string | null };
const inUnit = (value: number, unit: string): Amount => { const quantity = formatQuantity(String(value), unit); return { quantity, unit: inflectUnit(quantity, unit) }; };

/** A big measure and what's left in the next one down ("¾ cup + 1 tbsp"), never more than 5% off. */
function spoonAmount(value: number, cups: boolean): Amount {
  // Quarter cups and half tablespoons; whole tablespoons and quarter teaspoons.
  const [unit, big, smaller, each, small] = cups ? ['cup', 1 / 4, 'tbsp', 16, 1 / 2] as const : ['tbsp', 1, 'tsp', 3, 1 / 4] as const;
  const base = Math.floor(value / big) * big, rest = (value - base) * each;
  if (base === 0) {
    const eighth = Math.round(rest * 8) / 8;
    return cups ? spoonAmount(rest, false) : inUnit(Math.abs(eighth - rest) <= rest * 0.05 ? eighth : rest, smaller);
  }
  const step = Math.round(rest / small) * small;
  if (Math.abs(base + step / each - value) > value * 0.05) return spoonAmount(value * 16, false);
  if (step === 0 || step === big * each) return inUnit(base + step / each, unit);
  const first = inUnit(base, unit), second = inUnit(step, smaller);
  return { quantity: `${first.quantity} ${first.unit} + ${second.quantity}`, unit: second.unit };
}

/**
 * An amount, scaled, in measures a cook has: a third of a tablespoon is 1 tsp, and 1.2 cups is 1 cup + 3 tbsp. One that
 * already reads well, or that someone typed, keeps its own unit. Display only: what's saved is never rewritten.
 */
export function cookAmount(quantity: string | null | undefined, unit?: string | null, factor = 1): Amount {
  const parsed = quantity == null ? null : parseQuantity(quantity), scale = Number.isFinite(factor) && factor > 0 ? factor : 1;
  if (parsed === null) return { quantity: quantity ?? null, unit };
  const value = parsed * scale, name = unit?.trim() ?? '', typed = scale === 1 && !/\.\d{3,}/.test(quantity!);
  // No spoon holds ⅓ or ⅝ tbsp, though both read well: only whole and half tablespoons stay as they are.
  // Nor does a cup come in sixths.
  const neat = neatQuantity(value, unit);
  const reads = isTbsp.test(name) ? neatQuantity(value * 2, unit)?.match(/^\d+$/) : isCup.test(name) && /[⅙⅚]/.test(neat ?? '') ? null : neat;
  if (!typed && (isCup.test(name) || isTbsp.test(name)) && !reads && value > 0) return spoonAmount(value, isCup.test(name));
  const text = formatQuantity(String(value), unit);
  return { quantity: text, unit: inflectUnit(text, unit) };
}

export function formatIngredientAmount(quantity: string | null | undefined, unit?: string | null): string {
  const amount = cookAmount(quantity, unit);
  return [amount.quantity, amount.unit].filter(Boolean).join(' ');
}

const counted: Record<string, string> = { onions: 'onion', shallots: 'shallot', scallions: 'scallion', eggs: 'egg', yolks: 'yolk', whites: 'white', tomatoes: 'tomato', potatoes: 'potato',
  lemons: 'lemon', limes: 'lime', oranges: 'orange', apples: 'apple', bananas: 'banana', avocados: 'avocado', carrots: 'carrot', cucumbers: 'cucumber', eggplants: 'eggplant', zucchinis: 'zucchini',
  peppers: 'pepper', 'jalapeños': 'jalapeño', jalapenos: 'jalapeno', chiles: 'chile', chilies: 'chili', cloves: 'clove', stalks: 'stalk', sprigs: 'sprig', leaves: 'leaf', breasts: 'breast', thighs: 'thigh',
  drumsticks: 'drumstick', fillets: 'fillet', tortillas: 'tortilla', buns: 'bun', slices: 'slice', cans: 'can' };
const plurals = Object.fromEntries(Object.entries(counted).map(([many, one]) => [one, many]));

/** "1 onion" and "2 onions", when the amount counts the thing itself. Only names in the list above change, and only their last word before a comma or bracket. */
export function countedName(name: string, quantity: string | null | undefined, unit?: string | null): string {
  const value = quantity == null || unit?.trim() ? null : parseQuantity(quantity);
  if (value === null || value <= 0) return name;
  return name.replace(/^([^,(]*?)([\p{L}]+)(\s*(?:[,(].*)?)$/su, (all, before: string, word: string, after: string) => {
    // The spice, not the vegetable.
    if (/^peppers?$/i.test(word) && /\b(?:black|white|cayenne|ground|cracked|lemon|sichuan|szechuan)\s+$/i.test(before)) return all;
    // Up to here the amount is shown as "1" (formatQuantity's 3%).
    const other = (value <= 1 / 0.97 ? counted : plurals)[word.toLowerCase()];
    return other ? `${before}${word[0]}${other.slice(1)}${after}` : all;
  });
}

/** Pairs an already formatted amount (e.g. from scaleQuantity) with its unit, singular up to one. */
export function joinAmountAndUnit(amount: string | null | undefined, unit?: string | null): string {
  return [amount, inflectUnit(amount, unit)].filter(Boolean).join(' ');
}

/** The unit to show beside a formatted amount: known cooking units are singular up to one. */
export function inflectUnit(amount: string | null | undefined, unit?: string | null): string | null | undefined {
  const value = amount == null ? null : parseQuantity(amount);
  const knownUnit = unit?.trim().match(/^(cup|teaspoon|tablespoon|ounce|pound|pint|quart|gallon|clove|slice|piece)s?$/i);
  return knownUnit && value !== null ? `${knownUnit[1]}${value <= 1 ? '' : 's'}` : unit;
}

export function formatGroceryReviewAmount(quantity: string | null | undefined, unit: string | null | undefined, name: string): string {
  const amount = formatIngredientAmount(quantity, unit);
  return formatQuantity(quantity, unit) == null
    ? `Amount varies · ${name.trim()}`
    : [amount, countedName(name.trim(), quantity, unit)].filter(Boolean).join(' ');
}
