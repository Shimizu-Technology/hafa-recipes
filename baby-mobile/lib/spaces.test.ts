import { describe, expect, it } from "vitest";
import { addMutation, deviceVersion, draftsBeforeFamily, fencedState, pendingRecords, retiredSpaces, retryUnavailable, upgradedState, withKnownSpaces } from "./outbox";
import { babiesFor, caregiverKeeps, fittingChild, familyOpen, babyLabel, stampedDraft, canAddBaby, canChangeBaby, choiceFor, fenceOf, generationOf, holdsFamilyWork, isCaregiver, spaceForNew, startsShared, unavailableMessage } from "./spaces";
import { shareDestination } from "./share-scope";
import { unlockDeviceMessage, emptyState, optimisticRecord, type BabySpace, type Bootstrap, type DeviceState, type Kind, type Mutation, type RecordData } from "./models";

const personal = "personal-space", family = "family-space";
const own: BabySpace = { id: personal, kind: "personal", role: "parent", generation: 2, access_version: 1 },
  shared: BabySpace = { id: family, kind: "family", role: "parent", generation: 1, access_version: 1 };
const boot = (spaces = [own, shared], extra: Partial<Bootstrap> = {}): Bootstrap => ({ generation: 2, ai_available: false, profile: { display_name: "", timezone: "UTC", ai_consent: false },
  personal_space_id: personal, spaces, children: [{ id: "baby", name: "Baby", revision: 1, space_id: family, generation: 1 }, { id: "mine", name: "Mine", revision: 1, space_id: personal, generation: 2 }], ...extra });
const off = (): Bootstrap => ({ generation: 2, ai_available: false, profile: { display_name: "", timezone: "UTC", ai_consent: false }, children: [{ id: "baby", name: "Baby", revision: 1 }] });
const state = (bootstrap: Bootstrap = boot(), extra: Partial<DeviceState> = {}): DeviceState => ({ ...emptyState(), bootstrap, ...extra });
const write = (id: string, kind: any, child_id: string | null = null, data: RecordData = {}) => ({ id, kind, title: id, body: "", child_id, occurred_at: "2026-11-05T00:00:00.000Z", data });
const save = (id: string, kind: any, child_id: string | null = null, data: RecordData = {}): Mutation => ({ id: "m-" + id, generation: 2, type: "save", files: [], record: write(id, kind, child_id, data) });

describe("where a new entry goes", () => {
  it.each([
    ["care follows its baby into the family", "diaper", "baby", {}, family],
    ["care follows its baby in the personal space", "diaper", "mine", {}, personal],
    ["a journal entry is private, even about a shared baby", "journal", "baby", {}, personal],
    ["a saved post is shared", "source", null, {}, family],
    ["a category is shared", "collection", null, {}, family],
    ["a doctor question is shared", "question", null, {}, family],
    ["an event is shared", "event", null, {}, family],
    ["a list is shared", "routine", null, {}, family],
    ["a saved post chosen as Just me stays personal", "source", null, { just_me: true }, personal],
    ["a journal entry stays personal whatever's set", "journal", null, {}, personal],
    ["her blood pressure is hers, not the family's", "custom", null, { label: "Blood pressure" }, personal],
    ["how she's feeling is hers", "custom", null, { label: "How I'm feeling" }, personal],
    ["her weight is hers", "custom", null, { label: "My weight" }, personal],
    ["her vitamins are hers", "custom", null, { label: "Vitamins and medicine" }, personal],
    ["a custom log she made up with no baby is shared", "custom", null, { label: "Walked" }, family],
    ["a baby's note is shared", "custom", "baby", { label: "Note" }, family],
  ])("%s", (_, kind, child, data, expected) => {
    expect(spaceForNew(state(), write("a", kind, child as string | null, data as RecordData))).toBe(expected);
  });
  it("with no family everything is personal", () => {
    const alone = state(boot([own]));
    expect(spaceForNew(alone, write("a", "source"))).toBe(personal);
    expect(spaceForNew(alone, write("a", "diaper", "mine"))).toBe(personal);
  });
  it("a caregiver's care goes to the family, and what caregivers can't hold goes to their own space", () => {
    const helper = state(boot([own, { ...shared, role: "caregiver" }]));
    expect(spaceForNew(helper, write("a", "diaper", "baby"))).toBe(family);
    expect(spaceForNew(helper, write("a", "event"))).toBe(family);
    expect(spaceForNew(helper, write("a", "source"))).toBe(personal);
    expect(spaceForNew(helper, write("a", "question", "baby"))).toBe(personal);
    expect(spaceForNew(helper, write("a", "custom", null, { label: "My weight" }))).toBe(personal);
  });
  it("has no answer with the flag off, so the write names no space", () => {
    expect(spaceForNew(state(off()), write("a", "diaper", "baby"))).toBeUndefined();
  });
});

