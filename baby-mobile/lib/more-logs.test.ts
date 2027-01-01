import { describe, expect, it, vi } from "vitest";
vi.mock("expo-crypto", () => ({ randomUUID: () => "id" }));
import type { BabyRecord } from "./models";
import { careSummary, weightText } from "./care-format";
import { changeLengthUnit, changeWeightUnit, dataFrom, formFrom, lastDose, lastLog, logTitle, moreKinds, noteLabel, recentCustomLabels, recentMedicines, recentVitamins, startForm } from "./more-logs";
import { retriedSave } from "./outbox";
import { inAdd, keepItems, listedWhileOn, moreKinds as panelKinds, panelTrackers, shotLabel, trackedKinds, trackerById, trackerFor, trackerOn, trackerRoute, trackers, trackersFor, whoseLog } from "./trackers";
import { historyKinds } from "./history";
import { datedOnly } from "./well-visits";
import { timelineKinds } from "./tracker";

const row = (kind: BabyRecord["kind"], data: Record<string, unknown>, at = "2026-11-04T10:00:00.000Z", title = "Entry", child: string | null = "baby") =>
  ({ id: `${kind}-${at}-${title}`, kind, title, body: "", child_id: child, occurred_at: at, data, revision: 1, created_at: at, updated_at: at }) as BabyRecord;
const form = (id: string, over: Partial<ReturnType<typeof startForm>> = {}) => ({ ...startForm(id, [], "baby"), ...over });

describe("the one list of trackers", () => {
  const ids = (list: readonly { id: string }[]) => list.map((tracker) => tracker.id);
  const on = (stage: "expecting" | "born") => ids(trackers.filter((tracker) => tracker.defaultOn.includes(stage)));
  it("starts each stage as EXACT_PLAN section 16's table says", () => {
    expect(on("expecting")).toEqual(["kicks", "contractions", "feeling", "my_weight", "blood_pressure", "vitamins"]);
    // Growth too, from the birth: the hospital's measurements and every checkup's go on its chart (#978).
    expect(on("born")).toEqual(["breast", "bottle", "diaper", "sleep", "spit_up", "growth", "milestone"]);
    expect(ids(trackersFor("born"))).toEqual(["breast", "bottle", "diaper", "sleep", "spit_up", "kicks", "contractions", "pumping", "medicine", "temperature", "growth", "note", "custom", "feeling", "my_weight", "blood_pressure", "vitamins", "shot", "milestone"]);
    expect(ids(panelTrackers("expecting"))).toEqual(["feeling", "my_weight", "blood_pressure", "vitamins"]);
  });
  it("turns Growth on when the baby is born, leaves it off if she turned it off, and changes nothing while expecting", () => {
    const growth = trackerById("growth")!;
    expect(trackerOn(growth, "born")).toBe(true);
    expect(trackerOn(growth, "born", { tracking: { growth: false } })).toBe(false);
    // However she's feeding, which decides the feeds' own defaults.
    expect(trackerOn(growth, "born", { feeding: "bottle" })).toBe(true);
    expect(trackerOn(growth, "expecting")).toBe(false);
    expect(ids(trackersFor("expecting"))).not.toContain("growth");
  });
  it("gives every tracker what Add and what-shows need, once each", () => {
    expect(new Set(ids(trackers)).size).toBe(trackers.length);
    for (const tracker of trackers) {
      expect(tracker.label && tracker.icon && tracker.kind).toBeTruthy();
      if (tracker.kind === "custom" && tracker.id !== "custom") expect(tracker.dataLabel).toBeTruthy();
      if (tracker.opens === "panel") expect(moreKinds).toContain(tracker.kind);
    }
  });
  it("keeps her logs off the baby, and the baby's on", () => {
    expect(ids(trackers.filter((tracker) => tracker.about === "her"))).toEqual(["feeling", "my_weight", "blood_pressure", "vitamins"]);
  });
  it("finds a saved entry's tracker", () => {
    expect(trackerFor(row("custom", { label: "My weight" }))?.id).toBe("my_weight");
    expect(trackerFor(row("custom", { label: noteLabel }))?.id).toBe("note");
    expect(trackerFor(row("custom", { label: "Bath" }))?.id).toBe("custom");
    expect(trackerFor(row("pumping", {}))?.id).toBe("pumping");
    expect(trackerFor(row("feeding", { method: "bottle" }))?.id).toBe("bottle");
  });
});

