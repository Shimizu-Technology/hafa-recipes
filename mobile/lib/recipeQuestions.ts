import type { Recipe } from '@/types/recipe';
import type { PickedServings } from '@/lib/cookingContext';

const DAIRY = new RegExp(`\\b(?:milk|butter(?:milk|cream)?|ghee|creams?|cr[eè]me|crema|half[- ]?(?:and|&|n)[- ]?half|cheeses?|yogh?urt|whey|kefir|labneh|skyr|custard|quark
  |parmesan|parmigiano|pecorino|romano|asiago|mozzarella|burrata|cheddar|ricotta|mascarpone|feta|cotija|paneer|queso|gouda|gruy[eè]re|brie|camembert|provolone|havarti|fontina|manchego|gorgonzola|halloumi|velveeta)\\b`.replace(/\n\s*/g, ''), 'i');
/** An ingredient that says it has none. */
const DAIRY_FREE = /\b(?:vegan|dairy[- ]?free|non[- ]?dairy|plant[- ]?based)\b/i;
/** Words that sound like dairy, but aren't. */
const NOT_DAIRY = /\b(?:(?:coconut|almond|oat|soy|rice|cashew|hemp|macadamia|pea|flax|tofu|nut)\s+(?:(?:whipp(?:ed|ing)|heavy|cultured|vanilla)\s+)?(?:milk|cream|butter|cheese|yogh?urt)(?:\s+(?:ice cream|cream|cheese|yogh?urt|butter))?|(?:peanut|cookie|cocoa|apple|sunflower|sesame|pumpkin|hazelnut|pecan|walnut|pistachio|seed)\s+butter|cream of (?:tartar|coconut)|cream[- ]style|butter\s+(?:lettuce|beans?|nuts?))\b/gi;

const hasDairy = (name: string) => !DAIRY_FREE.test(name) && DAIRY.test(name.replace(NOT_DAIRY, ''));

/** Questions to start with about a recipe, leaving out what's already so: it has no dairy, it's for 8, or it doesn't say how many it's for. */
export function recipeQuestions({ extracted }: Pick<Recipe, 'extracted'>, servings?: PickedServings): string[] {
  const free = (extracted.tags ?? []).some(tag => /\b(?:dairy|milk)[- ]?free\b|\bvegan\b/i.test(tag));
  const ingredients = extracted.components?.length ? extracted.components.flatMap(part => part.ingredients ?? []) : extracted.ingredients ?? [];
  const makes = servings?.making ?? extracted.servings;
  return [
    'What substitutions can I make?',
    ...(!free && ingredients.some(({ name }) => hasDairy(name ?? '')) ? ['Make this dairy-free'] : []),
    ...(makes && makes > 0 && makes !== 8 ? ['Scale for 8 servings'] : []),
    'What wine pairs well?',
    'Any tips for this recipe?',
  ];
}
