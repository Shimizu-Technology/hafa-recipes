import { describe, it, expect } from "vitest";
import { createBabyApi } from "./api";
import { unavailableMessage } from "./spaces";
import { legacyBirthChains, legacyPrivateStep, legacyRetryErrors } from "./labor-legacy-chain";
import { addMutation, inheritedFiles, pendingRecords, privateBabyMessage } from "./outbox";
import type { BabyRecord, Bootstrap, DeviceState, Mutation, RecordData, RecordWrite } from "./models";

// Synthetic fixtures only (#1114): no real people, children or records.
const personal = "space-personal-synth", family = "space-family-synth", baby = "child-family-synth";
const bootstrap = (extra: Partial<Bootstrap> = {}, role: "parent" | "caregiver" = "parent", generation = 2): Bootstrap => ({
  generation: 3, active: true, personal_space_id: personal, ai_available: false,
  profile: { display_name: "Parent Synth", timezone: "UTC", ai_consent: false },
  spaces: [
    { id: personal, kind: "personal", role: "parent", generation: 3, access_version: 1 },
    { id: family, kind: "family", role, generation, access_version: 4 },
  ],
  children: [{ id: baby, name: "Synth", revision: 1, due_date: "2026-12-20", birth_date: null, space_id: family }],
  ...extra,
} as Bootstrap);
const empty = (b: Bootstrap = bootstrap()): DeviceState =>
  ({ bootstrap: b, records: [], outbox: [], drafts: {}, fileUploads: {}, imports: [], selectedChild: null });

let n = 0;
const uuid = () => `synth-${++n}`;
/** Build 85's `useBirthDayLog`: `stepWrite` in the baby's family space, queued at the account's generation. */
function log(state: DeviceState, step: NonNullable<RecordData["birth_step"]>, title: string, extra: { body?: string; data?: Partial<RecordData> } = {}) {
  const record: RecordWrite = {
    id: uuid(), kind: "journal", title, body: extra.body ?? "", child_id: baby, occurred_at: "2026-12-01T10:00:00.000Z",
    data: { birth_step: step, ...(step === "other" && title === "Water broke" ? { water: {} } : {}), ...(step === "check" ? { check: {} } : {}),
      ...(step === "sent_home" ? { sent_home: {} } : {}), ...extra.data },
    space_id: family,
  };
  return { id: record.id, state: addMutation(state, { id: uuid(), generation: 3, type: "save", record, files: [], space_id: family }) };
}
/** Build 85's `amendCare`: the pending copy plus the change, with files still waiting to upload. */
function amend(state: DeviceState, id: string, change: (record: BabyRecord) => Partial<BabyRecord>) {
  const record = pendingRecords(state).find((row) => row.id === id)!;
  return addMutation(state, { id: uuid(), generation: 3, type: "save", record: { ...record, ...change(record) }, files: inheritedFiles(state, id) });
}
/** Build 85's `undoSaved` and `deleteWithUndo`: a delete at the pending copy's revision, optionally held for Undo. */
function remove(state: DeviceState, id: string, hold_until?: string) {
  const record = pendingRecords(state).find((row) => row.id === id)!;
  return addMutation(state, { id: uuid(), generation: 3, type: "delete", record: { ...record, created_at: "", updated_at: "", revision: 0 }, ...(hold_until ? { hold_until } : {}) });
}
const refuse = (state: DeviceState, at: number, error: string, conflict = false): DeviceState =>
  ({ ...state, outbox: state.outbox.map((m, index) => (index === at ? { ...m, error, conflict } as Mutation : m)) });
/** The message a Build 85 phone keeps for a refused save, from the real client. */
async function stored(status: number, detail: string) {
  const answer = (url: string) => url.endsWith("/bootstrap") ? Response.json(bootstrap()) : Response.json({ detail }, { status });
  const api = createBabyApi("https://service.example", async () => "token", () => true, async (url) => answer(String(url)), () => bootstrap());
  return api.save({ id: "rec-synth", kind: "journal", title: "Check", body: "", child_id: baby, occurred_at: "2026-12-01T10:00:00Z", data: { birth_step: "check", check: {} } },
    { generation: 2, space_id: family }).then(() => "", (e: Error) => e.message);
}

function capturedChains(state: DeviceState, options: Parameters<typeof legacyBirthChains>[1] = {}) {
  return legacyBirthChains(state, { personalGeneration: 3, ...options });
}

