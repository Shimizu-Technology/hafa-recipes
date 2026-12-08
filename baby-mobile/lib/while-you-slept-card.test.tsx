import React from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { emptyState, optimisticRecord, type BabyRecord, type DeviceState } from "./models";
import type { AwayAnswer } from "../components/while-you-slept";

const scope = vi.hoisted(() => ({ account: null as any, push: vi.fn(), app: [] as ((status: string) => void)[], top: 300 }));
vi.mock("react-native", () => ({ View: "View", Dimensions: { get: () => ({ width: 375, height: 667 }) }, AppState: { currentState: "active", addEventListener: (_: string, listener: (status: string) => void) => { scope.app.push(listener); return { remove: () => { scope.app = scope.app.filter((one) => one !== listener); } }; } } }));
vi.mock("expo-router", async () => { const { useEffect } = await import("react"); return { router: { push: scope.push }, useFocusEffect: (effect: () => (() => void) | void) => useEffect(effect, [effect]) }; });
vi.mock("@/lib/context", () => ({ useBaby: () => scope.account }));
vi.mock("@/lib/models", () => import("./models"));
vi.mock("@/lib/while-you-slept", () => import("./while-you-slept"));
vi.mock("../components/ui", () => ({ Button: "Button", Card: "Card", Copy: "Copy", PressTarget: "PressTarget" }));
import { WhileYouSlept } from "../components/while-you-slept";

// The server's clock. The phone's is set apart from it in some tests, and nothing should change.
const family = "f", at = (clock: string) => `2026-12-20T${clock}:00.000Z`, since = at("07:40");
/** Each look ends five seconds before the server answered, and saves that. */
const end = (iso: string) => new Date(new Date(iso).getTime() - 5_000).toISOString();
const log = (id: string, created_by: string, created: string, kind: BabyRecord["kind"] = "feeding"): BabyRecord => ({
  ...optimisticRecord({ id, kind, title: "", body: "", child_id: "baby", occurred_at: created, data: kind === "feeding" ? { method: "bottle" } : { type: "wet" } }),
  revision: 1, space_id: family, created_by, created_at: created,
});
let view: ReactTestRenderer | undefined;
function setup(todaySeen?: Record<string, string>) {
  const b: any = {
    owner: "me",
    state: { ...emptyState(), todaySeen, bootstrap: { generation: 1, children: [{ id: "baby" }], profile: { timezone: "UTC" }, personal_space_id: "p", people: { me: "Leon", them: "Kami" },
      spaces: [{ id: "p", kind: "personal", role: "parent" }, { id: family, kind: "family", role: "parent" }] } } as unknown as DeviceState,
    commit: vi.fn(async (change: (s: DeviceState) => DeviceState) => { b.state = change(b.state); }),
  };
  scope.account = b;
  return b;
}
const answer = (seq: number, serverAt: string | null): AwayAnswer => ({ seq, serverAt });
const card = (rows: BabyRecord[], answers: AwayAnswer[], refresh?: () => unknown) => <WhileYouSlept childId="baby" rows={rows} answers={answers} now={new Date(at("16:00"))} refresh={refresh} />;
/** Where the card's top is on the screen: 300 is in view on an SE, 900 is below the fold. */
const where = { createNodeMock: () => ({ measureInWindow: (done: (x: number, y: number, width: number, height: number) => void) => done(16, scope.top, 343, 180) }) };
const show = async (rows: BabyRecord[], answers: AwayAnswer[], refresh?: () => unknown) => {
  // Today mounts before either read has answered, as it does in the app.
  if (!view) await act(async () => { view = create(card(rows, [null, null], refresh), where); });
  await act(async () => { view!.update(card(rows, answers, refresh)); });
};
const lines = () => view!.root.findAll((n) => String(n.type) === "Copy").map((n) => n.props.children).filter((text) => String(text).startsWith("Kami"));
const app = async (...statuses: string[]) => { await act(async () => { for (const status of statuses) scope.app.forEach((listener) => listener(status)); }); };
beforeEach(() => { vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true); vi.stubGlobal("React", React); scope.push.mockClear(); scope.app = []; scope.top = 300; view = undefined; });
afterEach(async () => { await act(async () => view?.unmount()); vi.unstubAllGlobals(); vi.useRealTimers(); });