describe("queueing", () => {
  it("stamps a new entry with where it's going and that space's generation", () => {
    const [queued] = addMutation(state(), save("a", "diaper", "baby")).outbox;
    expect(queued).toMatchObject({ space_id: family, generation: 1 });
    expect(fenceOf(queued)).toEqual({ generation: 1, space_id: family });
  });
  it("sends her log to the personal space with its generation", () => {
    const [queued] = addMutation(state(), save("a", "custom", null, { label: "Blood pressure" })).outbox;
    expect(queued).toMatchObject({ space_id: personal, generation: 2 });
  });
  it("leaves everything as it is with the flag off", () => {
    const [queued] = addMutation(state(off()), save("a", "diaper", "baby")).outbox;
    expect(queued.space_id).toBeUndefined();
    expect(queued.generation).toBe(2);
    expect(fenceOf(queued)).toBe(2);
  });
  it("an edit stays where its row is, whatever its kind would choose now", () => {
    const row = { ...optimisticRecord(write("a", "source")), space_id: personal, generation: 2 };
    const [queued] = addMutation(state(boot(), { records: [row] }), { ...save("a", "source"), id: "m" }).outbox;
    expect(queued).toMatchObject({ space_id: personal, generation: 2 });
  });
  it("a tap, delete or import goes with its record, even one still queued", () => {
    const first = addMutation(state(), save("a", "feeding", "baby"));
    const tap: Mutation = { id: "t", generation: 2, type: "feed_action", record_id: "a", action: { id: "t", action: "finish", at: "2026-11-05T00:00:00.000Z" } };
    expect(addMutation(first, tap).outbox[1]).toMatchObject({ space_id: family, generation: 1 });
    const row = { ...optimisticRecord(write("b", "diaper")), space_id: family, generation: 1 };
    expect(addMutation(state(boot(), { records: [row] }), { id: "d", generation: 2, type: "delete", record: row }).outbox[0]).toMatchObject({ space_id: family, generation: 1 });
    const imported: Mutation = { id: "i", generation: 2, type: "import", record_id: "a", files: [] };
    expect(addMutation(first, imported).outbox[1]).toMatchObject({ space_id: family, generation: 1 });
  });
  it("a birth date or a switch goes with its baby", () => {
    const birth: Mutation = { id: "b", generation: 2, type: "child_birth", child_id: "baby", birth_date: "2026-12-01", previous: null };
    const switched: Mutation = { id: "s", generation: 2, type: "child_tracking", child_id: "baby", tracking: { sleep: true }, previous: { sleep: null } };
    expect(addMutation(state(), birth).outbox[0]).toMatchObject({ space_id: family, generation: 1 });
    expect(addMutation(state(), switched).outbox[0]).toMatchObject({ space_id: family, generation: 1 });
  });
  it("shows a queued entry with its space straight away", () => {
    expect(pendingRecords(addMutation(state(), save("a", "diaper", "baby")))[0]).toMatchObject({ id: "a", space_id: family });
  });
});

describe("generation by space", () => {
  it("reads each space's own", () => {
    expect(generationOf(boot(), family)).toBe(1);
    expect(generationOf(boot(), personal)).toBe(2);
    expect(generationOf(boot(), undefined)).toBe(2);
    expect(generationOf(boot(), "gone")).toBeUndefined();
  });
  it("with the flag off again every space answers as personal, so a stamped change still goes", () => {
    expect(generationOf(off(), personal)).toBe(2);
  });
});

describe("the fence around pending work", () => {
  const row = (id: string, space_id?: string) => ({ ...optimisticRecord(write(id, "diaper")), ...(space_id ? { space_id } : {}) });
  const queued = (id: string, generation: number, space_id?: string): Mutation => ({ ...save(id, "diaper"), id: "m-" + id, generation, ...(space_id ? { space_id } : {}) });
  const held = () => state(boot(), {
    records: [row("old"), row("mine", personal), row("shared", family)],
    outbox: [queued("old", 2), queued("mine", 2, personal), queued("shared", 1, family)],
    drafts: { a: { id: "a", kind: "journal", title: "t", body: "kept", child_id: null, occurred_at: "2026-11-05T00:00:00.000Z", data: {}, files: [] } },
    imports: [{ id: "j", status: "queued" }],
  });
  it("wipes nothing when joining adds a space and nothing else changed", () => {
    const before = state(boot([own]), { records: [row("mine", personal)], outbox: [queued("mine", 2, personal)], drafts: held().drafts, feedTimer: { child_id: "baby", generation: 2, started_at: "t", segments: [] } });
    expect(fencedState(before, boot())).toBe(before);
  });
  it("wipes nothing when the flag turns on or off", () => {
    const before = held();
    expect(fencedState(before, off())).toBe(before);
    expect(fencedState({ ...before, bootstrap: off() }, boot())).toEqual({ ...before, bootstrap: off() });
  });
  it("keeps a family's pending work when only the personal space was cleared", () => {
    const next = fencedState(held(), boot([{ ...own, generation: 3 }, shared], { generation: 3 }));
    expect(next.records.map((r) => r.id)).toEqual(["shared"]);
    expect(next.outbox.map((m) => m.id)).toEqual(["m-shared"]);
    expect(next.drafts).toEqual({});
    expect(next.imports).toEqual([]);
  });
  it("drops only that family's pending work when its generation changes", () => {
    const next = fencedState(held(), boot([own, { ...shared, generation: 2 }]));
    expect(next.records.map((r) => r.id)).toEqual(["old", "mine"]);
    expect(next.outbox.map((m) => m.id)).toEqual(["m-old", "m-mine"]);
    expect(next.drafts).toEqual(held().drafts);
  });
  it("keeps a family's drafts, jobs, baby and file links when only the personal space was cleared", () => {
    const file = { id: "f", uri: "file:///f", name: "f.jpg", mime_type: "image/jpeg" };
    const familyDraft = { id: "fd", kind: "journal" as const, title: "", body: "family words", child_id: null, occurred_at: "2026-11-05T00:00:00.000Z", data: {}, files: [file], space_id: family };
    const before = { ...held(), selectedChild: "baby", drafts: { ...held().drafts, "record:fd": familyDraft },
      imports: [{ id: "j", status: "queued", space_id: family }, { id: "k", status: "queued", space_id: personal }], fileUploads: { f: "u", other: "x" },
      childDrafts: { baby: { creation_id: "b" } as never, mine: { creation_id: "m" } as never } };
    const next = fencedState(before, boot([{ ...own, generation: 3 }, shared], { generation: 3 }));
    expect(Object.keys(next.drafts)).toEqual(["record:fd"]);
    expect(next.imports.map((job) => job.id)).toEqual(["j"]);
    expect(next.selectedChild).toBe("baby");
    expect(next.fileUploads).toEqual({ f: "u" });
    expect(Object.keys(next.childDrafts ?? {})).toEqual(["baby"]);
  });
  it("drops a selected personal baby with its space", () => {
    expect(fencedState({ ...held(), selectedChild: "mine" }, boot([{ ...own, generation: 3 }, shared], { generation: 3 })).selectedChild).toBeNull();
  });
  it("still clears it all for a generation with no spaces, as before", () => {
    const next = fencedState({ ...held(), bootstrap: off() }, 3);
    expect(next.records).toEqual([]);
    expect(next.outbox).toEqual([]);
  });
});

