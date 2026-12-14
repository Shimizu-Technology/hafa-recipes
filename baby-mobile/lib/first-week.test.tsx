import React from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { sanitizeFamilyAccess } from "./family-access";
import { addMutation, pendingRecords, retargeted, retryMutation } from "./outbox";
import { audienceLine, doneLine, findFirstWeek, isFirstWeek, startableBabies, starterItems, starterWeek, weekRecord, weekTarget } from "./first-week";
import { emptyState, type BabyRecord, type Bootstrap, type DeviceState, type Mutation } from "./models";

const m = vi.hoisted(() => ({ baby: null as any, toast: vi.fn(), push: vi.fn(), n: 0 }));
vi.mock("expo-router", () => ({ router: { push: m.push } }));
vi.mock("expo-crypto", () => ({ randomUUID: () => `id-${++m.n}` }));
vi.mock("@/lib/context", () => ({ useBaby: () => m.baby }));
vi.mock("@/lib/models", () => import("./models"));
vi.mock("@/lib/outbox", () => import("./outbox"));
vi.mock("@/lib/spaces", () => import("./spaces"));
vi.mock("@/components/sheet", () => ({ Sheet: ({ children, ...props }: { children?: React.ReactNode }) => React.createElement("Sheet", props, children),
  SheetProblem: ({ children }: { children: string }) => children ? React.createElement("SheetProblem", null, children) : null }));
vi.mock("@/components/ui", () => ({ Button: "Button", Chips: "Chips", Copy: "Copy", Field: "Field", tap: vi.fn(), useToast: () => m.toast }));
import { FirstWeekSheet } from "../components/first-week-sheet";

// Synthetic family: one parent account, a family space, and a baby in each place.
const family = { id: "fam", kind: "family", role: "parent", generation: 4, access_version: 1 } as const,
  personal = { id: "me", kind: "personal", role: "parent", generation: 1, access_version: 1 } as const;
const boot = (over: Partial<Bootstrap> = {}) => ({ generation: 1, personal_space_id: "me", spaces: [personal, family],
  children: [{ id: "a", name: "Baby A", revision: 1, space_id: "fam" }, { id: "b", name: "Baby B", revision: 1, space_id: "me" }], ...over }) as unknown as Bootstrap;
const list = (over: Partial<BabyRecord> = {}): BabyRecord => ({ id: "w", kind: "routine", title: "First week", body: "", child_id: "a",
  occurred_at: "2026-12-01T00:00:00.000Z", revision: 1, created_at: "", updated_at: "2026-12-01T00:00:00.000Z", space_id: "fam",
  data: { routine_type: "checklist", items: starterItems(), enabled: false, repeat: "none" }, ...over } as BabyRecord);

