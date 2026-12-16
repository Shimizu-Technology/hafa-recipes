import { describe, expect, it } from "vitest";
import { familyTarget, heldReview, lookAlikes, readRoster } from "./child-roster";
import type { Bootstrap } from "./models";

const target = { space_id: "f", generation: 5 }, proof = "a".repeat(64);
const answer = (extra: object = {}) => ({ ...target, roster: proof, items: [{ id: "bean", name: "Bean", revision: 1 }], create_enabled: true, ...extra });
const spaces = (role: string) => ({ generation: 3, personal_space_id: "p", children: [],
  spaces: [{ id: "p", kind: "personal", role: "parent", generation: 3 }, { id: "f", kind: "family", role, generation: 5 }] }) as unknown as Bootstrap;

describe("the family list a new baby is checked against (#1204)", () => {
  it("goes to the family only for its parent, and to no family with spaces off", () => {
    expect(familyTarget({ bootstrap: spaces("parent") })).toEqual(target);
    expect(familyTarget({ bootstrap: spaces("caregiver") })).toBeUndefined();
    expect(familyTarget({ bootstrap: { generation: 3, children: [] } as unknown as Bootstrap })).toBeUndefined();
  });

  it("takes only an answer for this family at this generation, open only when the API says so", () => {
    expect(readRoster(answer(), target)).toMatchObject({ roster: proof, open: true, items: [{ id: "bean" }] });
    expect(readRoster(answer({ create_enabled: undefined }), target)?.open).toBe(false);
    expect(readRoster(answer({ create_enabled: "yes" }), target)?.open).toBe(false);
    for (const wrong of [{ space_id: "g" }, { generation: 4 }, { roster: "A".repeat(64) }, { items: [{ id: "bean" }] }, { items: null }])
      expect(readRoster(answer(wrong), target)).toBeUndefined();
    expect(readRoster(null, target)).toBeUndefined();
  });

  it("keeps a confirmed review only for the family and generation it was made for", () => {
    const review = { ...target, roster: proof };
    expect(heldReview(review, target)).toBe(review);
    expect(heldReview(review, { space_id: "f", generation: 6 })).toBeUndefined();
    expect(heldReview(review, undefined)).toBeUndefined();
    expect(heldReview(undefined, target)).toBeUndefined();
  });

  it("points out a baby with the same name and date, and never one with another date", () => {
    const items = [{ id: "a", name: "Bean", birth_date: "2026-11-05", revision: 1 }, { id: "b", name: "Bean", due_date: "2027-01-02", revision: 1 }];
    expect(lookAlikes(items, { name: " bean", stage: "here", birth: "2026-11-05", due: "" }).map((item) => item.id)).toEqual(["a", "b"]);
    expect(lookAlikes(items, { name: "Bean", stage: "here", birth: "2026-11-04", due: "" }).map((item) => item.id)).toEqual(["b"]);
    expect(lookAlikes(items, { name: "Bean", stage: "expecting", birth: "", due: "2027-01-03" }).map((item) => item.id)).toEqual(["a"]);
    expect(lookAlikes(items, { name: "Peanut", stage: "here", birth: "", due: "" })).toEqual([]);
  });
});
