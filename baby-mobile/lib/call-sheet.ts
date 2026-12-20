import type { DisplayUnits } from "./units";
import type { BabyRecord, Bootstrap, CheckDetails, Child, DeviceState } from "./models";
import { friendlyTime } from "./care-format";
import { callSheetText, type CallSheet } from "./contractions";
import { holdsSpace } from "./family-access";
import {
  birthSteps,
  dilationWords,
  groupBirthTimeline,
  hospitalSummaryLines,
  isAdmittedStep,
  isCheckStep,
  isSentHomeStep,
  isWaterStep,
  maternalWeightWords,
  sentHomeReasons,
  sentHomeReasonWords,
  stationWords,
  type VisitGroup,
} from "./hospital-visit";
import { canChangeBaby, familySpaces, generationOf, spacesLive } from "./spaces";
import { waterWords } from "./water";
import { latestPrivateCheck, privateCheckTime, laborSteps, type LaborDisplay } from "./labor-display";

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
  /** Content, source, and audience fingerprint used to uncheck changed options on preview refresh. */
  fingerprint: string;
}

export interface CallSheetModel {
  water?: CallSheetWater;
  /** On-screen authorized checks and visits (never includes partner private entries or extra clinical fields). */
  hospitalLines: string[];
  /** Her own private checks (#1114), on screen only: never an option, so Copy and Share can't include them. */
  privateLines?: string[];
  /** Some of her private checks wait for a sync after a sharing change, so they're hidden meanwhile. */
  privateHidden?: boolean;
  /** Selectable optional details for Copy/Share preview; every item starts unchecked. */
  options: CallSheetOption[];
  /** Internal structured parts used by `callSheetExportText` to render exact outgoing text. */
  exportParts: CallSheetExportParts;
}

interface VisitExportPart {
  key: string;
  number: number;
  /** Exported visit line without maternal weight and without discharge instructions. */
  line: string;
  dischargeKey?: string;
  dischargeInstructions?: string;
}

interface CheckExportPart {
  key: string;
  /** Exported latest-check line without maternal weight. */
  line: string;
}

interface WeightExportPart {
  key: string;
  standaloneLine: string;
}

interface CallSheetExportParts {
  water?: CallSheetWater & { key: string };
  latestCheck?: CheckExportPart;
  weight?: WeightExportPart;
  visits: VisitExportPart[];
}

export interface CallSheetSymptomsScope {
  key: string;
  owner: string;
  child_id: string;
  space_id?: string;
  generation?: number;
}

/** Scope for persisting "Other symptoms" locally. Returns null unless the viewer is an authorized parent of an unborn child. */
export function callSheetSymptomsScope(
  bootstrap: Pick<Bootstrap, "generation" | "personal_space_id" | "spaces"> | null | undefined,
  owner: string | null | undefined,
  child: Pick<Child, "id" | "birth_date" | "space_id"> | null | undefined,
): CallSheetSymptomsScope | null {
  if (!owner || !child || child.birth_date || !canChangeBaby(bootstrap, child)) return null;
  const spaceId = child.space_id ?? bootstrap?.personal_space_id ?? undefined;
  if (spaceId && spaceId !== bootstrap?.personal_space_id && !bootstrap?.spaces?.some((space) => space.id === spaceId && space.role === "parent")) return null;
  const generation = generationOf(bootstrap ?? undefined, spaceId);
  return {
    key: `${owner}:${child.id}`,
    owner,
    child_id: child.id,
    ...(spaceId ? { space_id: spaceId } : {}),
    ...(generation !== undefined ? { generation } : {}),
  };
}