describe("drafts from before the family", () => {
  const draft = (id: string, extra: object = {}) => ({ id, kind: "source" as const, title: "", body: "words", child_id: null, occurred_at: "2026-11-05T00:00:00.000Z", data: {}, files: [], ...extra });
  it("are personal from the moment a family appears", () => {
    const next = draftsBeforeFamily(state(boot([own]), { drafts: { "new:source": draft("a") } }), boot());
    expect(next.drafts["new:source"]).toMatchObject({ space_id: personal, generation: 2, body: "words" });
  });
  it("leaves one that knows its space", () => {
    const next = draftsBeforeFamily(state(boot(), { drafts: { x: draft("a", { space_id: family, generation: 1 }) } }), boot());
    expect(next.drafts.x).toMatchObject({ space_id: family });
  });
});

describe("a draft from before the family, when she saves it", () => {
  it("starts as Just me, and she can still choose Shared", () => {
    const mine = { kind: "source", existing: false, space_id: personal } as never;
    expect(choiceFor(boot(), mine)).toEqual({ shared: false, space_id: personal, just_me: true });
    expect(choiceFor(boot(), { ...(mine as object), shared: true } as never)).toEqual({ shared: true, space_id: family, just_me: false });
  });
  it("offers that for a question or list too, not only what a new one would ask", () => {
    expect(choiceFor(boot(), { kind: "question", existing: false, space_id: personal } as never)).toEqual({ shared: false, space_id: personal, just_me: false });
    expect(choiceFor(boot(), { kind: "routine", existing: false, space_id: personal, shared: true } as never)).toMatchObject({ shared: true, space_id: family });
  });
  it("doesn't offer it for care, which goes with its baby, or to a caregiver", () => {
    expect(choiceFor(boot(), { kind: "diaper", existing: false, space_id: personal } as never)).toBeNull();
    expect(choiceFor(boot([own, { ...shared, role: "caregiver" }]), { kind: "source", existing: false, space_id: personal } as never)).toBeNull();
  });
  it("one written once the family exists still starts by kind", () => {
    expect(choiceFor(boot(), { kind: "source", existing: false } as never)).toMatchObject({ shared: true, space_id: family });
  });
});

describe("saying which baby, when two could look the same", () => {
  it("says Just me or Family when both kinds are on the account", () => {
    const twins = boot([own, shared], { children: [{ id: "a", name: "Mia", revision: 1, space_id: family }, { id: "b", name: "Mia", revision: 1, space_id: personal }] });
    expect(babyLabel(twins.children[0], twins)).toBe("Mia · Family");
    expect(babyLabel(twins.children[1], twins)).toBe("Mia · Just me");
  });
  it("says nothing extra with only one kind, or the flag off", () => {
    const one = boot([own, shared], { children: [{ id: "a", name: "Mia", revision: 1, space_id: family }] });
    expect(babyLabel(one.children[0], one)).toBe("Mia");
    expect(babyLabel(off().children[0], off())).toBe("Baby");
  });
});

