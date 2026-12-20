import { describe, expect, it } from "vitest";
import {
  authorizedCallSheetSteps,
  buildCallSheetModel,
  callSheetAccessSignature,
  callSheetContentSignature,
  callSheetExportText,
  callSheetSymptomsScope,
  pruneCallSheetSelection,
  readCallSheetSymptoms,
} from "./call-sheet";
import { callSheet } from "./contractions";
import { optimisticRecord, type BabyRecord, type Bootstrap, type Child, type DeviceState } from "./models";

const NOW = new Date("2026-12-13T04:00:00.000Z"); // 2:00 PM in Pacific/Guam
const TZ = "Pacific/Guam";
const child: Child = { id: "baby-1", name: "River", revision: 1, due_date: "2026-12-20", space_id: "fam-1" };

const parentBootstrap = (overrides: Partial<Bootstrap> = {}): Bootstrap => ({
  generation: 1,
  active: true,
  ai_available: false,
  personal_space_id: "pers-a",
  spaces: [
    { id: "pers-a", kind: "personal", role: "parent", generation: 1, access_version: 1 },
    { id: "fam-1", kind: "family", role: "parent", generation: 2, access_version: 1 },
  ],
  children: [child],
  profile: { display_name: "Parent A", timezone: TZ, ai_consent: false },
  ...overrides,
});

const step = (
  id: string,
  hoursAgo: number,
  title: string,
  data: BabyRecord["data"],
  extra: Partial<BabyRecord> = {},
): BabyRecord => ({
  ...optimisticRecord({
    id,
    kind: "journal",
    title,
    body: "",
    child_id: child.id,
    occurred_at: new Date(NOW.getTime() - hoursAgo * 3600_000).toISOString(),
    data,
    space_id: "fam-1",
    generation: 2,
  }),
  revision: 1,
  created_by: "parent-a",
  ...extra,
});

const blankSheet = () => callSheet([], { week: 39, day: 0 }, NOW, TZ);

