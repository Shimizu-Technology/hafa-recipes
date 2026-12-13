import type { BabyRecord, Bootstrap, CheckDetails, Child, DeviceState } from "./models";
import { friendlyTime } from "./care-format";
import { callSheetText, type CallSheet } from "./contractions";
import { holdsSpace } from "./family-access";
import {
  birthSteps,
  checkExtrasWords,
  checkWords,
  dilationWords,
  groupBirthTimeline,
  isAdmittedStep,
  isCheckStep,
  isFalseAlarm,
  isSentHomeStep,
  isWaterStep,
  latestCheck,
  maternalWeightWords,
  sentHomeReasons,
  sentHomeReasonWords,
  stationWords,
  type VisitGroup,
} from "./hospital-visit";
import { canChangeBaby, familySpaces, spacesLive } from "./spaces";
import { waterWords } from "./water";

/** How long a water event stays current for the call sheet (matches `waterRecent` in birth-day.ts). */
const WATER_RECENT_MS = 48 * 3600_000;

export interface CallSheetWater {
  id: string;
  at: string;
  words: string;
  falseAlarm: boolean;
  isPrivate: boolean;
  line: string;
}

export type CallSheetOptionKind = "water" | "check" | "weight" | "visit" | "discharge";

export interface CallSheetOption {
  key: string;
  kind: CallSheetOptionKind;
  label: string;
  detail: string;
  isPrivate: boolean;
}

export interface CallSheetModel {
  water?: CallSheetWater;
  /** On-screen authorized checks and visits (never includes partner private entries or extra clinical fields). */
  hospitalLines: string[];
  /** Selectable optional details for Copy/Share preview; every item starts unchecked. */
  options: CallSheetOption[];
  /** Internal structured parts used by `callSheetExportText` to render exact outgoing text. */
  exportParts: CallSheetExportParts;
}

interface VisitExportPart {
  key: string;
  number: number;
  isPrivate: boolean;
  lineWithoutWeight: string;
  lineWithWeight: string;
  hasWeight: boolean;
  dischargeKey?: string;
  dischargeInstructions?: string;
}

interface CheckExportPart {
  key: string;
  isPrivate: boolean;
  lineWithoutWeight: string;
  lineWithWeight: string;
  hasWeight: boolean;
}

interface WeightExportPart {
  key: string;
  isPrivate: boolean;
  label: string;
  standaloneLine: string;
}

interface CallSheetExportParts {
  water?: CallSheetWater & { key: string };
  latestCheck?: CheckExportPart;
  weight?: WeightExportPart;
  visits: VisitExportPart[];
}

/** Whether a birth-step row is private (personal space or marked `just_me`). */
export function isPrivateBirthStep(
  row: Pick<BabyRecord, "space_id" | "data">,
  bootstrap: Pick<Bootstrap, "personal_space_id" | "spaces"> | null | undefined,
): boolean {
  if (row.data.just_me === true) return true;
  if (!spacesLive(bootstrap)) return false;
  if (!row.space_id || row.space_id === bootstrap?.personal_space_id) return true;
  return !familySpaces(bootstrap).some((space) => space.id === row.space_id);
}

/**
 * Birth steps authorized for this viewer on the call sheet:
 * - Parents of the unborn child only (caregivers never see checks, visits, or water).
 * - Includes shared family steps in a held parent space AND the viewer's own private entries.
 * - Never includes a partner's private entry (`just_me` or personal space authored by someone else) or unheld spaces.
 */