describe("the First week list", () => {
  it("is short, generic logistics with stable ids, nothing ticked and nothing scheduled", () => {
    const items = starterItems();
    expect(items.length).toBe(starterWeek.length);
    expect(items.length).toBeLessThanOrEqual(8);
    expect(items.map((item) => item.id)).toEqual(starterItems().map((item) => item.id));
    expect(new Set(items.map((item) => item.id)).size).toBe(items.length);
    expect(items.every((item) => item.id.startsWith("week:") && !item.done)).toBe(true);
    // No dates, doses or times in the words.
    expect(items.some((item) => /\d/.test(item.label))).toBe(false);
    const record = weekRecord(weekTarget(boot(), "a")!, items, "new", new Date("2026-12-14T00:00:00.000Z"));
    expect(record.data).toMatchObject({ routine_type: "checklist", enabled: false, repeat: "none" });
    expect(record.data.reminder_at).toBeUndefined();
  });

  it("goes to the chosen baby's own space, and only a parent can start one", () => {
    expect(weekTarget(boot(), "a")).toMatchObject({ child: { id: "a" }, space_id: "fam", generation: 4 });
    expect(weekTarget(boot(), "b")).toMatchObject({ child: { id: "b" }, space_id: "me", generation: 1 });
    expect(weekTarget(boot(), "gone")).toBeNull();
    const caregiver = boot({ spaces: [personal, { ...family, role: "caregiver" }] } as Partial<Bootstrap>);
    expect(weekTarget(caregiver, "a")).toBeNull();
    expect(startableBabies(caregiver).map((child) => child.id)).toEqual(["b"]);
    const record = weekRecord(weekTarget(boot(), "a")!, [...starterItems(), { id: "week:own:x", label: "   ", done: false }], "new", new Date());
    expect(record).toMatchObject({ child_id: "a", space_id: "fam", generation: 4 });
    expect(record.data.items).toHaveLength(starterWeek.length);
  });

  it("refuses a target that moved since the sheet showed it", () => {
    const seen = weekTarget(boot(), "a")!;
    expect(weekTarget(boot({ spaces: [personal, { ...family, generation: 5 }] } as Partial<Bootstrap>), "a", seen)).toBeNull();
    expect(weekTarget(boot({ children: [{ id: "a", name: "Baby A", revision: 2, space_id: "me" }] } as Partial<Bootstrap>), "a", seen)).toBeNull();
    expect(weekTarget(boot(), "a", seen)).not.toBeNull();
  });

  it("says who sees it, caregivers included, before it's saved", () => {
    expect(audienceLine(boot(), { space_id: "fam" })).toContain("caregivers can see it, tick items off and edit it");
    expect(audienceLine(boot(), { space_id: "me" })).toContain("Only you can see it");
    expect(audienceLine({ generation: 1, children: [] } as unknown as Bootstrap, {})).toContain("Only you can see it");
  });

  it("finds one baby's list only, and counts what's done", () => {
    const other = list({ id: "evening", title: "Evening", data: { routine_type: "checklist", items: [{ id: "x", label: "Bath", done: false }] } });
    expect(isFirstWeek(other)).toBe(false);
    expect(findFirstWeek([other, list()], "a")?.id).toBe("w");
    expect(findFirstWeek([list()], "b")).toBeUndefined();
    const row = list({ data: { ...list().data, items: starterItems().map((item, at) => ({ ...item, done: at < 2 })) } });
    expect(doneLine(row)).toBe(`2 of ${starterWeek.length} done`);
  });
});

