import React from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { emptyState, optimisticRecord, type BabyRecord, type DeviceState, type Mutation } from "./models";
import { careFirst, pendingRecords, waitingForEarlier } from "./outbox";

const scope = vi.hoisted(() => ({ account: null as any, os: "ios", native: true as boolean, heard: vi.fn(), toast: vi.fn(), alert: vi.fn(), push: vi.fn(), tap: vi.fn() }));
vi.mock("react-native", () => ({
  Alert: { alert: (...args: unknown[]) => scope.alert(...args) },
  Platform: { get OS() { return scope.os; } }, Share: { share: vi.fn() }, View: "View", Text: "Text", ScrollView: "ScrollView",
  useWindowDimensions: () => ({ fontScale: 1, width: 390 }),
  AccessibilityInfo: { isScreenReaderEnabled: async () => { scope.heard(); return false; }, addEventListener: () => scope.heard() },
}));
/** The native menu's views are drawn as plain elements, so a test reads the menu from their props. */
vi.mock("expo", () => ({ requireOptionalNativeModule: (name: string) => scope.native && name === "ExpoRouterNativeLinkPreview" ? {} : null,
  requireNativeView: (_: string, view: string) => view }));
vi.mock("expo-router", () => ({ Stack: { Screen: () => null }, router: { push: (route: unknown) => scope.push(route), back: vi.fn() } }));
vi.mock("expo-crypto", () => { let id = 0; return { randomUUID: () => `id-${++id}` }; });
vi.mock("@/lib/context", () => ({ useBaby: () => scope.account }));
vi.mock("@/lib/models", () => import("./models"));
vi.mock("@/lib/outbox", () => import("./outbox"));
vi.mock("@/lib/care-format", () => import("./care-format"));
vi.mock("@/lib/feed-reducer", () => import("./feed-reducer"));
vi.mock("@/lib/tracker", () => import("./tracker"));
vi.mock("@/lib/contractions", () => import("./contractions"));
vi.mock("@/lib/kicks", () => import("./kicks"));
const ui = vi.hoisted(() => ({ useToast: () => scope.toast, tap: (...args: unknown[]) => scope.tap(...args), PressTarget: "PressTarget", Icon: "Icon", Button: "Button", Card: "Card", Copy: "Copy",
  fonts: {}, radii: {}, typeScale: { caption: {} }, useColors: () => ({}) }));
vi.mock("@/components/ui", () => ui);
vi.mock("../components/ui", () => ui);
vi.mock("@/components/category-picker", () => ({ CategoryPicker: () => null }));
vi.mock("@/components/tab-stack", () => ({ headerActions: () => ({}), CareActions: () => null, HeaderPill: "HeaderPill", HeaderIconButton: "HeaderIconButton" }));
vi.mock("../components/detail-chrome", () => ({ MenuButton: "MenuButton", ActionSheet: "ActionSheet" }));
/** A list's row as RecordRow draws it: one pressable that opens the entry, put in `menu` when it's given. */
vi.mock("../components/record-row", async () => {
  const { createElement } = await import("react");
  return { recordIcon: () => "ellipse-outline", RecordRow: ({ record, menu, onPress }: { record: BabyRecord; menu?: (row: React.ReactElement, href: unknown, title: string) => React.ReactNode; onPress?: () => void }) => {
    const href = { pathname: "/record/[id]", params: { id: record.id } }, row = createElement("PressTarget", { accessibilityRole: "button", onPress: onPress ?? (() => scope.push(href)) });
    return menu && !onPress ? menu(row, href, record.kind) : row;
  } };
});
import { RecordMenuRow, TrackerLogRow } from "../components/row-menu";
import { notDeleted } from "../components/delete-entry";
import { menuDismissMs } from "../components/item-context-menu";

const now = new Date("2026-12-21T20:00:00.000Z"), at = (minutesAgo: number) => new Date(now.getTime() - minutesAgo * 60_000).toISOString();
const row = (kind: BabyRecord["kind"], data: BabyRecord["data"] = {}, id: string = kind): BabyRecord =>
  ({ ...optimisticRecord({ id, kind, title: kind, body: "", child_id: "juniper", occurred_at: at(30), data }), revision: 2 });
