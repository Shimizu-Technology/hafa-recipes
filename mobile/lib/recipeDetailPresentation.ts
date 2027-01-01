export function recipeCost(total: number | null | undefined, servings: number | null | undefined,
  scaleFactor = 1) {
  if (typeof total !== 'number' || !Number.isFinite(total) || total < 0) return null;
  const knownServings = typeof servings === 'number' && Number.isFinite(servings) && servings > 0;
  const factor = knownServings && Number.isFinite(scaleFactor) && scaleFactor > 0 ? scaleFactor : 1;
  return { total: total * factor, perServing: knownServings ? total / servings : null };
}

export function recipeLoadError(error: unknown) {
  const status = (error as { response?: { status?: number } } | null)?.response?.status;
  if (status === 404) return { title: 'Recipe not found', message: 'This recipe is no longer available.', canRetry: false };
  if (status === 403) return { title: 'Recipe unavailable', message: 'You do not have access to this recipe.', canRetry: false };
  if (status === 401) return { title: 'Sign in to open this recipe', message: 'Your session may have expired. Sign in again and retry.', canRetry: true };
  return { title: 'Couldn’t load this recipe', message: 'Check your connection and try again.', canRetry: true };
}

export type RecipeDetailView = 'preview' | 'loading' | 'unavailable' | 'offline' | 'recipe';

/**
 * Which recipe detail state to render. The cached card preview appears only
 * while loading; a settled error or the full recipe always replaces it.
 */
export function recipeDetailView({ isLoading, hasPreview, hasRecipe, error, isOffline = false }: {
  isLoading: boolean;
  isOffline?: boolean;
  hasPreview: boolean;
  hasRecipe: boolean;
  error: unknown;
}): RecipeDetailView {
  if (error && !canRetainRecipeOnError(error)) return 'unavailable';
  if (hasRecipe) return 'recipe';
  if (isOffline) return 'offline';
  if (isLoading || !error) return hasPreview ? 'preview' : 'loading';
  return 'unavailable';
}

/** Cached recipe content is usable only when the server has not revoked access. */
export function canRetainRecipeOnError(error: unknown) {
  const status = (error as { response?: { status?: number } } | null)?.response?.status;
  return status === undefined || status >= 500 || status === 408 || status === 429;
}

export type RecipeFact = { icon: 'people-outline' | 'timer-outline' | 'time-outline'; value: string; label: string };

/** Only the facts the recipe actually states; unknown servings or times are left out rather than shown as dashes. */
export function recipeFacts(servings: number | null, times: { prep?: string | null; cook?: string | null; total?: string | null } | null | undefined): RecipeFact[] {
  const clean = (value?: string | null) => value?.trim() || null;
  const prep = clean(times?.prep);
  const total = clean(times?.total);
  const cook = clean(times?.cook);
  return [
    ...(servings ? [{ icon: 'people-outline' as const, value: String(servings), label: servings === 1 ? 'serving' : 'servings' }] : []),
    ...(prep ? [{ icon: 'timer-outline' as const, value: prep, label: 'prep' }] : []),
    ...(total ? [{ icon: 'time-outline' as const, value: total, label: 'total' }]
      : cook ? [{ icon: 'time-outline' as const, value: cook, label: 'cook' }] : []),
  ];
}

/** Turn a stored tag ("gluten-free-option", "chamoru") into a readable label without altering its stored value. */
export function formatTagLabel(tag: string): string {
  const words = String(tag).replace(/[-_]+/g, ' ').replace(/\s+/g, ' ').trim();
  if (!words) return '';
  return (words.charAt(0).toUpperCase() + words.slice(1)).replace(/\bchamoru\b/gi, 'CHamoru');
}

/** A recipe's tags once each: the stored one to filter by, and what it reads as ("peanut-butter-cookies", "Peanut butter cookies"). */
export function recipeTags(tags: readonly string[] | null | undefined): { tag: string; label: string }[] {
  const seen = new Set<string>();
  return (tags ?? []).flatMap((tag) => {
    const label = formatTagLabel(tag);
    const key = label.toLowerCase();
    if (!label || seen.has(key)) return [];
    seen.add(key);
    return [{ tag, label }];
  });
}

/** Combine server popular tags with every tag on loaded recipes and any active route tags, keeping stored tag strings intact. */
export function mergeFilterTags(
  popularTags: readonly { tag: string; count: number }[] | undefined,
  recipes: readonly { tags?: readonly string[] }[] | undefined,
  selectedTags: readonly string[] = [],
): { tag: string; count: number }[] {
  const byKey = new Map<string, { tag: string; count: number }>();
  for (const item of popularTags ?? []) {
    const raw = item.tag?.trim();
    const key = raw?.toLowerCase();
    if (!raw || !key) continue;
    const existing = byKey.get(key);
    if (!existing || item.count > existing.count) byKey.set(key, { tag: raw, count: item.count });
  }
  const localCounts = new Map<string, { tag: string; count: number }>();
  for (const recipe of recipes ?? []) {
    const seenInRecipe = new Set<string>();
    for (const rawTag of recipe.tags ?? []) {
      const raw = rawTag?.trim();
      const key = raw?.toLowerCase();
      if (!raw || !key || seenInRecipe.has(key)) continue;
      seenInRecipe.add(key);
      const entry = localCounts.get(key);
      if (entry) entry.count += 1;
      else localCounts.set(key, { tag: raw, count: 1 });
    }
  }
  for (const [key, local] of localCounts) {
    const existing = byKey.get(key);
    if (existing) existing.count = Math.max(existing.count, local.count);
    else byKey.set(key, local);
  }
  for (const rawTag of selectedTags) {
    const raw = rawTag?.trim();
    const key = raw?.toLowerCase();
    if (raw && key && !byKey.has(key)) byKey.set(key, { tag: raw, count: 0 });
  }
  return [...byKey.values()].sort((a, b) => b.count - a.count || formatTagLabel(a.tag).localeCompare(formatTagLabel(b.tag)));
}
