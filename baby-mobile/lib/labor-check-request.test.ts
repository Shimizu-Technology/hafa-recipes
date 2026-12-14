import { describe, expect, it } from "vitest";
import {
  buildLaborCheckRequest,
  isEventTimezone,
  isQueuedLaborCheck,
  recheckLaborCheckRequest,
  type LaborCheckDraft,
  type QueuedLaborCheck,
} from "./labor-check-request";
import { emptyState, optimisticRecord, type BabyRecord, type Bootstrap, type DeviceState } from "./models";

// Synthetic identities only.
const personalId = "00000000-0000-4000-8000-000000000001";
const familyId = "00000000-0000-4000-8000-000000000002";
const familyChildId = "00000000-0000-4000-8000-000000000003";
const ownChildId = "00000000-0000-4000-8000-000000000004";
const arrivalId = "00000000-0000-4000-8000-000000000005";
const recordId = "00000000-0000-4000-8000-000000000006";
const operationId = "00000000-0000-4000-8000-000000000007";
const key = `mk1_${"a".repeat(64)}`;
const rejoinedKey = `mk1_${"b".repeat(64)}`;

const personal = { id: personalId, kind: "personal", role: "parent", generation: 1, access_version: 1 } as const;
const family = { id: familyId, kind: "family", role: "parent", generation: 2, access_version: 3, membership_key: key } as const;

function phone(patch: Partial<Bootstrap> = {}, extra: Partial<DeviceState> = {}): DeviceState {
  return {
    ...emptyState(),
    bootstrap: {
      generation: 1, personal_space_id: personalId, active: true, ai_available: false, labor_writes_available: true,
      profile: { display_name: "", timezone: "UTC", ai_consent: false },
      spaces: [personal, family],
      children: [
        { id: familyChildId, name: "Synthetic baby", revision: 1, space_id: familyId, generation: 2 },
        { id: ownChildId, name: "Synthetic own baby", revision: 1, space_id: personalId, generation: 1 },
      ],
      ...patch,
    },
    ...extra,
  };
}

const arrival: BabyRecord = {
  ...optimisticRecord({
    id: arrivalId, kind: "journal", title: "Checked in", body: "", child_id: familyChildId,
    occurred_at: "2026-12-13T13:00:00.000Z", data: { birth_step: "checked_in" },
  }),
  space_id: familyId, generation: 2,
};

// 00:30 on Dec 14 in Guam is still Dec 13 in UTC.
const draft = (patch: Partial<LaborCheckDraft> = {}): LaborCheckDraft => ({
  operationId, recordId, childId: familyChildId, eventTimezone: "Pacific/Guam",
  occurredAt: "2026-12-14T00:30:00+10:00", title: "Check", body: "Synthetic private note",
  check: { dilation_cm: 4 }, phase: "pre_delivery", timePrecision: "exact", visitId: arrivalId, ...patch,
});

function built(state = phone(), input = draft(), records: BabyRecord[] = [arrival]): QueuedLaborCheck {
  const result = buildLaborCheckRequest(state, input, records);
  if (!result.ok) throw new Error(result.reason);
  return result.queued;
}

function deepFreeze<T>(value: T): T {
  if (value && typeof value === "object") {
    Object.values(value).forEach(deepFreeze);
    Object.freeze(value);
  }
  return value;
}