let renderer: ReactTestRenderer | undefined;
function setup(records: BabyRecord[], outbox: Mutation[] = []) {
  const b = {
    owner: "k",
    get records() { return pendingRecords(b.state); },
    latest: () => b.state,
    state: { ...emptyState(), records, outbox, bootstrap: { generation: 2, active: true, ai_available: false, personal_space_id: undefined,
      children: [{ id: "juniper", name: "Juniper", birth_date: "2026-12-01", revision: 1 }], profile: { display_name: "K", timezone: "Pacific/Guam", ai_consent: false } } } as unknown as DeviceState,
    commit: vi.fn(async (change: (state: DeviceState) => DeviceState) => { b.state = change(b.state); }),
    queue: vi.fn(async (m: Mutation) => { b.state = { ...b.state, outbox: [...b.state.outbox, m] }; }),
    sync: vi.fn(async () => undefined),
  };
  scope.account = b;
  return b;
}
async function show(record: BabyRecord) {
  await act(async () => { renderer = create(<TrackerLogRow record={record} rows={scope.account.records} now={now} />); });
  return renderer!.root;
}
type Descriptor = { id?: string; label: string; icon?: string; destructive?: boolean; inline?: boolean; actions?: Descriptor[]; onPress?: () => void };
const choice = "LinkPreviewNativeActionView";
/** The native menu as iOS would build it, from the views drawn: one with others in it is a menu. */
function menuTree(root: ReactTestRenderer["root"]): Descriptor[] {
  const inside = (node: ReactTestRenderer["root"]): ReactTestRenderer["root"][] => node.children.flatMap((kid) => typeof kid === "string" ? [] : (kid.type as unknown) === choice ? [kid] : inside(kid));
  const read = (node: ReactTestRenderer["root"]): Descriptor => {
    const kids = inside(node);
    return kids.length ? { label: node.props.title, icon: node.props.icon, inline: node.props.displayInline, actions: kids.map(read) }
      : { label: node.props.title, icon: node.props.icon, destructive: node.props.destructive, onPress: node.props.onSelected };
  };
  const row = nativeRow(root);
  return row ? read(inside(row)[0]).actions! : [];
}
const nativeRow = (root: ReactTestRenderer["root"]) => root.findAll((node) => (node.type as unknown) === "NativeLinkPreviewView")[0];
const names = (tree: Descriptor[]): unknown[] => tree.map((one) => one.actions ? { [one.label || "inline"]: names(one.actions) } : one.label);
const pick = (tree: Descriptor[], label: string): Descriptor | undefined => tree.flatMap((one) => one.actions ? [pick(one.actions, label)] : [one]).find((one) => one?.label === label);
/** Picks a native menu choice and lets the menu go away. */
async function choose(root: ReactTestRenderer["root"], label: string) {
  await act(async () => { pick(menuTree(root), label)!.onPress!(); });
  await act(async () => { await vi.advanceTimersByTimeAsync(menuDismissMs); });
}

beforeEach(() => {
  vi.useFakeTimers({ now });
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("RN$Bridgeless", true);
  scope.os = "ios"; scope.native = true;
  for (const fn of [scope.toast, scope.alert, scope.push, scope.heard, scope.tap]) fn.mockReset();
  scope.toast.mockImplementation(() => () => undefined);
});
afterEach(async () => { await act(async () => renderer?.unmount()); renderer = undefined; vi.useRealTimers(); vi.unstubAllGlobals(); });