describe("spaces this account has quietly lost", () => {
  const row = (space_id: string) => ({ ...optimisticRecord(write("a", "diaper")), space_id });
  it("finds a family's rows, queue and drafts when the API's list doesn't have it, even with no memory of the family", () => {
    const flagOff = state(off(), { records: [row("gone")], outbox: [{ ...save("q", "diaper"), space_id: "also-gone" }],
      drafts: { d: { id: "d", kind: "journal", title: "", body: "", child_id: null, occurred_at: "", data: {}, files: [], space_id: "draft-gone" } } });
    expect(retiredSpaces(flagOff, boot([own]))).toEqual(["gone", "also-gone", "draft-gone"]);
  });
  it("never counts personal, a listed family, or something already stopped", () => {
    const fine = state(boot(), { records: [row(personal), row(family)], outbox: [{ ...save("q", "diaper"), space_id: "left", left_space: "left" }] });
    expect(retiredSpaces(fine, boot())).toEqual([]);
  });
  it("asks nothing of an API that isn't listing spaces", () => {
    expect(retiredSpaces(state(boot(), { records: [row("x")] }), off())).toEqual([]);
  });
});

describe("what an older build mustn't read", () => {
  const row = (space_id: string) => ({ ...optimisticRecord(write("a", "diaper")), space_id });
  it("is a phone with any family work, and nothing else", () => {
    expect(holdsFamilyWork(state(off()))).toBe(false);
    expect(holdsFamilyWork(state(boot([own]), { records: [row(personal)] }))).toBe(false);
    expect(holdsFamilyWork(state(boot()))).toBe(true);
    expect(holdsFamilyWork(state(boot([own]), { outbox: [{ ...save("q", "diaper"), space_id: family, left_space: family }] }))).toBe(true);
    expect(holdsFamilyWork(state(off(), { records: [row(family)] }))).toBe(true);
  });
});

describe("updating from a build with no spaces", () => {
  const taps = (error: string): Mutation => ({ id: "t", generation: 2, type: "feed_action", record_id: "a", action: { id: "t", action: "finish", at: "2026-11-05T00:00:00.000Z" }, error, sent: true });
  const running = { child_id: "baby", generation: 2, started_at: "2026-11-05T00:00:00.000Z", segments: [{ side: "left" as const, started_at: "2026-11-05T00:00:00.000Z" }] };
  const old = (): DeviceState => ({ ...emptyState(), version: 1, bootstrap: off(), feedTimer: running, selectedChild: "baby",
    records: [optimisticRecord(write("a", "diaper"))], fileUploads: { f: "u" },
    drafts: { d: { id: "d", kind: "journal", title: "draft", body: "typed", child_id: null, occurred_at: "2026-11-05T00:00:00.000Z", data: {}, files: [] } },
    outbox: [{ ...save("q", "diaper", "baby") }, { ...save("gone", "diaper"), error: unavailableMessage }] });
  it("keeps drafts, queue, records, uploads and a running timer, and sends a 404'd item again", () => {
    const before = old(), next = upgradedState(before);
    expect(next.version).toBe(deviceVersion);
    expect(next.feedTimer).toEqual(running);
    expect(next.drafts).toEqual(before.drafts);
    expect(next.records).toEqual(before.records);
    expect(next.fileUploads).toEqual({ f: "u" });
    expect(next.selectedChild).toBe("baby");
    expect(next.outbox.map((m) => m.id)).toEqual(["m-q", "m-gone"]);
    expect(next.outbox[1].error).toBeUndefined();
  });
  it("happens once", () => {
    const later = { ...upgradedState(old()), outbox: [{ ...save("gone", "diaper"), error: unavailableMessage }] };
    const next = upgradedState(later);
    expect(next.outbox[0].error).toBe(unavailableMessage);
    expect(upgradedState(next)).toBe(next);
  });
  it("leaves a real conflict for review, and only retries what said it was gone", () => {
    const conflict = { ...save("c", "diaper"), error: "Some details need review.", conflict: true };
    expect(retryUnavailable({ ...old(), outbox: [conflict] }).outbox).toEqual([conflict]);
    const birth: Mutation = { id: "b", generation: 2, type: "child_birth", child_id: "baby", birth_date: null, previous: null, error: "This baby’s profile was removed." };
    const tap = taps("This tap couldn’t be added to the feed. It’s safe on this phone.");
    expect(retryUnavailable({ ...old(), outbox: [birth, tap] }).outbox.map((m) => m.error)).toEqual([undefined, undefined]);
  });
  it("gets its space on the first bootstrap that lists them, and stays personal", () => {
    const next = withKnownSpaces(old(), boot());
    expect(next.records[0]).toMatchObject({ space_id: personal, generation: 2 });
    expect(next.outbox[0]).toMatchObject({ space_id: personal, generation: 2 });
  });
  it("does nothing to rows that know their space, or with the flag off", () => {
    const row = { ...optimisticRecord(write("a", "diaper")), space_id: family, generation: 1 };
    const before = state(boot(), { records: [row] });
    expect(withKnownSpaces(before, boot())).toBe(before);
    const legacy = old();
    expect(withKnownSpaces(legacy, off())).toBe(legacy);
  });
});

