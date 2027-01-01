import { describe, expect, it } from "vitest";
import { doseNear, againData, checkWords, medicineDetail, medicineLines, medicineReminders, medicineRemindersFor, reminderDaysAhead, withCheck } from "./medicine-checks";
import { emptyState, optimisticRecord, type BabyRecord, type Bootstrap, type DeviceState, type MedicineCheck } from "./models";

const family = "f";
const boot = (): Bootstrap => ({ generation: 1, ai_available: false, children: [], profile: { display_name: "", timezone: "UTC", ai_consent: false }, personal_space_id: "p", people: { me: "Kami", them: "Leon" },
  spaces: [{ id: "p", kind: "personal", role: "parent", generation: 1, access_version: 1 }, { id: family, kind: "family", role: "parent", generation: 1, access_version: 1 }] });
const now = new Date("2026-12-20T18:00:00.000Z");
const dose = (id: string, occurred_at: string, name = "Vitamin D", over: Partial<BabyRecord> = {}, given = "1 dropper"): BabyRecord => ({
  ...optimisticRecord({ id, kind: "medicine", title: name, body: "", child_id: "baby", occurred_at, data: { name, ...(given ? { dose: given } : {}) } as never }),
  revision: 1, space_id: family, created_by: "them", ...over,
});

describe("medicine on Today", () => {
  it("says when it was last given and by whom, once per medicine however it was typed", () => {
    const lines = medicineLines([dose("old", "2026-12-20T07:40:00.000Z"), dose("new", "2026-12-20T15:10:00.000Z", "vitamin d ")], "baby", [], now, "UTC");
    expect(lines).toHaveLength(1);
    expect(lines[0].last?.id).toBe("new");
    expect(medicineDetail(lines[0], boot(), "me", now, "UTC")).toMatch(/^Last given 3:10\sPM by Leon · 1 dropper$/);
  });
  it("says yesterday in lower case, mid-sentence", () => {
    const [line] = medicineLines([dose("a", "2026-12-19T08:12:00.000Z")], "baby", [], now, "UTC");
    expect(medicineDetail(line, boot(), "me", now, "UTC")).toMatch(/^Last given yesterday 8:12\sAM by Leon · 1 dropper$/);
  });
  it("says you for your own", () => {
    const [line] = medicineLines([dose("a", "2026-12-20T07:40:00.000Z", "Vitamin D", { created_by: "me" })], "baby", [], now, "UTC");
    expect(medicineDetail(line, boot(), "me", now, "UTC")).toContain("by you");
  });
  it("only looks back a few days, and never at another baby's or a time still ahead", () => {
    expect(medicineLines([dose("a", "2026-12-16T07:40:00.000Z")], "baby", [], now, "UTC")).toEqual([]);
    expect(medicineLines([dose("a", "2026-12-20T07:40:00.000Z", "Vitamin D", { child_id: "other" })], "baby", [], now, "UTC")).toEqual([]);
    expect(medicineLines([dose("a", "2026-12-20T19:00:00.000Z")], "baby", [], now, "UTC")).toEqual([]);
  });
  it("shows a dose logged seconds after the screen's clock last ticked, at once, as logged today", () => {
    // Today's clock ticks every 30 seconds: it still says 6:00:00 when "Log again" saves at 6:00:04.
    const checks: MedicineCheck[] = [{ child_id: "baby", name: "Vitamin D" }];
    const [line] = medicineLines([dose("old", "2026-12-19T07:40:00.000Z"), dose("just", "2026-12-20T18:00:04.000Z", "Vitamin D", { created_by: undefined })], "baby", checks, now, "UTC");
    expect(line.last?.id).toBe("just");
    expect(checkWords(line)).toBe("Logged today");
  });
  it("orders by when each was given, to the microsecond", () => {
    const lines = medicineLines([dose("a", "2026-12-20T07:40:00.000001Z", "Iron"), dose("b", "2026-12-20T07:40:00Z", "Vitamin D")], "baby", [], now, "UTC");
    expect(lines.map((line) => line.name)).toEqual(["Iron", "Vitamin D"]);
  });
  it("keeps a daily check on Today whatever its last time, first, and even with nothing logged", () => {
    const checks: MedicineCheck[] = [{ child_id: "baby", name: "Iron" }, { child_id: "baby", name: "Vitamin D" }];
    const lines = medicineLines([dose("ibuprofen", "2026-12-20T16:00:00.000Z", "Ibuprofen"), dose("d", "2026-12-10T07:40:00.000Z")], "baby", checks, now, "UTC");
    expect(lines.map((line) => line.name)).toEqual(["Vitamin D", "Iron", "Ibuprofen"]);
    expect(medicineDetail(lines[1], boot(), "me", now, "UTC")).toBe("Nothing logged yet");
  });
  it("a daily check says only what was logged: never missed, never late", () => {
    const checks: MedicineCheck[] = [{ child_id: "baby", name: "Vitamin D" }];
    expect(checkWords(medicineLines([dose("a", "2026-12-20T07:40:00.000Z")], "baby", checks, now, "UTC")[0])).toBe("Logged today");
    expect(checkWords(medicineLines([dose("a", "2026-12-19T07:40:00.000Z")], "baby", checks, now, "UTC")[0])).toBe("Not logged yet today");
    expect(checkWords(medicineLines([dose("a", "2026-12-20T07:40:00.000Z")], "baby", [], now, "UTC")[0])).toBe("");
  });
  it("logging again copies the name and dose exactly as she typed them, and adds nothing", () => {
    const [line] = medicineLines([dose("a", "2026-12-20T07:40:00.000Z", "Vitamin D", {}, "  400 IU (1 mL)  ")], "baby", [], now, "UTC");
    expect(againData(line)).toEqual({ name: "Vitamin D", dose: "400 IU (1 mL)" });
    const [bare] = medicineLines([dose("b", "2026-12-20T07:40:00.000Z", "Vitamin D", {}, "")], "baby", [], now, "UTC");
    expect(againData(bare)).toEqual({ name: "Vitamin D" });
  });
});