/** Read the authorized local symptoms draft for this exact owner, child, space, and generation; never falls back to an unscoped key. */
export function readCallSheetSymptoms(
  state: Pick<DeviceState, "bootstrap" | "callSheetSymptoms">,
  owner: string | null | undefined,
  child: Pick<Child, "id" | "birth_date" | "space_id"> | null | undefined,
): string {
  const scope = callSheetSymptomsScope(state.bootstrap, owner, child);
  if (!scope) return "";
  const draft = state.callSheetSymptoms?.[scope.key];
  if (!draft || typeof draft !== "object" || typeof draft.text !== "string") return "";
  if (
    draft.owner !== scope.owner ||
    draft.child_id !== scope.child_id ||
    draft.space_id !== scope.space_id ||
    draft.generation !== scope.generation
  ) {
    return "";
  }
  return draft.text;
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

function sourceFingerprint(rows: readonly BabyRecord[]): unknown[] {
  return rows.map((row) => [
    row.id,
    row.child_id ?? null,
    row.space_id ?? null,
    row.generation ?? null,
    row.created_by ?? null,
    row.data.just_me === true,
  ]);
}

function optionFingerprint(
  option: Pick<CallSheetOption, "key" | "kind" | "label" | "detail" | "isPrivate">,
  exportedLine: string,
  sources: readonly BabyRecord[],
): string {
  return JSON.stringify([
    option.key,
    option.kind,
    option.label,
    option.detail,
    option.isPrivate,
    exportedLine,
    sourceFingerprint(sources),
  ]);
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

function formatCheckLineWithoutWeight(
  row: BabyRecord,
  timeZone: string | null | undefined,
  now: Date,
): string {
  const at = friendlyTime(row.occurred_at, now, timeZone);
  const dilation = dilationWords(row.data.check);
  const extras = checkExtrasWithoutWeight(row.data.check);
  if (dilation) {
    const base = `Last check: ${dilation} at ${at}`;
    return extras ? `${base} (${extras.replace(/ · /g, ", ")})` : base;
  }
  const details = checkWordsWithoutWeight(row.data.check);
  return details ? `Last check: ${details} at ${at}` : `Last check: ${at}`;
}

function formatVisitForExport(
  visit: VisitGroup,
  timeZone: string | null | undefined,
  now: Date,
  born: Date | null | undefined,
): { line: string; dischargeRow?: BabyRecord; dischargeInstructions?: string } {
  const at = (row: BabyRecord) => friendlyTime(row.occurred_at, now, timeZone);
  const parts: string[] = [];
  const checkedIn = visit.steps.find((row) => row.data.birth_step === "checked_in");
  const leftHome = visit.steps.find((row) => row.data.birth_step === "left_home");
  if (checkedIn) parts.push(`checked in ${at(checkedIn)}`);
  else if (leftHome) parts.push(`left for hospital ${at(leftHome)}`);

  const checksWithDetails = visit.steps
    .filter(isCheckStep)
    .map((row) => ({
      row,
      details: checkWordsWithoutWeight(row.data.check).replace(/ · /g, ", "),
    }))
    .filter(({ details }) => !!details);

  for (const { row, details } of checksWithDetails) {
    parts.push(checksWithDetails.length > 1 ? `${details} at ${at(row)}` : details);
  }

  const sentHomes = visit.steps.filter((row) => isSentHomeStep(row, born));
  const admitted = visit.steps.find(isAdmittedStep);
  let dischargeRow: BabyRecord | undefined;
  let dischargeInstructions = "";
  if (sentHomes.length > 0) {
    const mergedReasons = sentHomeReasons
      .map((one) => one.value)
      .filter((value) => sentHomes.some((row) => row.data.sent_home?.reasons?.includes(value)));
    const reasons = sentHomeReasonWords(mergedReasons, false);
    parts.push(`sent home ${at(sentHomes[0])}${reasons ? ` (${reasons})` : ""}`);
    const withInstructions = sentHomes.find((row) => !!row.data.sent_home?.instructions?.trim());
    if (withInstructions) {
      dischargeRow = withInstructions;
      dischargeInstructions = withInstructions.data.sent_home!.instructions!.trim();
    }
  } else if (admitted) {
    parts.push(`staying (admitted) ${at(admitted)}`);
  }

  const line = parts.length ? `Hospital visit ${visit.number}: ${parts.join(", ")}` : "";
  return { line, dischargeRow, dischargeInstructions: dischargeInstructions || undefined };
}

/** Format the water event line matching `callSheetText`. */
export function formatWaterLine(water: Pick<CallSheetWater, "at" | "words" | "falseAlarm">): string {
  return `${water.falseAlarm ? "Possible water break (false alarm)" : "Water broke"}: ${[water.at, water.words].filter(Boolean).join(", ")}`;
}

/** Chronologically latest accessible water event, including false alarms and events older than 48 hours. */
function latestAccessibleWater(
  steps: readonly BabyRecord[],
  now: Date,
  timeZone: string | null | undefined,
  bootstrap: Pick<Bootstrap, "personal_space_id" | "spaces"> | null | undefined,
): { water: CallSheetWater; row: BabyRecord } | undefined {
  const row = steps.filter(isWaterStep).at(-1);
  if (!row) return undefined;
  const at = friendlyTime(row.occurred_at, now, timeZone);
  const words = waterWords(row.data.water, false);
  const falseAlarm = row.data.false_alarm === true;
  const isPrivate = isPrivateBirthStep(row, bootstrap);
  return {
    row,
    water: { id: row.id, at, words, falseAlarm, isPrivate, line: formatWaterLine({ at, words, falseAlarm }) },
  };
}

/**
 * Build the complete call sheet model:
 * - On-screen display (`water` + `hospitalLines`) shows all authorized checks, visits, and latest accessible water.
 * - Export `options` lists every selectable water, check, weight, visit, and discharge detail, all unchecked by default.
 * - Exported visit and check lines never include maternal weight; selecting maternal weight adds only the chosen standalone weight line.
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
  labor?: LaborDisplay,
  units?: DisplayUnits,
): CallSheetModel {
  const steps = labor ? laborSteps(labor.timeline) : authorizedCallSheetSteps(records, child, bootstrap, owner);
  const privateLatest = labor && latestPrivateCheck(labor, steps, row => isCheckStep(row) && !!checkWordsWithoutWeight(row.data.check));
  const own = labor ? privateCheckLines(labor, timeZone, now) : [];
  if (privateLatest) own.unshift(`${formatCheckLineWithoutWeight(privateLatest, timeZone, now)} · Only you`);
  const privateParts = {
    ...(own.length ? { privateLines: own } : {}),
    ...(labor?.pendingRecheck ? { privateHidden: true } : {}),
  };
  if (!steps.length) {
    return { hospitalLines: [], options: [], exportParts: { visits: [] }, ...privateParts };
  }

  const latestWater = latestAccessibleWater(steps, now, timeZone, bootstrap);
  const water = latestWater?.water;
  const options: CallSheetOption[] = [];
  const exportParts: CallSheetExportParts = { visits: [] };

  if (latestWater && water) {
    const key = `water:${water.id}`;
    exportParts.water = { ...water, key };
    const detailBase = [water.at, water.words].filter(Boolean).join(", ");
    const baseOption = {
      key,
      kind: "water" as const,
      label: water.falseAlarm ? "Possible water break (false alarm)" : "Water broke",
      detail: water.isPrivate ? `${detailBase} · Private` : detailBase,
      isPrivate: water.isPrivate,
    };
    options.push({
      ...baseOption,
      fingerprint: optionFingerprint(baseOption, water.line, [latestWater.row]),
    });
  }

  const onScreenSummary = hospitalSummaryLines(steps, timeZone, now, { mode: "call_sheet", born, units });
  const hospitalLines = [privateLatest ? "" : onScreenSummary.latestCheck, ...onScreenSummary.visits].filter(Boolean);

  const latest = steps.filter((row) => isCheckStep(row) && checkWordsWithoutWeight(row.data.check)).at(-1);
  if (latest) {
    const formatted = formatCheckLineWithoutWeight(latest, timeZone, now);
    // Export the same wording regardless of later private readings.
    const line = formatted.replace(/^Last check:/, "Check:");
    const isPrivate = isPrivateBirthStep(latest, bootstrap);
    const key = `check:${latest.id}`;
    exportParts.latestCheck = { key, line };
    const checkDetail = formatted.replace(/^Last check:\s*/, "");
    const baseOption = {
      key,
      kind: "check" as const,
      label: "Check",
      detail: isPrivate ? `${checkDetail} · Private` : checkDetail,
      isPrivate,
    };
    options.push({
      ...baseOption,
      fingerprint: optionFingerprint(baseOption, line, [latest]),
    });
  }

  // Maternal weight: bound to its exact latest authorized source check and exported only as a standalone line.
  const latestWeightCheck = steps.filter((row) => isCheckStep(row) && !!maternalWeightWords(row.data.check?.weight, row.data.check?.weight_unit)).at(-1);
  if (latestWeightCheck) {
    const weightText = maternalWeightWords(latestWeightCheck.data.check?.weight, latestWeightCheck.data.check?.weight_unit, units);
    const weightAt = friendlyTime(latestWeightCheck.occurred_at, now, timeZone);
    const isPrivate = isPrivateBirthStep(latestWeightCheck, bootstrap);
    const key = `weight:${latestWeightCheck.id}`;
    const standaloneLine = `Maternal weight: ${weightText} (${weightAt})`;
    exportParts.weight = { key, standaloneLine };
    const baseOption = {
      key,
      kind: "weight" as const,
      label: "Maternal weight",
      detail: isPrivate ? `${weightText}, ${weightAt} · Private` : `${weightText}, ${weightAt}`,
      isPrivate,
    };
    options.push({
      ...baseOption,
      fingerprint: optionFingerprint(baseOption, standaloneLine, [latestWeightCheck]),
    });
  }

  const visitGroups = groupBirthTimeline(steps, born).filter((item): item is VisitGroup => item.kind === "visit");
  const formatted = visitGroups.map((visit) => formatVisitForExport(visit, timeZone, now, born));
  const multiple = formatted.filter((item) => item.line).length > 1;
  for (const [index, visit] of visitGroups.entries()) {
    const exported = formatted[index];
    const firstId = visit.steps[0]?.id ?? String(visit.number);
    const visitKey = `visit:${firstId}`;
    const visitPrivate = visit.steps.some((step) => isPrivateBirthStep(step, bootstrap));
    const dischargeKey = exported.dischargeRow ? `discharge:${exported.dischargeRow.id}` : undefined;

    if (exported.line) {
      exportParts.visits.push({
        key: visitKey,
        number: visit.number,
        line: exported.line,
        dischargeKey,
        dischargeInstructions: exported.dischargeInstructions,
      });
      const visitDetail = exported.line.replace(/^Hospital visit \d+:\s*/, "");
      const baseOption = {
        key: visitKey,
        kind: "visit" as const,
        label: `Hospital visit ${visit.number}`,
        detail: visitPrivate ? `${visitDetail} · Private` : visitDetail,
        isPrivate: visitPrivate,
      };
      options.push({
        ...baseOption,
        fingerprint: optionFingerprint(baseOption, exported.line, visit.steps),
      });
    }

    if (dischargeKey && exported.dischargeRow && exported.dischargeInstructions) {
      const dischargePrivate = isPrivateBirthStep(exported.dischargeRow, bootstrap);
      const baseOption = {
        key: dischargeKey,
        kind: "discharge" as const,
        label: multiple ? `Discharge instructions (visit ${visit.number})` : "Discharge instructions",
        detail: dischargePrivate ? `${exported.dischargeInstructions} · Private` : exported.dischargeInstructions,
        isPrivate: dischargePrivate,
      };
      options.push({
        ...baseOption,
        fingerprint: optionFingerprint(baseOption, dischargeLine(visit.number, exported.dischargeInstructions, multiple), [exported.dischargeRow]),
      });
    }
  }

  return { water, hospitalLines, options, exportParts, ...privateParts };
}

