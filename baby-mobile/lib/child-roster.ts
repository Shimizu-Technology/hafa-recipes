import { familySpaces, generationOf, spaceForChild } from "./spaces";
import type { Child, ChildForm, ChildRosterReview, DeviceState } from "./models";

/**
 * A new family baby is saved against the list of the family's babies a parent reviewed (#1204). The API checks that list
 * is still the one there when the save lands (#1203). A list that changed is never read again for her: she checks it.
 */
export interface FamilyRoster extends ChildRosterReview {
  items: Child[];
  /** The API says phones may offer this add. Missing, from an API before it, means closed. */
  open: boolean;
}
type Target = Pick<ChildRosterReview, "space_id" | "generation">;

/** The family a new baby from this phone goes to, at its generation. None when it goes to her own space. */
export function familyTarget(state: Pick<DeviceState, "bootstrap">): Target | undefined {
  const space = spaceForChild(state);
  if (!space || !familySpaces(state.bootstrap).some((family) => family.id === space)) return undefined;
  const generation = generationOf(state.bootstrap!, space);
  return generation === undefined ? undefined : { space_id: space, generation };
}

const isChild = (item: unknown): item is Child =>
  !!item && typeof item === "object" && typeof (item as Child).id === "string" && typeof (item as Child).name === "string";

/** Only an answer for exactly this family at this generation, in the shape the API sends. */
export function readRoster(answer: unknown, target: Target): FamilyRoster | undefined {
  const value = answer as Partial<FamilyRoster & { create_enabled: unknown }> | null;
  if (!value || typeof value !== "object" || value.space_id !== target.space_id || value.generation !== target.generation
    || typeof value.roster !== "string" || !/^[0-9a-f]{64}$/.test(value.roster) || !Array.isArray(value.items) || !value.items.every(isChild)) return undefined;
  return { space_id: value.space_id, generation: value.generation, roster: value.roster, items: value.items, open: value.create_enabled === true };
}

/** A review she confirmed, while it's still for the family this baby goes to. One for another family or generation is no review. */
export const heldReview = (review: ChildRosterReview | undefined, target: Target | undefined) =>
  review && target && review.space_id === target.space_id && review.generation === target.generation ? review : undefined;

const sameName = (a: string, b: string) => a.trim().toLocaleLowerCase() === b.trim().toLocaleLowerCase();
/**
 * Babies already there with the name she typed, and the same date where both have one. Only pointed out: she decides
 * whether hers is another child, and nothing is ever merged.
 */
export function lookAlikes(items: Child[], form: Pick<ChildForm, "name" | "stage" | "birth" | "due">) {
  const date = form.stage === "here" ? form.birth : form.due;
  return items.filter((item) => sameName(item.name, form.name)
    && (!date || !(form.stage === "here" ? item.birth_date : item.due_date) || (form.stage === "here" ? item.birth_date : item.due_date) === date));
}
