import React from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { added, bagSections, findBag, findBags, grouped, isBag, packedLine, removed, sectionOf, starterBag, starterItems, toggled } from "./hospital-bag";
import type { BabyRecord } from "./models";

const m = vi.hoisted(() => ({ baby: null as any, toast: vi.fn(), push: vi.fn() }));
vi.mock("react-native", () => ({ View: "View" }));
vi.mock("expo-router", () => ({ router: { push: m.push } }));
vi.mock("expo-crypto", () => ({ randomUUID: () => `id-${++n.count}` }));
const n = vi.hoisted(() => ({ count: 0 }));
vi.mock("@/lib/context", () => ({ useBaby: () => m.baby }));
vi.mock("@/components/sync-status", () => ({ SyncStatus: "SyncStatus" }));
/** The sheet over the page, drawn only while it's open, as a Modal is. */
vi.mock("@/components/sheet", () => ({ Sheet: ({ visible, children, ...props }: { visible: boolean; children?: React.ReactNode }) => visible ? React.createElement("Sheet", props, children) : null,
  SheetProblem: ({ children }: { children: string }) => children ? React.createElement("SheetProblem", null, children) : null }));
vi.mock("../components/tab-stack", () => ({ HeaderPill: "HeaderPill" }));
vi.mock("@/components/ui", () => ({ Button: "Button", Card: "Card", Chips: "Chips", Choice: "Choice", Copy: "Copy", Field: "Field", 
  Icon: "Icon", Notice: "Notice", PressTarget: "PressTarget", Screen: "Screen", Section: "Section", tap: vi.fn(), useColors: () => ({}), useToast: () => m.toast }));
import HospitalBag from "../app/hospital-bag";

const bag = (over: Partial<BabyRecord> = {}): BabyRecord => ({ id: "bag", kind: "routine", title: "Hospital bag", body: "", child_id: null,
  occurred_at: "2026-11-15T00:00:00.000Z", revision: 2, created_at: "", updated_at: "2026-11-15T01:00:00.000Z",
  data: { routine_type: "checklist", items: starterItems(), enabled: false, repeat: "none" }, ...over } as BabyRecord);

describe("the list", () => {
  it("starts with every section, nothing ticked, with ids the API accepts", () => {
    const items = starterItems();
    expect(items.length).toBe(Object.values(starterBag).flat().length);
    expect(new Set(items.map((item) => item.id)).size).toBe(items.length);
    expect(items.every((item) => !item.done && item.id.length <= 80 && item.label.length <= 500)).toBe(true);
    expect(grouped(bag()).map((section) => section.title)).toEqual(bagSections.map((section) => section.title));
    expect(items.find((item) => item.id === "bag:baby:car-seat")?.label).toBe("Rear-facing car seat, installed before the day");
    expect(items.find((item) => item.id === "bag:mom:pillow")?.label).toBe("Own pillow, in a colored pillowcase");
  });
  it("is found among her lists, newest first, and nothing else is", () => {
    const other = { ...bag({ id: "evening", title: "Evening routine" }), data: { routine_type: "checklist", items: [{ id: "x", label: "Bath", done: false }] } } as BabyRecord;
    expect(isBag(other)).toBe(false);
    expect(findBag([other, bag({ id: "old", updated_at: "2026-11-01" }), bag({ id: "new" })])?.id).toBe("new");
    expect(findBag([other])).toBeUndefined();
  });
  it("puts the starter bag first, and never hides a list she called Hospital bag herself", () => {
    const hers = bag({ id: "hers", updated_at: "2026-11-16T09:00:00.000Z", data: { routine_type: "checklist", items: [{ id: "a", label: "Snacks", done: true }] } });
    const starter = bag({ id: "starter", updated_at: "2026-11-15T09:00:00.000Z" });
    // Hers is newer, but the starter bag is the one the screen is built around; hers is listed under it.
    expect(findBags([hers, starter]).map((row) => row.id)).toEqual(["starter", "hers"]);
    expect(findBag([hers])?.id).toBe("hers");
  });
  it("counts, ticks, adds in its section and removes", () => {
    let row = bag();
    expect(packedLine(row)).toBe(`0 of ${starterItems().length} packed`);
    row = { ...row, data: toggled(row, "bag:mom:robe") };
    expect(packedLine(row)).toBe(`1 of ${starterItems().length} packed`);
    row = { ...row, data: added(row, "baby", "  Pacifier  ", "k1") };
    const baby = grouped(row).find((section) => section.id === "baby")!.items;
    expect(baby.at(-1)).toEqual({ id: "bag:baby:k1", label: "Pacifier", done: false });
    row = { ...row, data: removed(row, "bag:baby:k1") };
    expect(row.data.items!.some((item) => item.id === "bag:baby:k1")).toBe(false);
    expect(packedLine({ ...row, data: { ...row.data, items: [{ id: "bag:mom:a", label: "A", done: true }] } })).toBe("All 1 packed");
  });
  it("stays the bag with every starter line removed, and nothing else titled otherwise is", () => {
    expect(isBag(bag({ data: { ...bag().data, items: [] } }))).toBe(true);
    expect(isBag(bag({ title: "Evening", data: { ...bag().data, items: [] } }))).toBe(false);
  });
  it("keeps a line added in the routine editor, under Also packing", () => {
    expect(sectionOf("4f0c-uuid")).toBe("other");
    expect(sectionOf("bag:nope:x")).toBe("other");
    const row = bag({ data: { ...bag().data, items: [...starterItems(), { id: "plain", label: "Snacks for nurses", done: false }] } });
    expect(grouped(row).at(-1)).toMatchObject({ title: "Also packing", items: [{ label: "Snacks for nurses" }] });
  });
});