describe("legacy private birth step chains (#1114)", () => {
  it("names each private-default step the way the API does and leaves plain shared logistics alone", () => {
    const row = (step: RecordData["birth_step"], title: string, body = "", data: Partial<RecordData> = {}) =>
      ({ kind: "journal" as const, title, body, data: { birth_step: step, ...data } });
    expect(legacyPrivateStep(row("check", "Check", "", { check: {} }))).toBe("check");
    expect(legacyPrivateStep(row("sent_home", "Sent home", "", { sent_home: {} }))).toBe("sent_home");
    expect(legacyPrivateStep(row("labor", "Labor started"))).toBe("labor");
    expect(legacyPrivateStep(row("other", "Epidural"))).toBe("other");
    expect(legacyPrivateStep(row("other", "Water broke", "", { water: {} }))).toBe("water");
    expect(legacyPrivateStep(row("checked_in", "Checked in", "", { water: { color: "clear" } } as Partial<RecordData>))).toBe("water");
    expect(legacyPrivateStep(row("left_home", "Left for the hospital"))).toBeNull();
    expect(legacyPrivateStep(row("admitted", "Staying (admitted)", "", { attachment_ids: [], just_me: false }))).toBeNull();
    expect(legacyPrivateStep(row("checked_in", "Checked in", "Room 4"))).toBe("checked_in");
    expect(legacyPrivateStep(row("admitted", "Admitted early"))).toBe("admitted");
    expect(legacyPrivateStep({ kind: "diaper", title: "Diaper", body: "", data: {} })).toBeNull();
    expect(legacyPrivateStep(row(undefined, "Journal note", "Synthetic"))).toBeNull();
  });

  it("finds offline creates for each step, including empty Sent home and mixed logistics, as the same queued objects", () => {
    let state = empty();
    for (const [step, title, body] of [["check", "Check"], ["other", "Water broke"], ["labor", "Labor started"], ["other", "Epidural"],
      ["sent_home", "Sent home"], ["checked_in", "Checked in", "Synthetic triage note"], ["left_home", "Left for the hospital"]] as const)
      state = log(state, step, title, { body }).state;
    const before = state.outbox, chains = capturedChains(state);
    expect(chains.map((chain) => chain.step)).toEqual(["check", "water", "labor", "other", "sent_home", "checked_in"]);
    chains.forEach((chain, at) => {
      expect(chain.mutations).toEqual([before[at]]);
      expect(chain.mutations[0]).toBe(before[at]);
      expect(chain).toMatchObject({ space_id: family, generation: 2, child_id: baby, deleted: false, needs_retry: false, status: "capability", holds: [] });
    });
    expect(state.outbox).toBe(before);
    expect(capturedChains(state, { canWrite: ({ space_id, generation }) => space_id === family && generation === 2 }).every((chain) => chain.status === "ready")).toBe(true);
  });

  it("keeps queued edits and an Undo delete in order with their revisions, and waits while Undo shows", () => {
    let { id, state } = log(empty(), "check", "Check");
    state = amend(state, id, (row) => ({ body: "Synthetic note" }));
    state = amend(state, id, (row) => ({ data: { ...row.data, check: { dilation_cm: 4 } } }));
    const edited = state.outbox;
    const [chain] = capturedChains(state);
    expect(chain.mutations).toEqual(edited);
    expect(chain.mutations.map((m) => m.type === "save" ? m.record.revision : -1)).toEqual([undefined, 0, 0]);
    const undo = remove(state, id, new Date(Date.now() + 60_000).toISOString());
    expect(capturedChains(undo)[0]).toMatchObject({ status: "undo", deleted: true });
    const done = capturedChains(remove(state, id), { canWrite: () => true })[0];
    expect(done).toMatchObject({ status: "ready", deleted: true, holds: [] });
    expect(done.mutations.slice(0, 3)).toEqual(edited);
  });

  it("marks a refused create for manual Retry and never treats unrelated refusals as safe", async () => {
    const refusal = await stored(503, "Update Baby to save this private birth-day step, then retry."),
      paused = await stored(503, "Private birth-day steps aren't available yet. Retry later.");
    expect(legacyRetryErrors.has(refusal) && legacyRetryErrors.has(paused)).toBe(true);
    expect(legacyRetryErrors.has("Birth day access changed. Retry this save after syncing.")).toBe(true);
    let { id, state } = log(empty(), "sent_home", "Sent home");
    state = amend(refuse(state, 0, refusal), id, (row) => ({ body: "Synthetic instructions" }));
    expect(capturedChains(state)[0]).toMatchObject({ needs_retry: true, status: "capability", holds: [] });
    expect(capturedChains(state, { canWrite: () => true })[0].status).toBe("retry");
    expect(state.outbox[0].error).toBe(refusal);

    const conflict = await stored(409, "This save identity was already used with different content"),
      unavailable = await stored(404, "Item unavailable"), invalid = await stored(422, "Update Baby to change the baby on this birth-day step");
    expect(unavailable).toBe(unavailableMessage);
    for (const [error, hold, flag] of [[conflict, "conflict", true], [unavailable, "error", false], [invalid, "error", false],
      [privateBabyMessage, "review", false], ["Couldn’t verify your sign-in. Sign in again or wait for sync to retry.", "error", false]] as const)
      expect(capturedChains(refuse(log(empty(), "check", "Check").state, 0, error, flag))[0]).toMatchObject({ status: "hold", holds: [hold] });
  });

  it("never treats fresh family access as proof of the original personal generation", () => {
    const { state } = log(empty(), "check", "Check");
    const canWrite = () => true;
    for (const generation of [3, 4]) {
      const current = { ...state, bootstrap: bootstrap({ generation }) };
      expect(legacyBirthChains(current, { canWrite })[0]).toMatchObject({ status: "hold", holds: ["personal_reset"] });
    }
    expect(capturedChains(state, { canWrite })[0].status).toBe("ready");
  });

  it("holds a chain when its family, generation, role, baby, personal space or entry changed", () => {
    const { id, state } = log(empty(), "labor", "Labor started");
    const holds = (next: Partial<DeviceState>, options = {}) => capturedChains({ ...state, ...next }, options)[0].holds;
    expect(holds({ bootstrap: bootstrap({}, "parent", 5) })).toEqual(["stale_generation"]);
    expect(holds({ bootstrap: bootstrap({}, "caregiver") })).toEqual(["not_parent"]);
    expect(holds({ bootstrap: bootstrap({ spaces: bootstrap().spaces!.slice(0, 1) }) })).toEqual(["family_lost"]);
    expect(holds({ bootstrap: bootstrap({ children: [] }) })).toEqual(["child_lost"]);
    expect(holds({ bootstrap: bootstrap({ generation: 4 }) }, { personalGeneration: 3 })).toEqual(["personal_reset"]);
    expect(holds({ bootstrap: bootstrap({ active: false }) })).toEqual(["personal_reset"]);
    expect(holds({ removed: [id] })).toEqual(["erased"]);
    expect(holds({ outbox: state.outbox.map((m) => ({ ...m, left_space: family })) })).toEqual(["left_family"]);
    expect(holds({ outbox: state.outbox.map((m) => ({ ...m, localOnly: true })) })).toEqual(["kept_on_phone"]);
    expect(holds({}, { personalGeneration: 3 })).toEqual([]);
  });

  it("honors scoped removals only in the affected space", () => {
    const { state, id } = log(empty(), "check", "Check");
    const grant = { canWrite: () => true };
    expect(capturedChains({ ...state, removed: [`${family}:${id}`] }, grant)[0].holds).toContain("erased");
    expect(capturedChains({ ...state, removed: [`${family}:${baby}`] }, grant)[0].holds).toContain("child_lost");
    expect(capturedChains({ ...state, removed: [`unrelated:${id}`] }, grant)[0].status).toBe("ready");
  });

  it("holds the remaining revision-zero edit after a 410 removes the create", () => {
    const { state, id } = log(empty(), "check", "Check");
    const tail = amend(state, id, () => ({ body: "Synthetic edit" })).outbox.slice(1);
    expect(capturedChains({ ...state, outbox: tail }, { canWrite: () => true })[0].holds).toContain("ambiguous");
  });

  it("holds a Journal draft that missed an intervening Birth day change", () => {
    const { state, id } = log(empty(), "check", "Check");
    const edited = amend(state, id, row => ({ data: { ...row.data, check: { dilation_cm: 4 } } }));
    const stale = amend(state, id, () => ({ body: "Synthetic older draft" })).outbox[1];
    const outbox = [...edited.outbox, stale];
    expect(capturedChains({ ...edited, outbox }, { canWrite: () => true })[0].holds).toContain("ambiguous");
  });

  it("holds a Journal edit saved after a 410 emptied its base and removed its revision", () => {
    const { state } = log(empty(), "check", "Check");
    const create = state.outbox[0] as Extract<Mutation, { type: "save" }>;
    // Journal copies the pending row with its display timestamps, omitting a zero revision.
    const { revision: _, ...row } = pendingRecords(state)[0];
    const draft = { ...create, id: uuid(), base: { after: [] },
      record: { ...row, body: "Synthetic open draft" } };
    expect(capturedChains({ ...state, outbox: [draft] }, { canWrite: () => true })[0].holds).toContain("ambiguous");
  });

  it("holds a rename that turns an other step into water", () => {
    const { state, id } = log(empty(), "other", "Epidural");
    const changed = amend(state, id, () => ({ title: "Water broke" }));
    expect(capturedChains(changed, { canWrite: () => true })[0].holds).toContain("ambiguous");
  });

  it("holds a photo added to a queued shared milestone before upload", () => {
    const { state, id } = log(empty(), "checked_in", "Checked in");
    const edited = amend(state, id, () => ({}));
    const photo = { id: "file-synth", uri: "file:///synth.jpg", name: "synth.jpg", mime_type: "image/jpeg" };
    const outbox = edited.outbox.map((m, i) => i && m.type === "save" ? { ...m, files: [photo] } : m);
    expect(capturedChains({ ...edited, outbox }, { canWrite: () => true })[0]).toMatchObject({
      status: "hold", holds: ["shared_addition"], mutations: outbox,
    });
  });

  it("holds files, visit links and chains that changed what the entry is", () => {
    let { id, state } = log(empty(), "check", "Check");
    const photo = { id: "file-synth", uri: "file:///synth.jpg", name: "synth.jpg", mime_type: "image/jpeg" };
    expect(capturedChains(amend(state, id, () => ({ space_id: personal })))[0].holds).toContain("ambiguous");
    const withPhoto = { ...state, outbox: [...state.outbox, { ...(amend(state, id, () => ({})).outbox[1] as Extract<Mutation, { type: "save" }>), files: [photo] }] };
    expect(capturedChains(withPhoto)[0].holds).toEqual(["files"]);
    expect(capturedChains(amend(state, id, (row) => ({ data: { ...row.data, event_id: "event-synth" } })))[0].holds).toEqual(["linked"]);
    expect(capturedChains(amend(state, id, () => ({ child_id: "child-other-synth" })))[0].holds).toEqual(["ambiguous"]);
    expect(capturedChains(amend(state, id, () => ({ revision: 1 })))[0].holds).toEqual(["ambiguous"]);
    expect(capturedChains(amend(state, id, (row) => ({ data: { ...row.data, birth_step: "labor" } })))[0].holds).toEqual(["ambiguous"]);
    state = amend(state, id, (row) => ({ body: "Synthetic" }));
    expect(capturedChains({ ...state, outbox: state.outbox.map((m, at) => at ? { ...m, base: { after: [] } } : m) })[0].holds).toEqual(["ambiguous"]);
  });

  it("leaves ordinary rows, personal steps, synced steps and bare logistics edits out, and holds private additions to shared logistics", () => {
    let { id, state } = log(empty(), "left_home", "Left for the hospital");
    state = amend(state, id, () => ({ occurred_at: "2026-12-01T09:50:00.000Z" }));
    expect(capturedChains(state)).toEqual([]);
    expect(capturedChains(amend(state, id, () => ({ body: "Synthetic private note" })))[0]).toMatchObject({ status: "hold", holds: ["shared_addition"] });

    const diaper = addMutation(empty(), { id: uuid(), generation: 3, type: "save", files: [], space_id: family,
      record: { id: uuid(), kind: "diaper", title: "Diaper", body: "", child_id: baby, occurred_at: "2026-12-01T10:00:00.000Z", data: {}, space_id: family } });
    expect(capturedChains(diaper)).toEqual([]);
    const mine = addMutation(empty(), { id: uuid(), generation: 3, type: "save", files: [], space_id: personal,
      record: { id: uuid(), kind: "journal", title: "Check", body: "", child_id: null, occurred_at: "2026-12-01T10:00:00.000Z", data: { birth_step: "check", check: {} }, space_id: personal } });
    expect(capturedChains(mine)).toEqual([]);
    const synced: BabyRecord = { id: "rec-synced-synth", kind: "journal", title: "Check", body: "", child_id: baby, occurred_at: "2026-12-01T08:00:00.000Z",
      data: { birth_step: "check", check: {} }, revision: 2, created_at: "2026-12-01T08:00:00.000Z", updated_at: "2026-12-01T08:00:00.000Z", space_id: family, generation: 2 };
    expect(capturedChains(amend({ ...empty(), records: [synced] }, synced.id, () => ({ body: "Synthetic" })))).toEqual([]);
  });
});