it("once both reads answer this look, shows what the other parent logged since the mark and saves where the look ended", async () => {
  const b = setup({ baby: since }), rows = [log("a", "them", at("09:00")), log("b", "me", at("09:30"))];
  await show(rows, [null, null]);
  await show(rows, [answer(1, at("14:00")), null]);
  expect(view!.toJSON()).toBeNull();
  await show(rows, [answer(1, at("14:00")), answer(1, at("13:59"))]);
  expect(lines()).toEqual(["Kami: 1 feed"]);
  expect(b.state.todaySeen.baby).toBe(end(at("13:59")));
});

it("offline and then online: nothing moves while offline, and nothing logged meanwhile is skipped", async () => {
  const b = setup({ baby: since }), rows = [log("night", "them", at("03:00")), log("late", "them", at("09:00"))];
  await show(rows, [null, null]);
  expect(view!.toJSON()).toBeNull();
  expect(b.state.todaySeen.baby).toBe(since);
  // Logged at 3 AM on her phone with no signal, reaching the family at 9 when it synced.
  rows[0] = { ...rows[0], created_at: at("09:05") };
  await show(rows, [answer(1, at("10:00")), answer(1, at("10:00"))]);
  expect(lines()).toEqual(["Kami: 2 feeds"]);
  expect(b.state.todaySeen.baby).toBe(end(at("10:00")));
});

it("two looks in a row share nothing and miss nothing", async () => {
  const b = setup({ baby: since }), first = [log("a", "them", at("09:00"))], both = [...first, log("b", "them", at("11:00")), log("c", "them", at("11:30"))];
  await show(first, [answer(1, at("10:00")), answer(1, at("10:00"))]);
  expect(lines()).toEqual(["Kami: 1 feed"]);
  await app("background", "active");
  await show(both, [answer(2, at("12:00")), answer(2, at("12:00"))]);
  expect(lines()).toEqual(["Kami: 2 feeds"]);
  expect(b.state.todaySeen.baby).toBe(end(at("12:00")));
});

it.each([["ahead", 2], ["behind", -2]])("a phone clock 2 minutes %s changes nothing", async (_, minutes) => {
  vi.useFakeTimers({ now: new Date(new Date(at("14:00")).getTime() + minutes * 60_000), toFake: ["Date"] });
  const b = setup({ baby: since }), rows = [log("a", "them", at("13:58")), log("b", "them", at("13:59")), log("near", "them", "2026-12-20T13:59:58.000Z"), log("next", "them", "2026-12-20T14:00:30.000Z")];
  await show(rows, [answer(1, at("14:00")), answer(1, at("14:00"))]);
  expect(lines()).toEqual(["Kami: 2 feeds"]);
  expect(b.state.todaySeen.baby).toBe(end(at("14:00")));
});

it("a mark stuck in the future comes back to the server's time and the next look works again", async () => {
  const b = setup({ baby: "2027-06-01T00:00:00.000Z" }), rows = [log("a", "them", at("09:00"))];
  await show(rows, [answer(1, at("10:00")), answer(1, at("10:00"))]);
  expect(view!.toJSON()).toBeNull();
  expect(b.state.todaySeen.baby).toBe(end(at("10:00")));
  await app("background", "active");
  await show([...rows, log("b", "them", at("11:00"))], [answer(2, at("12:00")), answer(2, at("12:00"))]);
  expect(lines()).toEqual(["Kami: 1 feed"]);
});