describe("Shared or Just me on a new entry", () => {
  const draft = (kind: string, extra: object = {}) => ({ kind, existing: false, ...extra }) as never;
  it("isn't offered with no family, for a caregiver, on an existing entry, or for what can't move", () => {
    expect(choiceFor(boot([own]), draft("source"))).toBeNull();
    expect(choiceFor(off(), draft("source"))).toBeNull();
    expect(choiceFor(boot([own, { ...shared, role: "caregiver" }]), draft("source"))).toBeNull();
    expect(choiceFor(boot(), draft("source", { existing: true }))).toBeNull();
    expect(choiceFor(boot(), draft("diaper"))).toBeNull();
  });
  it("starts a saved post and a journal entry shared (#989)", () => {
    expect(choiceFor(boot(), draft("source"))).toEqual({ shared: true, space_id: family, just_me: false });
    expect(choiceFor(boot(), draft("journal"))).toEqual({ shared: true, space_id: family, just_me: false });
  });
  it("follows what she chose, marking a post so Create family or a move never publishes it", () => {
    expect(choiceFor(boot(), draft("source", { shared: false }))).toEqual({ shared: false, space_id: personal, just_me: true });
    expect(choiceFor(boot(), draft("journal", { shared: true }))).toEqual({ shared: true, space_id: family, just_me: false });
  });
});

describe("which babies an entry can be for", () => {
  const twins = boot([own, shared], { children: [{ id: "baby", name: "Baby", revision: 1, space_id: family, generation: 1 }, { id: "sib", name: "Sib", revision: 1, space_id: family, generation: 1 }, { id: "mine", name: "Mine", revision: 1, space_id: personal, generation: 2 }] });
  const entry = (kind: Kind, space_id?: string, child_id: string | null = "baby", existing = true, shared?: boolean) => ({ kind, space_id, child_id, existing, shared });
  const ids = (found: { id: string }[]) => found.map((one) => one.id);
  it("keeps a saved family log to the family's babies", () => {
    expect(ids(babiesFor(twins, entry("feeding", family)))).toEqual(["baby", "sib"]);
  });
  it("keeps a saved personal log to this account's own", () => {
    expect(ids(babiesFor(twins, entry("feeding", personal, "mine")))).toEqual(["mine"]);
  });
  it("goes by the row when a held draft is from before the move", () => {
    expect(ids(babiesFor(twins, entry("feeding", personal), { space_id: family }))).toEqual(["baby", "sib"]);
  });
  it("treats a row with no space as personal, as everything was then", () => {
    expect(ids(babiesFor(twins, entry("feeding", undefined, "mine")))).toEqual(["mine"]);
  });
  it("keeps a saved event to its space", () => {
    expect(ids(babiesFor(twins, entry("event", family)))).toEqual(["baby", "sib"]);
  });
  it("lets a personal journal entry name either, which the API allows", () => {
    expect(ids(babiesFor(twins, entry("journal", personal, null)))).toEqual(["baby", "sib", "mine"]);
  });
  it("keeps a saved family journal entry to the family", () => {
    expect(ids(babiesFor(twins, entry("journal", family)))).toEqual(["baby", "sib"]);
  });
  it("offers every baby on new care, which goes where its baby is", () => {
    expect(ids(babiesFor(twins, entry("feeding", undefined, "baby", false)))).toEqual(["baby", "sib", "mine"]);
  });
  it("follows Shared or Just me on a new post", () => {
    expect(ids(babiesFor(twins, entry("source", undefined, null, false)))).toEqual(["baby", "sib"]);
    expect(ids(babiesFor(twins, entry("source", undefined, null, false, false)))).toEqual(["mine"]);
  });
  it("offers every baby with the flag off, and leaves out nothing it can't tell apart", () => {
    const unscoped = off();
    expect(ids(babiesFor(unscoped, entry("feeding", family)))).toEqual(unscoped.children.map((child) => child.id));
  });
  it("leaves out a baby with no known space once the API lists spaces", () => {
    const partly = boot([own, shared], { children: [...twins.children, { id: "old", name: "Old", revision: 1 }] });
    expect(ids(babiesFor(partly, entry("feeding", family)))).toEqual(["baby", "sib"]);
  });
  it("sends the saved baby when a held draft's can't go with the row", () => {
    expect(fittingChild(twins, entry("feeding", family, "mine"), { space_id: family, child_id: "baby" })).toBe("baby");
  });
  it("sends none on a new post whose baby doesn't fit, and it comes back with the choice", () => {
    expect(fittingChild(twins, entry("source", undefined, "mine", false))).toBeNull();
    expect(fittingChild(twins, entry("source", undefined, "mine", false, false))).toBe("mine");
  });
  it("leaves a baby this phone hasn't heard of for the API to answer", () => {
    expect(fittingChild(twins, entry("feeding", family, "new"), { space_id: family })).toBe("new");
  });
});
describe("a caregiver keeping something to themselves", () => {
  const helper = state(boot([own, { ...shared, role: "caregiver" }]));
  const draft = (kind: Kind, child_id: string | null = null, data: RecordData = {}, existing = false) => ({ kind, child_id, data, existing });
  it.each(["source", "journal", "question"] as const)("says a new %s isn't shared", (kind) => {
    expect(caregiverKeeps(helper, draft(kind))).toBe(true);
  });
  it("says it on their own log, which stays with them", () => {
    expect(caregiverKeeps(helper, draft("custom", null, { label: "Blood pressure" }))).toBe(true);
  });
  it("says nothing on care that's shared, an entry already saved, or to a parent", () => {
    expect(caregiverKeeps(helper, draft("feeding", "baby"))).toBe(false);
    expect(caregiverKeeps(helper, draft("source", null, {}, true))).toBe(false);
    expect(caregiverKeeps(state(), draft("source"))).toBe(false);
  });
});
describe("who can change a baby's profile", () => {
  const helper = boot([own, { ...shared, role: "caregiver" }]);
  it("a parent can, and anyone can with the flag off or no family", () => {
    expect(canAddBaby(boot())).toBe(true);
    expect(canChangeBaby(boot(), boot().children[0])).toBe(true);
    expect(canAddBaby(off())).toBe(true);
    expect(canChangeBaby(off(), off().children[0])).toBe(true);
    expect(canAddBaby(boot([own]))).toBe(true);
  });
  it("a caregiver can't add a baby, or change one in the family", () => {
    expect(isCaregiver(helper)).toBe(true);
    expect(canAddBaby(helper)).toBe(false);
    expect(canChangeBaby(helper, helper.children[0])).toBe(false);
  });
  it("a caregiver's own earlier baby is still theirs", () => {
    expect(canChangeBaby(helper, helper.children[1])).toBe(true);
  });
  it("with spaces listed, takes a family this phone holds as a parent: not one it doesn't list (D4 review)", () => {
    expect(canChangeBaby(boot([own]), { space_id: "unlisted" })).toBe(false);
    expect(canChangeBaby(off(), { space_id: "unlisted" })).toBe(true);
  });
  it("isn't a caregiver as a parent", () => expect(isCaregiver(boot())).toBe(false));
});