describe("buildLaborCheckRequest", () => {
  it("builds the exact family wire shape across Guam midnight with the queue-time membership key", () => {
    const queued = built();
    expect(queued).toEqual({
      version: 1,
      access_version: 3,
      body: {
        operation_id: operationId,
        event_timezone: "Pacific/Guam",
        record: {
          id: recordId, kind: "journal", title: "Check", body: "Synthetic private note", child_id: null,
          occurred_at: "2026-12-13T14:30:00.000Z",
          data: { birth_step: "check", check: { dilation_cm: 4 }, just_me: true },
        },
        association: {
          child_id: familyChildId, child_space_id: familyId, child_generation: 2,
          visit_id: arrivalId, phase: "pre_delivery", time_precision: "exact",
        },
        personal_space_id: personalId,
        personal_generation: 1,
        membership_key: key,
      },
    });
    // The personal original never names the family child, space or visit.
    expect(JSON.stringify(queued.body.record)).not.toMatch(new RegExp(`${familyChildId}|${familyId}|${arrivalId}`));
  });

  it("sends no membership key for a personal child and keeps an explicit ungrouped visit", () => {
    const queued = built(phone(), draft({ childId: ownChildId, visitId: null, provenance: "clinician_instruction" }), []);
    expect("membership_key" in queued.body).toBe(false);
    expect(queued.body.association).toMatchObject({ child_space_id: personalId, child_generation: 1, visit_id: null });
    expect(queued.body.record.data).toEqual({
      birth_step: "check", check: { dilation_cm: 4 }, just_me: true, provenance: "clinician_instruction",
    });
  });

  it("captures the newest key from changes rather than an older bootstrap key", () => {
    const state = phone({}, { changes: { cursor: {}, access: { [familyId]: 4 }, memberships: { [familyId]: rejoinedKey } } });
    const queued = built(state);
    expect(queued.body.membership_key).toBe(rejoinedKey);
    expect(queued.access_version).toBe(4);
  });

  it("copies the check details so a later editor change can't alter the queued payload", () => {
    const input = draft();
    const queued = built(phone(), input);
    input.check.dilation_cm = 9;
    expect(queued.body.record.data.check).toEqual({ dilation_cm: 4 });
  });

  it.each([
    ["missing timezone", { eventTimezone: "" }],
    ["refused alias", { eventTimezone: "localtime" }],
    ["posix alias", { eventTimezone: "posix/Pacific/Guam" }],
    ["unknown zone", { eventTimezone: "Pacific/Nowhere" }],
    ["local time without offset", { occurredAt: "2026-12-14T00:30:00" }],
    ["calendar rollover", { occurredAt: "2026-02-30T10:10:00Z" }],
    ["next day rollover", { occurredAt: "2026-02-28T24:00:00Z" }],
    ["lost precision", { occurredAt: "2026-02-28T10:10:00.123456Z" }],
    ["reversed range", { check: { dilation_cm: 5, dilation_to_cm: 4 } }],
    ["missing lower", { check: { dilation_to_cm: 4 } }],
    ["quarter step", { check: { dilation_cm: 4.25 } }],
    ["over maximum", { check: { dilation_cm: 11 } }],
    ["fractional station", { check: { station: 1.5 } }],
    ["effacement out of range", { check: { effacement_pct: 101 } }],
    ["missing unit", { check: { weight: 80 } }],
    ["date only", { occurredAt: "2026-12-14" }],
    ["approximate precision", { timePrecision: "approximate" }],
    ["unknown phase", { phase: "labor" }],
    ["undefined visit choice", { visitId: undefined }],
    ["self visit", { visitId: recordId }],
    ["non-uuid operation", { operationId: "op-1" }],
    ["blank title", { title: "  " }],
    ["NUL in body", { body: "a\0b" }],
    ["file link in check", { check: { attachment_ids: ["x"] } }],
    ["non-finite reading", { check: { dilation_cm: Number.NaN } }],
    ["unknown provenance", { provenance: "partner" }],
  ])("refuses an invalid draft (%s)", (_label, patch) => {
    const result = buildLaborCheckRequest(phone(), draft(patch as Partial<LaborCheckDraft>), [arrival]);
    expect(result).toEqual({ ok: false, reason: "invalid" });
  });

  it("refuses when the server hasn't advertised private writes", () => {
    expect(buildLaborCheckRequest(phone({ labor_writes_available: undefined }), draft(), [arrival]))
      .toEqual({ ok: false, reason: "writes_unavailable" });
  });

  it.each([
    ["caregiver grant", phone({ spaces: [personal, { ...family, role: "caregiver" }] })],
    ["child generation mismatch", phone({ spaces: [personal, { ...family, generation: 3 }] })],
    ["inactive account", phone({ active: false })],
  ])("refuses a child without a live parent grant (%s)", (_label, state) => {
    expect(buildLaborCheckRequest(state, draft(), [arrival])).toEqual({ ok: false, reason: "child_unavailable" });
  });

  it.each([
    ["not loaded", []],
    ["private arrival", [{ ...arrival, data: { ...arrival.data, just_me: true } }]],
    ["another child's arrival", [{ ...arrival, child_id: ownChildId }]],
    ["not an arrival", [{ ...arrival, data: { birth_step: "check" as const } }]],
  ])("never invents or substitutes a visit (%s)", (_label, records) => {
    expect(buildLaborCheckRequest(phone(), draft(), records as BabyRecord[]))
      .toEqual({ ok: false, reason: "visit_unavailable" });
  });

  it("waits for a membership key instead of falling back to the version or a shared write", () => {
    const noKey = phone({ spaces: [personal, { ...family, membership_key: undefined }] });
    expect(buildLaborCheckRequest(noKey, draft(), [arrival])).toEqual({ ok: false, reason: "membership_unresolved" });
    const bumped = phone({}, { changes: { cursor: {}, access: { [familyId]: 4 } } });
    expect(buildLaborCheckRequest(bumped, draft(), [arrival])).toEqual({ ok: false, reason: "membership_unresolved" });
  });
});

