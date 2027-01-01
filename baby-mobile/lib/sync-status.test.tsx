import React from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { emptyState, type DeviceState, type Mutation } from "./models";

const scope = vi.hoisted(() => ({ account: null as any, fontScale: 1 }));
vi.mock("expo-router", () => ({ router: { push: vi.fn() } }));
vi.mock("react-native", () => ({ View: "View", useWindowDimensions: () => ({ width: 375, fontScale: scope.fontScale }) }));
vi.mock("@/lib/context", () => ({ useBaby: () => scope.account }));
vi.mock("../components/ui", () => ({ Copy: "Copy", PressTarget: "PressTarget", Row: "Row", Icon: "Icon", useColors: () => ({}) }));
import { heldUpgradeNotice } from "./outbox";
import { SyncMark, SyncStatus } from "../components/sync-status";

const prefs: Mutation = { id: "p", generation: 1, type: "reminder_prefs", patch: { kinds: { event: { enabled: true } } } };
let view: ReactTestRenderer;
const render = async (reminders?: { push: boolean }) => {
  scope.account = { online: true, syncing: false, error: "", unreachable: false, state: { ...emptyState(), outbox: [prefs], bootstrap: { generation: 1, children: [], reminders } } as unknown as DeviceState };
  await act(async () => { view = create(<SyncStatus />); });
};
beforeEach(() => { vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true); vi.stubGlobal("React", React); });
afterEach(async () => { await act(async () => view.unmount()); vi.unstubAllGlobals(); });

it("settings kept while the flag is off don't read as something still sending", async () => {
  await render();
  expect(view.toJSON()).toBeNull();
});
it("with the flag on they do", async () => {
  await render({ push: true });
  expect(view.root.findAll((n) => String(n.type) === "PressTarget")).toHaveLength(1);
});

it("keeps unfinished drafts discoverable with no queued work or family notice", async () => {
  await render(); scope.account.state.outbox = [];
  scope.account.state.heldDrafts = [{ id: "held", draft: {} }];
  await act(async () => view.update(<SyncStatus />));
  const row = view.root.findAll((n) => String(n.type) === "Row")[0];
  expect(row.props.title).toBe("1 unfinished draft");
  expect(row.props.detail).toContain("on this phone");
});

it("shows the upgrade explanation together with the unfinished-draft count", async () => {
  await render(); scope.account.state.outbox = []; scope.account.state.heldDrafts = [{ id: "held", draft: {} }];
  scope.account.state.feedNotices = [heldUpgradeNotice];
  await act(async () => view.update(<SyncStatus />));
  const row = view.root.findAll((n) => String(n.type) === "Row")[0];
  expect(row.props.title).toBe("1 unfinished draft"); expect(row.props.detail).toBe(heldUpgradeNotice);
});

it("shows a rejected-tap notice alongside held work, even after an upgrade notice", async () => {
  await render(); scope.account.state.outbox = []; scope.account.state.heldDrafts = [{ id: "held", draft: {} }];
  scope.account.state.feedNotices = [heldUpgradeNotice, "A tap could not be applied"];
  scope.account.commit = vi.fn();
  await act(async () => view.update(<SyncStatus />));
  const rows = view.root.findAll((n) => String(n.type) === "Row");
  expect(rows.map((n) => n.props.title)).toContain("A tap wasn’t added");
  expect(rows.map((n) => n.props.title)).toContain("1 unfinished draft");
  rows.find((n) => n.props.title === "A tap wasn’t added")!.props.onPress();
  expect(scope.account.commit.mock.calls[0][0](scope.account.state).feedNotices).toEqual([heldUpgradeNotice]);
});