describe("call-sheet authorization and on-screen display", () => {
  it("shows authorized shared checks, visits and own private water, and never shows partner private entries", () => {
    const records: BabyRecord[] = [
      step("arr", 5, "Checked in", { birth_step: "checked_in" }, { created_by: "parent-b" }),
      step("chk-shared", 4, "Check", {
        birth_step: "check",
        check: { dilation_cm: 2, dilation_to_cm: 3, effacement_pct: 60, station: -1, weight: 185, weight_unit: "lb" },
      }, { created_by: "parent-b" }),
      step("sent", 3, "Sent home", {
        birth_step: "sent_home",
        sent_home: { reasons: ["not_dilated_enough"], instructions: "Return when 5 min apart" },
      }, { created_by: "parent-b" }),
      // Viewer's own private water event
      step("water-own", 2, "Water broke", {
        birth_step: "other",
        water: { amount: "gush", color: "clear", odor: "none" },
        just_me: true,
      }, { space_id: "pers-a", generation: 1, created_by: "parent-a" }),
      // Partner's private water, check, and sent-home entries — must NEVER appear
      step("water-partner", 1, "Water broke", {
        birth_step: "other",
        water: { amount: "trickle", color: "green" },
        just_me: true,
      }, { space_id: "pers-b", generation: 1, created_by: "parent-b" }),
      step("chk-partner", 1, "Check", {
        birth_step: "check",
        check: { dilation_cm: 7, weight: 199, weight_unit: "lb" },
        just_me: true,
      }, { space_id: "fam-1", generation: 2, created_by: "parent-b" }),
      step("sent-partner", 0.5, "Sent home", {
        birth_step: "sent_home",
        sent_home: { instructions: "Partner private discharge note" },
        just_me: true,
      }, { space_id: "pers-b", generation: 1, created_by: "parent-b" }),
    ];

    const model = buildCallSheetModel(records, child, parentBootstrap(), "parent-a", NOW, TZ);
    expect(model.water).toMatchObject({
      id: "water-own",
      falseAlarm: false,
      isPrivate: true,
      line: "Water broke: 12:00 PM, gush, clear or pale, mild or no smell",
    });
    expect(model.hospitalLines.join("\n")).toContain("Last check: 2–3 cm at 10:00 AM (60% effaced, -1 station, 185.0 lb)");
    expect(model.hospitalLines.join("\n")).toContain("Hospital visit 1: checked in 9:00 AM");
    expect(model.hospitalLines.join("\n")).toContain("What they said to do: Return when 5 min apart");
    expect(model.hospitalLines.join("\n")).not.toContain("7 cm");
    expect(model.hospitalLines.join("\n")).not.toContain("199.0 lb");
    expect(model.hospitalLines.join("\n")).not.toContain("Partner private discharge note");
    expect(model.water?.line).not.toContain("green");
  });

  it("includes viewer's queued offline private water (created_by undefined) and handles false alarm status", () => {
    const queuedScare = step(
      "water-offline",
      1,
      "Water broke",
      { birth_step: "other", water: { amount: "trickle" }, false_alarm: true, just_me: true },
      { space_id: "pers-a", generation: 1, created_by: undefined },
    );
    const model = buildCallSheetModel([queuedScare], child, parentBootstrap(), "parent-a", NOW, TZ);
    expect(model.water).toMatchObject({
      id: "water-offline",
      falseAlarm: true,
      isPrivate: true,
      line: "Possible water break (false alarm): 1:00 PM, trickle",
    });
  });

  it("selects chronological latest accessible water including newer false alarms and events older than 48h", () => {
    const earlierReal = step("water-real", 6, "Water broke", {
      birth_step: "other",
      water: { amount: "gush", color: "clear" },
    });
    const newerFalseAlarm = step("water-false", 1, "Water broke", {
      birth_step: "other",
      water: { amount: "trickle" },
      false_alarm: true,
      just_me: true,
    }, { space_id: "pers-a", generation: 1, created_by: "parent-a" });
    const latestModel = buildCallSheetModel([earlierReal, newerFalseAlarm], child, parentBootstrap(), "parent-a", NOW, TZ);
    expect(latestModel.water).toMatchObject({
      id: "water-false",
      falseAlarm: true,
      isPrivate: true,
      line: "Possible water break (false alarm): 1:00 PM, trickle",
    });

    const olderThan48h = step("water-old", 72, "Water broke", {
      birth_step: "other",
      water: { amount: "trickle", color: "clear" },
    });
    const oldModel = buildCallSheetModel([olderThan48h], child, parentBootstrap(), "parent-a", NOW, TZ);
    expect(oldModel.water).toMatchObject({
      id: "water-old",
      falseAlarm: false,
    });
    expect(oldModel.options.find((o) => o.kind === "water")).toMatchObject({ key: "water:water-old" });
  });

  it("returns nothing for caregivers, born children, or unheld spaces", () => {
    const sharedWater = step("w", 1, "Water broke", { birth_step: "other", water: { amount: "gush" } });
    const caregiverBoot = parentBootstrap({
      spaces: [
        { id: "pers-a", kind: "personal", role: "parent", generation: 1, access_version: 1 },
        { id: "fam-1", kind: "family", role: "caregiver", generation: 2, access_version: 1 },
      ],
    });
    expect(authorizedCallSheetSteps([sharedWater], child, caregiverBoot, "parent-a")).toEqual([]);
    expect(authorizedCallSheetSteps([sharedWater], { ...child, birth_date: "2026-12-12" }, parentBootstrap(), "parent-a")).toEqual([]);

    const staleGenStep = step("w-stale", 1, "Water broke", { birth_step: "other", water: { amount: "gush" } }, { generation: 99 });
    expect(authorizedCallSheetSteps([staleGenStep], child, parentBootstrap(), "parent-a")).toEqual([]);
  });

  it("omits additional clinical fields from on-screen lines, options and exported text", () => {
    const withExtras = step("chk-clinical", 2, "Check", {
      birth_step: "check",
      check: {
        dilation_cm: 3,
        blood_pressure: "128/82",
        pulse: 92,
        temperature_f: 99.1,
        fetal_heart_rate: 145,
        medications: "Pitocin 2 mU",
        procedures: "Membrane sweep",
      } as BabyRecord["data"]["check"],
      blood_pressure: "128/82",
      fetal_heart_rate: 145,
      clinician_plan: "Reassess in 2 hours",
    }, { body: "Sensitive clinical note that must stay out of call sheet" });

    const model = buildCallSheetModel([withExtras], child, parentBootstrap(), "parent-a", NOW, TZ);
    const allSelected = new Set(model.options.map((o) => o.key));
    const combined = [
      ...model.hospitalLines,
      ...model.options.map((o) => `${o.label} ${o.detail}`),
      callSheetExportText(blankSheet(), "", model, allSelected),
    ].join("\n");

    expect(combined).toContain("3 cm");
    for (const forbidden of ["128/82", "92", "99.1", "145", "Pitocin", "Membrane sweep", "Reassess in 2 hours", "Sensitive clinical note"]) {
      expect(combined).not.toContain(forbidden);
    }
  });
});

