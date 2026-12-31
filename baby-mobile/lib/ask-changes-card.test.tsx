import React from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const scope = vi.hoisted(() => ({ b: undefined as unknown, toasts: [] as string[], alerts: [] as string[], questions: [] as string[], answer: "" as string | ((tell: (text: string) => void) => string), pushed: [] as { params: Record<string, string> }[], asked: 0, drawn: new Set<() => void>() }));
vi.mock("expo-crypto", () => { let id = 0; return { randomUUID: () => `id-${++id}` }; });
vi.mock("react-native", () => ({ View: "View", useWindowDimensions: () => ({ fontScale: 1, width: 402 }), Platform: { OS: "ios" },
  Alert: { alert: (title: string, words: string, buttons: { text: string; onPress?: () => void }[]) => {
    scope.alerts.push(title); scope.questions.push(words);
    const tell = (text: string) => buttons.find((one) => one.text === text)?.onPress?.();
    tell(typeof scope.answer === "string" ? scope.answer : scope.answer(tell));
  } },
  AccessibilityInfo: { isScreenReaderEnabled: async () => false } }));
vi.mock("expo-router", () => ({ router: { push: (to: never) => { scope.pushed.push(to); } } }));
// As the provider does: every write draws the card again.
vi.mock("@/lib/context", () => ({ useBaby: () => {
  const [, draw] = React.useState(0);
  React.useEffect(() => { const one = () => draw((n) => n + 1); scope.drawn.add(one); return () => { scope.drawn.delete(one); }; }, []);
  return { ...(scope.b as object), state: (scope.b as { latest: () => unknown }).latest() };
} }));
vi.mock("@/lib/models", async () => await import("./models"));
vi.mock("./reminder-permission", () => ({ askToNotify: async () => { scope.asked++; return "denied"; } }));
vi.mock("../components/fever-call", () => ({ FeverCall: "FeverCall" }));
vi.mock("../components/record-row", () => ({ recordIcon: () => "icon" }));
vi.mock("../components/ui", () => ({ Button: "Button", Card: "Card", Copy: "Copy", Icon: "Icon", Notice: "Notice", PressTarget: "PressTarget",
  useColors: () => ({}), useToast: () => (message: string) => { scope.toasts.push(message); } }));
import { AskChanges, changeTitle, statusWords, which } from "../components/ask-changes";
import { emptyState, type AskChange, type BabyRecord, type DeviceState } from "./models";

let renderer: ReactTestRenderer | undefined, state: DeviceState;
const change = (fields: Partial<AskChange>) => ({ id: "c1", action: "add", record_id: "n1", kind: "feeding", title: "Feeding", child_id: "juniper", occurred_at: "2026-11-04T08:40:00.000Z",
  lines: [{ label: "Amount", before: null, after: "40 mL" }], entry: { body: "", data: { method: "bottle", amount: 40, unit: "ml" } }, ...fields }) as AskChange;
const visit = change({ id: "c2", record_id: "n2", kind: "event", title: "Checkup", lines: [{ label: "Title", before: null, after: "Checkup" }], similar: "Checkup already on Nov 6",
  entry: { body: "", data: { timezone: "UTC", all_day: false, reminder_minutes: [60] } as never } });
const wet = { id: "d", kind: "diaper", title: "Diaper", body: "", child_id: "juniper", occurred_at: "2026-11-04T08:00:00.000Z", data: { type: "wet" }, revision: 2, created_at: "", updated_at: "" } as BabyRecord;
const gone = change({ id: "c3", action: "delete", record_id: "d", kind: "diaper", title: "Diaper", revision: 2, entry: undefined, lines: [{ label: "Diaper", before: "Pee", after: null }] });
const show = (changes: AskChange[], active = true) => { const card = <AskChanges changes={changes} active={active} />; return act(async () => { if (renderer) renderer.update(card); else renderer = create(card); }); };
const words = () => renderer!.root.findAll((n) => ["Copy", "Notice"].includes(n.type as unknown as string)).map((n) => [n.props.children].flat().join(""));
const buttons = () => renderer!.root.findAll((n) => (n.type as unknown) === "Button").map((n) => n.props.title as string);
const press = async (name: string) => { await act(async () => { renderer!.root.findAll((n) => n.props.title === name || n.props.accessibilityLabel === name)[0].props.onPress(); await vi.advanceTimersByTimeAsync(1); }); };
beforeEach(() => {
  vi.useFakeTimers({ now: new Date("2026-11-04T10:00:00.000Z") });
  vi.stubGlobal("React", React); vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  Object.assign(scope, { toasts: [], alerts: [], questions: [], pushed: [], asked: 0, answer: "" });
  state = { ...emptyState(), records: [wet], bootstrap: { generation: 3, children: [{ id: "juniper", name: "Juniper", birth_date: "2026-10-20" }], profile: { timezone: "UTC" } } } as unknown as DeviceState;
  const commit = async (next: (state: DeviceState) => DeviceState) => { state = next(state); scope.drawn.forEach((draw) => draw()); };
  scope.b = { latest: () => state, commit, sync: async () => undefined, api: {}, saveDraft: async (key: string, draft: never) => { await commit((s) => ({ ...s, drafts: { ...s.drafts, [key]: draft } })); } };
});
afterEach(() => { act(() => renderer?.unmount()); renderer = undefined; vi.useRealTimers(); vi.unstubAllGlobals(); });

