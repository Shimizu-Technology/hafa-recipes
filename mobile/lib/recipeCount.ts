/** Describe how many recipes are shown, e.g. "1 recipe", "24 recipes", "5 of 24 recipes". */
export function formatRecipeCount(total: number, shown?: number): string {
  const noun = total === 1 ? 'recipe' : 'recipes';
  if (shown !== undefined && shown !== total) return `${shown} of ${total} ${noun}`;
  return `${total} ${noun}`;
}

/** The Settings total: everything Library shows, the account's own recipes and the ones saved from Discover. */
export function formatLibraryRecipeCount(own: number, saved: number): string {
  return `${formatRecipeCount(own + saved)} in your library`;
}
