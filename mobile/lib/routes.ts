/** Stable route builders for navigation between related application records. */
export const appRoutes = {
  collection: (collectionId: string) => ({
    pathname: '/collection/[id]' as const,
    params: { id: collectionId },
  }),
  library: '/(tabs)/recipes' as const,
  discover: '/(tabs)/discover' as const,
  discoverTag: (tag: string) => ({
    pathname: '/(tabs)/discover' as const,
    params: { tag: tag.trim() },
  }),
  recipesTag: (tag: string) => ({
    pathname: '/(tabs)/recipes' as const,
    params: { tag: tag.trim() },
  }),
  grocery: '/(tabs)/grocery' as const,
  pantry: '/pantry' as const,
  ingredientSearch: '/ingredient-search' as const,
  planner: '/(tabs)/planner' as const,
  plannerDate: (date: string) => ({
    pathname: '/(tabs)/planner' as const,
    params: { date },
  }),
  plannerRecipe: (recipeId: string, servings?: number) => ({
    pathname: '/(tabs)/planner' as const,
    params: { recipeId, ...(servings ? { servings: String(servings) } : {}) },
  }),
  recipe: (recipeId: string) => ({
    pathname: '/recipe/[id]' as const,
    params: { id: recipeId },
  }),
  /** From a planned meal: the recipe and Cook Mode open at the servings it was planned for. */
  plannedRecipe: (recipeId: string, planned?: number | null) => ({
    pathname: '/recipe/[id]' as const,
    params: { id: recipeId, ...(planned ? { planned: String(planned) } : {}) },
  }),
};