describe("D2: Note and Custom leave Add", () => {
  const note = trackerById("note")!, custom = trackerById("custom")!;
  it("leaves both out of Add, keeps Custom in Buttons & cards, and Note there only while it's on", () => {
    expect(trackers.filter((tracker) => !inAdd(tracker)).map((tracker) => tracker.id)).toEqual(["note", "custom"]);
    expect(listedWhileOn(custom, false)).toBe(true);
    expect(listedWhileOn(note, false)).toBe(false);
    expect(listedWhileOn(note, true)).toBe(true);
    expect(trackers.filter((tracker) => !listedWhileOn(tracker, false)).map((tracker) => tracker.id)).toEqual(["note"]);
  });
  it("opens the Note editor about the baby from Note's tile, and Custom's form as before", () => {
    expect(trackerRoute(note, { child: "baby", day: "2026-12-01" })).toEqual({ pathname: "/edit", params: { kind: "journal", mode: "note", child: "baby" } });
    expect(trackerRoute(custom, { child: "baby" })).toEqual({ pathname: "/log/[tracker]", params: { tracker: "custom", child: "baby" } });
    // Saved Note logs are still Note logs, editing in their own sheet.
    expect(trackerFor({ kind: "custom", data: { label: "Note" } } as never)?.id).toBe("note");
    expect(note.opens).toBe("panel");
  });
});

describe("what she logs about herself", () => {
  it("keeps exactly what she typed, in custom entries the API accepts, and no reading of it", () => {
    expect(dataFrom("my_weight", form("my_weight", { myWeight: "145.5" }))).toEqual({ label: "My weight", value: 145.5, unit: "lb" });
    expect(dataFrom("my_weight", form("my_weight", { myWeight: "66", myWeightUnit: "kg" }))).toEqual({ label: "My weight", value: 66, unit: "kg" });
    expect(careSummary("custom", { label: "My weight", value: 145.5, unit: "lb" } as never, "")).toBe("My weight · 145.5 lb");
    const pressure = form("blood_pressure", { top: "118", bottom: "76" });
    expect(dataFrom("blood_pressure", pressure)).toEqual({ label: "Blood pressure" });
    expect(logTitle("blood_pressure", pressure)).toBe("118/76");
    expect(dataFrom("vitamins", form("vitamins", { name: "Prenatal" }))).toEqual({ label: "Vitamins and medicine" });
    expect(logTitle("vitamins", form("vitamins", { name: " Prenatal " }))).toBe("Prenatal");
    expect(dataFrom("feeling", form("feeling", { name: "Tired" }))).toEqual({ label: "How I'm feeling" });
  });
  it("takes any reading: a number only fails if it isn't one, never for being high or low", () => {
    expect(() => dataFrom("blood_pressure", form("blood_pressure", { top: "118", bottom: "" }))).toThrow("both");
    expect(() => dataFrom("blood_pressure", form("blood_pressure", { top: "abc", bottom: "76" }))).toThrow("Check");
    for (const [top, bottom] of [["190", "120"], ["70", "40"]]) expect(dataFrom("blood_pressure", form("blood_pressure", { top, bottom }))).toEqual({ label: "Blood pressure" });
    expect(() => dataFrom("my_weight", form("my_weight"))).toThrow("weight");
  });
  it("opens them for editing from what they hold", () => {
    expect(formFrom("blood_pressure", { label: "Blood pressure" }, "118/76")).toMatchObject({ top: "118", bottom: "76" });
    expect(formFrom("my_weight", { label: "My weight", value: 66, unit: "kg" } as never)).toMatchObject({ myWeight: "66", myWeightUnit: "kg" });
    expect(formFrom("vitamins", { label: "Vitamins and medicine" }, "Prenatal")).toMatchObject({ name: "Prenatal" });
  });
  it("offers vitamins she's taken again, and remembers her weight's unit", () => {
    const rows = [row("custom", { label: "Vitamins and medicine" }, "2026-11-04T08:00:00.000Z", "Prenatal", null), row("custom", { label: "Vitamins and medicine" }, "2026-11-04T09:00:00.000Z", "prenatal", null)];
    expect(recentVitamins(rows, null).map((one) => one.name)).toEqual(["prenatal"]);
    expect(startForm("my_weight", [row("custom", { label: "My weight", value: 66, unit: "kg" }, undefined, "My weight", null)], null)).toMatchObject({ myWeightUnit: "kg" });
  });
});