it("shows every change with one Save, saves only on that tap, and offers Undo", async () => {
  await show([change({}), visit]);
  expect(words()).toEqual(expect.arrayContaining(["Check this before you save it", "Add feeding", "40 mL", "Possible repeat: Checkup already on Nov 6.", "Nothing is saved until you tap this."]));
  expect(state.outbox).toEqual([]);
  await press("Save all 2");
  expect(state.outbox.map((m) => m.id)).toEqual(["c1", "c2"]);
  expect([scope.toasts[0], scope.asked]).toEqual(["Saved.", 1]);
  await show([change({}), visit]);
  expect(buttons()).toEqual(["Open", "Open", "Undo all 2"]);
  expect([words().includes("Saved on this phone · offline"), words().filter((one) => one === "Saved").length]).toEqual([true, 1]); // The heading; each entry says it's still only here.
  await press("Undo all 2");
  await show([change({}), visit]);
  expect([state.outbox, words()[0], buttons()]).toEqual([[], "Undone", []]);
});
it("never says Saved for one that was refused, and sends her to Sync for it", async () => {
  await show([change({})]);
  await press("Save");
  state = { ...state, outbox: state.outbox.map((m) => ({ ...m, error: "Refused" })) as never };
  await show([change({})]);
  expect(words()).toEqual(expect.arrayContaining(["This needs a look", "This hasn’t gone through. It’s kept on this phone."]));
  expect([words().includes("Saved"), buttons()]).toEqual([false, ["Review"]]);
  await press("Review");
  expect(scope.pushed).toEqual(["/sync"]);
  state = { ...state, outbox: [], settled: { c1: { discarded: true } } } as never; // Discarded there.
  await show([change({})]);
  expect([words()[0], words().filter((one) => one === "Not saved").length, buttons()]).toEqual(["Not saved", 2, []]);
  state = { ...state, settled: {} }; // An old one that has only left this phone's copy can still be opened.
  await show([change({})]);
  expect([words().includes("Not there now"), buttons()]).toEqual([false, ["Open"]]);
});
it("never says Deleted for an entry she kept in Sync", async () => {
  await show([gone]);
  await press("Delete");
  state = { ...state, outbox: state.outbox.map((m) => ({ ...m, conflict: true, hold_until: undefined })) as never };
  await show([gone]);
  expect([words()[0], words().some((one) => one.startsWith("Deleted"))]).toEqual(["This needs a look", false]);
  state = { ...state, outbox: [], settled: { c3: { discarded: true } } } as never;
  await show([gone]);
  expect([words()[0], words().includes("Not deleted: this entry is still here."), words().some((one) => one.startsWith("Deleted"))]).toEqual(["Not saved", true, false]);
});
it("saves none of a card while one of it has moved on, until she takes that one off", async () => {
  state = { ...state, records: [{ ...wet, revision: 3 }] };
  await show([change({}), gone]);
  expect(buttons()).toEqual([]);
  expect(words()).toContain("One of these can’t be saved as it was. Take it off with ✕ to save the rest, or ask again.");
  await press("Don’t delete diaper");
  expect(buttons()).toEqual(["Save"]);
});
it("takes one off without touching the others", async () => {
  await show([change({}), gone]);
  await press("Don’t delete diaper");
  await show([change({}), gone]);
  expect(words()).toContain("Not saved");
  await press("Save");
  expect(state.outbox.map((m) => m.id)).toEqual(["c1"]);
});
it("counts a delete apart, and still undoes the rest once the delete has gone", async () => {
  await show([change({}), gone]);
  await press("Save 1 and delete 1");
  expect(buttons()).toEqual(["Open", "Undo all 2"]);
  await act(async () => { await vi.advanceTimersByTimeAsync(8100); });
  expect(buttons()).toEqual(["Open", "Undo the other change"]);
  await press("Undo the other change");
  expect(state.outbox.map((m) => m.id)).toEqual(["c3"]);
});
it("says which entry a change is to, by its day alone when that's all it has", () => {
  const edit = change({ action: "edit", record_id: "e", kind: "event", title: "Grandma visits", occurred_at: "2026-11-06T14:00:00.000Z", was: { data: { location: null } }, now: { data: { location: "Home" } } }),
    row = { ...wet, id: "e", kind: "event", data: { all_day: true, timezone: "Pacific/Guam" } } as never;
  expect(which(edit, state.bootstrap, row)).toMatch(/^Grandma visits · .*7, 2026$/);
  const two = { ...state.bootstrap!, children: [...state.bootstrap!.children, { id: "wren", name: "Wren" }] } as never;
  expect(which({ ...edit, child_id: "juniper", was: { child_id: null, data: {} } }, two, row)).not.toContain("Juniper"); // It had no baby before.
  expect(which({ ...edit, lines: [{ label: "When", before: "Fri", after: "Sat" }] }, state.bootstrap, row)).toBe("Grandma visits");
});
it("stops offering Undo when a delete is about to go", async () => {
  await show([gone]);
  await press("Delete");
  await show([gone]);
  expect([words()[0], buttons()]).toEqual(["Deleted", ["Undo"]]);
  await act(async () => { await vi.advanceTimersByTimeAsync(8100); });
  expect(buttons()).toEqual([]);
});
it("says why nothing was saved, and won't offer an entry that moved on or a card that was replaced", async () => {
  await show([gone]);
  state = { ...state, records: [{ ...wet, revision: 3 }] };
  await press("Delete");
  expect(words()).toContain("This entry changed since Ask read it. Nothing was saved. Ask again to use what it says now.");
  await show([gone]);
  expect(buttons()).toEqual([]);
  await show([change({})], false);
  expect([buttons(), words()[0]]).toEqual([[], "Not saved"]);
});
it("opens a new one in the editor before saving, under the id Save would use", async () => {
  await show([visit]);
  await press("Edit before saving: Add event");
  expect(scope.pushed).toEqual([{ pathname: "/edit", params: { draft: "ask-change:c2", kind: "event" } }]);
  expect(state.drafts["ask-change:c2"]).toMatchObject({ id: "n2", title: "Checkup" });
  expect(state.outbox).toEqual([]);
  state = { ...state, drafts: { "ask-change:c2": { ...state.drafts["ask-change:c2"], title: "Longer checkup" } } };
  await show([change({}), visit]); // Left there without saving: this card won't save it without her words.
  expect([words().includes("You changed this one in Edit and haven’t saved it. Tap Edit to finish."), buttons()]).toEqual([true, ["Save the other one"]]);
  await press("Save the other one");
  expect([state.outbox.map((m) => m.id), Object.keys(state.drafts)]).toEqual([["c1"], ["ask-change:c2"]]);
});
it("names what it does to a feed's timer, and offers Undo only while the tap waits here", async () => {
  const actions = [{ id: "a", action: "start", at: "2026-11-04T09:30:00.000Z", side: "left" }], data = { method: "breast", side: "left", state: "running", actions } as never,
    start = change({ occurred_at: "2026-11-04T09:30:00.000Z", entry: { body: "", data }, lines: [{ label: "Side", before: null, after: "Left" }] }),
    end = change({ id: "t1", action: "tap", record_id: "n1", revision: 1, entry: undefined, taps: ["a"], tap: { action: "finish", at: "2026-11-04T09:50:00.000Z" }, lines: [{ label: "Timer", before: "Left side", after: "Ended at 9:50 AM, 20 min" }] });
  await show([start]);
  expect([words().includes("Start feed"), buttons()]).toEqual([true, ["Start feed"]]); // Its values are the timer's, so there's no Edit.
  expect(renderer!.root.findAll((n) => `${n.props.accessibilityLabel}`.startsWith("Edit before"))).toEqual([]);
  await press("Start feed");
  await show([end]);
  expect([buttons(), words()]).toEqual([["End feed"], expect.arrayContaining(["Left side", "Ended at 9:50 AM, 20 min"])]);
  await press("End feed");
  expect([words()[0], buttons()]).toEqual(["Saved", ["Open", "Undo"]]);
  await act(async () => { await vi.advanceTimersByTimeAsync(8100); });
  expect(buttons()).toEqual(["Open"]);
  expect(changeTitle({ ...end, tap: { action: "burp" } as never })).toBe("Change feeding"); // From a newer API.
  expect(statusWords(end, "saved", undefined, true)).toBe("Not there now"); // Deleted since, on Today.
  await show([start]); // Ended since, it's still the feed she started.
  expect(words()[0]).toBe("Saved");
  expect(words()).not.toContain("Saved, with changes");
});
it("shows the call lines after a worrying entry", async () => {
  await show([change({ kind: "temperature", entry: { body: "", data: { value: 101, unit: "f" } as never } })]);
  await press("Save");
  await show([change({ kind: "temperature", entry: { body: "", data: { value: 101, unit: "f" } as never } })]);
  expect(renderer!.root.findAll((n) => (n.type as unknown) === "FeverCall")).toHaveLength(1);
  act(() => renderer!.unmount()); renderer = undefined;
  await show([change({ id: "c9", record_id: "n9", kind: "spit_up", entry: { body: "", data: { type: "spit_up", size: "small", blood: true } as never } })]);
  await press("Save");
  expect(scope.alerts).toEqual(["Call your pediatrician now"]);
});