describe("the iOS menu on a Tracker row", () => {
  it("builds a saved feed's menu: Edit, the spit-up submenu, and Delete in its own section last", async () => {
    setup([row("feeding", { method: "bottle", amount: 4, unit: "oz" }, "feed")]);
    const tree = menuTree(await show(scope.account.records[0]));
    expect(names(tree)).toEqual(["Edit", { "Spit up after this": ["Small spit-up", "More details…"] }, "Add a photo", { inline: ["Delete feed"] }]);
    expect(tree.map((one) => one.icon)).toEqual(["pencil", "drop", "camera", undefined]);
    expect(tree[3]).toMatchObject({ inline: true, actions: [{ label: "Delete feed", icon: "trash", destructive: true }] });
  });
  it("gives a diaper Edit, Add a photo then Delete, and an open sleep Finish sleep now then Edit", async () => {
    setup([row("diaper", { type: "wet" })]);
    expect(names(menuTree(await show(scope.account.records[0])))).toEqual(["Edit", "Add a photo", { inline: ["Delete diaper"] }]);
    await act(async () => renderer!.unmount());
    // One with photos already says it can take them off too.
    setup([row("spit_up", { type: "spit_up", attachment_ids: ["juniper-photo"] })]);
    expect(names(menuTree(await show(scope.account.records[0])))).toEqual(["Edit", "Add or remove photos", { inline: ["Delete spit-up"] }]);
    await act(async () => renderer!.unmount());
    setup([row("sleep")]);
    expect(names(menuTree(await show(scope.account.records[0])))).toEqual(["Finish sleep now", "Edit"]);
  });
  it("draws a running feed's row with no menu, opening it on a tap as before", async () => {
    const running = { ...row("feeding", { method: "breast", actions: [{ id: "s", action: "start", at: at(10), side: "left" }] }, "running"), occurred_at: at(10) };
    setup([running]);
    const root = await show(running);
    expect(nativeRow(root)).toBeUndefined();
    await act(async () => { root.findByType("PressTarget" as React.ElementType).props.onPress(); });
    expect(scope.push).toHaveBeenCalledExactlyOnceWith({ pathname: "/record/[id]", params: { id: "running" } });
  });
  it("opens the entry once on a plain tap, and keeps the row a button", async () => {
    setup([row("diaper")]);
    const target = (await show(scope.account.records[0])).findByType("PressTarget" as React.ElementType);
    expect(target.props.accessibilityRole).toBe("button");
    await act(async () => { target.props.onPress({}); });
    expect(scope.push).toHaveBeenCalledExactlyOnceWith({ pathname: "/record/[id]", params: { id: "diaper" } });
  });
  it("is one named button with every choice as its action, whichever of VoiceOver, Voice Control and Switch Control is on", async () => {
    setup([row("feeding", { method: "bottle" }, "feed")]);
    const root = await show(scope.account.records[0]), target = root.findByType("PressTarget" as React.ElementType);
    // All three read the accessibility tree. iOS tells an app only about VoiceOver, so nothing here may depend on asking.
    expect(scope.heard).not.toHaveBeenCalled();
    // A view with no size (`display: contents`, as expo-router's Link draws) is left out of that tree with its row in it.
    expect(nativeRow(root).props.style).toBeUndefined();
    expect(nativeRow(root).findAllByType("PressTarget" as React.ElementType)).toEqual([target]);
    for (const hides of ["accessible", "accessibilityElementsHidden", "importantForAccessibility", "pointerEvents"]) expect(target.props[hides]).toBeUndefined();
    // Voice Control says its name, Switch Control and VoiceOver land on it, and all of them offer its actions.
    expect(target.props).toMatchObject({ accessibilityRole: "button", accessibilityLabel: expect.stringContaining("Bottle"), accessibilityHint: "Opens this entry to change it" });
    expect(target.props.accessibilityActions).toEqual([{ name: "edit", label: "Edit" }, { name: "spit_up_small", label: "Spit up after this: Small spit-up" },
      { name: "spit_up_details", label: "Spit up after this: More details…" }, { name: "add_photo", label: "Add a photo" }, { name: "delete", label: "Delete feed" }]);
    // Nothing is closing, so nothing waits.
    await act(async () => { target.props.onAccessibilityAction({ nativeEvent: { actionName: "edit" } }); });
    expect(scope.push).toHaveBeenCalledExactlyOnceWith({ pathname: "/edit", params: { id: "feed", kind: "feeding" } });
    await act(async () => { target.props.onAccessibilityAction({ nativeEvent: { actionName: "delete" } }); });
    expect(scope.alert).toHaveBeenCalledWith("Delete this entry?", "You can undo this right after.", expect.any(Array));
  });
  it("opens Edit and More details… only once the menu has gone", async () => {
    setup([row("feeding", { method: "bottle" }, "feed")]);
    const root = await show(scope.account.records[0]);
    await act(async () => { pick(menuTree(root), "Edit")!.onPress!(); });
    expect(scope.push).not.toHaveBeenCalled();
    await act(async () => { await vi.advanceTimersByTimeAsync(menuDismissMs); });
    expect(scope.push).toHaveBeenCalledExactlyOnceWith({ pathname: "/edit", params: { id: "feed", kind: "feeding" } });
    await choose(root, "More details…");
    expect(scope.push).toHaveBeenLastCalledWith({ pathname: "/edit", params: { kind: "spit_up", child: "juniper", day: undefined, feed: "feed" } });
  });
  it("opens the editor with the photo picker on Add a photo, once the menu has gone", async () => {
    setup([row("feeding", { method: "bottle" }, "feed")]);
    const root = await show(scope.account.records[0]);
    await act(async () => { pick(menuTree(root), "Add a photo")!.onPress!(); });
    expect(scope.push).not.toHaveBeenCalled();
    await act(async () => { await vi.advanceTimersByTimeAsync(menuDismissMs); });
    expect(scope.push).toHaveBeenCalledExactlyOnceWith({ pathname: "/edit", params: { id: "feed", kind: "feeding", photo: "1" } });
  });
  it("drops a choice still waiting for the menu to go when the row goes first", async () => {
    setup([row("diaper")]);
    const root = await show(scope.account.records[0]);
    await act(async () => { pick(menuTree(root), "Delete diaper")!.onPress!(); });
    await act(async () => renderer!.unmount());
    renderer = undefined;
    await act(async () => { await vi.advanceTimersByTimeAsync(menuDismissMs); });
    expect(scope.alert).not.toHaveBeenCalled();
  });
  it("asks before deleting, after the menu has gone, then deletes with Undo", async () => {
    setup([row("diaper")]);
    const root = await show(scope.account.records[0]);
    await act(async () => { pick(menuTree(root), "Delete diaper")!.onPress!(); });
    expect(scope.alert).not.toHaveBeenCalled();
    await act(async () => { await vi.advanceTimersByTimeAsync(menuDismissMs); });
    expect(scope.alert).toHaveBeenCalledExactlyOnceWith("Delete this entry?", "You can undo this right after.", expect.any(Array));
    const confirm = scope.alert.mock.calls[0][2].find((button: { text: string }) => button.text === "Delete entry");
    await act(async () => { await confirm.onPress(); });
    expect(scope.account.records).toEqual([]);
    expect(scope.toast).toHaveBeenCalledWith("Diaper deleted.", expect.objectContaining({ label: "Undo" }));
  });
  it("logs a small spit-up after the feed in one tap, linked to it, and Undo takes it back", async () => {
    const b = setup([row("feeding", { method: "bottle" }, "feed")]);
    const root = await show(b.records[0]);
    await act(async () => { pick(menuTree(root), "Small spit-up")!.onPress!(); });
    const spitUp = b.records.find((one) => one.kind === "spit_up")!;
    expect(spitUp).toMatchObject({ child_id: "juniper", occurred_at: now.toISOString(), data: { type: "spit_up", size: "small", feed_id: "feed" } });
    expect(b.state.outbox).toEqual([expect.objectContaining({ type: "save", held_create: true, record: expect.objectContaining({ id: spitUp.id }) })]);
    expect(scope.alert).not.toHaveBeenCalled();
    const [message, undo] = scope.toast.mock.calls[0];
    expect(message).toBe("Small spit-up logged.");
    await act(async () => { await undo.onPress(); });
    expect(b.records.map((one) => one.id)).toEqual(["feed"]);
    expect(b.state.outbox).toEqual([]);
    expect(scope.toast).toHaveBeenLastCalledWith("Undone.");
  });
  it("holds a spit-up after a feed that's still on this phone until the feed's own save has gone", async () => {
    const feed = row("feeding", { method: "bottle", amount: 2, unit: "oz" }, "offline-feed"),
      queued: Mutation = { id: "feed-save", generation: 2, type: "save", record: feed, files: [] };
    const b = setup([], [queued]);
    const root = await show(b.records[0]);
    await act(async () => { pick(menuTree(root), "Small spit-up")!.onPress!(); });
    const spitUp = b.state.outbox[1];
    expect(spitUp).toMatchObject({ type: "save", record: { kind: "spit_up", data: { feed_id: "offline-feed" } } });
    // Quick care goes first, but in the order it was made, and the spit-up waits on its feed.
    expect(careFirst(b.state.outbox).map((m) => m.id).slice(0, 2)).toEqual(["feed-save", spitUp.id]);
    expect(waitingForEarlier(b.state.outbox, spitUp)).toBe(true);
    expect(waitingForEarlier(b.state.outbox.slice(1), spitUp)).toBe(false);
  });
});

