import { describe, expect, it, vi } from "vitest";
vi.mock("expo-crypto", () => ({ randomUUID: () => "new" }));
import type { BabyRecord, Child } from "./models";
import { birthDayDetail, chooseWater, isWaterStep, recentWater, stepTitle, stepWrite, waterRecent, waterWords } from "./birth-day";
import { callSheet, callSheetText, ownContractions } from "./contractions";
import { contractionGuidance, waterCall, waterCallNow, waterCallRoom } from "./medical-wording";
import { savedDetails } from "./saved-details";

const NOW = new Date("2026-12-12T04:19:00Z"); // 2:19 PM in Guam
const step = (id: string, at: string, data: BabyRecord["data"], title = "Water broke", child = "c"): BabyRecord =>
  ({ id, kind: "journal", title, body: "", child_id: child, occurred_at: at, data, revision: 1, created_at: at, updated_at: at });
const hoursAgo = (hours: number) => new Date(NOW.getTime() - hours * 3600_000).toISOString();

describe("the water breaking, as a birth step (TACO, Kami Dec 12)", () => {
  it("is marked at the tap, however it's logged, and nothing else is", () => {
    const child = { id: "c", space_id: "fam" } as Child;
    expect(stepWrite(child, "other", NOW, "Water broke").data).toEqual({ birth_step: "other", water: {} });
    expect(stepWrite(child, "other", NOW, " water broke ").data).toEqual({ birth_step: "other", water: {} });
    expect(stepWrite(child, "other", NOW, "Epidural").data).toEqual({ birth_step: "other" });
    expect(stepWrite(child, "labor", NOW, "Labor started").data).toEqual({ birth_step: "labor" });
  });
  it("counts one typed before it was marked, which can have its details added now, and never a plain note", () => {
    expect(isWaterStep(step("old", NOW.toISOString(), { birth_step: "other" }))).toBe(true);
    expect(isWaterStep(step("new", NOW.toISOString(), { birth_step: "other", water: { amount: "gush" } }, "Waters went"))).toBe(true);
    expect(isWaterStep(step("epi", NOW.toISOString(), { birth_step: "other" }, "Epidural"))).toBe(false);
    expect(isWaterStep(step("note", NOW.toISOString(), {}))).toBe(false);
  });
  it("says only what she chose, in TACO's order, with 'not sure' said plainly", () => {
    expect(waterWords({})).toBe("");
    expect(waterWords(undefined)).toBe("");
    expect(waterWords({ odor: "none", amount: "gush", color: "clear" })).toBe("Gush, clear or pale, mild or no smell");
    expect(waterWords({ color: "green" })).toBe("Green or brown");
    expect(waterWords({ amount: "not_sure", color: "pink", odor: "not_sure" }, false)).toBe("amount not sure, pink or bloody, smell not sure");
  });
  it("chooses, changes and clears one choice at a time, keeping the others", () => {
    const chosen = chooseWater({}, "amount", "gush");
    expect(chosen).toEqual({ amount: "gush" });
    const both = chooseWater(chosen, "color", "clear");
    expect(chooseWater(both, "amount", "trickle")).toEqual({ amount: "trickle", color: "clear" });
    // A tap on the one chosen takes it off, and leaves no empty key behind.
    expect(chooseWater(both, "amount", "gush")).toEqual({ color: "clear" });
    expect(Object.keys(chooseWater(both, "amount", "gush"))).toEqual(["color"]);
    // An old typed one has none yet.
    expect(chooseWater(undefined, "odor", "strong")).toEqual({ odor: "strong" });
  });
  it("is this labor's for two days: the latest of this baby's, never an older one or another baby's", () => {
    expect(waterRecent).toBe(48 * 3600_000);
    const older = step("older", hoursAgo(49), { birth_step: "other", water: {} }), recent = step("recent", hoursAgo(47), { birth_step: "other", water: { amount: "gush" } }),
      latest = step("latest", hoursAgo(1), { birth_step: "other", water: {} }), other = step("other", hoursAgo(0.5), { birth_step: "other", water: {} }, "Water broke", "d");
    expect(recentWater([older], "c", NOW)).toBeUndefined();
    expect(recentWater([older, recent], "c", NOW)?.id).toBe("recent");
    expect(recentWater([latest, older, recent, other], "c", NOW)?.id).toBe("latest");
    expect(recentWater([recent], null, NOW)).toBeUndefined();
  });
  it("still counts one 'from the future': a clock behind since the phone woke, or the other phone's running ahead (Neon, #1085)", () => {
    // Logged a minute ago on a clock that stopped hours back while the app slept.
    const stale = new Date(NOW.getTime() - 3 * 3600_000);
    expect(recentWater([step("w", hoursAgo(0), { birth_step: "other", water: {} })], "c", stale)?.id).toBe("w");
    // The other parent's phone is 5 minutes ahead.
    expect(recentWater([step("ahead", hoursAgo(-5 / 60), { birth_step: "other", water: {} })], "c", NOW)?.id).toBe("ahead");
  });
  it("reads with its details on the timeline and Today's line", () => {
    const row = step("w", hoursAgo(0), { birth_step: "other", water: { amount: "gush", color: "clear", odor: "none" } });
    expect(stepTitle(row)).toBe("Water broke · Gush, clear or pale, mild or no smell");
    expect(stepTitle(step("old", hoursAgo(0), { birth_step: "other" }))).toBe("Water broke");
    expect(stepTitle(step("epi", hoursAgo(0), { birth_step: "other" }, "Epidural"))).toBe("Epidural");
    expect(birthDayDetail([row], NOW, "Pacific/Guam")).toBe("Water broke · 2:19 PM · Gush, clear or pale, mild or no smell");
  });
});