/** Her private checks by visit, then those not in one, without maternal weight or other clinical fields. */
function privateCheckLines(labor: LaborDisplay, timeZone: string | null | undefined, now: Date): string[] {
  const line = (item: LaborDisplay["ungrouped"][number], visit?: number) => {
    const { record } = item;
    const details = isCheckStep(record) ? checkWordsWithoutWeight(record.data.check).replace(/ · /g, ", ") : "";
    const at = privateCheckTime(item, friendlyTime(record.occurred_at, now, timeZone));
    const separator = item.association.time_precision === "exact" ? " at " : " · ";
    return `${record.title}${visit ? ` (visit ${visit})` : ""}: ${[details, at].filter(Boolean).join(separator)} · Only you`;
  };
  return [
    ...labor.timeline.flatMap((item) => item.kind === "visit" ? item.privateChecks.map((check) => line(check, item.number)) : []),
    ...labor.ungrouped.map((check) => line(check)),
  ];
}

/**
 * Exact outgoing plain text for both Copy and Share, online and offline.
 * Nothing in `water`, `check`, `weight`, `visit`, or `discharge` is included unless its key is in `selectedKeys`.
 * Exported check and visit lines never embed maternal weights; selecting weight adds only the chosen standalone weight line.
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

  const hospital: string[] = [];

  if (exportParts.latestCheck && selectedKeys.has(exportParts.latestCheck.key) && exportParts.latestCheck.line) {
    hospital.push(exportParts.latestCheck.line);
  }

  for (const visit of exportParts.visits) {
    const visitSelected = selectedKeys.has(visit.key);
    const dischargeSelected = !!visit.dischargeKey && selectedKeys.has(visit.dischargeKey);
    if (visitSelected && visit.line) {
      hospital.push(dischargeSelected && visit.dischargeInstructions ? `${visit.line}. What they said to do: ${visit.dischargeInstructions}` : visit.line);
    } else if (dischargeSelected && visit.dischargeInstructions) {
      hospital.push(dischargeLine(visit.number, visit.dischargeInstructions, exportParts.visits.length > 1));
    }
  }

  if (exportParts.weight && selectedKeys.has(exportParts.weight.key)) {
    hospital.push(exportParts.weight.standaloneLine);
  }

  return callSheetText(sheet, symptoms, selectedWater, hospital);
}

/**
 * Keep only selections whose option still exists with identical authorized content, source, and audience.
 * Any option whose text, privacy, or underlying records changed is unchecked so the parent must re-confirm it.
 */