describe("what each log saves", () => {
  it("starts the amount in her units when a pump was saved without one, and keeps the unit it was saved in", () => {
    expect(formFrom("pumping", { side: "both", duration_minutes: 20 } as never, "", "metric")).toMatchObject({ amountUnit: "ml" });
    expect(formFrom("pumping", { side: "both", amount: 4, unit: "oz" } as never, "", "metric")).toMatchObject({ amount: "4", amountUnit: "oz" });
  });
  it("saves pumping in the API's shape", () => {
    expect(dataFrom("pumping", form("pumping", { side: "left", amount: "3.5", amountUnit: "oz" }))).toEqual({ side: "left", amount: 3.5, unit: "oz" });
    expect(() => dataFrom("pumping", form("pumping", { side: "left", amount: "20000", amountUnit: "ml" }))).toThrow();
  });
  it("needs a medicine's name, and the dose is optional", () => {
    expect(() => dataFrom("medicine", form("medicine", { name: "  " }))).toThrow("name");
    expect(dataFrom("medicine", form("medicine", { name: " Vitamin D " }))).toEqual({ name: "Vitamin D" });
    expect(dataFrom("medicine", form("medicine", { name: "Vitamin D", dose: "1 mL" }))).toEqual({ name: "Vitamin D", dose: "1 mL" });
    expect(logTitle("medicine", form("medicine", { name: " Vitamin D " }))).toBe("Vitamin D");
  });
  it("reads a temperature typed with a comma, and refuses one on the wrong scale", () => {
    expect(dataFrom("temperature", form("temperature", { value: "37,5", unit: "c" }))).toEqual({ value: 37.5, unit: "c" });
    expect(dataFrom("temperature", form("temperature", { value: "99.1", unit: "f", method: "armpit" }))).toEqual({ value: 99.1, unit: "f", method: "armpit" });
    expect(() => dataFrom("temperature", form("temperature", { value: "37", unit: "f" }))).toThrow("Check");
    expect(() => dataFrom("temperature", form("temperature", { value: "98.6", unit: "c" }))).toThrow("Check");
    expect(() => dataFrom("temperature", form("temperature", { value: "986", unit: "f" }))).toThrow("Check");
    expect(() => dataFrom("temperature", form("temperature", { value: "", unit: "f" }))).toThrow("temperature");
  });
  it("takes pounds and ounces as the doctor says them, so 7 lb 8 oz is never saved as 7.8 lb", () => {
    const data = dataFrom("growth", form("growth", { lb: "7", oz: "8" }));
    expect(data).toEqual({ weight: 3.402, weight_unit: "kg" });
    expect(() => dataFrom("growth", form("growth", { lb: "7", oz: "16" }))).toThrow("ounces");
    expect(dataFrom("growth", form("growth", { oz: "12" }))).toEqual({ weight: 0.34, weight_unit: "kg" });
    expect(dataFrom("growth", form("growth", { weightUnit: "kg", kg: "3.4", length: "50.8", lengthUnit: "cm", head: "14", headUnit: "in" })))
      .toEqual({ weight: 3.4, weight_unit: "kg", length: 50.8, length_unit: "cm", head: 35.6, head_unit: "cm" });
    expect(() => dataFrom("growth", form("growth"))).toThrow("measurement");
    expect(() => dataFrom("growth", form("growth", { length: "301", lengthUnit: "cm" }))).toThrow("Check");
  });
  it("shows a weight back the way it went in, carrying a rounded ounce", () => {
    expect(weightText(7.5, "lb")).toBe("7 lb 8 oz");
    expect(weightText(7 + 8.5 / 16, "lb")).toBe("7 lb 8.5 oz");
    expect(weightText(7.999, "lb")).toBe("8 lb 0 oz");
    expect(weightText(3.4, "kg")).toBe("3.4 kg");
  });
  it("opens an entry for editing with what it holds, keeping fields the form doesn't show", () => {
    const data = { weight: 7.5, weight_unit: "lb", length: 20, length_unit: "in" };
    const growth = formFrom("growth", data);
    expect(growth).toMatchObject({ weightUnit: "lb", lb: "7", oz: "8", length: "20", lengthUnit: "in", head: "" });
    expect(dataFrom("growth", growth, data)).toEqual(data);
    const end = "2026-11-04T10:20:00.000Z";
    expect(dataFrom("pumping", formFrom("pumping", { side: "both", amount: 4, unit: "oz", duration_minutes: 20, end_at: end }), { end_at: end }))
      .toEqual({ side: "both", amount: 4, unit: "oz", duration_minutes: 20, end_at: end });
    const custom = { label: "Bath", value: 2, unit: "min" };
    expect(dataFrom("custom", formFrom("custom", custom as never), custom)).toEqual(custom);
  });
});