describe("daily checks", () => {
  it("are off until turned on, one per medicine and baby, and turning off removes only that one", () => {
    let checks = withCheck(undefined, "baby", "Vitamin D", { remind_at: null });
    checks = withCheck(checks, "twin", "Vitamin D", { remind_at: "09:00" });
    checks = withCheck(checks, "baby", "vitamin d", { remind_at: "08:30" });
    expect(checks).toEqual([{ child_id: "twin", name: "Vitamin D", remind_at: "09:00" }, { child_id: "baby", name: "vitamin d", remind_at: "08:30" }]);
    expect(withCheck(checks, "baby", "VITAMIN D", null)).toEqual([{ child_id: "twin", name: "Vitamin D", remind_at: "09:00" }]);
  });
  it("hold no dose, only a name and a time", () => {
    const [check] = withCheck([], "baby", " Vitamin D ", { remind_at: "09:00" });
    expect(Object.keys(check).sort()).toEqual(["child_id", "name", "remind_at"]);
  });
});

describe("daily check reminders", () => {
  const local = (days: number, hour: number, minute = 0) => new Date(2026, 11, 20 + days, hour, minute);
  const checks: MedicineCheck[] = [{ child_id: "baby", name: "Vitamin D", remind_at: "09:00" }];
  const morning = local(0, 7);
  it("hold the next few days at the chosen time on this phone's clock", () => {
    const wanted = medicineReminders(checks, [], ["baby"], morning);
    expect(wanted).toHaveLength(reminderDaysAhead);
    expect(wanted.map((one) => new Date(one.fire_at).getTime())).toEqual([0, 1, 2, 3, 4].map((days) => local(days, 9).getTime()));
    expect(new Set(wanted.map((one) => one.identity)).size).toBe(reminderDaysAhead);
  });
  it("skip today's once it's logged today, and one already past", () => {
    const given = { ...dose("a", local(0, 6, 30).toISOString()), child_id: "baby" };
    expect(medicineReminders(checks, [given], ["baby"], morning)[0].fire_at).toBe(local(1, 9).toISOString());
    expect(medicineReminders(checks, [], ["baby"], local(0, 10))[0].fire_at).toBe(local(1, 9).toISOString());
  });
  it("hold nothing with no time chosen, for a baby no longer here, or for a time that can't be read", () => {
    expect(medicineReminders([{ child_id: "baby", name: "Vitamin D" }], [], ["baby"], morning)).toEqual([]);
    expect(medicineReminders(checks, [], ["other"], morning)).toEqual([]);
    expect(medicineReminders([{ child_id: "baby", name: "Vitamin D", remind_at: "9am" }], [], ["baby"], morning)).toEqual([]);
  });
  it("use the family's clock and calendar, the same as Today's \"Logged today\"", () => {
    // 8 AM on December 20 in Guam is 22:00 UTC on the 19th.
    const guamMorning = new Date("2026-12-19T22:00:00.000Z");
    expect(medicineReminders(checks, [], ["baby"], guamMorning, "Pacific/Guam").slice(0, 2)).toEqual([
      { identity: "medicine:baby:vitamin d:2026-12-20", fire_at: "2026-12-19T23:00:00.000Z", child_id: "baby" },
      { identity: "medicine:baby:vitamin d:2026-12-21", fire_at: "2026-12-20T23:00:00.000Z", child_id: "baby" },
    ]);
    // Given at 7 AM Guam time, which is still the 19th in UTC: today's is skipped all the same.
    const given = dose("a", "2026-12-19T21:00:00.000Z");
    expect(medicineReminders(checks, [given], ["baby"], guamMorning, "Pacific/Guam")[0].fire_at).toBe("2026-12-20T23:00:00.000Z");
  });
  it("count a dose still queued on this phone, on the profile's clock", () => {
    const queued = { ...dose("q", "2026-12-19T21:00:00.000Z"), created_by: undefined };
    const state = { ...emptyState(), medicineChecks: checks, bootstrap: { ...boot(), children: [{ id: "baby" }], profile: { display_name: "", timezone: "Pacific/Guam", ai_consent: false } },
      outbox: [{ id: "m", generation: 1, type: "save", record: queued, files: [] }] } as unknown as DeviceState;
    expect(medicineRemindersFor(state, new Date("2026-12-19T22:00:00.000Z"))[0].fire_at).toBe("2026-12-20T23:00:00.000Z");
    expect(medicineRemindersFor({ ...state, bootstrap: { ...state.bootstrap!, active: false } }, new Date("2026-12-19T22:00:00.000Z"))).toEqual([]);
  });
  it("leave room for routines and offline copies", () => {
    const many = ["A", "B", "C", "D", "E"].map((name) => ({ child_id: "baby", name, remind_at: "09:00" }));
    expect(medicineReminders(many, [], ["baby"], morning).length).toBeLessThanOrEqual(15);
  });
});