describe("the long press on Android and the web", () => {
  it("opens the app's own sheet with the same choices, and gives TalkBack and VoiceOver the same list", async () => {
    scope.os = "android";
    setup([row("feeding", { method: "bottle" }, "feed")]);
    const root = await show(scope.account.records[0]), target = () => root.findByType("PressTarget" as React.ElementType);
    expect(nativeRow(root)).toBeUndefined();
    expect(target().props.accessibilityActions).toEqual([{ name: "edit", label: "Edit" }, { name: "spit_up_small", label: "Spit up after this: Small spit-up" },
      { name: "spit_up_details", label: "Spit up after this: More details…" }, { name: "add_photo", label: "Add a photo" }, { name: "delete", label: "Delete feed" }]);
    await act(async () => { target().props.onLongPress(); });
    expect(scope.tap).toHaveBeenCalledWith("hold");
    const sheet = root.findByType("ActionSheet" as React.ElementType).props;
    expect(sheet.visible).toBe(true);
    expect(sheet.actions.map((one: { title: string; detail?: string; destructive?: boolean }) => [one.title, one.detail, !!one.destructive])).toEqual([
      ["Edit", undefined, false], ["Small spit-up", "Spit up after this", false], ["More details…", "Spit up after this", false], ["Add a photo", undefined, false], ["Delete feed", undefined, true]]);
    // The same actions behind both: VoiceOver's Delete asks, as the sheet's does.
    await act(async () => { target().props.onAccessibilityAction({ nativeEvent: { actionName: "delete" } }); });
    expect(scope.alert).toHaveBeenCalledWith("Delete this entry?", "You can undo this right after.", expect.any(Array));
    await act(async () => { target().props.onPress(); });
    expect(scope.push).toHaveBeenCalledExactlyOnceWith({ pathname: "/record/[id]", params: { id: "feed" } });
  });
  it("falls back the same way on an iOS build without the native menu, rather than drawing nothing", async () => {
    scope.native = false;
    setup([row("diaper")]);
    const root = await show(scope.account.records[0]);
    expect(nativeRow(root)).toBeUndefined();
    expect(root.findByType("PressTarget" as React.ElementType).props.accessibilityActions).toEqual([{ name: "edit", label: "Edit" }, { name: "add_photo", label: "Add a photo" }, { name: "delete", label: "Delete diaper" }]);
  });
});