export function authorizedCallSheetSteps(
  records: readonly BabyRecord[],
  child: Pick<Child, "id" | "birth_date" | "space_id"> | null | undefined,
  bootstrap: Pick<Bootstrap, "personal_space_id" | "spaces"> | null | undefined,
  owner: string | null | undefined,
): BabyRecord[] {
  if (!child || child.birth_date || !canChangeBaby(bootstrap, child)) return [];
  const familyById = new Map(familySpaces(bootstrap).map((space) => [space.id, space]));
  const personalId = bootstrap?.personal_space_id;
  const live = spacesLive(bootstrap);

  return birthSteps(records, child.id).filter((row) => {
    const isOwn = row.created_by === undefined || (!!owner && row.created_by === owner);
    // Explicitly private entries belong only to their author, never to a partner.
    if (row.data.just_me === true) {
      if (!isOwn) return false;
      if (live && row.space_id && !holdsSpace(bootstrap ?? undefined, row.space_id, row.generation)) return false;
      return true;
    }
    if (live) {
      if (row.space_id) {
        if (!holdsSpace(bootstrap ?? undefined, row.space_id, row.generation)) return false;
        const family = familyById.get(row.space_id);
        if (family) return family.role === "parent";
        // Personal space: only the author's own records.
        return row.space_id === personalId && isOwn;
      }
      // Unscoped local row when spaces are live: personal to its author.
      return isOwn;
    }
    // Legacy/no-spaces mode: reject records clearly marked as another personal space or another author's private record.
    if (row.space_id && personalId && row.space_id !== personalId) return false;
    return true;
  });
}

/** Check details omitting maternal weight and omitting any additional clinical fields. */
function checkWordsWithoutWeight(check?: CheckDetails): string {
  if (!check) return "";
  return [
    dilationWords(check),
    typeof check.effacement_pct === "number" && `${check.effacement_pct}% effaced`,
    stationWords(check.station),
  ].filter(Boolean).join(" · ");
}

/** Check extras omitting dilation and maternal weight. */
function checkExtrasWithoutWeight(check?: CheckDetails): string {
  if (!check) return "";
  return [
    typeof check.effacement_pct === "number" && `${check.effacement_pct}% effaced`,
    stationWords(check.station),
  ].filter(Boolean).join(" · ");
}

function formatLatestCheckLine(
  row: BabyRecord,
  timeZone: string | null | undefined,
  now: Date,
  includeWeight: boolean,
): string {
  const at = friendlyTime(row.occurred_at, now, timeZone);
  const dilation = dilationWords(row.data.check);
  const extras = includeWeight ? checkExtrasWords(row.data.check) : checkExtrasWithoutWeight(row.data.check);
  if (dilation) {
    const base = `Last check: ${dilation} at ${at}`;
    return extras ? `${base} (${extras.replace(/ · /g, ", ")})` : base;
  }
  const details = includeWeight ? checkWords(row.data.check) : checkWordsWithoutWeight(row.data.check);
  return details ? `Last check: ${details} at ${at}` : `Last check: ${at}`;
}

function formatVisitLine(
  visit: VisitGroup,
  timeZone: string | null | undefined,
  now: Date,
  born: Date | null | undefined,
  includeWeight: boolean,
  includeDischarge: boolean,
): { line: string; hasWeight: boolean; dischargeKey?: string; dischargeInstructions?: string; isPrivate: boolean } {
  const at = (row: BabyRecord) => friendlyTime(row.occurred_at, now, timeZone);
  const parts: string[] = [];
  const checkedIn = visit.steps.find((row) => row.data.birth_step === "checked_in");
  const leftHome = visit.steps.find((row) => row.data.birth_step === "left_home");
  if (checkedIn) parts.push(`checked in ${at(checkedIn)}`);
  else if (leftHome) parts.push(`left for hospital ${at(leftHome)}`);

  let hasWeight = false;
  const checksWithDetails = visit.steps
    .filter(isCheckStep)
    .map((row) => {
      if (maternalWeightWords(row.data.check?.weight, row.data.check?.weight_unit)) hasWeight = true;
      const details = (includeWeight ? checkWords(row.data.check) : checkWordsWithoutWeight(row.data.check)).replace(/ · /g, ", ");
      return { row, details };
    })
    .filter(({ details }) => !!details);

  for (const { row, details } of checksWithDetails) {
    parts.push(checksWithDetails.length > 1 ? `${details} at ${at(row)}` : details);
  }

  const sentHomes = visit.steps.filter((row) => isSentHomeStep(row, born));
  const admitted = visit.steps.find(isAdmittedStep);
  let dischargeInstructions = "";
  let dischargeKey: string | undefined;
  if (sentHomes.length > 0) {
    const mergedReasons = sentHomeReasons
      .map((one) => one.value)
      .filter((value) => sentHomes.some((row) => row.data.sent_home?.reasons?.includes(value)));
    const reasons = sentHomeReasonWords(mergedReasons, false);
    parts.push(`sent home ${at(sentHomes[0])}${reasons ? ` (${reasons})` : ""}`);
    const withInstructions = sentHomes.find((row) => !!row.data.sent_home?.instructions?.trim());
    if (withInstructions) {
      dischargeInstructions = withInstructions.data.sent_home!.instructions!.trim();
      dischargeKey = `discharge:${withInstructions.id}`;
    }
  } else if (admitted) {
    parts.push(`staying (admitted) ${at(admitted)}`);
  }

  if (!parts.length) return { line: "", hasWeight, dischargeKey, dischargeInstructions, isPrivate: false };
  const baseLine = `Hospital visit ${visit.number}: ${parts.join(", ")}`;
  const line = includeDischarge && dischargeInstructions ? `${baseLine}. What they said to do: ${dischargeInstructions}` : baseLine;
  return { line, hasWeight, dischargeKey, dischargeInstructions, isPrivate: false };
}