describe("recheckLaborCheckRequest", () => {
  it("survives a restart as plain JSON and rechecks without changing the payload", () => {
    const queued = built();
    const restored = deepFreeze(JSON.parse(JSON.stringify(queued)));
    expect(restored).toEqual(queued);
    expect(isQueuedLaborCheck(restored)).toBe(true);
    expect(recheckLaborCheckRequest(phone(), restored)).toEqual({ status: "ready" });
    expect(restored).toEqual(queued);
  });

  it("normalizes Guam case at queue time and refuses a changed spelling at restore", () => {
    const queued = built(phone(), draft({ eventTimezone: "pacific/guam" }));
    expect(queued.body.event_timezone).toBe("Pacific/Guam");
    queued.body.event_timezone = "pacific/guam";
    expect(recheckLaborCheckRequest(phone(), queued)).toEqual({ status: "invalid" });
  });

  it("preserves an older valid IANA spelling after the runtime changes its preferred alias", () => {
    const queued = built();
    const preferred = new Intl.DateTimeFormat("en-US", { timeZone: "Europe/Kyiv" }).resolvedOptions().timeZone;
    const alias = preferred === "Europe/Kyiv" ? "Europe/Kiev" : "Europe/Kyiv";
    queued.body.event_timezone = alias;
    expect(recheckLaborCheckRequest(phone(), deepFreeze(queued))).toEqual({ status: "ready" });
    expect(queued.body.event_timezone).toBe(alias);
  });

  it("refuses a self-visit regardless of UUID case on build and restore", () => {
    const id = "abcdef00-0000-4000-8000-000000000006";
    const visitId = id.toUpperCase();
    expect(buildLaborCheckRequest(phone(), draft({ recordId: id, visitId }), [{ ...arrival, id: visitId }]))
      .toEqual({ ok: false, reason: "invalid" });
    const queued = built();
    queued.body.record.id = id;
    queued.body.association.visit_id = visitId;
    expect(recheckLaborCheckRequest(phone(), queued)).toEqual({ status: "invalid" });
  });

  it("waits for the child across a partial reset of the same grant", () => {
    const queued = deepFreeze(built());
    const changes = { cursor: {}, access: { [familyId]: 4 }, memberships: { [familyId]: key } };
    const partial = phone({ children: [] }, { changes: { ...changes, resync: [familyId] } });
    expect(recheckLaborCheckRequest(partial, queued)).toEqual({ status: "unresolved", reason: "no_snapshot" });
    expect(recheckLaborCheckRequest(phone({}, { changes }), queued)).toEqual({ status: "ready" });
    expect(recheckLaborCheckRequest({ ...partial, removed: [familyId + ":" + familyChildId] }, queued).status).toBe("stale");
    expect(recheckLaborCheckRequest(phone({ children: [] }, { changes: { ...changes, more: true,
      moreSpaces: [personalId] } }), queued).status).toBe("stale");
  });

  it("waits through a write pause without changing the queued request", () => {
    const queued = deepFreeze(built());
    expect(recheckLaborCheckRequest(phone({ labor_writes_available: false }), queued))
      .toEqual({ status: "unresolved", reason: "writes_unavailable" });
    expect(recheckLaborCheckRequest(phone(), queued)).toEqual({ status: "ready" });
  });

  it("stays ready after an ordinary access_version bump that keeps the same key", () => {
    const queued = deepFreeze(built());
    const state = phone({}, { changes: { cursor: {}, access: { [familyId]: 7 }, memberships: { [familyId]: key } } });
    expect(recheckLaborCheckRequest(state, queued)).toEqual({ status: "ready" });
    expect(queued.body.membership_key).toBe(key);
    expect(queued.access_version).toBe(3);
  });

  it("is unresolved, not stale, while a newer version has no key yet", () => {
    const queued = built();
    const bumped = phone({}, { changes: { cursor: {}, access: { [familyId]: 4 } } });
    expect(recheckLaborCheckRequest(bumped, queued)).toEqual({ status: "unresolved", reason: "membership_pending" });
    const floor = phone({}, { laborGrantFloor: { [familyId]: { generation: 2, version: 9 } } });
    expect(recheckLaborCheckRequest(floor, queued)).toEqual({ status: "unresolved", reason: "membership_pending" });
    expect(recheckLaborCheckRequest({ bootstrap: undefined }, queued)).toEqual({ status: "unresolved", reason: "no_snapshot" });
  });

  it("holds a check queued before a same-generation rejoin and never adopts the new key", () => {
    const queued = deepFreeze(built());
    const rejoined = phone({ spaces: [personal, { ...family, access_version: 5, membership_key: rejoinedKey }] });
    expect(recheckLaborCheckRequest(rejoined, queued)).toEqual({ status: "stale", reason: "rejoined" });
    expect(queued.body.membership_key).toBe(key);
  });

  it.each([
    ["Baby erase", phone({ generation: 2, spaces: [{ ...personal, generation: 2 }, family] })],
    ["new personal space", phone({ personal_space_id: "00000000-0000-4000-8000-000000000009" })],
    ["account inactive", phone({ active: false })],
  ])("holds after %s", (_label, state) => {
    expect(recheckLaborCheckRequest(state, built())).toEqual({ status: "stale", reason: "reset" });
  });

  it("holds after demotion, child loss or a family generation change", () => {
    const queued = built();
    expect(recheckLaborCheckRequest(phone({ spaces: [personal, { ...family, role: "caregiver" }] }), queued))
      .toEqual({ status: "stale", reason: "child_unavailable" });
    expect(recheckLaborCheckRequest(phone({ children: [] }), queued))
      .toEqual({ status: "stale", reason: "child_unavailable" });
    const moved = phone({
      spaces: [personal, { ...family, generation: 3 }],
      children: [{ id: familyChildId, name: "Synthetic baby", revision: 2, space_id: familyId, generation: 3 }],
    });
    expect(recheckLaborCheckRequest(moved, queued)).toEqual({ status: "stale", reason: "moved" });
  });

  it("keeps a personal check ready without any membership key", () => {
    const queued = built(phone(), draft({ childId: ownChildId, visitId: null }), []);
    expect(recheckLaborCheckRequest(phone(), queued)).toEqual({ status: "ready" });
  });

  it.each([
    ["extra body field", (q: any) => { q.body.child_id = familyChildId; }],
    ["child on record", (q: any) => { q.body.record.child_id = familyChildId; }],
    ["malformed key", (q: any) => { q.body.membership_key = "mk1_short"; }],
    ["approximate time", (q: any) => { q.body.association.time_precision = "approximate"; }],
    ["shared record", (q: any) => { q.body.record.data.just_me = false; }],
    ["file on record", (q: any) => { q.body.record.data.attachment_ids = []; }],
    ["unknown version", (q: any) => { q.version = 2; }],
    ["extra queue field", (q: any) => { q.grant = 4; }],
    ["key removed from a family check", (q: any) => { delete q.body.membership_key; }],
  ])("refuses a tampered or unknown restored request (%s)", (label, tamper) => {
    const copy = JSON.parse(JSON.stringify(built()));
    tamper(copy);
    const expected = label === "key removed from a family check"
      ? { status: "stale", reason: "moved" }
      : { status: "invalid" };
    expect(recheckLaborCheckRequest(phone(), copy)).toEqual(expected);
  });
});

it("accepts named IANA zones only", () => {
  expect(isEventTimezone("Pacific/Guam")).toBe(true);
  expect(isEventTimezone("UTC")).toBe(true);
  for (const zone of ["", "right/UTC", "posixrules", "+10:00", "Pacific/Guam/../x", 10]) {
    expect(isEventTimezone(zone)).toBe(false);
  }
});