describe("a list's log row: Care logs, Stats' details and Search", () => {
  async function list(record: BabyRecord) {
    await act(async () => { renderer = create(<RecordMenuRow record={record} now={now} />); });
    return renderer!.root;
  }
  const family = () => ({ ...scope.account.state.bootstrap, personal_space_id: "me",
    spaces: [{ id: "me", kind: "personal", role: "owner", generation: 1 }, { id: "fam", kind: "family", role: "parent", generation: 1, access_version: 1 }] });
  it("gives a care log the same menu, and opens it once on a plain tap, as before", async () => {
    setup([row("diaper", { type: "wet" })]);
    const root = await list(scope.account.records[0]);
    expect(names(menuTree(root))).toEqual(["Edit", "Add a photo", { inline: ["Delete diaper"] }]);
    await act(async () => { root.findByType("PressTarget" as React.ElementType).props.onPress({}); });
    expect(scope.push).toHaveBeenCalledExactlyOnceWith({ pathname: "/record/[id]", params: { id: "diaper" } });
  });
  it("draws a note with no menu, tapping as it did", async () => {
    setup([row("journal")]);
    const root = await list(scope.account.records[0]);
    expect(nativeRow(root)).toBeUndefined();
    await act(async () => { root.findByType("PressTarget" as React.ElementType).props.onPress(); });
    expect(scope.push).toHaveBeenCalledExactlyOnceWith({ pathname: "/record/[id]", params: { id: "journal" } });
  });
  it("gives a search result this phone doesn't hold Edit and Add a photo, but no Delete", async () => {
    const b = setup([]), found = { ...row("diaper", { type: "wet" }, "juniper-found"), space_id: "fam", generation: 1 };
    b.state = { ...b.state, bootstrap: family() } as DeviceState;
    const root = await list(found);
    expect(names(menuTree(root))).toEqual(["Edit", "Add a photo"]);
  });
  it("gives a feed timer only Search read, still running, no menu, as on Tracker", async () => {
    setup([]);
    const running = { ...row("feeding", { method: "breast", actions: [{ id: "s", action: "start", at: at(10), side: "left" }] }, "juniper-running"), occurred_at: at(10) };
    const root = await list(running);
    expect(nativeRow(root)).toBeUndefined();
  });
  it("says so when a log goes before her Delete does, rather than closing as if it went", async () => {
    const b = setup([row("diaper", { type: "wet" }, "juniper-diaper")]);
    const root = await list(b.records[0]);
    await choose(root, "Delete diaper");
    // The other phone deleted it while she was asked.
    b.state = { ...b.state, records: [] };
    const button = scope.alert.mock.calls[0][2].find((one: { text: string }) => one.text === "Delete entry");
    await act(async () => { await button.onPress(); });
    expect(b.state.outbox).toEqual([]);
    expect(scope.toast).toHaveBeenCalledExactlyOnceWith(notDeleted);
  });
});