/** Format the water event line matching `callSheetText`. */
export function formatWaterLine(water: Pick<CallSheetWater, "at" | "words" | "falseAlarm">): string {
  return `${water.falseAlarm ? "Possible water break (false alarm)" : "Water broke"}: ${[water.at, water.words].filter(Boolean).join(", ")}`;
}

/** Latest accessible recent water event (within 48h, real water break preferred over false alarm). */
function latestAccessibleWater(
  steps: readonly BabyRecord[],
  now: Date,
  timeZone: string | null | undefined,
  bootstrap: Pick<Bootstrap, "personal_space_id" | "spaces"> | null | undefined,
): CallSheetWater | undefined {
  const recent = (falseAlarm: boolean) =>
    steps.filter((row) => isWaterStep(row) && isFalseAlarm(row) === falseAlarm && now.getTime() - Date.parse(row.occurred_at) <= WATER_RECENT_MS).at(-1);
  const row = recent(false) ?? recent(true);
  if (!row) return undefined;
  const at = friendlyTime(row.occurred_at, now, timeZone);
  const words = waterWords(row.data.water, false);
  const falseAlarm = row.data.false_alarm === true;
  const isPrivate = isPrivateBirthStep(row, bootstrap);
  return { id: row.id, at, words, falseAlarm, isPrivate, line: formatWaterLine({ at, words, falseAlarm }) };
}

/**
 * Build the complete call sheet model:
 * - On-screen display (`water` + `hospitalLines`) shows all authorized checks, visits, and latest accessible water.
 * - Export `options` lists every selectable water, check, weight, visit, and discharge detail, all unchecked by default.
 * - Strictly omits additional clinical fields (vitals, meds, procedures, notes/body, etc.).
 */
