/** Describe how many recipes are shown, e.g. "1 recipe", "24 recipes", "5 of 24 recipes". */
export function formatRecipeCount(total: number, shown?: number): string {
  const noun = total === 1 ? 'recipe' : 'recipes';
  if (shown !== undefined && shown !== total) return `${shown} of ${total} ${noun}`;
  return `${total} ${noun}`;
}

/** The Settings total. It counts recipes this account added, not ones saved from other people. */
export function formatAddedRecipeCount(total: number): string {
  return `${formatRecipeCount(total)} added by you`;
}