describe("where a new draft is going", () => {
  const p = "p", f = "f", spaces = [{ id: p, kind: "personal", role: "parent", generation: 1, access_version: 1 }, { id: f, kind: "family", role: "parent", generation: 3, access_version: 1 }];
  const here = { bootstrap: { generation: 1, personal_space_id: p, spaces, children: [{ id: "mine", name: "Nora", space_id: p }, { id: "ours", name: "Nora", space_id: f }] } } as never;
  const draft = (over: object = {}) => ({ id: "d", kind: "feeding", title: "", body: "", child_id: "ours", occurred_at: "2026-11-05T00:00:00Z", data: {}, files: [], ...over }) as never;
  it("takes the generation of the space it's going to", () => {
    expect(stampedDraft(here, undefined, draft())).toMatchObject({ space_id: f, generation: 3 });
  });
  it("follows the baby when she changes which one it's for, and stays there on the next save", () => {
    const first = stampedDraft(here, undefined, draft())!, moved = stampedDraft(here, first, { ...first, child_id: "mine" })!;
    expect(moved).toMatchObject({ space_id: p, generation: 1 });
    // The open editor still holds the old stamp on its next save.
    expect(stampedDraft(here, moved, { ...first, child_id: "mine" })).toMatchObject({ space_id: p });
  });
  it("leaves a draft from before the family where it was while its baby stays the same", () => {
    const held = draft({ child_id: null, kind: "note", space_id: p, generation: 1 });
    expect(stampedDraft(here, held, { ...(held as object), body: "more" } as never)).toMatchObject({ space_id: p });
  });
});

describe("whether Family is offered", () => {
  const own = { id: "p", kind: "personal" as const, role: "parent" as const, generation: 1, access_version: 1 };
  const shared = { ...own, id: "f", kind: "family" as const };
  it("follows the flag, and a build not told otherwise offers it", () => {
    expect(familyOpen({ spaces: undefined })).toBe(false);
    expect(familyOpen({ spaces: [own] })).toBe(true);
    expect(familyOpen({ spaces: [own], family_available: true })).toBe(true);
  });
  it("is hidden while the rehearsal's list leaves this account out, unless they're already in one", () => {
    expect(familyOpen({ spaces: [own], family_available: false })).toBe(false);
    expect(familyOpen({ spaces: [own, shared], family_available: false })).toBe(true);
  });
});