it("an answer from before the app went to the background doesn't count as the new look", async () => {
  const b = setup({ baby: since }), rows = [log("a", "them", at("09:00"))], stale = [answer(1, at("10:00")), answer(1, at("10:00"))];
  await show(rows, stale);
  expect(lines()).toEqual(["Kami: 1 feed"]);
  await app("background", "active");
  await show([...rows, log("b", "them", at("11:00"))], stale);
  expect(view!.toJSON()).toBeNull();
  expect(b.state.todaySeen.baby).toBe(end(at("10:00")));
});

it("the first look on a phone shows nothing and only sets the mark", async () => {
  const b = setup(undefined);
  await show([log("a", "them", at("09:00"))], [answer(1, at("10:00")), answer(1, at("10:00"))]);
  expect(view!.toJSON()).toBeNull();
  expect(b.state.todaySeen.baby).toBe(end(at("10:00")));
});

it("Got it closes the card and nothing else: the entries are untouched", async () => {
  const b = setup({ baby: since }), rows = [log("a", "them", at("09:00"))], before = JSON.stringify(rows);
  await show(rows, [answer(1, at("10:00")), answer(1, at("10:00"))]);
  const done = view!.root.findAll((n) => String(n.type) === "Button")[0];
  expect(done.props.title).toBe("Got it");
  await act(async () => { done.props.onPress(); });
  expect(view!.toJSON()).toBeNull();
  expect(JSON.stringify(rows)).toBe(before);
  expect(b.state.records).toEqual([]);
});

it("two people with the same name each get their own line", async () => {
  const b = setup({ baby: since });
  b.state.bootstrap.people = { me: "Leon", them: "Kami", lola: "Kami" };
  await show([log("a", "them", at("09:00")), log("b", "lola", at("09:10"), "diaper")], [answer(1, at("10:00")), answer(1, at("10:00"))]);
  expect(lines()).toEqual(["Kami: 1 diaper", "Kami: 1 feed"]);
});

it("coming back from the background is a new look and asks the API again; a moment of Control Center isn't", async () => {
  setup({ baby: since });
  const refresh = vi.fn(), rows = [log("a", "them", at("09:00"))];
  await show(rows, [answer(1, at("10:00")), answer(1, at("10:00"))], refresh);
  await app("inactive", "active");
  expect(refresh).not.toHaveBeenCalled();
  expect(lines()).toEqual(["Kami: 1 feed"]);
  await app("background", "active");
  expect(refresh).toHaveBeenCalledTimes(1);
});

it("an entry logged a second or two before the server answered shows on the next look instead of being lost, and only there", async () => {
  const b = setup({ baby: since }), rows = [log("a", "them", at("09:00")), log("near", "them", "2026-12-20T09:59:58.500Z", "diaper")];
  await show(rows, [answer(1, at("10:00")), answer(1, at("10:00"))]);
  expect(lines()).toEqual(["Kami: 1 feed"]);
  await app("background", "active");
  await show(rows, [answer(2, at("11:00")), answer(2, at("11:00"))]);
  expect(lines()).toEqual(["Kami: 1 diaper"]);
  expect(b.state.todaySeen.baby).toBe(end(at("11:00")));
});

it("an older API with no server_now on either read shows no card and leaves the mark alone, and Today carries on", async () => {
  const b = setup({ baby: since }), rows = [log("a", "them", at("09:00"))];
  await show(rows, [answer(1, at("10:00")), answer(1, null)]);
  expect(view!.toJSON()).toBeNull();
  await show(rows, [answer(2, null), answer(2, null)]);
  expect(view!.toJSON()).toBeNull();
  expect(b.state.todaySeen.baby).toBe(since);
  expect(b.commit).not.toHaveBeenCalled();
});

it("a sparse medicine read with only days-old entries neither wedges the mark nor skips the newest care", async () => {
  const b = setup({ baby: since }), vitamin = { ...log("d", "them", "2026-12-16T08:00:00.000Z"), kind: "medicine" as const, data: { name: "Vitamin D" } as never };
  const rows = [vitamin, log("a", "them", at("09:00")), log("b", "them", at("09:55"))];
  await show(rows, [answer(1, at("10:00")), answer(1, at("10:00"))]);
  expect(lines()).toEqual(["Kami: 2 feeds"]);
  expect(b.state.todaySeen.baby).toBe(end(at("10:00")));
  await app("background", "active");
  await show([...rows, log("c", "them", at("10:30"))], [answer(2, at("11:00")), answer(2, at("11:00"))]);
  expect(lines()).toEqual(["Kami: 1 feed"]);
});

