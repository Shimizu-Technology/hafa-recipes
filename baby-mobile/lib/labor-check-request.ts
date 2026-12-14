import { removedFrom } from "./changes";
import { birthGrant, waitingForBirthGrant } from "./family-access";
import { isVisibleLaborArrival, resolveAuthorizedLaborChildScope } from "./labor-association";
import { effectiveLaborBootstrap } from "./labor-link-refresh";
import type { BabyRecord, CheckDetails, DeviceState, LaborPhase, RecordData } from "./models";
import { accessConfirmed } from "./spaces";

/**
 * A capable phone's private Check create, `POST /labor/checks` (#1114), built once when the check is queued.
 *
 * The body is the server's four create fields (`operation_id`, `event_timezone`, `record`, `association`) plus the
 * personal fence the phone saw: `personal_space_id`, `personal_generation` and, for a family child, the opaque
 * `membership_key` from bootstrap or changes. The record is the personal original: it never names the family child,
 * a visit, a file or a sharing link. Everything here is plain JSON, so a restart restores it unchanged.
 *
 * Retries send `body` exactly as built. A recheck never refreshes the key or generation, never edits the payload, and
 * holds the check when the membership it was queued under is gone, even if a newer one looks the same.
 */
export const laborCheckRequestVersion = 1 as const;

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const membershipKey = /^mk1_[0-9a-f]{64}$/;
// An instant needs its own offset. A bare local time would silently take the phone's zone.
const instant = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,3})?)?(Z|[+-]\d{2}:\d{2})$/;
const phases: ReadonlySet<string> = new Set<LaborPhase>(["pre_delivery", "delivery", "postpartum", "unclassified"]);
const checkNumbers = new Set(["dilation_cm", "dilation_to_cm", "effacement_pct", "station", "weight"]);
const provenances: ReadonlySet<string> = new Set(["caregiver_observation", "clinician_instruction"]);
const maxGeneration = 2 ** 31 - 1;

/** What the Check editor has explicitly chosen. Nothing here is defaulted: no zone, phase, precision or visit. */
export interface LaborCheckDraft {
  /** One per save, stable across every retry of it. */
  operationId: string;
  recordId: string;
  childId: string;
  /** The IANA zone the parent was in. Never the phone's current zone by default. */
  eventTimezone: string;
  /** An instant with its offset, such as `2026-12-13T14:30:00.000Z`. */
  occurredAt: string;
  title: string;
  body: string;
  check: CheckDetails;
  provenance?: NonNullable<RecordData["provenance"]>;
  phase: LaborPhase;
  /** The route accepts exact times only until every reader can show approximate ones. */
  timePrecision: "exact";
  /** A shared arrival's immutable record ID, or `null` for an ungrouped check. Never left undefined. */
  visitId: string | null;
}

export interface LaborCheckWire {
  operation_id: string;
  event_timezone: string;
  record: {
    id: string;
    kind: "journal";
    title: string;
    body: string;
    child_id: null;
    occurred_at: string;
    data: { birth_step: "check"; check: CheckDetails; just_me: true; provenance?: NonNullable<RecordData["provenance"]> };
  };
  association: {
    child_id: string;
    child_space_id: string;
    child_generation: number;
    visit_id: string | null;
    phase: LaborPhase;
    time_precision: "exact";
  };
  personal_space_id: string;
  personal_generation: number;
  /** Only for a family child. A personal child must not send one. */
  membership_key?: string;
}

export interface QueuedLaborCheck {
  version: typeof laborCheckRequestVersion;
  /** The child grant's version when queued. Later ordinary bumps under the same key are fine. */
  access_version: number;
  body: LaborCheckWire;
}

export type LaborCheckBuildRefusal =
  | "writes_unavailable"
  | "invalid"
  | "child_unavailable"
  | "visit_unavailable"
  | "membership_unresolved";

export type LaborCheckBuild = { ok: true; queued: QueuedLaborCheck } | { ok: false; reason: LaborCheckBuildRefusal };