it("counts a refused source separately from an unfinished draft without saying it is sending", async () => {
  await render();
  scope.account.state.outbox = [{id:"refused",type:"import",record_id:"source",files:[],error:"Processing limit"}];
  scope.account.state.heldDrafts = [{id:"held",draft:{}}];
  await act(async () => view.update(<SyncStatus />));
  const row = view.root.findAll((n) => String(n.type) === "Row")[0];
  expect(row.props.title).toBe("1 change needs attention");
  expect(row.props.detail).toContain("1 unfinished draft is also kept here");
  expect(row.props.detail).not.toContain("syncing");
});

it("keeps the quiet line's room when asked, the same height and words, so a tap that queues a change moves nothing (UI-07)", async () => {
  await render(); scope.account.state.outbox = [];
  await act(async () => view.update(<SyncStatus reserve />));
  const slot = () => view.root.find((n) => ["View", "PressTarget"].includes(String(n.type)) && n.props.style?.minHeight !== undefined);
  const line = () => slot().findAll((n) => String(n.type) === "Copy")[0].props;
  const before = { minHeight: slot().props.style.minHeight, justify: slot().props.style.justifyContent, line: { ...line(), children: undefined } };
  expect(String(slot().type)).toBe("View");
  expect(slot().props).toMatchObject({ accessibilityElementsHidden: true, importantForAccessibility: "no-hide-descendants", pointerEvents: "none" });
  expect(slot().props.style.opacity).toBe(0);
  // A tap queues a change: the line takes the room it already had.
  scope.account.state.outbox = [prefs]; scope.account.state.bootstrap.reminders = { push: true }; scope.account.syncing = true;
  await act(async () => view.update(<SyncStatus reserve />));
  expect(String(slot().type)).toBe("PressTarget");
  expect({ minHeight: slot().props.style.minHeight, justify: slot().props.style.justifyContent, line: { ...line(), children: undefined } }).toEqual(before);
  expect(line().children).toBe("Saved on this phone · syncing");
  // Without it, nothing to say is nothing on screen.
  scope.account.state.outbox = [];
  await act(async () => view.update(<SyncStatus />));
  expect(view.toJSON()).toBeNull();
});

it("splits in two: what needs her where she'll see it, the quiet line under the controls (UI-07)", async () => {
  await render({ push: true }); scope.account.syncing = true;
  const kinds = () => view.root.findAll((n) => ["Row", "PressTarget", "View"].includes(String(n.type))).map((n) => String(n.type));
  // Only quietly syncing: nothing up top, the line below.
  await act(async () => view.update(<SyncStatus only="alerts" />));
  expect(view.toJSON()).toBeNull();
  await act(async () => view.update(<SyncStatus only="line" />));
  expect(kinds()).toEqual(["PressTarget"]);
  // Sign-in needed: up top, and the line has nothing to add (its room still kept when asked).
  scope.account.needsSignIn = true;
  await act(async () => view.update(<SyncStatus only="alerts" />));
  expect(view.root.findAll((n) => String(n.type) === "Row").map((n) => n.props.title)).toEqual(["Sign-in needed to sync"]);
  await act(async () => view.update(<SyncStatus only="line" />));
  expect(view.toJSON()).toBeNull();
  await act(async () => view.update(<SyncStatus only="line" reserve />));
  expect(kinds()).toEqual(["View"]);
  // An alerts-only status never holds room for a line it never shows.
  scope.account.needsSignIn = false; scope.account.state.outbox = [];
  await act(async () => view.update(<SyncStatus only="alerts" reserve />));
  expect(view.toJSON()).toBeNull();
});