describe("call-sheet opt-in export text", () => {
  const fixture: BabyRecord[] = [
    step("arr", 5, "Checked in", { birth_step: "checked_in" }),
    step("chk", 4, "Check", {
      birth_step: "check",
      check: { dilation_cm: 2, dilation_to_cm: 3, effacement_pct: 60, station: -1, weight: 185, weight_unit: "lb" },
    }),
    step("sent", 3, "Sent home", {
      birth_step: "sent_home",
      sent_home: { reasons: ["not_dilated_enough"], instructions: "Walk and rest" },
    }),
    step("water", 1, "Water broke", {
      birth_step: "other",
      water: { amount: "gush", color: "clear" },
      just_me: true,
    }, { space_id: "pers-a", generation: 1 }),
  ];

  it("requires a new discharge choice if the outgoing visit prefix changes", () => {
    const build = (next: BabyRecord) => buildCallSheetModel([...fixture.slice(0, 3), next], child, parentBootstrap(), "parent-a", NOW, TZ);
    const before = build(step("second", 1, "Check", { birth_step: "check", check: { weight: 185, weight_unit: "lb" } }));
    const after = build(step("second", 1, "Checked in", { birth_step: "checked_in" }));
    expect(before.exportParts.latestCheck?.key).toBe("check:chk");
    expect(before.options.find((option) => option.kind === "discharge")?.label).toBe("Discharge instructions");
    const chosen = new Set(["discharge:sent"]);
    expect(callSheetExportText(blankSheet(), "", before, chosen)).toContain("What they said to do: Walk and rest");
    expect(callSheetExportText(blankSheet(), "", after, chosen)).toContain("Hospital visit 1 — what they said to do");
    expect(pruneCallSheetSelection(chosen, before.options, after.options).size).toBe(0);
  });

  it("omits water, check, weight, visit and discharge when nothing is selected", () => {
    const model = buildCallSheetModel(fixture, child, parentBootstrap(), "parent-a", NOW, TZ);
    expect(model.options.map((o) => o.kind)).toEqual(["water", "check", "weight", "visit", "discharge"]);

    const base = callSheetExportText(blankSheet(), "Mild cramping", model, new Set());
    expect(base).toContain("Contraction timing");
    expect(base).toContain("Pregnancy: 39 weeks");
    expect(base).toContain("Other symptoms: Mild cramping");
    expect(base).not.toContain("Water broke");
    expect(base).not.toContain("Check:");
    expect(base).not.toContain("185.0 lb");
    expect(base).not.toContain("Hospital visit");
    expect(base).not.toContain("Walk and rest");
  });

  it("adds only the explicitly selected details and keeps weight and discharge opt-in", () => {
    const model = buildCallSheetModel(fixture, child, parentBootstrap(), "parent-a", NOW, TZ);
    const byKind = (kind: string) => model.options.find((o) => o.kind === kind)!.key;

    // Water only
    const waterOnly = callSheetExportText(blankSheet(), "", model, new Set([byKind("water")]));
    expect(waterOnly).toContain("Water broke: 1:00 PM, gush, clear or pale");
    expect(waterOnly).not.toContain("Check:");
    expect(waterOnly).not.toContain("Hospital visit");

    // Check only: excludes maternal weight
    const checkOnly = callSheetExportText(blankSheet(), "", model, new Set([byKind("check")]));
    expect(checkOnly).toContain("Check: 2–3 cm at 10:00 AM (60% effaced, -1 station)");
    expect(checkOnly).not.toContain("185.0 lb");

    // Check + weight: check line omits weight; weight exports as standalone chosen line
    const checkAndWeight = callSheetExportText(blankSheet(), "", model, new Set([byKind("check"), byKind("weight")]));
    expect(checkAndWeight).toContain("Check: 2–3 cm at 10:00 AM (60% effaced, -1 station)");
    expect(checkAndWeight).not.toContain("2–3 cm at 10:00 AM (60% effaced, -1 station, 185.0 lb)");
    expect(checkAndWeight).toContain("Maternal weight: 185.0 lb (10:00 AM)");

    // Weight alone: renders standalone line so checking weight visibly changes preview
    const weightOnly = callSheetExportText(blankSheet(), "", model, new Set([byKind("weight")]));
    expect(weightOnly).toContain("Maternal weight: 185.0 lb (10:00 AM)");

    // Visit only: excludes weight and discharge instructions
    const visitOnly = callSheetExportText(blankSheet(), "", model, new Set([byKind("visit")]));
    expect(visitOnly).toContain("Hospital visit 1: checked in 9:00 AM, 2–3 cm, 60% effaced, -1 station, sent home 11:00 AM (not dilated enough)");
    expect(visitOnly).not.toContain("185.0 lb");
    expect(visitOnly).not.toContain("Walk and rest");

    // Visit + discharge: appends discharge instructions
    const visitAndDischarge = callSheetExportText(blankSheet(), "", model, new Set([byKind("visit"), byKind("discharge")]));
    expect(visitAndDischarge).toContain("What they said to do: Walk and rest");

    // Discharge alone: renders standalone line
    const dischargeOnly = callSheetExportText(blankSheet(), "", model, new Set([byKind("discharge")]));
    expect(dischargeOnly).toContain("What they said to do: Walk and rest");
  });

  it("never exports unselected earlier weights when selecting latest weight with an earlier visit or multi-check visit", () => {
    // Multiple visits with differing weights: Visit 1 has 180 lb, Visit 2 has 185 lb (latest weight).
    const multiVisit: BabyRecord[] = [
      step("v1-in", 10, "Checked in", { birth_step: "checked_in" }),
      step("v1-chk", 9, "Check", { birth_step: "check", check: { dilation_cm: 1, weight: 180, weight_unit: "lb" } }),
      step("v1-out", 8, "Sent home", { birth_step: "sent_home", sent_home: { reasons: ["not_dilated_enough"] } }),
      step("v2-in", 4, "Checked in", { birth_step: "checked_in" }),
      step("v2-chk", 3, "Check", { birth_step: "check", check: { dilation_cm: 4, weight: 185, weight_unit: "lb" } }),
    ];
    const multiModel = buildCallSheetModel(multiVisit, child, parentBootstrap(), "parent-a", NOW, TZ);
    // On-screen display still shows authorized content including weights
    expect(multiModel.hospitalLines.join("\n")).toContain("180.0 lb");
    expect(multiModel.hospitalLines.join("\n")).toContain("185.0 lb");

    // Selecting Visit 1 + Maternal weight exports Visit 1 without 180 lb and exports standalone 185 lb
    const exportedMulti = callSheetExportText(blankSheet(), "", multiModel, new Set(["visit:v1-in", "weight:v2-chk"]));
    expect(exportedMulti).toContain("Hospital visit 1:");
    expect(exportedMulti).not.toContain("180.0 lb");
    expect(exportedMulti).toContain("Maternal weight: 185.0 lb");

    // Same visit with two checks of differing weights: 178 lb earlier, 184 lb later
    const sameVisit: BabyRecord[] = [
      step("sv-in", 6, "Checked in", { birth_step: "checked_in" }),
      step("sv-chk1", 5, "Check", { birth_step: "check", check: { dilation_cm: 2, weight: 178, weight_unit: "lb" } }),
      step("sv-chk2", 2, "Check", { birth_step: "check", check: { dilation_cm: 4, weight: 184, weight_unit: "lb" } }),
    ];
    const sameModel = buildCallSheetModel(sameVisit, child, parentBootstrap(), "parent-a", NOW, TZ);
    const exportedSame = callSheetExportText(blankSheet(), "", sameModel, new Set(["visit:sv-in", "weight:sv-chk2"]));
    expect(exportedSame).toContain("Hospital visit 1:");
    expect(exportedSame).not.toContain("178.0 lb");
    expect(exportedSame).toContain("Maternal weight: 184.0 lb");
  });
});