export function buildCallSheetModel(
  records: readonly BabyRecord[],
  child: Pick<Child, "id" | "birth_date" | "space_id"> | null | undefined,
  bootstrap: Pick<Bootstrap, "personal_space_id" | "spaces"> | null | undefined,
  owner: string | null | undefined,
  now: Date,
  timeZone: string | null | undefined,
  born?: Date | null,
): CallSheetModel {
  const steps = authorizedCallSheetSteps(records, child, bootstrap, owner);
  if (!steps.length) {
    return { hospitalLines: [], options: [], exportParts: { visits: [] } };
  }

  const water = latestAccessibleWater(steps, now, timeZone, bootstrap);
  const options: CallSheetOption[] = [];
  const exportParts: CallSheetExportParts = { visits: [] };

  if (water) {
    const key = `water:${water.id}`;
    exportParts.water = { ...water, key };
    const detailBase = [water.at, water.words].filter(Boolean).join(", ");
    options.push({
      key,
      kind: "water",
      label: water.falseAlarm ? "Possible water break (false alarm)" : "Water broke",
      detail: water.isPrivate ? `${detailBase} · Private` : detailBase,
      isPrivate: water.isPrivate,
    });
  }

  const hospitalLines: string[] = [];
  const latest = latestCheck(steps);
  if (latest) {
    const onScreenCheck = formatLatestCheckLine(latest, timeZone, now, true);
    if (onScreenCheck) hospitalLines.push(onScreenCheck);
    const checkWithoutWeight = formatLatestCheckLine(latest, timeZone, now, false);
    const checkWithWeight = onScreenCheck;
    const hasWeight = !!maternalWeightWords(latest.data.check?.weight, latest.data.check?.weight_unit);
    const isPrivate = isPrivateBirthStep(latest, bootstrap);
    const key = `check:${latest.id}`;
    exportParts.latestCheck = {
      key,
      isPrivate,
      lineWithoutWeight: checkWithoutWeight,
      lineWithWeight: checkWithWeight,
      hasWeight,
    };
    const checkDetail = checkWithoutWeight.replace(/^Last check:\s*/, "");
    options.push({
      key,
      kind: "check",
      label: "Latest check",
      detail: isPrivate ? `${checkDetail} · Private` : checkDetail,
      isPrivate,
    });
  }

  // Maternal weight: kept as its own opt-in choice whenever any authorized check has a weight.
  const latestWeightCheck = steps.filter((row) => isCheckStep(row) && !!maternalWeightWords(row.data.check?.weight, row.data.check?.weight_unit)).at(-1);
  if (latestWeightCheck) {
    const weightText = maternalWeightWords(latestWeightCheck.data.check?.weight, latestWeightCheck.data.check?.weight_unit);
    const weightAt = friendlyTime(latestWeightCheck.occurred_at, now, timeZone);
    const isPrivate = isPrivateBirthStep(latestWeightCheck, bootstrap);
    const key = `weight:${latestWeightCheck.id}`;
    exportParts.weight = {
      key,
      isPrivate,
      label: `${weightText} (${weightAt})`,
      standaloneLine: `Maternal weight: ${weightText} (${weightAt})`,
    };
    options.push({
      key,
      kind: "weight",
      label: "Maternal weight",
      detail: isPrivate ? `${weightText}, ${weightAt} · Private` : `${weightText}, ${weightAt}`,
      isPrivate,
    });
  }

  const visitGroups = groupBirthTimeline(steps, born).filter((item): item is VisitGroup => item.kind === "visit");
  for (const visit of visitGroups) {
    const onScreen = formatVisitLine(visit, timeZone, now, born, true, true);
    if (onScreen.line) hospitalLines.push(onScreen.line);

    const withoutWeight = formatVisitLine(visit, timeZone, now, born, false, false);
    const withWeight = formatVisitLine(visit, timeZone, now, born, true, false);
    const firstId = visit.steps[0]?.id ?? String(visit.number);
    const visitKey = `visit:${firstId}`;
    const visitPrivate = visit.steps.some((step) => isPrivateBirthStep(step, bootstrap));

    if (withoutWeight.line) {
      exportParts.visits.push({
        key: visitKey,
        number: visit.number,
        isPrivate: visitPrivate,
        lineWithoutWeight: withoutWeight.line,
        lineWithWeight: withWeight.line,
        hasWeight: withWeight.hasWeight,
        dischargeKey: onScreen.dischargeKey,
        dischargeInstructions: onScreen.dischargeInstructions,
      });
      const visitDetail = withoutWeight.line.replace(/^Hospital visit \d+:\s*/, "");
      options.push({
        key: visitKey,
        kind: "visit",
        label: `Hospital visit ${visit.number}`,
        detail: visitPrivate ? `${visitDetail} · Private` : visitDetail,
        isPrivate: visitPrivate,
      });
    }

    if (onScreen.dischargeKey && onScreen.dischargeInstructions) {
      const sentHomeRow = visit.steps.find((step) => `discharge:${step.id}` === onScreen.dischargeKey);
      const dischargePrivate = sentHomeRow ? isPrivateBirthStep(sentHomeRow, bootstrap) : visitPrivate;
      options.push({
        key: onScreen.dischargeKey,
        kind: "discharge",
        label: visitGroups.length > 1 ? `Discharge instructions (visit ${visit.number})` : "Discharge instructions",
        detail: dischargePrivate ? `${onScreen.dischargeInstructions} · Private` : onScreen.dischargeInstructions,
        isPrivate: dischargePrivate,
      });
    }
  }

  return { water, hospitalLines, options, exportParts };
}