it("two babies keep their own marks: A, then B, then A again", async () => {
  const b = setup({ baby: since, twin: since });
  const forTwin = (row: BabyRecord): BabyRecord => ({ ...row, child_id: "twin" });
  const rows = [log("a1", "them", at("09:00")), forTwin(log("t1", "them", at("09:10"))), forTwin(log("t2", "them", at("09:20")))];
  const twin = (answers: AwayAnswer[]) => <WhileYouSlept childId="twin" rows={rows} answers={answers} now={new Date(at("16:00"))} />;
  await show(rows, [answer(1, at("10:00")), answer(1, at("10:00"))]);
  expect(lines()).toEqual(["Kami: 1 feed"]);
  // Switching babies is a new look on that baby's own reads.
  await act(async () => { view!.update(twin([null, null])); });
  await act(async () => { view!.update(twin([answer(2, at("10:30")), answer(2, at("10:30"))])); });
  expect(lines()).toEqual(["Kami: 2 feeds"]);
  expect(b.state.todaySeen).toEqual({ baby: end(at("10:00")), twin: end(at("10:30")) });
  rows.push(log("a2", "them", at("10:45")));
  await act(async () => { view!.update(card(rows, [null, null])); });
  await act(async () => { view!.update(card(rows, [answer(3, at("11:00")), answer(3, at("11:00"))])); });
  expect(lines()).toEqual(["Kami: 1 feed"]);
  expect(b.state.todaySeen).toEqual({ baby: end(at("11:00")), twin: end(at("10:30")) });
});

describe("only a look she has seen is saved (#1009)", () => {
  it("below the fold, the card keeps the mark until she scrolls to it, and the next look still covers it", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    scope.top = 900;
    const b = setup({ baby: since }), rows = [log("a", "them", at("09:00"))];
    await show(rows, [answer(1, at("10:00")), answer(1, at("10:00"))]);
    expect(lines()).toEqual(["Kami: 1 feed"]);
    await act(async () => { vi.advanceTimersByTime(3000); });
    expect(b.state.todaySeen.baby).toBe(since);
    // She leaves without seeing it: the next look starts from the same mark, so the first feed isn't lost.
    await app("background", "active");
    await show([...rows, log("b", "them", at("11:00"))], [answer(2, at("12:00")), answer(2, at("12:00"))]);
    expect(lines()).toEqual(["Kami: 2 feeds"]);
    expect(b.state.todaySeen.baby).toBe(since);
    // Scrolled past, with its heading under the top bar: still not seen.
    scope.top = -80;
    await act(async () => { vi.advanceTimersByTime(700); });
    expect(b.state.todaySeen.baby).toBe(since);
    scope.top = 420;
    await act(async () => { vi.advanceTimersByTime(700); });
    expect(b.state.todaySeen.baby).toBe(end(at("12:00")));
    expect(b.commit).toHaveBeenCalledTimes(1);
  });

  it.each([["Got it", (root: ReactTestRenderer["root"]) => root.findAll((n) => String(n.type) === "Button")[0]],
    ["a tap on the card", (root: ReactTestRenderer["root"]) => root.findAll((n) => String(n.type) === "PressTarget")[0]]])("%s counts as seen, even below the fold", async (_, control) => {
    scope.top = 900;
    const b = setup({ baby: since });
    await show([log("a", "them", at("09:00"))], [answer(1, at("10:00")), answer(1, at("10:00"))]);
    expect(b.state.todaySeen.baby).toBe(since);
    await act(async () => { control(view!.root).props.onPress(); });
    expect(b.state.todaySeen.baby).toBe(end(at("10:00")));
  });
});