/**
 * `ready`: send `body` as queued. `stale`: the queued membership, personal space or child is gone; hold it for the
 * parent and never resend under a fresh key. `unresolved`: this phone can't tell yet; wait for bootstrap or changes.
 */
export type LaborCheckRecheck =
  | { status: "ready" }
  | { status: "stale"; reason: "reset" | "rejoined" | "moved" | "child_unavailable" }
  | { status: "unresolved"; reason: "no_snapshot" | "membership_pending" | "writes_unavailable" }
  | { status: "invalid" };

type LaborCheckState = Pick<DeviceState, "bootstrap" | "changes" | "laborGrantFloor" | "removed">;

const isObject = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === "object" && !Array.isArray(value);
const isUuid = (value: unknown): value is string => typeof value === "string" && uuid.test(value);
const isGeneration = (value: unknown): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 1 && value <= maxGeneration;

/** A named IANA zone the phone can resolve. Rejects the server's refused aliases and fixed offsets. */
function canonicalZone(value: unknown): string | undefined {
  if (typeof value !== "string" || !value || value.length > 80) return undefined;
  if (value === "localtime" || value === "posixrules" || value.startsWith("posix/") || value.startsWith("right/")) {
    return undefined;
  }
  if (!/^[A-Za-z][A-Za-z0-9_+-]*(\/[A-Za-z0-9_+-]+)*$/.test(value)) return undefined;
  try {
    return new Intl.DateTimeFormat("en-US", { timeZone: value }).resolvedOptions().timeZone;
  } catch {
    return undefined;
  }
}

export function isEventTimezone(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const preferred = canonicalZone(value);
  // Intl may now prefer a different alias. Keep the spelling bound to the original request.
  // A case-only discrepancy still fails because the server's zone lookup is case-sensitive.
  return !!preferred && (preferred === value || preferred.toLowerCase() !== value.toLowerCase());
}

function validCheck(value: unknown): value is CheckDetails {
  if (!isObject(value)) return false;
  if (!Object.entries(value).every(([key, item]) =>
    key === "weight_unit" ? item === "lb" || item === "kg" : checkNumbers.has(key) && typeof item === "number" && Number.isFinite(item))) {
    return false;
  }
  const { dilation_cm: low, dilation_to_cm: high, station, effacement_pct, weight, weight_unit } = value as CheckDetails;
  const halfStep = (n: number) => n >= 0 && n <= 10 && Number.isInteger(n * 2);
  return (low === undefined || halfStep(low)) &&
    (high === undefined || (low !== undefined && halfStep(high) && high > low)) &&
    (station === undefined || (Number.isInteger(station) && Math.abs(station) <= 5)) &&
    (effacement_pct === undefined || (Number.isInteger(effacement_pct) && effacement_pct >= 0 && effacement_pct <= 100)) &&
    (weight === undefined ? weight_unit === undefined : weight > 0 && weight <= 1000 && weight_unit !== undefined);
}

const validText = (value: unknown, max: number, required: boolean): value is string =>
  typeof value === "string" && value.length <= max && !value.includes("\0") && (!required || !!value.trim());

function validInstant(value: unknown): value is string {
  if (typeof value !== "string" || !instant.test(value) || Number.isNaN(Date.parse(value))) return false;
  // Date.parse can roll an impossible day or 24:00 forward. Check the entered date before applying its offset.
  const day = value.slice(0, 10);
  const utcYear = new Date(value).getUTCFullYear();
  return utcYear >= 1 && utcYear <= 9999 && !day.startsWith("0000") && value.slice(11, 13) < "24" &&
    new Date(day + "T00:00:00Z").toISOString().slice(0, 10) === day;
}

function validDraft(draft: LaborCheckDraft) {
  return isObject(draft) && isUuid(draft.operationId) && isUuid(draft.recordId) && isUuid(draft.childId) &&
    validInstant(draft.occurredAt) &&
    validText(draft.title, 240, true) && validText(draft.body, 100000, false) && validCheck(draft.check) &&
    (draft.provenance === undefined || provenances.has(draft.provenance)) &&
    phases.has(draft.phase) && draft.timePrecision === "exact" &&
    (draft.visitId === null || (isUuid(draft.visitId) && draft.visitId.toLowerCase() !== draft.recordId.toLowerCase()));
}

