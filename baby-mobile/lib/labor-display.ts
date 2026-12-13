import { byInstant, groupBirthTimeline, latestCheck, type VisitGroup } from "./hospital-visit";
import {
  isLaborArrivalStep,
  selectAuthorizedLaborAssociations,
  type AuthorizedLaborProjection,
  type SelectLaborAssociationsInput,
} from "./labor-association";
import type { BabyRecord } from "./models";

export interface LaborDisplayInput extends SelectLaborAssociationsInput {
  /**
   * The visible birth steps the screen already shows (Birth day's or the call sheet's own list), oldest first. Their
   * grouping into visits stays exactly what `groupBirthTimeline` gives them.
   */
  legacySteps: readonly BabyRecord[];
  /** Entire screen eligibility, distinct from a visit missing on an otherwise eligible screen. */
  eligible: boolean;
  /** Reapply the screen's filter after reconciling queued arrivals, including stale deletes. */
  visibleSteps: (rows: readonly BabyRecord[]) => readonly BabyRecord[];
  born?: Date | null;
}

/** A legacy visit, unchanged, with the author's private checks that name one of its arrivals. */
export interface LaborDisplayVisit extends VisitGroup {
  privateChecks: AuthorizedLaborProjection[];
}
export type LaborDisplayItem = { kind: "step"; row: BabyRecord } | LaborDisplayVisit;

export interface LaborDisplay {
  timeline: LaborDisplayItem[];
  /** Private checks with no visit on screen: never linked, anchor gone, not loaded yet, or its arrival isn't shown. */
  ungrouped: AuthorizedLaborProjection[];
  /** Show a pending sync notice; hidden content from an older grant is never shown meanwhile. */
  pendingRecheck: boolean;
}

/**
 * One read model for Birth day and the call sheet (#1114). Shared steps group by time as they always have; the
 * author's private checks join a visit only through the immutable arrival record ID they were saved under, never by
 * time, and nothing here creates a visit. Rows merge by record ID: an authorized projection replaces a legacy copy of
 * the same record, a known deleted record drops out, and a newer queued arrival edit or a queued new arrival replaces
 * or joins the legacy steps.
 */
export function laborDisplay({ eligible, legacySteps, visibleSteps, born, ...input }: LaborDisplayInput): LaborDisplay {
  if (!eligible) return { timeline: [], ungrouped: [], pendingRecheck: false };
  const selection = selectAuthorizedLaborAssociations(input);
  const projected = new Set(selection.items.map((item) => item.id));
  // A denied association must not reappear through the legacy time-based path,
  // even if the screen passed an older copy without the association.
  for (const row of input.records) if (row.labor_association) projected.add(row.id);
  const queuedArrivals = new Set<string>();
  for (const { record, labor_association } of input.pending ?? []) {
    if (labor_association || record.labor_association) projected.add(record.id);
    if (isLaborArrivalStep(record.data.birth_step)) queuedArrivals.add(record.id);
  }
  const savedIds = new Set(input.records.map((row) => row.id));

  const byId = new Map<string, BabyRecord>();
  for (const row of legacySteps) {
    if (row.labor_association || projected.has(row.id) || selection.deletedIds.has(row.id)) continue;
    // The optimistic screen list may still contain an edit from a previous grant.
    if (queuedArrivals.has(row.id) && !selection.arrivalsById[row.id]) continue;
    const existing = byId.get(row.id);
    if (!existing || existing.revision < row.revision) byId.set(row.id, row);
  }
  for (const [id, arrival] of Object.entries(selection.arrivalsById)) {
    const existing = byId.get(id);
    // Respect screen omissions unless an outdated delete hid a newer arrival.
    if (!existing && savedIds.has(id) && !selection.outdatedDeleteIds.has(id)) continue;
    if (!existing || existing.revision <= arrival.revision || queuedArrivals.has(id)) byId.set(id, arrival);
  }
  const steps = [...visibleSteps([...byId.values()])].sort((a, b) => byInstant(a.occurred_at, b.occurred_at) || a.id.localeCompare(b.id));

  const visitByArrival = new Map<string, LaborDisplayVisit>();
  const timeline = groupBirthTimeline(steps, born).map((item): LaborDisplayItem => {
    if (item.kind !== "visit") return item;
    const visit: LaborDisplayVisit = { ...item, privateChecks: [] };
    for (const row of item.steps) {
      if (Object.hasOwn(selection.arrivalsById, row.id)) visitByArrival.set(row.id, visit);
    }
    return visit;
  });

  const ungrouped: AuthorizedLaborProjection[] = [];
  for (const item of [...selection.items].sort(compareVisitTimes)) {
    const visit = item.visitId === null ? undefined : visitByArrival.get(item.visitId);
    if (visit) visit.privateChecks.push(item);
    else ungrouped.push(item);
  }
  return { timeline, ungrouped, pendingRecheck: selection.pendingRecheck };
}

/** The shared steps on screen, in order: what the timeline grouped, with nothing private added. */
export const laborSteps = (timeline: readonly LaborDisplayItem[]) =>
  timeline.flatMap((item) => item.kind === "visit" ? item.steps : [item.row]);

function visitTime(item: BabyRecord | AuthorizedLaborProjection) {
  if (!("record" in item)) return item.occurred_at;
  const precision = item.association.time_precision;
  return precision === "unknown" || precision === "range" ? undefined : item.record.occurred_at;
}

export function compareVisitTimes(a: BabyRecord | AuthorizedLaborProjection, b: BabyRecord | AuthorizedLaborProjection) {
  const left = visitTime(a), right = visitTime(b);
  if (!left && !right) return a.id.localeCompare(b.id);
  return left && right ? byInstant(left, right) : Number(!!right) - Number(!!left);
}

// The read projection has precision but no range endpoints. Never turn
// its storage timestamp into an exact clinical time.
export function privateCheckTime(item: AuthorizedLaborProjection, formatted: string) {
  switch (item.association.time_precision) {
    case "exact": return formatted;
    case "approximate": return `Around ${formatted}`;
    case "range": return "Time range recorded";
    default: return "Time unknown";
  }
}

// Only use this for the on-screen summary. Shared visits and exports keep
// their own rows, even when a private check is the most recent reading.
export function latestPrivateCheck(labor: LaborDisplay, steps: readonly BabyRecord[], visiblePrivate: (row: BabyRecord) => boolean = () => true) {
  const own = [...labor.ungrouped, ...labor.timeline.flatMap(item => item.kind === "visit" ? item.privateChecks : [])]
    .filter(item => item.association.time_precision === "exact" && visiblePrivate(item.record)).map(item => item.record);
  if (!own.length) return undefined;
  const last = latestCheck([...steps, ...own].sort((a, b) => byInstant(a.occurred_at, b.occurred_at) || a.id.localeCompare(b.id)));
  return last && own.includes(last) ? last : undefined;
}