it("on Today, keeps the quiet line's room at the end of the date, and says it there without moving anything", async () => {
  await render(); scope.account.state.outbox = [];
  await act(async () => view.update(<SyncMark />));
  // Nothing to say: only the unseen room, the width of its longest words.
  const room = () => view.root.findAll((n) => String(n.type) === "Copy").map((n) => n.props.children);
  expect(room()).toEqual(["Not sent yet"]);
  expect(view.root.findAll((n) => String(n.type) === "PressTarget")).toHaveLength(0);
  const before = JSON.stringify(view.root.findAll((n) => String(n.type) === "View")[1].props.style);
  scope.account.state.outbox = [prefs]; scope.account.state.bootstrap.reminders = { push: true }; scope.account.syncing = true;
  await act(async () => view.update(<SyncMark />));
  expect(room()).toEqual(["Not sent yet", "Syncing"]);
  const line = view.root.findAll((n) => String(n.type) === "PressTarget")[0];
  expect(line.props.accessibilityLabel).toBe("Saved on this phone · syncing. Review sync status");
  // Drawn over the room it keeps, so the date beside it never rewraps.
  expect(line.props.style).toMatchObject({ position: "absolute" });
  expect(JSON.stringify(view.root.findAll((n) => String(n.type) === "View")[1].props.style)).toBe(before);
  scope.account.online = false;
  await act(async () => view.update(<SyncMark />));
  expect(room()).toEqual(["Not sent yet", "Offline"]);
});

it("gives SyncMark a 44×44 touch and accessibility frame without growing the date row or exposing sync-mark", async () => {
  await render({ push: true });
  await act(async () => view.update(<SyncMark />));
  const wrapper = view.root.findAll((n) => String(n.type) === "View")[0];
  // No testID on the wrapper, so iOS never exposes "sync-mark" in the accessibility tree.
  expect(wrapper.props.testID).toBeUndefined();
  // Negative vertical margin cancels the 44pt minHeight back down to the 19pt date line height.
  expect(wrapper.props.style.minHeight).toBeGreaterThanOrEqual(44);
  expect(wrapper.props.style.minHeight + 2 * (wrapper.props.style.marginVertical ?? 0)).toBeLessThanOrEqual(19);
  const button = view.root.findAll((n) => String(n.type) === "PressTarget")[0];
  expect(button.props.style).toMatchObject({ position: "absolute", top: 0, right: 0, bottom: 0 });
  expect(button.props.style.minHeight).toBeGreaterThanOrEqual(44);
  expect(button.props.style.minWidth).toBeGreaterThanOrEqual(44);
  // Its words end the date's line, and start right after a name.
  expect(button.props.style.alignItems).toBe("flex-end");
  await act(async () => view.update(<SyncMark start />));
  expect(view.root.findAll((n) => String(n.type) === "PressTarget")[0].props.style).toMatchObject({ left: 0, alignItems: "flex-start" });
  expect(view.root.findAll((n) => String(n.type) === "PressTarget")[0].props.style.right).toBeUndefined();
});
it("keeps the line's room the same size with and without words, snug to what's around it (UI-07)", async () => {
  await render();
  await act(async () => view.update(<SyncStatus reserve snug={{ above: 18, below: 18 }} />));
  const { opacity, ...kept } = view.root.findByType("View" as never).props.style;
  expect([opacity, kept]).toEqual([0, { minHeight: 44, justifyContent: "center", marginTop: -18, marginBottom: -18 }]);
  scope.account.online = false;
  await act(async () => view.update(<SyncStatus reserve snug={{ above: 18, below: 18 }} />));
  expect(view.root.findByType("PressTarget" as never).props.style).toEqual(kept);
  // What needs her isn't pulled against its neighbors.
  scope.account.needsSignIn = true;
  await act(async () => view.update(<SyncStatus reserve snug={{ above: 18, below: 18 }} />));
  expect(view.root.findByType("Row" as never).props.style).toBeUndefined();
  expect(view.root.findAll((n) => n.props.style?.marginTop)).toEqual([]);
});
it("right under the header, gives up only the room its words leave, and none once large text fills it (UI-08)", async () => {
  await render();
  const top = async (fontScale: number) => {
    scope.fontScale = fontScale;
    await act(async () => view.update(<SyncStatus key={fontScale} reserve snug={{ above: "air" }} />));
    return Math.abs(view.root.findByType("View" as never).props.style.marginTop);
  };
  expect([await top(1), await top(2), await top(3.1)]).toEqual([12.5, 3, 0]);
});