/**
 * Exact outgoing plain text for both Copy and Share, online and offline.
 * Nothing in `water`, `check`, `weight`, `visit`, or `discharge` is included unless its key is in `selectedKeys`.
 */
export function callSheetExportText(
  sheet: CallSheet,
  symptoms: string,
  model: CallSheetModel,
  selectedKeys: ReadonlySet<string>,
): string {
  const { exportParts } = model;
  const selectedWater = exportParts.water && selectedKeys.has(exportParts.water.key)
    ? { at: exportParts.water.at, words: exportParts.water.words, falseAlarm: exportParts.water.falseAlarm }
    : undefined;

  const includeWeight = !!exportParts.weight && selectedKeys.has(exportParts.weight.key);
  const hospital: string[] = [];
  let weightIncludedInCheckOrVisit = false;

  if (exportParts.latestCheck && selectedKeys.has(exportParts.latestCheck.key)) {
    const line = includeWeight ? exportParts.latestCheck.lineWithWeight : exportParts.latestCheck.lineWithoutWeight;
    if (line) hospital.push(line);
    if (includeWeight && exportParts.latestCheck.hasWeight) weightIncludedInCheckOrVisit = true;
  }

  for (const visit of exportParts.visits) {
    const visitSelected = selectedKeys.has(visit.key);
    const dischargeSelected = !!visit.dischargeKey && selectedKeys.has(visit.dischargeKey);
    if (visitSelected) {
      const base = includeWeight ? visit.lineWithWeight : visit.lineWithoutWeight;
      if (base) {
        hospital.push(dischargeSelected && visit.dischargeInstructions ? `${base}. What they said to do: ${visit.dischargeInstructions}` : base);
      }
      if (includeWeight && visit.hasWeight) weightIncludedInCheckOrVisit = true;
    } else if (dischargeSelected && visit.dischargeInstructions) {
      hospital.push(exportParts.visits.length > 1
        ? `Hospital visit ${visit.number} — what they said to do: ${visit.dischargeInstructions}`
        : `What they said to do: ${visit.dischargeInstructions}`);
    }
  }

  if (includeWeight && !weightIncludedInCheckOrVisit && exportParts.weight) {
    hospital.push(exportParts.weight.standaloneLine);
  }

  return callSheetText(sheet, symptoms, selectedWater, hospital);
}

/** Keep only selections whose option keys still exist after a refresh or access update. */
export function pruneCallSheetSelection(selected: ReadonlySet<string>, options: readonly CallSheetOption[]): Set<string> {
  const valid = new Set(options.map((option) => option.key));
  const next = new Set<string>();
  for (const key of selected) {
    if (valid.has(key)) next.add(key);
  }
  return next;
}

/** Access fingerprint for invalidating open previews when permissions, spaces, owner, child, or timezone change. */
export function callSheetAccessSignature(
  state: Pick<DeviceState, "bootstrap">,
  owner: string | null | undefined,
  childId: string | null | undefined,
  timeZone: string | null | undefined,
): string {
  const bootstrap = state.bootstrap;
  return JSON.stringify([
    owner ?? null,
    childId ?? null,
    timeZone ?? null,
    bootstrap?.active ?? null,
    bootstrap?.personal_space_id ?? null,
    bootstrap?.generation ?? null,
    (bootstrap?.spaces ?? [])
      .map(({ id, kind, role, generation, access_version }) => [id, kind, role, generation, access_version])
      .sort((a, b) => String(a[0]).localeCompare(String(b[0]))),
  ]);
}

/**
 * Content fingerprint for invalidating open previews when underlying contraction stats, symptoms, or any available
 * optional detail changes. Stable across harmless 1-second timer ticks that don't alter any displayed value.
 */
export function callSheetContentSignature(
  sheet: CallSheet,
  symptoms: string,
  model: CallSheetModel,
): string {
  const baseText = callSheetText(sheet, symptoms);
  const optionTexts = model.options.map((option) => [option.key, option.label, option.detail, option.isPrivate]);
  const allSelected = new Set(model.options.map((option) => option.key));
  const fullText = callSheetExportText(sheet, symptoms, model, allSelected);
  return JSON.stringify([baseText, optionTexts, fullText]);
}