describe("the preview sheet", () => {
  let view: ReactTestRenderer;
  const onClose = vi.fn();
  function baby(bootstrap: Bootstrap, records: BabyRecord[] = []) {
    const b: any = { state: { ...emptyState(), bootstrap, records } as DeviceState,
      get records() { return pendingRecords(b.state); }, latest: () => b.state,
      sync: vi.fn(), commit: vi.fn(async (change: (state: DeviceState) => DeviceState) => { b.state = change(b.state); }),
      queue: vi.fn(async (mutation: Mutation) => { b.state = addMutation(b.state, mutation); }) };
    return b;
  }
  const find = (title: string) => view.root.find((node) => String(node.type) === "Button" && String(node.props.title).startsWith(title));
  const text = () => JSON.stringify(view.toJSON());
  beforeEach(() => { vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true); onClose.mockReset(); m.toast.mockReset(); });
  afterEach(async () => { await act(async () => view.unmount()); vi.unstubAllGlobals(); });

  it("asks which baby when there are two, then shows the baby and audience and saves only what she kept", async () => {
    m.baby = baby(boot());
    await act(async () => { view = create(<FirstWeekSheet onClose={onClose} />); });
    expect(text()).toContain("Choose which baby");
    expect(m.baby.queue).not.toHaveBeenCalled();
    await act(async () => { view.root.findByType("Chips" as any).props.onChange("a"); });
    expect(text()).toContain("For Baby A · Family");
    expect(text()).toContain("caregivers can see it");
    const fields = view.root.findAllByType("Field" as any);
    await act(async () => { fields[0].props.onChange("Call the clinic about the first visit"); fields[1].props.onChange(""); });
    await act(async () => { fields.at(-1)!.props.onChange("Pick up the car seat base"); });
    await act(async () => { find("Add line").props.onPress(); });
    await act(async () => { await find("Add list with").props.onPress(); });
    const queued = m.baby.state.outbox[0];
    expect(queued).toMatchObject({ type: "save", space_id: "fam", generation: 4, record: { child_id: "a", title: "First week" } });
    const labels = queued.record.data.items.map((item: { label: string }) => item.label);
    expect(labels[0]).toBe("Call the clinic about the first visit");
    expect(labels).not.toContain(starterWeek[1][1]);
    expect(labels.at(-1)).toBe("Pick up the car seat base");
    expect(queued.record.data.items[0].id).toBe("week:appointment");
    expect(onClose).toHaveBeenCalled();
  });

  it("keeps a typed line with its baby and saves it even before Add line is tapped", async () => {
    m.baby = baby(boot());
    await act(async () => { view = create(<FirstWeekSheet child="b" onClose={onClose} />); });
    await act(async () => view.root.findAllByType("Field" as any).at(-1)!.props.onChange("Personal errand"));
    await act(async () => view.root.findByType("Chips" as any).props.onChange("a"));
    expect(text()).not.toContain("Personal errand");
    await act(async () => view.root.findByType("Chips" as any).props.onChange("b"));
    await act(async () => { await find("Add list with").props.onPress(); });
    expect(m.baby.state.outbox[0].record.data.items.at(-1).label).toBe("Personal errand");
  });

  it("rechecks the parent role inside the queued commit", async () => {
    m.baby = baby(boot());
    await act(async () => { view = create(<FirstWeekSheet child="a" onClose={onClose} />); });
    m.baby.commit.mockImplementationOnce(async (change: (state: DeviceState) => DeviceState) => {
      change({ ...m.baby.state, bootstrap: boot({ spaces: [personal, { ...family, role: "caregiver" }] } as Partial<Bootstrap>) });
    });
    await act(async () => { await find("Add list with").props.onPress(); });
    expect(onClose).not.toHaveBeenCalled();
    expect(m.baby.sync).not.toHaveBeenCalled();
    expect(view.root.findByType("SheetProblem" as any)).toBeTruthy();
  });

  it("opens the list already there, queued offline included, and never makes a second", async () => {
    m.baby = baby(boot());
    m.baby.state = addMutation(m.baby.state, { id: "q", generation: 4, type: "save", files: [], record: weekRecord(weekTarget(boot(), "a")!, starterItems(), "w", new Date()) });
    await act(async () => { view = create(<FirstWeekSheet child="a" onClose={onClose} />); });
    expect(text()).toContain("already has a First week list");
    await act(async () => { find("Open it").props.onPress(); });
    expect(m.push).toHaveBeenCalledWith({ pathname: "/record/[id]", params: { id: "w" } });
    expect(m.baby.state.outbox).toHaveLength(1);
  });

  it("writes nothing when the baby's place changed after the preview, or a list arrived meanwhile", async () => {
    m.baby = baby(boot());
    await act(async () => { view = create(<FirstWeekSheet child="a" onClose={onClose} />); });
    m.baby.state = { ...m.baby.state, bootstrap: boot({ spaces: [personal, { ...family, generation: 5 }] } as Partial<Bootstrap>) };
    await act(async () => { await find("Add list with").props.onPress(); });
    expect(m.baby.queue).not.toHaveBeenCalled();
    expect(view.root.findByType("SheetProblem" as any)).toBeTruthy();

    await act(async () => view.unmount());
    m.baby = baby(boot());
    await act(async () => { view = create(<FirstWeekSheet child="a" onClose={onClose} />); });
    m.baby.state = { ...m.baby.state, records: [list({ id: "other-phone" })] };
    await act(async () => { await find("Add list with").props.onPress(); });
    expect(m.baby.queue).not.toHaveBeenCalled();
    expect(m.toast).toHaveBeenCalledWith("This baby already has a First week list.");
  });

  it("offers a caregiver nothing to start", async () => {
    m.baby = baby(boot({ spaces: [personal, { ...family, role: "caregiver" }], children: [{ id: "a", name: "Baby A", revision: 1, space_id: "fam" }] } as Partial<Bootstrap>));
    await act(async () => { view = create(<FirstWeekSheet child="a" onClose={onClose} />); });
    expect(view.root.findAll((node) => String(node.type) === "Button" && String(node.props.title).startsWith("Add list"))).toHaveLength(0);
  });
});