/**
 * Build the queued request from the effective bootstrap at queue time. `records` are this phone's visible rows, used
 * only to confirm a chosen visit is a live arrival for this child. Refuses rather than guessing anything missing.
 */
export function buildLaborCheckRequest(
  state: LaborCheckState,
  draft: LaborCheckDraft,
  records: readonly BabyRecord[],
): LaborCheckBuild {
  if (state.bootstrap?.labor_writes_available !== true) return { ok: false, reason: "writes_unavailable" };
  const zone = canonicalZone(draft?.eventTimezone);
  if (!zone || !validDraft(draft)) return { ok: false, reason: "invalid" };
  const effective = effectiveLaborBootstrap(state.bootstrap, state.changes, state.laborGrantFloor);
  const scope = resolveAuthorizedLaborChildScope(effective, draft.childId);
  if (!scope || !isUuid(scope.childSpaceId) || !isUuid(scope.personalSpaceId) ||
      !isGeneration(scope.childGeneration) || !isGeneration(scope.personalGeneration)) {
    return { ok: false, reason: "child_unavailable" };
  }
  if (draft.visitId !== null) {
    const arrival = records.find(record => record.id === draft.visitId);
    if (!arrival || !isVisibleLaborArrival(arrival, scope)) return { ok: false, reason: "visit_unavailable" };
  }
  let key: string | undefined;
  if (scope.isFamilyChild) {
    const grant = birthGrant(state as DeviceState, scope.childSpaceId);
    if (waitingForBirthGrant(state as DeviceState, scope.childSpaceId) ||
        typeof grant !== "string" || !membershipKey.test(grant)) {
      return { ok: false, reason: "membership_unresolved" };
    }
    key = grant;
  }
  const data: LaborCheckWire["record"]["data"] = { birth_step: "check", check: { ...draft.check }, just_me: true };
  if (draft.provenance !== undefined) data.provenance = draft.provenance;
  const body: LaborCheckWire = {
    operation_id: draft.operationId,
    event_timezone: zone,
    record: {
      id: draft.recordId,
      kind: "journal",
      title: draft.title,
      body: draft.body,
      child_id: null,
      occurred_at: new Date(draft.occurredAt).toISOString(),
      data,
    },
    association: {
      child_id: draft.childId,
      child_space_id: scope.childSpaceId,
      child_generation: scope.childGeneration,
      visit_id: draft.visitId,
      phase: draft.phase,
      time_precision: "exact",
    },
    personal_space_id: scope.personalSpaceId,
    personal_generation: scope.personalGeneration,
  };
  if (key !== undefined) body.membership_key = key;
  return { ok: true, queued: { version: laborCheckRequestVersion, access_version: scope.childAccessVersion, body } };
}

/** Runtime shape check for a queued request restored from storage. Anything unexpected is not sent. */
export function isQueuedLaborCheck(value: unknown): value is QueuedLaborCheck {
  if (!isObject(value) || Object.keys(value).sort().join() !== "access_version,body,version" ||
      value.version !== laborCheckRequestVersion || !isGeneration(value.access_version)) {
    return false;
  }
  const body = value.body;
  if (!isObject(body)) return false;
  const fields = Object.keys(body).filter(name => name !== "membership_key").sort().join();
  if (fields !== "association,event_timezone,operation_id,personal_generation,personal_space_id,record") return false;
  if ("membership_key" in body && (typeof body.membership_key !== "string" || !membershipKey.test(body.membership_key))) {
    return false;
  }
  const { record, association } = body;
  if (!isObject(record) || !isObject(association) || !isObject(record.data)) return false;
  const data = record.data;
  const dataFields = Object.keys(data).sort().join();
  if (dataFields !== "birth_step,check,just_me" && dataFields !== "birth_step,check,just_me,provenance") return false;
  if (Object.keys(record).sort().join() !== "body,child_id,data,id,kind,occurred_at,title") return false;
  if (Object.keys(association).sort().join() !== "child_generation,child_id,child_space_id,phase,time_precision,visit_id") {
    return false;
  }
  return isUuid(body.operation_id) && isEventTimezone(body.event_timezone) &&
    isUuid(body.personal_space_id) && isGeneration(body.personal_generation) &&
    isUuid(record.id) && record.kind === "journal" && record.child_id === null &&
    validText(record.title, 240, true) && validText(record.body, 100000, false) && validInstant(record.occurred_at) &&
    data.birth_step === "check" && data.just_me === true && validCheck(data.check) &&
    (data.provenance === undefined || (typeof data.provenance === "string" && provenances.has(data.provenance))) &&
    isUuid(association.child_id) && isUuid(association.child_space_id) && isGeneration(association.child_generation) &&
    (association.visit_id === null || (isUuid(association.visit_id) && association.visit_id.toLowerCase() !== record.id.toLowerCase())) &&
    typeof association.phase === "string" && phases.has(association.phase) && association.time_precision === "exact";
}