describe("a second dose", () => {
  const at = (minutes: number) => new Date(Date.parse("2026-12-20T18:00:00.000Z") + minutes * 60_000).toISOString(),
    one = (over: object = {}) => ({ id: "new", kind: "medicine" as const, child_id: "baby", title: "Tylenol", data: { name: "tylenol " } as never, occurred_at: at(0), ...over });
  it("is found within half an hour of the same medicine, however its name was typed, on either side of its time", () => {
    const given = { ...dose("a", at(-29)), title: "Tylenol", data: { name: "Tylenol", dose: "2.5 mL" } as never };
    expect(doseNear([given], one())?.id).toBe("a");
    // Logged late: the other parent already logged this one just after.
    expect(doseNear([given], one({ occurred_at: at(-50) }))?.id).toBe("a");
    expect(doseNear([given], one({ occurred_at: at(1) }))).toBeUndefined();
  });
  it("is the same medicine with a curly apostrophe or a doubled space, from another phone or Ask", () => {
    const given = { ...dose("a", at(-5)), title: "Children’s  Tylenol", data: { name: "Children’s  Tylenol" } as never };
    expect(doseNear([given], one({ title: "children's tylenol", data: { name: "children's tylenol" } }))?.id).toBe("a");
  });
  it("isn't another medicine, another baby's, the entry itself or another kind of log", () => {
    const given = { ...dose("a", at(-5)), title: "Tylenol", data: { name: "Tylenol" } as never };
    expect(doseNear([given], one({ title: "Vitamin D", data: { name: "Vitamin D" } }))).toBeUndefined();
    expect(doseNear([given], one({ child_id: "twin" }))).toBeUndefined();
    expect(doseNear([given], one({ id: "a" }))).toBeUndefined();
    expect(doseNear([{ ...given, kind: "custom" }], one({ kind: "custom", data: { label: "Tummy time" } }))).toBeUndefined();
  });
  it("covers a parent's own vitamins and medicine, kept by their title", () => {
    const mine = { ...dose("v", at(-5)), kind: "custom" as const, child_id: null, title: "Prenatal", data: { label: "Vitamins and medicine" } as never };
    expect(doseNear([mine], one({ kind: "custom", child_id: null, title: "prenatal", data: { label: "Vitamins and medicine" } }))?.id).toBe("v");
  });
});