it("keeps an offline personal checklist private when the baby moves on another phone", () => {
  const bootstrap = boot({ spaces: [personal] });
  const record = weekRecord(weekTarget(bootstrap, "b")!, [{ id: "week:own:x", label: "Personal line", done: false }], "w", new Date());
  const save: Mutation = { type: "save", id: "first", generation: 1, space_id: "me", record, files: [] };
  const state = { ...emptyState(), bootstrap, outbox: [save] };
  const moved = { space_id: "fam", generation: 4, revision: 2, record: { ...bootstrap.children[1], space_id: "fam", revision: 2 } };
  const next = retargeted(state, save, moved, () => "new");
  expect(next.outbox[0].error).toContain("checklist just for you");
  expect(retryMutation(next.outbox[0])).toMatchObject({ space_id: "me", record: { child_id: null, data: { items: record.data.items } } });
  const edit = retargeted(state, save, { ...moved, record: list({ child_id: "b" }) }, () => "new");
  expect(edit.outbox[0].error).toContain("separate personal list");
  const schedule: Mutation = { ...save, id: "schedule", record: { ...record, data: { routine_type: "schedule" } } };
  const chain = retargeted({ ...state, outbox: [schedule, save] }, schedule,
    { ...moved, record: list({ child_id: "b" }) }, () => "copy");
  const kept = sanitizeFamilyAccess(chain).outbox;
  expect(kept).toHaveLength(1);
  expect(kept[0].error).toContain("separate personal list");
  expect(retryMutation(kept[0])).toMatchObject({ space_id: "me", record: { id: "copy", child_id: null, data: { items: record.data.items } } });
});

it("keeps the same shortcut across an offline toggle when two phones started lists", () => {
  const older = list({ id: "other", occurred_at: "2026-11-30T20:00:00Z", updated_at: "2026-12-02T00:00:00Z" });
  const latest = list({ updated_at: "2026-12-03T00:00:00Z" });
  const toggle: Mutation = { id: "toggle", type: "save", space_id: "fam", generation: 4, files: [],
    record: { ...latest, data: { ...latest.data, items: starterItems().map((item, i) => ({ ...item, done: i === 0 })) } } };
  const records = [older, latest];
  expect(findFirstWeek(records, "a")?.id).toBe("w");
  const chosen = findFirstWeek(pendingRecords({ ...emptyState(), bootstrap: boot(), records, outbox: [toggle] }), "a")!;
  expect(chosen.id).toBe("w");
  expect(doneLine(chosen)).toContain("1 of");
});

it("keeps taps with the outstanding personal edit after a create replay returns the family row", () => {
  const saved = list({ child_id: "b" });
  const personalEdit: Mutation = { id: "edit", type: "save", space_id: "me", generation: 1, files: [],
    record: { ...saved, space_id: "me", generation: 1, data: { ...saved.data, items: [{ id: "week:x", label: "Private", done: false }] } } };
  const state = { ...emptyState(), bootstrap: boot(), records: [saved], outbox: [personalEdit] };
  const shown = pendingRecords(state)[0];
  const next = addMutation(state, { id: "tap", type: "save", generation: 1, files: [],
    record: { ...shown, data: { ...shown.data, items: shown.data.items!.map(i => ({ ...i, done: true })) } } });
  expect(next.outbox.map(m => m.space_id)).toEqual(["me", "me"]);
  const result = retargeted(next, personalEdit, { record: saved, generation: 4, revision: 2, space_id: "fam" }, () => "copy");
  expect(result.outbox).toHaveLength(1);
  expect(result.outbox[0].error).toContain("separate personal list");
  expect(retryMutation(result.outbox[0])).toMatchObject({ space_id: "me", record: { id: "copy", child_id: null,
    data: { items: [{ label: "Private", done: true }] } } });
});
