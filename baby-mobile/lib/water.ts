import type { WaterDetails } from "./models";

/**
 * TACO (Kami, Dec 12): the step's time is the T; amount, color and odor are one tap each in its sheet, any left out.
 * `words` is how each reads on the row, the timeline and the call sheet. "Not sure" is said, so the care team hears it.
 */
export const waterChoices = [
  { key: "amount", label: "Amount", options: [{ value: "gush", label: "Gush", words: "gush" }, { value: "trickle", label: "Trickle", words: "trickle" },
    { value: "not_sure", label: "Not sure", words: "amount not sure" }] },
  { key: "color", label: "Color", options: [{ value: "clear", label: "Clear or pale", words: "clear or pale" }, { value: "pink", label: "Pink or bloody", words: "pink or bloody" },
    { value: "green", label: "Green or brown", words: "green or brown" }, { value: "not_sure", label: "Not sure", words: "color not sure" }] },
  { key: "odor", label: "Odor", options: [{ value: "none", label: "None or mild", words: "mild or no smell" }, { value: "strong", label: "Strong or bad", words: "strong or bad smell" },
    { value: "not_sure", label: "Not sure", words: "smell not sure" }] },
] as const;
export type WaterKey = (typeof waterChoices)[number]["key"];

/** "Gush, clear or pale, mild or no smell": only what she chose, in TACO's order. Empty with nothing chosen. */
export function waterWords(water: WaterDetails | undefined, capitalized = true) {
  const words = waterChoices.flatMap(({ key, options }) => options.filter((option) => option.value === water?.[key]).map((option) => option.words)).join(", ");
  return capitalized ? words.charAt(0).toUpperCase() + words.slice(1) : words;
}

/** Her choice, or none when she taps the one already chosen. Nothing undefined is kept, so what's saved is what's shown. */
export function chooseWater(water: WaterDetails | undefined, key: WaterKey, value: string): WaterDetails {
  const { [key]: was, ...rest } = water ?? {};
  return was === value ? rest : { ...rest, [key]: value };
}