/**
 * Before each send, confirm the membership the check was queued under is still this phone's. Read-only: it never
 * returns a new key, generation or body, so a retry always sends `queued.body` as it was built.
 */
export function recheckLaborCheckRequest(state: LaborCheckState, queued: unknown): LaborCheckRecheck {
  if (!isQueuedLaborCheck(queued)) return { status: "invalid" };
  const { body } = queued;
  const bootstrap = state.bootstrap;
  if (!bootstrap || !accessConfirmed(bootstrap)) return { status: "unresolved", reason: "no_snapshot" };
  // An erase or re-enrolment replaces the personal space or its generation. The old check never follows.
  if (bootstrap.active === false || bootstrap.personal_space_id !== body.personal_space_id ||
      bootstrap.generation !== body.personal_generation) {
    return { status: "stale", reason: "reset" };
  }
  const effective = effectiveLaborBootstrap(bootstrap, state.changes, state.laborGrantFloor);
  const scope = resolveAuthorizedLaborChildScope(effective, body.association.child_id);
  const { child_space_id: space, child_id: child, child_generation: generation } = body.association;
  const { resync, more, moreSpaces } = state.changes ?? {};
  const paging = resync?.includes(space) || (more && (!moreSpaces || moreSpaces.includes(space)));
  const grant = effective?.spaces?.find(item => item.id === space);
  if (!scope && paging && grant?.role === "parent" && grant.generation === generation &&
      !effective?.children.some(item => item.id === child) && !removedFrom(state, space, child) &&
      !state.removed?.includes(child)) {
    const key = birthGrant(state as DeviceState, space);
    if (body.membership_key && typeof key === "string" && key !== body.membership_key) {
      return { status: "stale", reason: "rejoined" };
    }
    return { status: "unresolved", reason: "no_snapshot" };
  }
  if (!scope || scope.personalSpaceId !== body.personal_space_id ||
      scope.personalGeneration !== body.personal_generation) {
    return { status: "stale", reason: "child_unavailable" };
  }
  if (scope.childSpaceId !== body.association.child_space_id ||
      scope.childGeneration !== body.association.child_generation ||
      scope.isFamilyChild !== (body.membership_key !== undefined)) {
    return { status: "stale", reason: "moved" };
  }
  const eligible = bootstrap.labor_writes_available === true
    ? { status: "ready" } as const
    : { status: "unresolved", reason: "writes_unavailable" } as const;
  if (!scope.isFamilyChild) return eligible;
  if (waitingForBirthGrant(state as DeviceState, scope.childSpaceId)) {
    return { status: "unresolved", reason: "membership_pending" };
  }
  const current = birthGrant(state as DeviceState, scope.childSpaceId);
  // A bare version means no key is known at the newest version yet. Never send the old key on a guess.
  if (typeof current !== "string") return { status: "unresolved", reason: "membership_pending" };
  return current === body.membership_key ? eligible : { status: "stale", reason: "rejoined" };
}
