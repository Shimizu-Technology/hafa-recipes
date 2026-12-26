import React from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { emptyState, type Child, type DeviceState, type Mutation } from "./models";
import { withPendingTracking } from "./outbox";
import { trackersFor } from "./trackers";

const scope = vi.hoisted(() => ({ account: null as any, params: {} as Record<string, string>, push: vi.fn(), announced: [] as string[], fontScale: 1 }));
vi.mock("react-native", () => ({ View: "View", Text: "Text", Switch: "Switch", useWindowDimensions: () => ({ fontScale: scope.fontScale }), AccessibilityInfo: { announceForAccessibility: (text: string) => scope.announced.push(text) } }));
vi.mock("expo-router", () => ({ router: { push: scope.push }, useLocalSearchParams: () => scope.params }));
vi.mock("expo-crypto", () => { let id = 0; return { randomUUID: () => `id-${++id}` }; });
vi.mock("@/lib/context", () => ({ useBaby: () => scope.account }));
vi.mock("@/lib/timing", () => import("./timing"));
vi.mock("@/lib/models", () => import("./models"));
vi.mock("@/lib/outbox", () => import("./outbox"));
vi.mock("@/lib/quick-care", () => import("./quick-care"));
vi.mock("@/lib/tracker", () => import("./tracker"));
vi.mock("@/lib/care-format", () => import("./care-format"));
vi.mock("@/lib/feed-reducer", () => import("./feed-reducer"));
vi.mock("@/lib/care-glance", () => import("./care-glance"));
vi.mock("@/lib/feed-timer", () => import("./feed-timer"));
vi.mock("@/lib/api", () => ({ sendsCareDetails: true }));
vi.mock("@/components/ui", () => ({ Chips: "Chips", Copy: "Copy", Grouped: "Grouped", Icon: "Icon", Notice: "Notice", Row: "Row", Screen: "Screen", fonts: {}, typeScale: {}, useColors: () => ({}), useToast: () => vi.fn(), tap: () => undefined }));
vi.mock("@/components/sync-status", () => ({ SyncStatus: "SyncStatus" }));
import WhatShows from "../app/what-shows";

const newborn: Child = { id: "baby", name: "Mia", revision: 1, birth_date: "2026-11-01" };
let renderer: ReactTestRenderer | undefined;
function setup(children: Child[]) {
  const b = {
    online: true,
    state: { ...emptyState(), bootstrap: { generation: 2, active: true, ai_available: false, children, profile: { display_name: "K", timezone: "Pacific/Guam", ai_consent: false } } } as DeviceState,
    commit: vi.fn(async (change: (state: DeviceState) => DeviceState) => { b.state = withPendingTracking(change(b.state)); }),
    queue: vi.fn(async (m: Mutation) => { b.state = withPendingTracking({ ...b.state, outbox: [...b.state.outbox, m] }); }),
    sync: vi.fn(async () => undefined),
  };
  scope.account = b;
  return b;
}
async function mount() { await act(async () => { renderer = create(<WhatShows />); }); }
const refresh = async () => act(async () => renderer!.update(<WhatShows />));
const switches = () => renderer!.root.findAll((n) => String(n.type) === "Switch");
const named = (label: string) => switches().find((n) => n.props.accessibilityLabel === label)!;
async function flip(label: string, value: boolean) { await act(async () => { await named(label).props.onValueChange(value); }); await refresh(); }
const words = () => renderer!.root.findAll((n) => ["Copy", "Notice", "Text"].includes(String(n.type))).map((n) => [n.props.children].flat().join("")).join(" ");
const queued = () => scope.account.state.outbox.filter((m: Mutation) => m.type === "child_tracking");

beforeEach(() => { vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true); vi.useFakeTimers({ now: new Date("2026-11-04T17:00:00.000Z") }); scope.params = {}; scope.announced = []; scope.push.mockClear(); });
afterEach(() => { act(() => renderer?.unmount()); renderer = undefined; vi.useRealTimers(); vi.unstubAllGlobals(); });