describe("starting from the last one", () => {
  it("remembers the units last used for this baby", () => {
    expect(trackerById("growth")?.kind).toBe("growth");
    const rows = [row("temperature", { value: 37.2, unit: "c" }), row("growth", { weight: 3.4, weight_unit: "kg", length: 50, length_unit: "cm" })];
    expect(startForm("temperature", rows, "baby")).toMatchObject({ unit: "c", value: "" });
    expect(startForm("growth", rows, "baby")).toMatchObject({ weightUnit: "kg", lengthUnit: "cm", kg: "" });
    expect(startForm("temperature", rows, "other")).toMatchObject({ unit: "f" });
    // With nothing logged yet, the units chosen in Settings; after that, the one last used, so a unit tapped once stays.
    expect(startForm("temperature", rows, "other", "metric")).toMatchObject({ unit: "c" });
    expect(startForm("temperature", rows, "other", "us")).toMatchObject({ unit: "f" });
    expect(startForm("temperature", rows, "baby", "us")).toMatchObject({ unit: "c" });
  });
  it("offers the last few medicines once each, newest first, for this baby only", () => {
    const rows = [
      row("medicine", { name: "Vitamin D", dose: "1 mL" }, "2026-11-04T08:00:00.000Z"),
      row("medicine", { name: "vitamin d", dose: "1 mL" }, "2026-11-04T09:00:00.000Z"),
      row("medicine", { name: "Gas drops" }, "2026-11-04T07:00:00.000Z"),
      row("medicine", { name: "Other baby's" }, "2026-11-04T09:30:00.000Z", "Entry", "other"),
    ];
    expect(recentMedicines(rows, "baby").map((one) => one.name)).toEqual(["vitamin d", "Gas drops"]);
  });
  it("offers custom labels, without a shot or a note, which have their own places", () => {
    const rows = [row("custom", { label: "Bath" }), row("custom", { label: shotLabel }), row("custom", { label: noteLabel }), row("custom", { label: "Tummy time" }, "2026-11-04T09:00:00.000Z")];
    expect(recentCustomLabels(rows, "baby")).toEqual(["Bath", "Tummy time"]);
  });
  it("finds the last of a kind", () => {
    const older = row("pumping", { side: "left" }, "2026-11-04T08:00:00.000Z"), newer = row("pumping", { side: "right" }, "2026-11-04T09:00:00.000Z");
    expect(lastLog([older, newer], "pumping", "baby")).toBe(newer);
  });
});