describe("a new event once there's a family", () => {
  const draft = (extra = {}) => ({ kind: "event", existing: false, child_id: null, ...extra }) as never;
  it("starts shared, with Just me to choose", () => {
    expect(choiceFor(boot(), draft())).toEqual({ shared: true, space_id: family, just_me: false });
    expect(choiceFor(boot(), draft({ shared: false }))).toEqual({ shared: false, space_id: personal, just_me: false });
    expect(choiceFor(boot(), draft({ child_id: "baby" }))).toMatchObject({ shared: true, space_id: family });
  });
  it("goes with a baby who's only hers, since the API keeps an event and its baby in one space", () => {
    expect(choiceFor(boot(), draft({ child_id: "mine" }))).toMatchObject({ shared: false, space_id: personal });
  });
  it("has nothing to choose with no family, for a caregiver, or once it's saved", () => {
    expect(choiceFor(boot([own]), draft())).toBeNull();
    expect(choiceFor(boot([own, { ...shared, role: "caregiver" }]), draft())).toBeNull();
    expect(choiceFor(boot(), draft({ existing: true }))).toBeNull();
  });
  it("a draft from before the family stays private until she says", () => {
    expect(choiceFor(boot(), draft({ space_id: personal }))).toMatchObject({ shared: false, space_id: personal });
  });
  it("keeps the choice a draft was saved with, when the form on screen doesn't state one", () => {
    const form = { ...(draft() as object), id: "e", title: "", body: "", occurred_at: "", files: [], data: {} } as never,
      held = (shared?: boolean) => ({ ...(form as object), space_id: shared ? family : personal, generation: 1, ...(shared === undefined ? {} : { shared }) }) as never;
    expect(stampedDraft({ bootstrap: boot() }, held(true), form)).toMatchObject({ shared: true, space_id: family });
    expect(stampedDraft({ bootstrap: boot() }, held(false), form)).toMatchObject({ shared: false, space_id: personal });
    // From before the family, it never said, so it stays private.
    expect(stampedDraft({ bootstrap: boot() }, held(), form)).toMatchObject({ shared: false, space_id: personal });
    // What she chooses now still wins.
    expect(stampedDraft({ bootstrap: boot() }, held(false), { ...(form as object), shared: true } as never)).toMatchObject({ shared: true, space_id: family });
  });
  it("is stamped where the choice says, and never sets just_me, which an event can't hold", () => {
    expect(stampedDraft({ bootstrap: boot() }, undefined, { ...(draft() as object), id: "e", title: "", body: "", occurred_at: "", files: [], data: {} } as never)).toMatchObject({ shared: true, space_id: family });
    expect(stampedDraft({ bootstrap: boot() }, undefined, { ...(draft({ shared: false }) as object), id: "e", title: "", body: "", occurred_at: "", files: [], data: {} } as never)).toMatchObject({ shared: false, space_id: personal });
  });
  it("never falls back to another family and rejects a draft whose space_id or generation is no longer held", () => {
    const familyB = { id: "family-b", kind: "family" as const, role: "parent" as const, generation: 1, access_version: 1 };
    const bBoot = boot([own, familyB]);
    const former = { ...(draft({ space_id: family, generation: 1, shared: true }) as object), id: "next-visit", title: "Pediatrician", body: "", occurred_at: "", files: [], data: {} } as never;
    expect(choiceFor(bBoot, former)).toBeNull();
    expect(stampedDraft({ bootstrap: bBoot }, undefined, former)).toBeNull();
    const staleGen = { ...(draft({ space_id: family, generation: 1, shared: true }) as object), id: "stale-visit", title: "Pediatrician", body: "", occurred_at: "", files: [], data: {} } as never;
    const bumped = boot([own, { ...shared, generation: 2 }]);
    expect(choiceFor(bumped, staleGen)).toBeNull();
    expect(stampedDraft({ bootstrap: bumped }, undefined, staleGen)).toBeNull();
  });
});

describe("a health concern (#977)", () => {
  it("starts shared with the family, so the other parent sees it, as any journal entry does (#989)", () => {
    expect(choiceFor(boot(), { kind: "journal", existing: false, data: { concern: true } } as never)).toMatchObject({ shared: true, space_id: family });
    expect(choiceFor(boot(), { kind: "journal", existing: false, data: {} } as never)).toMatchObject({ shared: true, space_id: family });
    expect(choiceFor(boot(), { kind: "journal", existing: false } as never)).toMatchObject({ shared: true, space_id: family });
  });
  it("can still be Just me, and stays with a baby who's only hers", () => {
    expect(choiceFor(boot(), { kind: "journal", existing: false, shared: false, data: { concern: true } } as never)).toMatchObject({ shared: false, space_id: personal });
    const hers = boot([own, shared], { children: [{ id: "mine", name: "Mia", revision: 1, space_id: personal }] });
    expect(choiceFor(hers, { kind: "journal", existing: false, child_id: "mine", data: { concern: true } } as never)).toMatchObject({ shared: false, space_id: personal });
  });
  it("is never shared by a caregiver, who can't write a family journal", () => {
    expect(choiceFor(boot([own, { ...shared, role: "caregiver" }]), { kind: "journal", existing: false, data: { concern: true } } as never)).toBeNull();
  });
});