describe("Buttons & cards", () => {
  it("shows the older child's defaults and saves an override only for that child", async () => {
    setup([newborn, { id: "older", name: "Juniper", revision: 1, birth_date: "2019-11-01", details: { feeding: "bottle" } }]);
    scope.params = { child: "older" };
    await mount();
    for (const label of ["Breastfeed", "Bottle", "Diaper", "Sleep"]) expect(named(label).props.value).toBe(false);
    expect(named("Growth").props.value).toBe(true);
    await flip("Bottle", true);
    expect(named("Bottle").props.value).toBe(true);
    expect(queued()).toEqual([expect.objectContaining({ child_id: "older", tracking: { bottle: true } })]);
    await act(async () => renderer!.root.findByProps({ label: "Baby" }).props.onChange("baby"));
    expect(named("Diaper").props.value).toBe(true);
  });
  it("lists every tracker for this stage as a plain switch, set from the defaults", async () => {
    setup([newborn]);
    await mount();
    // Note is Add's now (D2), so it's here only while it's on. Custom stays.
    expect(switches().map((n) => n.props.accessibilityLabel).sort()).toEqual([...trackersFor("born").filter((t) => t.id !== "note").map((t) => t.label), "Age card: what’s common at this age", "Photos & papers, until you choose some photos for Today"].sort());
    expect(named("Custom").props.value).toBe(false);
    expect(named("Diaper").props.value).toBe(true);
    // Today's own cards come back here, kept on this phone.
    expect(named("Age card: what’s common at this age").props.value).toBe(true);
    expect(named("Pumping").props.value).toBe(false);
  });
  it("shows the age card as off for whoever hid “Day N”, and switching it on clears both", async () => {
    const b = setup([newborn]);
    b.state = { ...b.state, hiddenToday: ["day_of_life", "this_week"] };
    await mount();
    expect(named("Age card: what’s common at this age").props.value).toBe(false);
    await act(async () => named("Age card: what’s common at this age").props.onValueChange(true));
    expect(b.state.hiddenToday).toEqual(["this_week"]);
  });
  it("D2: keeps a Note she switched on here, so its tile can still go", async () => {
    setup([{ ...newborn, details: { tracking: { note: true } } }]);
    await mount();
    expect(named("Note").props.value).toBe(true);
    await act(async () => named("Note").props.onValueChange(false));
    expect(queued().at(-1)).toMatchObject({ tracking: { note: false } });
  });
  it("gives a long name the whole row at the largest text sizes, so it doesn't break mid-word", async () => {
    setup([newborn]);
    scope.fontScale = 3.1;
    await mount();
    const row = renderer!.root.findAll((n) => String(n.type) === "Switch")[0].parent!;
    expect(row.props.style).toMatchObject({ flexDirection: "column" });
    scope.fontScale = 1;
  });

  it("says plainly that off only hides the button", async () => {
    setup([newborn]);
    await mount();
    expect(words()).toContain("stays in Tracker, Stats, the doctor summary and history");
  });
  it("feels instant: the switch moves with the tap, and it's queued for the API", async () => {
    const b = setup([newborn]);
    await mount();
    await flip("Diaper", false);
    expect(named("Diaper").props.value).toBe(false);
    expect(queued()).toEqual([expect.objectContaining({ child_id: "baby", tracking: { diaper: false }, previous: { diaper: null } })]);
    expect(b.sync).toHaveBeenCalled();
  });
  it("gathers quick changes into one, and a tap back still lands right", async () => {
    setup([newborn]);
    await mount();
    await flip("Diaper", false);
    await flip("Sleep", false);
    await flip("Diaper", true);
    expect(queued()).toHaveLength(1);
    expect(queued()[0].tracking).toEqual({ diaper: true, sleep: false });
    expect(queued()[0].previous).toEqual({ diaper: null, sleep: null });
  });
  it("doesn't add to a change already on its way, which would be lost when it lands", async () => {
    const b = setup([newborn]);
    await mount();
    await flip("Diaper", false);
    b.state = { ...b.state, outbox: b.state.outbox.map((m) => ({ ...m, sent: true }) as Mutation) };
    await flip("Sleep", false);
    expect(queued().map((m: any) => m.tracking)).toEqual([{ diaper: false }, { sleep: false }]);
  });
  it("keeps moving with no signal, under the status line that says so", async () => {
    const b = setup([newborn]);
    b.online = false;
    await mount();
    // What needs her up top; the quiet line after the last switch, so its "Saved on this phone" moves none of them (UI-07).
    const status = renderer!.root.findAll((n) => String(n.type) === "SyncStatus");
    expect(status.map((n) => n.props.only)).toEqual(["alerts", "line"]);
    const tree = JSON.stringify(renderer!.toJSON()), lastSwitch = Math.max(...renderer!.root.findAll((n) => String(n.type) === "Switch").map((n) => tree.indexOf(String(n.props.accessibilityLabel))));
    expect(lastSwitch).toBeGreaterThan(0);
    expect(tree.lastIndexOf("SyncStatus")).toBeGreaterThan(lastSwitch);
    await flip("Diaper", false);
    expect(named("Diaper").props.value).toBe(false);
    expect(queued()).toHaveLength(1);
  });
  it("shows the baby it was opened for, and lets her choose with two", async () => {
    setup([newborn, { ...newborn, id: "two", name: "Kai", details: { tracking: { diaper: false } } }]);
    scope.params = { child: "two" };
    await mount();
    expect(named("Diaper").props.value).toBe(false);
    const chips = renderer!.root.findByType("Chips" as any);
    expect(chips.props.value).toBe("two");
    await act(async () => chips.props.onChange("baby"));
    expect(named("Diaper").props.value).toBe(true);
    await flip("Sleep", false);
    expect(queued()[0].child_id).toBe("baby");
  });
  it("writes a switch for the stage she's in, so it ends with that stage", async () => {
    setup([{ id: "due", name: "Lani", revision: 1, due_date: "2026-12-10" }]);
    await mount();
    await flip("My weight", false);
    expect(queued()[0].tracking).toEqual({ expecting_my_weight: false });
    expect(named("My weight").props.value).toBe(false);
  });
  it("has no chooser with one baby", async () => {
    setup([newborn]);
    await mount();
    expect(renderer!.root.findAll((n) => String(n.type) === "Chips")).toHaveLength(0);
  });
  it("has her own logs under their own heading", async () => {
    setup([newborn]);
    await mount();
    expect(words()).toContain("For Mia");
    expect(words()).toContain("For you");
  });
  it("offers set-up, not switches, with no baby", async () => {
    setup([]);
    await mount();
    expect(switches()).toHaveLength(0);
    await act(async () => renderer!.root.findByType("Row" as any).props.onPress());
    expect(scope.push).toHaveBeenCalledWith("/child");
  });
});

it("links to Reminders only with the API's flag on", async () => {
  const b = setup([newborn]);
  await act(async () => { renderer = create(<WhatShows />); });
  const titles = () => renderer!.root.findAll((n) => String(n.type) === "Row").map((n) => n.props.title);
  expect(titles()).not.toContain("Reminders");
  b.state = { ...b.state, bootstrap: { ...b.state.bootstrap!, reminders: { push: true } } };
  await act(async () => { renderer!.update(<WhatShows />); });
  expect(titles()).toContain("Reminders");
});
