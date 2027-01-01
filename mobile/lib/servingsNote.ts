export const servingCount = (servings: number) => `${servings} ${servings === 1 ? 'serving' : 'servings'}`;

/** "12 of 24 servings" or "48 servings, up from 24" when the amounts on screen aren't the recipe's own, and "24 servings" when they are. */
export const servingsLabel = (servings: number, written?: number | null) => !written || servings === written ? servingCount(servings)
  : servings > written ? `${servingCount(servings)}, up from ${written}` : `${servings} of ${servingCount(written)}`;

/** "Planned for 6 · recipe makes 4": opened from a planned meal, whose servings these are. */
export const plannedLabel = (planned: number, written?: number | null) =>
  `Planned for ${planned}${written && written !== planned ? ` · recipe makes ${written}` : ''}`;

/** A planned meal's servings when the recipe never said how many it makes, so nothing can be scaled. */
export const plannedUnscaled = (planned: number) =>
  `Planned for ${planned}. This recipe doesn’t say how many it makes, so these are its own amounts.`;

/** Steps are someone's own sentences, so their amounts are never rewritten. Said where a scaled list and a step meet. */
export const unscaledSteps = (written: number, where: 'this step' | 'the steps', making?: number | null, planned = false) =>
  `Amounts in ${where} are for ${servingCount(written)}.${making ? planned ? ` The list is for the ${making} you planned.` : ` The list is for ${making}.` : ''}`;
