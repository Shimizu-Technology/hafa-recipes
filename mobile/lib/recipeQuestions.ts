import type { Recipe } from '@/types/recipe';
import type { PickedServings } from '@/lib/cookingContext';

const DAIRY = /\b(milk|buttermilk|butter|ghee|creams?|crema|half[- ]and[- ]half|cheeses?|yogh?urt|whey|custard|parmesan|parmigiano|pecorino|mozzarella|cheddar|ricotta|mascarpone|feta|paneer|queso|gouda|gruy[eè]re|brie|provolone|halloumi)\b/i;
/** Sound like dairy, but aren't. */
const NOT_DAIRY = /\b(?:(?:coconut|almond|oat|soy|rice|cashew|hemp|nut|plant|vegan|dairy[- ]free|non[- ]dairy)(?:[- ]based)?\s+(?:\w+\s+)?(?:milk|butter|creams?|cheeses?|yogh?urt)|(?:peanut|cocoa|apple|sunflower|sesame|pumpkin|seed)\s+butter|cream of (?:tartar|coconut)|butter\s*(?:lettuce|beans?|nuts?))\b/gi;

/** Questions to start with about a recipe, leaving out what's already so: it has no dairy, or it's for 8. */
export function recipeQuestions({ extracted }: Pick<Recipe, 'extracted'>, servings?: PickedServings): string[] {
  const free = (extracted.tags ?? []).some(tag => /\b(?:dairy|milk)[- ]?free\b|\bvegan\b/i.test(tag));
  const dairy = !free && (extracted.components ?? []).some(part => (part.ingredients ?? []).some(({ name }) => DAIRY.test((name ?? '').replace(NOT_DAIRY, ''))));
  return [
    'What substitutions can I make?',
    ...(dairy ? ['Make this dairy-free'] : []),
    ...((servings?.making ?? extracted.servings) === 8 ? [] : ['Scale for 8 servings']),
    'What wine pairs well?',
    'Any tips for this recipe?',
  ];
}