it("asks before a second dose this soon, and saves nothing in the card until she says so", async () => {
  const given = { ...wet, id: "m", kind: "medicine", title: "Tylenol", occurred_at: "2026-11-04T09:50:00.000Z", data: { name: "Tylenol" } } as unknown as BabyRecord,
    dose = change({ id: "c9", record_id: "n9", kind: "medicine", title: "Tylenol", occurred_at: "2026-11-04T10:00:00.000Z", lines: [{ label: "Medicine", before: null, after: "Tylenol" }], entry: { body: "", data: { name: "Tylenol" } as never } });
  state = { ...state, records: [wet, given] };
  scope.answer = "Don’t log";
  await show([dose]);
  await press("Save");
  expect(scope.alerts).toEqual(["Logged 10\u00A0min ago."]);
  expect(state.outbox).toEqual([]);
  scope.answer = "Log another dose";
  await press("Save");
  expect(state.outbox).toMatchObject([{ record: { kind: "medicine", title: "Tylenol" } }]);
});

describe("a second dose from Ask", () => {
  const dose = (id: string, name: string, at = "2026-11-04T10:00:00.000Z") => change({ id: `c-${id}`, record_id: `n-${id}`, kind: "medicine", title: name, occurred_at: at, lines: [{ label: "Medicine", before: null, after: name }], entry: { body: "", data: { name } as never } });
  const given = (id: string, name: string, at = "2026-11-04T09:50:00.000Z") => ({ ...wet, id, kind: "medicine", title: name, occurred_at: at, data: { name } }) as unknown as BabyRecord;
  const names = () => state.outbox.map((m) => (m as { record: BabyRecord }).record.title);
  it("asks once about every dose in the card, and holds back the rest of it until she answers", async () => {
    state = { ...state, records: [wet, given("m1", "Tylenol"), given("m2", "Vitamin D")] };
    scope.answer = "Don’t log";
    const card = [change({}), dose("a", "Tylenol"), dose("b", "vitamin  d")];
    await show(card);
    await press("Save all 3");
    expect(scope.alerts).toEqual(["Is this another dose?"]);
    expect(scope.questions).toEqual(["Tylenol: logged 10\u00A0min ago\nvitamin  d: logged 10\u00A0min ago"]);
    expect(state.outbox).toEqual([]);
    scope.answer = "Log anyway";
    await press("Save all 3");
    expect(state.outbox).toHaveLength(3);
  });
  it("asks when the card itself has the same dose twice", async () => {
    scope.answer = "Don’t log";
    await show([dose("a", "Children’s Tylenol"), dose("b", "Children's Tylenol", "2026-11-04T09:45:00.000Z")]);
    await press("Save all 2");
    expect(scope.questions).toEqual(["Children's Tylenol: more than once here"]);
    expect(state.outbox).toEqual([]);
  });
  it("doesn't ask about a dose the card takes away", async () => {
    state = { ...state, records: [given("m1", "Tylenol")] };
    await show([change({ id: "c-x", action: "delete", record_id: "m1", kind: "medicine", title: "Tylenol", revision: 2, entry: undefined, lines: [{ label: "Medicine", before: "Tylenol", after: null }] }), dose("a", "Tylenol")]);
    await press("Save 1 and delete 1");
    expect(scope.alerts).toEqual([]);
    expect(state.outbox).toHaveLength(2);
  });
  it("asks again about one the other phone logged while she was answering, and saves nothing once the card is over", async () => {
    state = { ...state, records: [given("m1", "Tylenol")] };
    const card = [dose("a", "Tylenol"), dose("b", "Vitamin D")];
    await show(card);
    scope.answer = () => { if (scope.alerts.length === 1) state = { ...state, records: [...state.records, given("m2", "Vitamin D", "2026-11-04T09:59:00.000Z")] }; return "Log another dose"; };
    await press("Save all 2");
    expect(scope.questions).toEqual(["Log another dose of Tylenol?", "Log another dose of Vitamin D?"]);
    expect(names()).toEqual(["Tylenol", "Vitamin D"]);
    state = { ...state, outbox: [], askChanges: {} };
    await show(card);
    let answer = () => {};
    scope.answer = (tell: (text: string) => void) => { answer = () => tell("Log another dose"); return ""; };
    await press("Save all 2");
    await show(card, false);
    await act(async () => { answer(); await vi.advanceTimersByTimeAsync(1); });
    expect(state.outbox).toEqual([]);
  });
});
