/** Where someone is in Cook Mode when they open chat, so "is this done?" needs no explaining. */
export type CookingPlace = {
  step: number;
  total: number;
  text: string;
  /** "12 servings, scaled from 4", when the amounts on screen aren't the recipe's own. */
  scaled?: string;
};

/** Chat takes this many characters in one message (the API's own limit). */
const MESSAGE_LIMIT = 4_000;

/**
 * The question with the step it's about in front, for the assistant only: the cook sees just what they typed. The words
 * of the step give way first, so a long question always arrives whole.
 */
export function withCookingPlace(question: string, place?: CookingPlace): string {
  if (!place || !question) return question;
  const before = `[Cooking this recipe now, on step ${place.step} of ${place.total}${place.scaled ? `, making ${place.scaled}` : ''}: "`, after = `"]\n\n`;
  const room = MESSAGE_LIMIT - before.length - after.length - question.length;
  if (room < 40) return question;
  return before + (place.text.length > room ? `${place.text.slice(0, room - 1)}…` : place.text) + after + question;
}