describe("in Tracker and everywhere else", () => {
  it("reads each log in one line", () => {
    expect(careSummary("pumping", { side: "both", amount: 4, unit: "oz" } as never, "")).toBe("Pumping · Both sides · 4\u00A0oz");
    expect(careSummary("medicine", { name: "Vitamin D", dose: "1 mL" } as never, "")).toBe("Medicine · Vitamin D · 1 mL");
    expect(careSummary("temperature", { value: 99.1, unit: "f", method: "armpit" } as never, "")).toBe("Temperature · 99.1 °F · Armpit");
    expect(careSummary("growth", { weight: 7.5, weight_unit: "lb", length: 20, length_unit: "in", head: 35, head_unit: "cm" } as never, "")).toBe("Growth · 7 lb 8 oz · 20 in · Head 35 cm");
  });
  it("gives a shot only a date, and a log made at a time its time", () => {
    expect(datedOnly(row("custom", { label: shotLabel }))).toBe(true);
    expect(datedOnly(row("milestone", {}))).toBe(true);
    expect(datedOnly(row("custom", { label: "Bath" }))).toBe(false);
    expect(datedOnly(row("medicine", { name: "Vitamin D" }))).toBe(false);
  });
  it("shows them all on the day, and keeps them queued while the API's flag is off", () => {
    for (const kind of ["pumping", "medicine", "temperature", "growth"] as const) {
      expect(timelineKinds).toContain(kind);
      expect(retriedSave({ id: "m", generation: 1, type: "save", files: [], record: row(kind, {}) })).toBe(true);
    }
  });
});

