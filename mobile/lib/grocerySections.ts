import type { GroceryItem } from '@/types/recipe';

export const OTHER_GROCERY_SECTION_KEY = 'other-items';
export const OTHER_GROCERY_SECTION_TITLE = 'Added by hand';
/** What saved folds from older builds call it. */
export const OLD_OTHER_GROCERY_SECTION_TITLE = 'Other items';

export interface GrocerySection {
  /** The most items it has had since the list was last put in order; its header keeps that count's room. */
  room?: number;
  key: string;
  title: string;
  recipeId: string | null;
  data: GroceryItem[];
  checkedCount: number;
  totalCount: number;
}

/** The recipe an item belongs with, or null for one added by hand. */
export function groceryRecipeKey(item: GroceryItem): string | null {
  if (item.recipe_id) return `recipe:${item.recipe_id}`;
  const title = item.recipe_title?.trim();
  return title ? `recipe-title:${title.normalize('NFKC').toLocaleLowerCase('en')}` : null;
}

function compareSections(a: GrocerySection, b: GrocerySection): number {
  const byTitle = a.title.localeCompare(b.title, 'en', {
    sensitivity: 'base',
    numeric: true,
  });
  return byTitle || a.key.localeCompare(b.key, 'en');
}

/**
 * Builds the grocery list's canonical presentation sections.
 *
 * The API order remains authoritative inside each section (unchecked first,
 * then newest first). Items added by hand come first, right under the field
 * they're typed in; recipes follow by title, with a stable key tie-breaker.
 */
export function groupGroceryItems(items: readonly GroceryItem[]): GrocerySection[] {
  const recipeSections = new Map<string, GrocerySection>();
  const otherItems: GroceryItem[] = [];

  for (const item of items) {
    const key = groceryRecipeKey(item);
    if (!key) {
      otherItems.push(item);
      continue;
    }

    const existing = recipeSections.get(key);
    if (existing) {
      existing.data.push(item);
      existing.totalCount += 1;
      if (item.checked) existing.checkedCount += 1;
      continue;
    }

    recipeSections.set(key, {
      key,
      title: item.recipe_title?.trim() || 'Recipe items',
      recipeId: item.recipe_id ?? null,
      data: [item],
      checkedCount: item.checked ? 1 : 0,
      totalCount: 1,
    });
  }

  const sections = [...recipeSections.values()].sort(compareSections);
  if (otherItems.length > 0) {
    sections.unshift({
      key: OTHER_GROCERY_SECTION_KEY,
      title: OTHER_GROCERY_SECTION_TITLE,
      recipeId: null,
      data: otherItems,
      checkedCount: otherItems.filter((item) => item.checked).length,
      totalCount: otherItems.length,
    });
  }
  return sections;
}
