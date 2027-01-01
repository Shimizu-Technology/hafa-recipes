import { servingCount } from './servingsNote';

/** Where someone is in Cook Mode when they open chat, so "is this done?" needs no explaining. */
export type CookingPlace = {
  step: number;
  total: number;
  text: string;
};

/** The servings someone picked, when they aren't the recipe's own. */
export type PickedServings = { making: number; written: number };

/** Chat takes this many characters in one message (the API's own limit). */
const MESSAGE_LIMIT = 4_000;

/**
 * The question with the servings and the step it's about in front, for the assistant only: the cook sees just what they
 * typed. The words of the step give way first, so a long question always arrives whole. It goes as part of the message,
 * so the assistant knows it whichever version of the app asks.
 */
export function withCookingPlace(question: string, place?: CookingPlace, servings?: PickedServings): string {
  if (!question || (!place && !servings)) return question;
  const making = servings ? `making ${servingCount(servings.making)}, scaled from the recipe's ${servings.written}` : '';
  const servingsOnly = () => {
    if (!servings) return question;
    const whole = `[I'm ${making}. The recipe's own amounts are for ${servings.written}.]\n\n${question}`;
    return whole.length > MESSAGE_LIMIT ? question : whole;
  };
  if (!place) return servingsOnly();
  const before = `[Cooking this recipe now, on step ${place.step} of ${place.total}${making && `, ${making}`}: "`, after = `"]\n\n`;
  const room = MESSAGE_LIMIT - before.length - after.length - question.length;
  if (room < 40) return servingsOnly();
  return before + (place.text.length > room ? `${place.text.slice(0, room - 1)}…` : place.text) + after + question;
}