describe("preview staleness and selection stability", () => {
  it("detects access and content changes and prunes removed options while keeping valid selections", () => {
    const boot1 = parentBootstrap();
    const state1 = { bootstrap: boot1 } as Pick<DeviceState, "bootstrap">;
    const sig1 = callSheetAccessSignature(state1, "parent-a", child.id, TZ);

    // Role demotion invalidates access signature
    const bootDemoted = parentBootstrap({
      spaces: [
        { id: "pers-a", kind: "personal", role: "parent", generation: 1, access_version: 1 },
        { id: "fam-1", kind: "family", role: "caregiver", generation: 2, access_version: 2 },
      ],
    });
    expect(callSheetAccessSignature({ bootstrap: bootDemoted }, "parent-a", child.id, TZ)).not.toBe(sig1);
    // Time zone change invalidates access signature
    expect(callSheetAccessSignature(state1, "parent-a", child.id, "America/Los_Angeles")).not.toBe(sig1);

    // Child birth or removal invalidates access signature
    const bootBorn = parentBootstrap({ children: [{ ...child, birth_date: "2026-12-13" }] });
    expect(callSheetAccessSignature({ bootstrap: bootBorn }, "parent-a", child.id, TZ)).not.toBe(sig1);
    const bootNoChild = parentBootstrap({ children: [] });
    expect(callSheetAccessSignature({ bootstrap: bootNoChild }, "parent-a", child.id, TZ)).not.toBe(sig1);

    const water = step("w1", 1, "Water broke", { birth_step: "other", water: { amount: "gush" } });
    const arr = step("v1", 4, "Checked in", { birth_step: "checked_in" });
    const check = step("c1", 2, "Check", { birth_step: "check", check: { dilation_cm: 2 } });
    const model1 = buildCallSheetModel([arr, water, check], child, boot1, "parent-a", NOW, TZ);
    const content1 = callSheetContentSignature(blankSheet(), "", model1);

    // Same data -> identical content signature
    const modelSame = buildCallSheetModel([arr, water, check], child, boot1, "parent-a", NOW, TZ);
    expect(callSheetContentSignature(blankSheet(), "", modelSame)).toBe(content1);

    // Edited check (same key, changed text) -> content signature changes AND prune unchecks check:c1 & visit:v1 while keeping unchanged water:w1
    const checkEdited = step("c1", 2, "Check", { birth_step: "check", check: { dilation_cm: 4 } }, { revision: 2 });
    const modelEdited = buildCallSheetModel([arr, water, checkEdited], child, boot1, "parent-a", NOW, TZ);
    expect(callSheetContentSignature(blankSheet(), "", modelEdited)).not.toBe(content1);

    const selected = new Set(["water:w1", "check:c1", "visit:v1"]);
    expect([...pruneCallSheetSelection(selected, model1.options, modelEdited.options)]).toEqual(["water:w1"]);

    // Adding a private check to a selected shared visit (same visit key, changed text & privacy) -> unchecks visit:v1
    const privateCheck = step("c2", 1.5, "Check", { birth_step: "check", check: { dilation_cm: 3 }, just_me: true }, { space_id: "pers-a", generation: 1 });
    const modelWithPrivateInVisit = buildCallSheetModel([arr, water, check, privateCheck], child, boot1, "parent-a", NOW, TZ);
    expect([...pruneCallSheetSelection(new Set(["water:w1", "visit:v1"]), model1.options, modelWithPrivateInVisit.options)]).toEqual(["water:w1"]);

    // Changing audience/privacy on the same key without changing text -> unchecks it
    const privateWater = step("w1", 1, "Water broke", { birth_step: "other", water: { amount: "gush" }, just_me: true }, { space_id: "pers-a", generation: 1 });
    const modelPrivateWater = buildCallSheetModel([arr, privateWater, check], child, boot1, "parent-a", NOW, TZ);
    expect([...pruneCallSheetSelection(new Set(["water:w1"]), model1.options, modelPrivateWater.options)]).toEqual([]);
  });

  it("scopes local symptoms drafts by owner, child, space and generation without unscoped fallback leakage", () => {
    const boot = parentBootstrap();
    const scope = callSheetSymptomsScope(boot, "parent-a", child);
    expect(scope).toEqual({ key: "parent-a:baby-1", owner: "parent-a", child_id: "baby-1", space_id: "fam-1", generation: 2 });

    const state = {
      bootstrap: boot,
      callSheetSymptoms: {
        "parent-a:baby-1": { text: "Mild cramping", owner: "parent-a", child_id: "baby-1", space_id: "fam-1", generation: 2 },
        _default: "Leaked unscoped draft" as never,
      },
    } as Pick<DeviceState, "bootstrap" | "callSheetSymptoms">;

    expect(readCallSheetSymptoms(state, "parent-a", child)).toBe("Mild cramping");
    expect(readCallSheetSymptoms(state, "parent-b", child)).toBe("");
    expect(readCallSheetSymptoms(state, "parent-a", null)).toBe("");
    expect(readCallSheetSymptoms(state, "parent-a", { ...child, birth_date: "2026-12-13" })).toBe("");
    expect(readCallSheetSymptoms(state, "parent-a", { ...child, id: "baby-2" })).toBe("");
    expect(readCallSheetSymptoms({
      ...state,
      bootstrap: parentBootstrap({
        spaces: [
          { id: "pers-a", kind: "personal", role: "parent", generation: 1, access_version: 1 },
          { id: "fam-1", kind: "family", role: "parent", generation: 3, access_version: 1 },
        ],
      }),
    }, "parent-a", child)).toBe("");
    expect(readCallSheetSymptoms({
      ...state,
      bootstrap: parentBootstrap({
        spaces: [
          { id: "pers-a", kind: "personal", role: "parent", generation: 1, access_version: 1 },
          { id: "fam-1", kind: "family", role: "caregiver", generation: 2, access_version: 2 },
        ],
      }),
    }, "parent-a", child)).toBe("");
  });
});