export function pruneCallSheetSelection(
  selected: ReadonlySet<string>,
  previousOptions: readonly CallSheetOption[],
  nextOptions: readonly CallSheetOption[],
): Set<string> {
  const prevByKey = new Map(previousOptions.map((option) => [option.key, option.fingerprint]));
  const nextByKey = new Map(nextOptions.map((option) => [option.key, option.fingerprint]));
  const kept = new Set<string>();
  for (const key of selected) {
    const before = prevByKey.get(key);
    const after = nextByKey.get(key);
    if (before !== undefined && after !== undefined && before === after) {
      kept.add(key);
    }
  }
  return kept;
}

/** Access fingerprint for invalidating open previews when permissions, spaces, children, owner, or timezone change. */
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
    (bootstrap?.children ?? [])
      .map(({ id, space_id, birth_date }) => [id, space_id ?? null, birth_date ?? null])
      .sort((a, b) => String(a[0]).localeCompare(String(b[0]))),
  ]);
}

/**
 * Content fingerprint for invalidating open previews when underlying contraction stats, symptoms, or any available
 * optional detail (including its source/audience) changes. Stable across harmless 1-second timer ticks.
 */
export function callSheetContentSignature(
  sheet: CallSheet,
  symptoms: string,
  model: CallSheetModel,
): string {
  const baseText = callSheetText(sheet, symptoms);
  const optionFingerprints = model.options.map((option) => option.fingerprint);
  const allSelected = new Set(model.options.map((option) => option.key));
  const fullText = callSheetExportText(sheet, symptoms, model, allSelected);
  return JSON.stringify([baseText, optionFingerprints, fullText]);
}

function dischargeLine(number: number, text: string, multiple: boolean) {
  return multiple ? `Hospital visit ${number} — what they said to do: ${text}` : `What they said to do: ${text}`;
}