describe("the screen", () => {
  let renderer: ReactTestRenderer | undefined;
  const all = (type: string) => renderer!.root.findAll((node) => String(node.type) === type);
  const button = (title: string) => all("Button").find((node) => node.props.title === title)!;
  const setup = (records: BabyRecord[], spaces: unknown[] = []) => {
    m.baby = { records, state: { bootstrap: { generation: 3, spaces } }, queue: vi.fn(async () => undefined) };
  };
  beforeEach(() => { vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true); m.toast.mockClear(); });
  afterEach(async () => { await act(async () => renderer?.unmount()); renderer = undefined; vi.unstubAllGlobals(); });
  const mount = async () => { await act(async () => { renderer = create(<HospitalBag />); }); };
  const titles = () => all("Section").map((node) => node.props.title);

  it("on her partner's phone, the sections are for Kami and for him, and the intro and starter lines don't say \"you\" about her", async () => {
    setup([bag()], [{ id: "fam", kind: "family", role: "parent", generation: 1 }]);
    Object.assign(m.baby.state, { bootstrap: { generation: 3, profile: { timezone: "Pacific/Guam" }, people: { kami: "Kami" }, spaces: [{ id: "fam", kind: "family", role: "parent", generation: 1 }],
      children: [{ id: "c", name: "Baby", due_date: "2026-12-10", birth_date: null, space_id: "fam", details: { expecting_member: "kami", expecting_confirmed: true } }] } });
    Object.assign(m.baby, { owner: "leon", api: { familyMembers: vi.fn(async () => ({ items: [{ app_user_id: "kami", role: "parent", status: "active" }, { app_user_id: "leon", role: "parent", status: "active" }] })) } });
    await mount();
    expect(titles()).toEqual(["For Kami", "For baby", "For you", "Papers & phone"]);
    await act(async () => renderer!.unmount());
    // Hers, and a phone that doesn't know yet.
    m.baby.owner = "kami";
    await mount();
    expect(titles()).toEqual(["For you", "For baby", "For your partner", "Papers & phone"]);
    await act(async () => renderer!.unmount());
    m.baby.owner = "leon"; m.baby.state.bootstrap.children[0].details = { expecting_member: "leon", expecting_confirmed: false };
    await mount();
    expect(titles()).toEqual(["For the person giving birth", "For baby", "For their partner", "Papers & phone"]);
    await act(async () => renderer!.unmount());
    // A new starter list reads right for whoever packs it.
    expect(Object.values(starterBag).flat().map(([, label]) => label).join(" | ")).not.toMatch(/\bYour\b|\byour\b/);
  });

  it("starts the starter list in one tap, as an ordinary checklist with no reminder", async () => {
    setup([]);
    await mount();
    await act(async () => { await button("Start my hospital bag").props.onPress(); });
    const change = m.baby.queue.mock.calls[0][0];
    expect(change).toMatchObject({ type: "save", generation: 3, files: [],
      record: { kind: "routine", title: "Hospital bag", child_id: null, data: { routine_type: "checklist", enabled: false, repeat: "none" } } });
    expect(change.record.data.items).toHaveLength(starterItems().length);
  });
  it("shows her own Hospital bag list under the starter one, to tick or open", async () => {
    const hers = bag({ id: "hers", revision: 4, data: { routine_type: "checklist", items: [{ id: "a", label: "Snacks", done: false }] } });
    setup([hers, bag()]);
    await mount();
    const extra = all("Section").find((node) => node.props.title === "Hospital bag" && node.findAll((n) => String(n.type) === "Choice").some((n) => n.props.label === "Snacks"))!;
    expect(extra).toBeTruthy();
    await act(async () => { extra.findAll((n) => String(n.type) === "Choice")[0].props.onPress(); });
    expect(m.baby.queue.mock.calls[0][0].record).toMatchObject({ id: "hers", data: { items: [{ id: "a", done: true }] } });
    await act(async () => { extra.findAll((n) => String(n.type) === "Button").find((n) => n.props.title === "Open this list")!.props.onPress(); });
    expect(m.push).toHaveBeenCalledWith({ pathname: "/record/[id]", params: { id: "hers" } });
  });
  it("ticks an item off with one tap, and says who sees it", async () => {
    setup([bag()], [{ id: "f", kind: "family", role: "parent" }]);
    await mount();
    expect(all("Screen")[0].props.subtitle).toBe(`0 of ${starterItems().length} packed · shared with your family`);
    await act(async () => { all("Choice")[0].props.onPress(); });
    const saved = m.baby.queue.mock.calls[0][0].record;
    expect(saved).toMatchObject({ id: "bag", revision: 2 });
    expect(saved.data.items[0]).toMatchObject({ id: "bag:mom:robe", done: true });
    // The sync line comes and goes as she ticks; under the list it never moves the next row from under her thumb.
    const order = renderer!.root.findAll((node) => ["Choice", "SyncStatus"].includes(String(node.type))).map((node) => String(node.type));
    expect(order.at(-1)).toBe("SyncStatus");
  });
  it("in Edit, keeps every line's height and adds from one button at the bottom, so nothing moves (UI-07, #1009)", async () => {
    setup([bag()]);
    await mount();
    const lines = () => all("Section").flatMap((section) => section.children.map((node) => typeof node === "string" ? node : String(node.type)));
    expect(new Set(lines())).toEqual(new Set(["Choice"]));
    expect(all("Screen")[0].props.footer).toBeUndefined();
    await act(async () => { all("Screen")[0].props.action.props.onPress(); });
    // Each line drawn with Choice's own room (13pt above and below, at least 50pt), and no field opens in any section.
    expect(lines()).toHaveLength(starterItems().length);
    expect(new Set(lines())).toEqual(new Set(["PressTarget"]));
    expect(all("PressTarget")[0].props.style).toMatchObject({ paddingVertical: 13, minHeight: 50, gap: 12 });
    // Its words allow for the icon as Choice's do, so a long one is the same size in both.
    expect(all("PressTarget")[0].findAll((node) => String(node.type) === "Copy")[0].props.inside).toBe(34);
    expect(all("Field")).toEqual([]);
    expect(all("Screen")[0].props.footer.props.title).toBe("Add something");
    // At the largest text it stays one line, docked, with the list above it (#1051 walk).
    expect(all("Screen")[0].props.footer.props.maxFontSizeMultiplier).toBe(1.6);
  });
  it("in Edit, adds to a section and removes with Undo", async () => {
    setup([bag()]);
    await mount();
    await act(async () => { all("Screen")[0].props.action.props.onPress(); });
    await act(async () => { all("Screen")[0].props.footer.props.onPress(); });
    await act(async () => { all("Chips")[0].props.onChange("baby"); });
    const field = all("Field").find((node) => node.props.label === "Add something for baby")!;
    await act(async () => { field.props.onChange("Pacifier"); });
    await act(async () => { all("Sheet")[0].findAll((node) => String(node.type) === "Button" && node.props.title === "Add")[0].props.onPress(); });
    expect(m.baby.queue.mock.calls[0][0].record.data.items.some((item: { label: string }) => item.label === "Pacifier")).toBe(true);
    expect(m.baby.queue.mock.calls[0][0].record.data.items.find((item: { label: string }) => item.label === "Pacifier").id).toMatch(/^bag:baby:/);
    expect(all("Sheet")).toEqual([]);
    const removeRobe = all("PressTarget").find((node) => node.props.accessibilityLabel === "Remove Robe or loose, comfortable clothes")!;
    await act(async () => { removeRobe.props.onPress(); });
    expect(m.baby.queue.mock.calls[1][0].record.data.items.some((item: { id: string }) => item.id === "bag:mom:robe")).toBe(false);
    expect(m.toast.mock.calls[0][0]).toBe("Removed Robe or loose, comfortable clothes");
    // A second bag, newer, from the other phone: Undo still goes back into this one.
    m.baby.records = [bag({ id: "other", updated_at: "2026-11-16T00:00:00.000Z" }), { ...bag(), data: m.baby.queue.mock.calls[1][0].record.data }];
    await act(async () => { m.toast.mock.calls[0][1].onPress(); });
    expect(m.baby.queue.mock.calls[2][0].record).toMatchObject({ id: "bag" });
    expect(m.baby.queue.mock.calls[2][0].record.data.items[0]).toMatchObject({ id: "bag:mom:robe" });
  });
  describe("adding in the sheet (#1051 review)", () => {
    const openSheet = async () => {
      await act(async () => { all("Screen")[0].props.action.props.onPress(); });
      await act(async () => { all("Screen")[0].props.footer.props.onPress(); });
      await act(async () => { all("Field")[0].props.onChange("Pacifier"); });
    };
    const addButton = () => all("Sheet")[0].findAll((node) => String(node.type) === "Button" && node.props.title === "Add")[0];
    it("adds one line on a double tap or Return then Add, and can't be closed while it's on its way", async () => {
      setup([bag()]);
      let release!: () => void;
      m.baby.queue = vi.fn(() => new Promise<void>((done) => { release = done; }));
      await mount();
      await openSheet();
      await act(async () => { void addButton().props.onPress(); void all("Field")[0].props.onSubmit(); void addButton().props.onPress(); });
      expect(m.baby.queue).toHaveBeenCalledTimes(1);
      expect(all("Sheet")[0].props.busy).toBe(true);
      expect(addButton().props.busy).toBe(true);
      expect(all("Sheet")[0].findAll((node) => String(node.type) === "Button" && node.props.title === "Cancel")[0].props.disabled).toBe(true);
      await act(async () => { release(); });
      expect(all("Sheet")).toEqual([]);
    });
    it("stays open when Cancel or a tap above lands in the same moment as Add, and rests its fields while it's on its way (#1054)", async () => {
      setup([bag()]);
      let release!: () => void;
      m.baby.queue = vi.fn(() => new Promise<void>((done) => { release = done; }));
      await mount();
      await openSheet();
      // All from the same frame: Cancel and the sheet still have the props they had before Add was tapped.
      const sheet = all("Sheet")[0], cancel = sheet.findAll((node) => String(node.type) === "Button" && node.props.title === "Cancel")[0];
      await act(async () => { void addButton().props.onPress(); cancel.props.onPress(); sheet.props.onClose(); });
      expect(all("Sheet")).toHaveLength(1);
      expect(all("Field")[0].props.disabled).toBe(true);
      expect(all("Chips")[0].props.disabled).toBe(true);
      await act(async () => { release(); });
      expect(all("Sheet")).toEqual([]);
    });
    it("keeps what she typed and says why in the sheet when it can't be kept", async () => {
      setup([bag()]);
      m.baby.queue = vi.fn(async () => { throw Error("This phone is full. Free up some space and try again."); });
      await mount();
      await openSheet();
      await act(async () => { await addButton().props.onPress(); });
      expect(all("Sheet")).toHaveLength(1);
      expect(all("Field")[0].props.value).toBe("Pacifier");
      expect(all("SheetProblem")[0].props.children).toBe("This phone is full. Free up some space and try again.");
      // Straight under Add, above Cancel.
      const order = all("Sheet")[0].children.map((node) => typeof node === "string" ? node : String(node.type) === "Button" ? node.props.title : typeof node.type === "function" ? "SheetProblem" : String(node.type));
      expect(order.slice(-3)).toEqual(["Add", "SheetProblem", "Cancel"]);
      expect(m.toast).not.toHaveBeenCalled();
    });
  });
});