describe("from the review of #543", () => {
  const dose = (name: string, doseText: string | undefined, at: string, child: string | null = "baby") => row("medicine", { name, ...(doseText ? { dose: doseText } : {}) }, at, name, child);
  it("5: keeps one Last per medicine, with its newest dose, however the dose was typed", () => {
    const rows = [dose("Tylenol", undefined, "2026-11-04T08:00:00.000Z"), dose("tylenol", "80 mg", "2026-11-04T04:14:00.000Z")];
    const found = recentMedicines(rows, "baby");
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({ dose: "", at: "2026-11-04T08:00:00.000Z" });
  });
  it("5: finds the Last of a name typed by hand, past the three offered, for this baby only", () => {
    const rows = ["A", "B", "C"].map((name, index) => dose(name, undefined, `2026-11-04T0${index + 2}:00:00.000Z`));
    rows.push(dose("Gas drops", "0.3 mL", "2026-11-04T01:00:00.000Z"), dose("Gas drops", "0.3 mL", "2026-11-04T07:30:00.000Z", "other"));
    expect(recentMedicines(rows, "baby").map((one) => one.name)).not.toContain("Gas drops");
    expect(lastDose(rows, "baby", " gas DROPS ")).toMatchObject({ dose: "0.3 mL", at: "2026-11-04T01:00:00.000Z" });
    expect(lastDose(rows, "baby", "Nothing")).toBeUndefined();
    expect(lastDose(rows, "baby", "  ")).toBeUndefined();
  });
  it("18: a time ahead of now is never her Last", () => {
    const now = new Date("2026-11-04T04:00:00.000Z");
    expect(recentMedicines([dose("Tylenol", undefined, "2026-11-04T09:00:00.000Z"), dose("Tylenol", undefined, "2026-11-04T02:00:00.000Z")], "baby", 3, now)[0].at).toBe("2026-11-04T02:00:00.000Z");
    expect(lastDose([dose("Tylenol", undefined, "2026-11-04T09:00:00.000Z")], "baby", "Tylenol", now)).toBeUndefined();
  });
  it("8: refuses a custom label that means something else, in any case", () => {
    for (const label of ["Shot", "shot", " Note ", "Blood pressure", "my weight", "How I'm feeling", "How I’m feeling", "Vitamins and medicine"])
      expect(() => dataFrom("custom", form("custom", { label }))).toThrow("its own place");
    expect(dataFrom("custom", form("custom", { label: "Bath" }))).toEqual({ label: "Bath" });
  });
  it("12: offers feeds, diapers, sleep, kicks and contractions in both stages, and her logs after birth", () => {
    for (const id of ["breast", "bottle", "diaper", "sleep", "kicks", "contractions", "feeling", "my_weight", "blood_pressure", "vitamins"])
      expect(trackerById(id)!.offeredIn).toEqual(["expecting", "born"]);
    expect(trackers.filter((tracker) => tracker.defaultOn.includes("born")).map((tracker) => tracker.id)).toEqual(["breast", "bottle", "diaper", "sleep", "spit_up", "growth", "milestone"]);
    expect(trackers.filter((tracker) => tracker.defaultOn.includes("expecting")).map((tracker) => tracker.id)).toEqual(["kicks", "contractions", "feeling", "my_weight", "blood_pressure", "vitamins"]);
    expect(panelTrackers("born").map((tracker) => tracker.id)).toEqual(expect.arrayContaining(["blood_pressure", "pumping", "custom"]));
  });
  it("14: moving between lb and kg keeps the weight, in either direction", () => {
    expect(changeWeightUnit({ ...form("growth", { lb: "7", oz: "8" }) }, "kg")).toMatchObject({ weightUnit: "kg", kg: "3.402", lb: "", oz: "" });
    expect(changeWeightUnit({ ...form("growth", { weightUnit: "kg", kg: "3.4" }) }, "lb")).toMatchObject({ weightUnit: "lb", lb: "7", oz: "7.9", kg: "" });
    const switched = changeWeightUnit(form("growth", { lb: "7", oz: "8", length: "20" }), "kg");
    expect(dataFrom("growth", switched)).toMatchObject({ weight: 3.402, weight_unit: "kg", length: 50.8 });
    expect(changeWeightUnit(form("growth"), "kg")).toMatchObject({ weightUnit: "kg", kg: "" });
  });
  it("converts length and head circumference on a unit change, never relabelling a typed number", () => {
    const inches = form("growth", { length: "20.25", head: "13.5" });
    const metric = changeLengthUnit(inches, "length", "cm");
    expect(metric).toMatchObject({ length: "51.44", lengthUnit: "cm", head: "13.5", headUnit: "in" });
    expect(dataFrom("growth", metric)).toEqual({ length: 51.4, length_unit: "cm", head: 34.3, head_unit: "cm" });
    // Changing back, untouched, gives back exactly what she typed: no drift from rounding twice.
    expect(changeLengthUnit(metric, "length", "in")).toMatchObject({ length: "20.25", lengthUnit: "in" });
    expect(changeLengthUnit(changeLengthUnit(changeLengthUnit(metric, "length", "in"), "length", "cm"), "length", "in").length).toBe("20.25");
    // Typed over after the change, the new number is hers and is what converts.
    expect(changeLengthUnit({ ...metric, length: "52" }, "length", "in")).toMatchObject({ length: "20.47", lengthUnit: "in" });
    expect(changeLengthUnit(form("growth", { headUnit: "cm", head: "35" }), "head", "in")).toMatchObject({ head: "13.78", headUnit: "in" });
  });
  it("keeps a half-typed or unreadable length in its own unit, and moves an empty one", () => {
    const unreadable = form("growth", { length: "1,000" });
    expect(changeLengthUnit(unreadable, "length", "cm")).toBe(unreadable);
    expect(changeLengthUnit(form("growth", { head: "0" }), "head", "cm")).toMatchObject({ head: "0", headUnit: "in" });
    expect(changeLengthUnit(form("growth"), "head", "cm")).toMatchObject({ head: "", headUnit: "cm", lengthUnit: "in" });
    expect(changeLengthUnit(form("growth", { length: "20." }), "length", "cm")).toMatchObject({ length: "50.8", lengthUnit: "cm" });
  });
  it("edits an entry saved in mixed units without touching the measure she didn't change", () => {
    const data = { weight: 7.5, weight_unit: "lb", length: 50, length_unit: "cm", head: 13.5, head_unit: "in" };
    const saved = formFrom("growth", data as never);
    expect(saved).toMatchObject({ length: "50", lengthUnit: "cm", head: "13.5", headUnit: "in" });
    expect(dataFrom("growth", saved, data)).toEqual(data);
    const head = changeLengthUnit(saved, "head", "cm");
    expect(dataFrom("growth", head, data)).toEqual(data);
    expect(dataFrom("growth", { ...head, head: "35.12" }, data)).toEqual({ ...data, head: 35.1, head_unit: "cm" });
    // Back again, it's the saved number, not 13.5 rounded through centimetres.
    expect(dataFrom("growth", changeLengthUnit(head, "head", "in"), data)).toMatchObject({ head: 13.5, head_unit: "in" });
  });
  it("gives back the pounds and ounces she typed after a trip through kg, and a saved weight exactly", () => {
    const typed = form("growth", { lb: "7", oz: "8.5" });
    expect(changeWeightUnit(changeWeightUnit(typed, "kg"), "lb")).toMatchObject({ weightUnit: "lb", lb: "7", oz: "8.5", kg: "" });
    const saved = formFrom("growth", { weight: 7.53125, weight_unit: "lb" } as never);
    expect(dataFrom("growth", changeWeightUnit(changeWeightUnit(saved, "kg"), "lb"))).toMatchObject({ weight: 7.53125, weight_unit: "lb" });
    // A pound figure it can't read stays where it is rather than being lost to the kg field.
    const unreadable = form("growth", { lb: "seven" });
    expect(changeWeightUnit(unreadable, "kg")).toBe(unreadable);
    const invalid = form("growth", { lb: "7", oz: "18" });
    expect(changeWeightUnit(invalid, "kg")).toBe(invalid);
    expect(() => dataFrom("growth", invalid)).toThrow("under 16");
  });
  it("17: refuses 1,000 rather than saving 1, and still reads 37,5", () => {
    expect(() => dataFrom("pumping", form("pumping", { amount: "1,000" }))).toThrow("Check");
    expect(() => dataFrom("my_weight", form("my_weight", { myWeight: "1,450" }))).toThrow("Check");
    expect(dataFrom("pumping", form("pumping", { amount: "3,5" }))).toMatchObject({ amount: 3.5 });
  });
  it("11, 13: says whose a log is when the row can't", () => {
    expect(whoseLog(row("custom", { label: "Blood pressure" }, undefined, "118/76", null))).toBe("For you");
    expect(whoseLog(row("medicine", { name: "Tylenol" }, undefined, "Tylenol", null))).toBe("From a removed profile");
    expect(whoseLog(row("custom", { label: shotLabel }, undefined, "Hep B", null))).toBe("From a removed profile");
    expect(whoseLog(row("custom", { label: "Bath" }, undefined, "Bath", null))).toBe("From a removed profile");
    expect(whoseLog(row("medicine", { name: "Tylenol" }))).toBe("");
    // Older general care was never on a baby, so nothing about it says one was removed.
    expect(whoseLog(row("diaper", { type: "wet" }, undefined, "Diaper", null))).toBe("");
  });
  it("one source: every kind list and the Add list come from the trackers", () => {
    expect(new Set(moreKinds)).toEqual(new Set(panelKinds));
    for (const kind of trackedKinds) expect(timelineKinds).toContain(kind);
    expect(trackerById("shot")).toMatchObject({ kind: "custom", dataLabel: shotLabel, opens: "/well-visits" });
    expect(trackerById("milestone")).toMatchObject({ kind: "milestone", opens: "/milestones" });
    expect(trackerById("kicks")).toMatchObject({ opens: "/kicks", detail: "A tap for each movement, and your history" });
    expect(trackerById("contractions")).toMatchObject({ opens: "/contractions", detail: "Start, stop, and this session" });
    expect(new Set(historyKinds("care"))).toEqual(new Set(trackedKinds.filter((kind) => kind !== "milestone")));
    // Add puts its Photo and Note ahead of these (D2), so a journal entry has no tile of its own.
    expect(keepItems.map((item) => item.kind)).toEqual(["source", "event", "question", "routine"]);
    expect(trackerFor(row("custom", { label: shotLabel }))?.id).toBe("shot");
    for (const kind of ["kick_session", "contraction", "pumping", "medicine", "temperature", "growth", "milestone", "custom"] as const)
      expect(retriedSave({ id: "m", generation: 1, type: "save", files: [], record: row(kind, {}) })).toBe(true);
    expect(retriedSave({ id: "m", generation: 1, type: "save", files: [], record: row("diaper", {}) })).toBe(false);
  });
});

