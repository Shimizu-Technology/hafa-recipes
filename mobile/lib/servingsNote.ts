const count = (servings: number) => `${servings} ${servings === 1 ? 'serving' : 'servings'}`;

/** "12 of 24 servings" when the amounts on screen aren't the recipe's own, and "24 servings" when they are. */
export const servingsLabel = (servings: number, written?: number | null) => written ? `${servings} of ${count(written)}` : count(servings);

/** Steps are someone's own sentences, so their amounts are never rewritten. Said where a scaled list and a step meet. */
export const unscaledSteps = (written: number, where: 'this step' | 'the steps', making?: number | null) =>
  `Amounts in ${where} are for ${count(written)}.${making ? ` The list is for ${making}.` : ''}`;