describe("the water sheet's call line", () => {
  const voices = ["mine", "neutral", { name: "Kami" }] as const;
  it("says call now for blood, green or brown, or a strong smell, and right away otherwise, from 37 weeks", () => {
    expect(waterCallNow({ color: "pink" }, 39)).toBe(true);
    expect(waterCallNow({ color: "green" }, 39)).toBe(true);
    expect(waterCallNow({ odor: "strong" }, 39)).toBe(true);
    expect([waterCallNow({}, 39), waterCallNow({ color: "clear", odor: "none" }, 39), waterCallNow({ color: "not_sure", odor: "not_sure" }, 37), waterCallNow(undefined, 40)]).toEqual([false, false, false, false]);
    expect(waterCall({ color: "clear" }, 39)).toEqual({ now: false, title: "Call your care team right away", line: "Tell them these details, and follow their instructions." });
    expect(waterCall({ color: "green" }, 39)).toEqual({ now: true, title: "Call your care team now", line: "Tell them when it happened, how much, the color and any smell, and follow their instructions." });
  });
  it("says call now before 37 weeks, and when the week isn't known, in the preterm words the contraction screen uses", () => {
    for (const week of [36, 20, undefined]) {
      const said = waterCall({ color: "clear", odor: "none" }, week);
      expect(said.now).toBe(true);
      expect(said.title).toBe("Call your care team now");
      expect(said.line).toMatch(/^Before 37 weeks, don’t wait\. Call right away or go to the hospital\. /);
      expect(contractionGuidance(week)).toContain("Before 37 weeks, don’t wait");
    }
  });
  it("on her partner's phone says her care team by name, never a guessed pronoun, and everyday words until it's said", () => {
    const partner = waterCall({ color: "pink" }, 38, { name: "Kami" });
    expect(partner.title).toBe("Call Kami’s care team now");
    expect(`${partner.title} ${partner.line}`).not.toMatch(/\b(your|she|her|he|his)\b/i);
    expect(waterCall({}, 38, { name: "Kami" }).title).toBe("Call Kami’s care team right away");
    expect(waterCall({}, 38, "neutral").title).toBe("Call the care team right away");
    expect(waterCall({}, undefined, "neutral").title).toBe("Call the care team now");
  });
  it("always says to call, never that anything is normal or okay, and its room fits everything it can say", () => {
    for (const voice of voices) for (const week of [undefined, 30, 37, 40]) for (const color of [undefined, "clear", "pink", "green", "not_sure"]) for (const odor of [undefined, "none", "strong", "not_sure"]) {
      const said = waterCall({ color, odor }, week, voice), room = waterCallRoom(voice);
      expect(said.title).toMatch(/^Call /);
      expect(`${said.title} ${said.line}`).not.toMatch(/normal|okay|\bok\b|fine|safe|nothing to worry/i);
      expect(room.title.length).toBeGreaterThanOrEqual(said.title.length);
      expect(room.line.length).toBeGreaterThanOrEqual(said.line.length);
    }
  });
});

describe("the call sheet's water line", () => {
  const at = (minutes: number) => new Date(Date.parse("2026-11-05T02:00:00Z") + minutes * 60_000).toISOString();
  const row = (id: string, start: string): BabyRecord => ({ id, kind: "contraction", title: "Contraction", body: "", child_id: "baby", occurred_at: start, data: {}, revision: 1, created_at: start, updated_at: start });
  const sheet = callSheet(ownContractions([row("a", at(0))], "baby"), { week: 39, day: 3 }, new Date(at(1)), "UTC");
  it("says when the water broke and what she chose, after how far along, for Copy and Share", () => {
    const lines = callSheetText(sheet, "", { at: "12:40 AM", words: "gush, clear or pale" }).split("\n");
    expect(lines.slice(0, 3)).toEqual(["Contraction timing", "Pregnancy: 39 weeks 3 days", "Water broke: 12:40 AM, gush, clear or pale"]);
    // Then the last hour, as the care team asks it first.
    expect(lines[3]).toMatch(/^Last hour: /);
    expect(lines).toContain("Timing began: 2:00 AM");
  });
  it("says only the time with nothing chosen, and nothing without a water step", () => {
    expect(callSheetText(sheet, "", { at: "12:40 AM", words: "" })).toContain("\nWater broke: 12:40 AM\n");
    expect(callSheetText(sheet)).not.toContain("Water");
  });
});

describe("the conflict review's saved details", () => {
  it("say how the water broke, never a blank, so neither parent's choices are replaced unseen (Neon, #1085)", () => {
    expect(savedDetails({ birth_step: "other", water: { color: "green", odor: "strong" } })).toEqual(["Birth step: other", "Water: Green or brown, strong or bad smell"]);
    expect(savedDetails({ birth_step: "other", water: {} })).toEqual(["Birth step: other", "Water: nothing chosen yet"]);
    expect(savedDetails({ birth_step: "other" })).toEqual(["Birth step: other"]);
  });
});