describe("from the re-check of #543", () => {
  it("finds each growth unit on its own, so a head-only entry doesn't reset the others", () => {
    const rows = [row("growth", { head: 35, head_unit: "cm" }, "2026-11-04T10:00:00Z"), row("growth", { weight: 3.4, weight_unit: "kg", length: 51, length_unit: "cm" }, "2026-11-03T10:00:00Z")];
    expect(startForm("growth", rows, "baby")).toMatchObject({ weightUnit: "kg", lengthUnit: "cm", headUnit: "cm" });
    const inches = [row("growth", { length: 20, length_unit: "in" }, "2026-11-04T10:00:00Z"), row("growth", { head: 35, head_unit: "cm", length: 51, length_unit: "cm" }, "2026-11-03T10:00:00Z")];
    expect(startForm("growth", inches, "baby")).toMatchObject({ lengthUnit: "in", headUnit: "cm" });
  });
  it("editing only the length keeps a saved weight exactly", () => {
    const data = { weight: 7.5156, weight_unit: "lb", length: 20, length_unit: "in" };
    const next = dataFrom("growth", { ...formFrom("growth", data as never), length: "21" }) as unknown as typeof data;
    expect(next.weight).toBe(7.5156);
    expect(next.length).toBe(53.3);
  });
  it("editing the weight itself takes what she typed", () => {
    const data = { weight: 7.5156, weight_unit: "lb" };
    const next = dataFrom("growth", { ...formFrom("growth", data as never), oz: "9" }) as unknown as typeof data;
    expect(next.weight).toBe(3.43);
  });
  it("still lets a saved weight carry over to kg", () => {
    const form = changeWeightUnit(formFrom("growth", { weight: 7.5156, weight_unit: "lb" } as never), "kg");
    expect(form.kg).toBe("3.409");
    expect(dataFrom("growth", form)).toMatchObject({ weight: 7.5156, weight_unit: "lb" });
  });
});

it("keeps a growth entry on the visit it was measured at through an edit, and takes it off when that's asked", () => {
  const typed = { ...startForm("growth", [], "baby"), lb: "11", oz: "8" };
  expect(dataFrom("growth", typed, { weight: 11, weight_unit: "lb", event_id: "visit" })).toEqual({ weight: 5.216, weight_unit: "kg", event_id: "visit" });
  expect(dataFrom("growth", typed, { event_id: null })).toEqual({ weight: 5.216, weight_unit: "kg", event_id: null });
  expect(dataFrom("growth", typed)).toEqual({ weight: 5.216, weight_unit: "kg" });
});
