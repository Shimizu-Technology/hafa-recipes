import { describe, expect, it, vi } from "vitest";
vi.mock("expo-crypto", () => ({ randomUUID: () => "new" }));
import type { BabyRecord } from "./models";
import { birthDayDetail, isFalseAlarm, recentWater, stepTitle, waterSummary } from "./birth-day";
import { callSheet, callSheetText, ownContractions } from "./contractions";
import { waterCall, waterCallRoom } from "./medical-wording";
import { savedDetails } from "./saved-details";

const NOW = new Date("2026-12-12T04:19:00Z"); // 2:19 PM in Guam
const step = (id: string, hoursAgo: number, data: BabyRecord["data"], title = "Water broke"): BabyRecord => {
  const at = new Date(NOW.getTime() - hoursAgo * 3600_000).toISOString();
  return { id, kind: "journal", title, body: "", child_id: "c", occurred_at: at, data, revision: 1, created_at: at, updated_at: at };
};
const scare = (id: string, hoursAgo: number, water = {}) => step(id, hoursAgo, { birth_step: "other", water, false_alarm: true });

describe("a false alarm (Leon and Kami, Dec 12)", () => {
  it("is a water step she marked, and only that", () => {
    expect(isFalseAlarm(scare("s", 0))).toBe(true);
    // A "Water broke" typed before it had details can be one too.
    expect(isFalseAlarm(step("old", 0, { birth_step: "other", false_alarm: true }))).toBe(true);
    expect(isFalseAlarm(step("taken back", 0, { birth_step: "other", water: {}, false_alarm: false }))).toBe(false);
    expect(isFalseAlarm(step("epi", 0, { birth_step: "other", false_alarm: true }, "Epidural"))).toBe(false);
  });
  it("reads as one, with what she chose still kept, on the row, the timeline and Today's line", () => {
    expect(waterSummary(scare("s", 0, { amount: "trickle", color: "clear" }))).toBe("False alarm · Trickle, clear or pale");
    expect(stepTitle(scare("s", 0))).toBe("Water broke · False alarm");
    expect(stepTitle(scare("s", 0, { amount: "gush" }))).toBe("Water broke · False alarm · Gush");
    expect(birthDayDetail([scare("s", 0, { amount: "gush" })], NOW, "Pacific/Guam")).toBe("Water broke · 2:19 PM · False alarm · Gush");
    expect(waterSummary(step("epi", 0, { birth_step: "other" }, "Epidural"))).toBe("");
  });
  it("is never taken for the water breaking, so a real one logged after is", () => {
    expect(recentWater([scare("s", 1)], "c", NOW)).toBeUndefined();
    expect(recentWater([scare("s", 1)], "c", NOW, true)?.id).toBe("s");
    const real = step("real", 0.5, { birth_step: "other", water: { amount: "gush" } });
    expect(recentWater([scare("s", 1), real], "c", NOW)?.id).toBe("real");
    expect(recentWater([scare("s", 49)], "c", NOW, true)).toBeUndefined();
  });
});

describe("the sheet's line once it's marked a false alarm", () => {
  const voices = ["mine", "neutral", { name: "Kami" }] as const;
  it("is calm from 37 weeks with no warning sign chosen, in the reader's words, and still says when to call", () => {
    expect(waterCall({ amount: "trickle" } as never, 39, "mine", true)).toEqual({ now: false, title: "Marked as a false alarm", line: "If anything changes or you aren’t sure, call your care team." });
    expect(waterCall({}, 38, { name: "Kami" }, true).line).toBe("If anything changes or you aren’t sure, call Kami’s care team.");
    expect(waterCall({ color: "clear", odor: "none" }, 40, "neutral", true).line).toBe("If anything changes or you aren’t sure, call the care team.");
  });
  it("keeps the call-now line before 37 weeks, with the week unknown, and with blood, green or brown, or a strong smell", () => {
    for (const [water, week] of [[{}, 36], [{}, undefined], [{ color: "pink" }, 39], [{ color: "green" }, 39], [{ odor: "strong" }, 40]] as const) {
      const said = waterCall(water, week, "mine", true);
      expect(said).toEqual(waterCall(water, week, "mine"));
      expect(said).toMatchObject({ now: true, title: "Call your care team now" });
    }
    expect(waterCall({}, 30, "mine", true).line).toMatch(/^Before 37 weeks, don’t wait\./);
  });
  it("never says anything is okay, and its room covers it in every voice", () => {
    for (const voice of voices) for (const week of [undefined, 30, 37, 40]) for (const color of [undefined, "clear", "pink", "green", "not_sure"]) for (const odor of [undefined, "none", "strong", "not_sure"]) for (const falseAlarm of [false, true]) {
      const said = waterCall({ color, odor }, week, voice, falseAlarm), room = waterCallRoom(voice);
      expect(`${said.title} ${said.line}`).not.toMatch(/normal|okay|\bok\b|fine|safe|nothing to worry/i);
      expect(`${said.title} ${said.line}`).toMatch(/call/i);
      expect(room.title.length).toBeGreaterThanOrEqual(said.title.length);
      expect(room.line.length).toBeGreaterThanOrEqual(said.line.length);
    }
  });
});

describe("the call sheet and conflict review", () => {
  const at = (minutes: number) => new Date(Date.parse("2026-11-05T02:00:00Z") + minutes * 60_000).toISOString();
  const row = (id: string, start: string): BabyRecord => ({ id, kind: "contraction", title: "Contraction", body: "", child_id: "baby", occurred_at: start, data: {}, revision: 1, created_at: start, updated_at: start });
  const sheet = callSheet(ownContractions([row("a", at(0))], "baby"), { week: 39, day: 3 }, new Date(at(1)), "UTC");
  it("says a false alarm as a possible water break, never as the water breaking", () => {
    const text = callSheetText(sheet, "", { at: "12:40 AM", words: "trickle", falseAlarm: true });
    expect(text).toContain("\nPossible water break (false alarm): 12:40 AM, trickle\n");
    expect(text).not.toContain("Water broke");
    expect(callSheetText(sheet, "", { at: "12:40 AM", words: "" })).toContain("\nWater broke: 12:40 AM\n");
  });
  it("say 'Marked false alarm' in saved details, and nothing once it's taken back", () => {
    expect(savedDetails({ birth_step: "other", water: { amount: "gush" }, false_alarm: true })).toEqual(["Birth step: other", "Water: Gush", "Marked false alarm"]);
    expect(savedDetails({ birth_step: "other", water: {}, false_alarm: false })).toEqual(["Birth step: other", "Water: nothing chosen yet"]);
  });
});