describe("where new entries start (#989)", () => {
  const justMe = (spaces = [own, shared], extra: Partial<Bootstrap> = {}) => boot(spaces, { profile: { display_name: "", timezone: "UTC", ai_consent: false, new_entries_shared: false }, ...extra });
  const fresh = (kind: Kind, extra: object = {}) => ({ kind, existing: false, child_id: null, data: {}, ...extra }) as never;
  const kinds: [string, Kind, object][] = [["journal entry", "journal", {}], ["health concern", "journal", { data: { concern: true } }], ["moment", "journal", { data: { moment: true } }],
    ["saved post", "source", {}], ["event", "event", {}], ["doctor question", "question", {}]];
  it.each(kinds)("starts a new %s Shared with family", (_, kind, extra) => {
    expect(choiceFor(boot(), fresh(kind, extra))).toMatchObject({ shared: true, space_id: family });
    expect(stampedDraft(state(), undefined, { ...(fresh(kind, extra) as object), id: "d", title: "", body: "", occurred_at: "", files: [] } as never)).toMatchObject({ shared: true, space_id: family });
  });
  it.each(kinds)("starts a new %s Just me when she's set that, and she can still choose Shared", (_, kind, extra) => {
    expect(choiceFor(justMe(), fresh(kind, extra))).toMatchObject({ shared: false, space_id: personal });
    expect(choiceFor(justMe(), fresh(kind, { ...extra, shared: true }))).toMatchObject({ shared: true, space_id: family });
  });
  it("reads an API that doesn't say, as build 61's does, as Shared", () => {
    expect(startsShared(boot())).toBe(true);
    expect(startsShared(justMe())).toBe(false);
    expect(startsShared(undefined)).toBe(true);
  });
  it("leaves saved entries and drafts from before the family as they are", () => {
    expect(choiceFor(boot(), fresh("journal", { existing: true, space_id: personal }))).toBeNull();
    expect(choiceFor(justMe(), fresh("journal", { existing: true, space_id: family }))).toBeNull();
    expect(choiceFor(boot(), fresh("journal", { space_id: personal }))).toMatchObject({ shared: false, space_id: personal });
  });
  it("keeps an entry for a baby who's only hers Just me", () => {
    expect(choiceFor(boot(), fresh("journal", { child_id: "mine" }))).toMatchObject({ shared: false, space_id: personal });
    expect(choiceFor(boot(), fresh("journal", { child_id: "baby" }))).toMatchObject({ shared: true, space_id: family });
  });
  it("never shows anything to caregivers because of it", () => {
    const moment = fresh("journal", { data: { moment: true } });
    expect(stampedDraft(state(), undefined, { ...(moment as object), id: "d", title: "", body: "", occurred_at: "", files: [] } as never)!.data).toEqual({ moment: true });
    expect(choiceFor(boot([own, { ...shared, role: "caregiver" }]), fresh("journal"))).toBeNull();
  });
  it("drops a family baby from a new event that starts Just me, and keeps it on a shared one (CodeRabbit on #999)", () => {
    const event = (extra: object = {}) => fresh("event", { child_id: "baby", ...extra });
    expect(choiceFor(justMe(), event())).toMatchObject({ shared: false, space_id: personal });
    expect(fittingChild(justMe(), event())).toBeNull();
    expect(babiesFor(justMe(), event()).map((child) => child.id)).toEqual(["mine"]);
    expect(fittingChild(boot(), event())).toBe("baby");
    expect(fittingChild(justMe(), event({ shared: true }))).toBe("baby");
  });
  it("sends posts shared in from another app where her setting says", () => {
    expect(shareDestination(boot())).toBe(family);
    expect(shareDestination(justMe())).toBe(personal);
  });
});

it("only releases a locked SecureStore read, preserving timer identity and review holds", () => {
  const error = "ExpoSecureStore.getValueWithKeyAsync rejected: User interaction is not allowed.";
  const tap: Mutation = { id: "finish", type: "feed_action", generation: 2, record_id: "feed",
    action: { id: "finish", action: "finish", at: "2026-11-05T00:00:00Z" }, sent: true, error };
  const held = [{ ...tap, conflict: true }, { ...tap, localOnly: true },
    { ...tap, error: "User interaction is not allowed." }, { ...tap, error: "ExpoSecureStore.getValueWithKeyAsync: unknown failure" }];
  const next = upgradedState(state(boot(), { version: deviceVersion, outbox: [tap, ...held] }));
  expect(next.outbox).toEqual([{ ...tap, error: undefined },
    { ...held[0], error: unlockDeviceMessage }, { ...held[1], error: unlockDeviceMessage }, ...held.slice(2)]);
});

it("keeps a locked feed save held when it left its space or is gone, and never retries a diaper at its photo limit", () => {
  const error = "ExpoSecureStore.getValueWithKeyAsync rejected: User interaction is not allowed.";
  const save = (id: string, kind: Kind, extra: object = {}): Mutation => ({ id, type: "save", generation: 2, files: [],
    record: { ...optimisticRecord(write(id, kind)), space_id: family }, sent: true, error, ...extra } as Mutation);
  const ready = save("ready", "feeding");
  const held = [save("left", "feeding", { left_space: family }), save("gone", "feeding", { gone: true }),
    save("diaper", "diaper", { photo_limit: { code: "baby_storage_full" } })];
  // An edit the API may already have taken keeps Retry: replaying its old revision would only come back as a conflict.
  const edit = save("edit", "feeding"); if (edit.type === "save") edit.record = { ...edit.record, revision: 3 };
  held.push(edit);
  const next = upgradedState(state(boot(), { version: deviceVersion, outbox: [ready, ...held] }));
  const errors = Object.fromEntries(next.outbox.map((m) => [m.id, m.error]));
  // A save that left its family space is quarantined as a held draft, never sent.
  expect(errors).toEqual({ ready: undefined, gone: unlockDeviceMessage, diaper: unlockDeviceMessage, edit: unlockDeviceMessage });
  expect(next.heldDrafts?.length).toBe(1);
  expect(next.outbox.find((m) => m.id === "diaper")).toMatchObject({ photo_limit: { code: "baby_storage_full" } });
  expect(next.outbox.every((m) => "sent" in m && m.sent)).toBe(true);
});
