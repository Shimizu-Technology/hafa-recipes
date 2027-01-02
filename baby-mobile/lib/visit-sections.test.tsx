import React from "react";
import { act, create, type ReactTestInstance, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "./api";
import { applyChanges } from "./changes";
import { emptyState, optimisticRecord, type BabyRecord, type DeviceState, type EditorDraft, type EventOccurrence, type Mutation } from "./models";

const mock = vi.hoisted(() => ({ appListeners: new Set<(state: string) => void>(), saved: vi.fn(), baby: null as any, params: {} as Record<string, string>, focuses: new Set<() => void>(), upcoming: [] as any[], push: vi.fn(), toast: vi.fn(), ids: 0, deferEffects: false }));
vi.mock("react", async () => {
  const actual = await vi.importActual<typeof import("react")>("react");
  return { ...actual, useEffect: (run: Parameters<typeof actual.useEffect>[0], deps: Parameters<typeof actual.useEffect>[1]) => actual.useEffect(mock.deferEffects ? () => undefined : run, deps) };
});
vi.mock("react-native", () => ({ useWindowDimensions: () => ({ fontScale: 1 }), AppState: { addEventListener: (_: string, run: (state: string) => void) => { mock.appListeners.add(run); return { remove: () => { mock.appListeners.delete(run); } }; } }, View: "View" }));
vi.mock("expo-router", () => ({ router: { push: mock.push }, useLocalSearchParams: () => mock.params, useFocusEffect: (fn: () => void) => React.useEffect(() => { mock.focuses.add(fn); fn(); return () => { mock.focuses.delete(fn); }; }, [fn]) }));
vi.mock("expo-crypto", () => ({ randomUUID: () => `id-${++mock.ids}` }));
vi.mock("@/lib/context", () => ({ useBaby: () => mock.baby }));
vi.mock("./context", () => ({ useBaby: () => mock.baby }));
vi.mock("@/lib/events", () => import("./events"));
vi.mock("@/lib/models", () => import("./models"));
vi.mock("@/lib/visits", () => import("./visits"));
vi.mock("@/lib/tracker", () => import("./tracker"));
vi.mock("@/lib/timing", () => import("./timing"));
vi.mock("@/lib/use-visit", async () => ({ ...await vi.importActual<typeof import("./use-visit")>("./use-visit"), useVisitRecords: vi.fn() }));
vi.mock("@/lib/use-events", () => ({ useUpcomingEvents: (child?: string | null) => ({ items: mock.upcoming.filter((item) => !("for" in item) || item.for === (child ?? null)) }) }));
const ui = vi.hoisted(() => ({ Button: "Button", Card: "Card", Choice: "Choice", Copy: "Copy", FilterChips: "FilterChips", Field: "Field", Grouped: "Grouped", Notice: "Notice", Row: "Row", tap: vi.fn(), useClosingToast: () => mock.toast, useToast: () => mock.toast }));
vi.mock("./ui", () => ui);
vi.mock("./record-row", () => ({ kindIcon: { question: "q", journal: "j" } }));
vi.mock("../components/ui", () => ui);
vi.mock("../components/record-row", () => ({ kindIcon: { question: "q", journal: "j" } }));
vi.mock("../components/visit-measurements", () => ({ VisitMeasurements: "VisitMeasurements" }));
vi.mock("../components/visit-papers", () => ({ VisitPapers: "VisitPapers" }));
vi.mock("../components/visit-shots", () => ({ VisitShots: "VisitShots" }));
vi.mock("../components/visit-numbers", () => ({ VisitNumbers: "VisitNumbers" }));
vi.mock("../components/visit-actions", () => ({ VisitActions: "VisitActions" }));
import { EventNotes, LinkQuestions, QuestionVisit, RecordVisit, VisitLinks, VisitQuestions, VisitSaid, VisitSections, useVisitAsk } from "../components/visit-sections";
import { useVisitRecords } from "@/lib/use-visit";
import { isVisitWords } from "./visits";
import { wordsRest } from "./visit-words";
import { OfflineAccount, type OfflineSession } from "./offline-account";
const reloadSaves = new Set<() => Promise<unknown>>();
const offlineSession: OfflineSession = { account: { instance: "i", userId: "u", sessionId: "s" }, end: async () => {}, settles: () => () => {},
  flushes: (save) => { reloadSaves.add(save); return () => { reloadSaves.delete(save); }; } };

import { expectNothingAboveMoves } from "./expect-ui07";

const guam = "Pacific/Guam";
let renderer: ReactTestRenderer | undefined;
const record = (id: string, kind: BabyRecord["kind"], data: BabyRecord["data"] = {}) => optimisticRecord({ id, kind, title: id, body: "", child_id: null, occurred_at: "2026-11-01T00:00:00Z", data });
const appointment = (id: string, at: string, title = "OB visit", category: EventOccurrence["category"] = "appointment"): EventOccurrence => ({ event_id: id, original_start: at, occurrence_start: at, occurrence_end: null, all_day: false, timezone: guam, title, category, location: null, attendees: [], child_id: null, repeats: false, changed: false, revision: 1 });
function setup(records: BabyRecord[]) {
  const account: any = { owner: "kami", state: { ...emptyState(), records, bootstrap: { generation: 1, active: true, ai_available: false, children: [], profile: { display_name: "", timezone: guam, ai_consent: false } } } as DeviceState,
    get records() { return [...account.state.records, ...account.state.outbox.map((m: Mutation) => (m as any).record).filter(Boolean)]; },
    latest: () => account.state, current: () => true, api: { record: vi.fn(async (id: string) => record(id, "event", { category: "appointment", timezone: guam })), lease: () => ({}), assertLease: vi.fn() }, sync: vi.fn(async () => undefined), commit: vi.fn(async (change: (s: DeviceState) => DeviceState) => { account.state = change(account.state); }),
    queue: vi.fn(async (change: Mutation) => { account.state = { ...account.state, outbox: [...account.state.outbox, change] }; }) };
  mock.baby = account;
  return account;
}
/** The visit's page with its question and What they said sheets, which open over it on the phone. */
const Page = ({ visit }: { visit: React.ComponentProps<typeof VisitSections>["visit"] }) => <><VisitSections visit={visit} /><VisitQuestions visit={visit} /><VisitSaid visit={visit} onSaved={mock.saved} open={(go) => go()} /></>;
/** Today's row for the next visit, and the sheet it opens (`/visit/question`). */
const TodayRow = ({ items }: { items: EventOccurrence[] }) => { const { row, retry } = useVisitAsk(items, new Date()); return <>{row}{retry}</>; };
const TodaySheet = ({ items }: { items: EventOccurrence[] }) => {
  const visit = items[0], event = visit && mock.baby.records.find((one: BabyRecord) => one.id === visit.event_id);
  return visit ? <VisitQuestions visit={{ ...event, id: visit.event_id, child_id: visit.child_id }} /> : null;
};
const all = (type: string) => renderer!.root.findAll((n) => String(n.type) === type);
const row = (title: string) => all("Row").find((n) => n.props.title === title)!;
async function mount(node: React.ReactElement) { await act(async () => { renderer = create(node); }); }
async function add(label: string, action: string, text: string) {
  await act(async () => { all("Field").find((n) => n.props.label === label)!.props.onChange(text); });
  await act(async () => { await all("Button").find((n) => n.props.title === action)!.props.onPress(); });
}
beforeEach(() => { vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true); vi.spyOn(console, "error").mockImplementation(() => undefined); vi.clearAllMocks(); mock.ids = 0; mock.upcoming = []; mock.focuses.clear(); mock.deferEffects = false; mock.params = {}; });
afterEach(async () => { await act(async () => renderer?.unmount()); renderer = undefined; vi.unstubAllGlobals(); vi.restoreAllMocks(); });

it("adds a question from the appointment through the outbox, links it, and clears for the next", async () => {
  const b = setup([]);
  await mount(<VisitQuestions visit={{ id: "visit", child_id: "baby" }} />);
  await add("Add a question for the doctor", "Add question", "When do we start tummy time?");
  expect(b.state.outbox[0]).toMatchObject({ type: "save", record: { kind: "question", body: "When do we start tummy time?", child_id: "baby", data: { event_id: "visit" } } });
  expect(all("Field")[0].props.value).toBe("");
  // The account's state is what moves this list on, which a mock can't do by itself.
  await act(async () => { renderer!.update(<VisitQuestions visit={{ id: "visit", child_id: "baby" }} />); });
  expect(row("When do we start tummy time?")).toBeDefined();
});
it("keeps what she typed when it can't be saved, and says why", async () => {
  const b = setup([]);
  b.commit.mockRejectedValue(Error("Storage is full."));
  await mount(<VisitQuestions visit={{ id: "visit", child_id: null }} />);
  await add("Add a question for the doctor", "Add question", "Keep me");
  expect(all("Field")[0].props.value).toBe("Keep me");
  // In a toast, so nothing lands above the box she's typing in (UI-07).
  expect(mock.toast).toHaveBeenCalledWith("Storage is full.");
  expect(all("Notice")).toHaveLength(0);
});
it("gives the card each question as a row of its own, so there's a line between two and none under the last", async () => {
  setup([{ id: "q1", kind: "question", title: "", body: "One?", created_at: "2026-11-01T00:00:00Z", occurred_at: "2026-11-01T00:00:00Z", child_id: "baby", data: { event_id: "visit" } }, { id: "q2", kind: "question", title: "", body: "Two?", created_at: "2026-11-02T00:00:00Z", occurred_at: "2026-11-02T00:00:00Z", child_id: "baby", data: { event_id: "visit" } }] as never);
  await mount(<VisitQuestions visit={{ id: "visit", child_id: "baby" }} />);
  expect(React.Children.toArray(all("Grouped")[0].props.children)).toHaveLength(2);
});
it("keeps the box where it is when a question is added: it leads, and the new row goes under it (UI-07)", async () => {
  setup([]);
  const visit = { id: "visit", child_id: "baby" };
  await mount(<VisitQuestions visit={visit} />);
  const before = () => { const nodes = renderer!.root.findAll((n) => typeof n.type === "string"), field = nodes.findIndex((n) => String(n.type) === "Field"); return JSON.stringify(nodes.slice(0, field).map((n) => [n.type, n.props.title ?? n.props.label ?? (typeof n.props.children === "string" ? n.props.children : null)])); };
  const shown = before();
  await add("Add a question for the doctor", "Add question", "When do we start tummy time?");
  await act(async () => { renderer!.update(<VisitQuestions visit={visit} />); });
  expect(row("When do we start tummy time?")).toBeDefined();
  expect(before()).toBe(shown);
});
it("keeps the doctor summary off a detached history page", async () => {
  setup([]);
  await mount(<VisitSections detached visit={{ id: "visit", child_id: null }} />);
  expect(row("Doctor summary")).toBeUndefined();
});
it("offers only matching saved questions on a personal appointment without a child", async () => {
  setup([record("ask", "question"), { ...record("other", "question"), space_id: "family" }]);
  await mount(<VisitSections detached visit={{ id: "visit", child_id: null }} />);
  expect(row("ask")).toBeDefined();
  expect(row("other")).toBeUndefined();
});
it("asks which child to include before opening a summary without a child link", async () => {
  setup([]);
  mock.baby.state.bootstrap.children = [{ id: "mia", name: "Mia" }];
  await mount(<VisitSections detached visit={{ id: "visit", child_id: null }} />);
  mock.push.mockClear();
  await act(async () => row("Doctor summary").props.onPress());
  expect(mock.push).not.toHaveBeenCalled();
  await act(async () => row("Mia").props.onPress());
  expect(mock.push).toHaveBeenCalledWith(expect.objectContaining({ params: expect.objectContaining({ child: "mia", detached: "1" }) }));
});
it("opens this baby's doctor summary from the appointment", async () => {
  await mount(<VisitSections visit={{ id: "visit", child_id: "mia" }} />);
  await act(async () => { renderer!.root.findAll((n) => String(n.type) === "Row").find((n) => n.props.title === "Doctor summary")!.props.onPress(); });
  expect(mock.push).toHaveBeenCalledWith({ pathname: "/doctor-summary", params: { child: "mia", visit: "visit", visitTitle: undefined, at: undefined, visitAt: undefined, series: undefined, allDay: undefined, eventZone: undefined } });
});
it("keeps a half-typed question and note when she leaves the appointment and comes back", async () => {
  setup([]);
  const visit = { id: "left-and-back", child_id: "mia" }, field = (label: string) => all("Field").find((n) => n.props.label === label)!;
  await mount(<Page visit={visit} />);
  await act(async () => { field("Add a question for the doctor").props.onChange("Is a tarry"); });
  await act(async () => { field("In your words").props.onChange("She said to"); });
  await act(async () => renderer!.unmount());
  await mount(<Page visit={visit} />);
  expect(field("Add a question for the doctor").props.value).toBe("Is a tarry");
  expect(field("In your words").props.value).toBe("She said to");
  await act(async () => renderer!.unmount());
  await mount(<Page visit={{ id: "another-visit", child_id: "mia" }} />);
  expect(field("Add a question for the doctor").props.value).toBe("");
});

describe("asking from the visit's own page", () => {
  const visit = { ...record("visit", "event", { category: "appointment", timezone: guam }), space_id: "f", child_id: "baby" }, ask = () => row("Add a question"),
    as = (role: string) => { const b = setup([visit]); b.state.bootstrap.spaces = [{ id: "f", kind: "family", role }]; return b; };
  it("opens Today's sheet for the date shown, and says what's typed there and not added yet", async () => {
    as("parent");
    await mount(<><VisitSections visit={visit} /><VisitQuestions visit={visit} /></>);
    expect(ask().props).toMatchObject({ detail: "Write one down for this visit", detailLines: 1 });
    await act(async () => ask().props.onPress());
    expect(mock.push).toHaveBeenCalledWith({ pathname: "/visit/[part]", params: { part: "question", id: "visit", at: visit.occurred_at } });
    await act(async () => { all("Field")[0].props.onChange("Is this\nrash "); });
    expect(ask().props.detail).toBe("Not added yet: Is this rash");
  });
  it("lists what's saved under the row, so adding one never moves it (UI-07)", async () => {
    const b = as("parent");
    await mount(<VisitSections visit={visit} />);
    await expectNothingAboveMoves(renderer!, () => ask(), async () => {
      b.state = { ...b.state, records: [visit, record("How much sleep?", "question", { event_id: "visit" })] };
      renderer!.update(<VisitSections visit={visit} />);
    });
    const titles = all("Row").map((n) => n.props.title);
    expect(titles.indexOf("How much sleep?")).toBe(titles.indexOf("Add a question") + 1);
  });
  it("isn't offered to a caregiver, who still sees the questions", async () => {
    const b = as("caregiver");
    b.state.records = [visit, record("How much sleep?", "question", { event_id: "visit" })];
    await mount(<VisitSections visit={visit} />);
    expect(ask()).toBeUndefined();
    expect(row("How much sleep?")).toBeDefined();
  });
});

describe("a half-typed question when the app closes", () => {
  const visit = { id: "visit", child_id: null }, label = "Add a question for the doctor", box = () => all("Field").find((n) => n.props.label === label)!;
  const type = (text: string) => act(async () => { box().props.onChange(text); }), kept = (b: any) => Object.entries(b.state.drafts).filter(([slot]) => isVisitWords(slot)).map(([, draft]) => draft as any),
    /** The app closed and opened again: another sign-in's API client, and only what the phone kept. */
    reopen = async () => { await act(async () => renderer!.unmount()); mock.baby.api = { ...mock.baby.api }; await mount(<VisitQuestions visit={visit} />); };
  it("is still in the box after, exactly as typed, and nothing was sent", async () => {
    const b = setup([]);
    await mount(<VisitQuestions visit={visit} />);
    await type("Is this rash ");
    // Going to the background writes it at once, before iOS can close the app.
    await act(async () => { for (const run of mock.appListeners) run("inactive"); });
    expect(kept(b)).toMatchObject([{ kind: "question", body: "Is this rash " }]);
    expect(b.state.outbox).toEqual([]);
    await reopen();
    expect(box().props.value).toBe("Is this rash ");
  });
  it("is written as she rests, and gone from the phone once it's saved or cleared", async () => {
    vi.useFakeTimers();
    try {
      const b = setup([]);
      await mount(<VisitQuestions visit={visit} />);
      await type("Tummy time?");
      expect(kept(b)).toEqual([]);
      await act(async () => { await vi.advanceTimersByTimeAsync(wordsRest); });
      expect(kept(b)).toHaveLength(1);
      await act(async () => { await all("Button")[0].props.onPress(); });
      expect(b.state.outbox).toHaveLength(1);
      expect(kept(b)).toEqual([]);
      await act(async () => { await vi.advanceTimersByTimeAsync(wordsRest); });
      await reopen();
      expect(box().props.value).toBe("");
      await type("Never mind");
      await act(async () => { await vi.advanceTimersByTimeAsync(wordsRest); });
      await type("");
      await act(async () => { await vi.advanceTimersByTimeAsync(wordsRest); });
      expect(kept(b)).toEqual([]);
    } finally { vi.useRealTimers(); }
  });
  it("saved just after typing isn't written back by the rest of the typing", async () => {
    vi.useFakeTimers();
    try {
      const b = setup([]);
      await mount(<VisitQuestions visit={visit} />);
      await type("Quick one");
      await act(async () => { await all("Button")[0].props.onPress(); });
      await act(async () => { await vi.advanceTimersByTimeAsync(wordsRest * 2); });
      expect(b.state.outbox).toHaveLength(1);
      expect(kept(b)).toEqual([]);
    } finally { vi.useRealTimers(); }
  });
  it("is kept when the save fails", async () => {
    const b = setup([]);
    await mount(<VisitQuestions visit={visit} />);
    await type("Keep me");
    b.commit.mockRejectedValueOnce(Error("Storage is full."));
    await act(async () => { await all("Button")[0].props.onPress(); });
    await reopen();
    expect(box().props.value).toBe("Keep me");
  });
  it("begun on Today is there on the visit's own page, as one question: saved or changed there, Today can't put the old words back", async () => {
    vi.useFakeTimers();
    try {
      const b = setup([]), boxes = () => all("Field").filter((n) => n.props.label === label), rest = () => act(async () => { await vi.advanceTimersByTimeAsync(wordsRest * 2); });
      await mount(<><VisitQuestions visit={visit} /><VisitQuestions visit={visit} /></>);
      await act(async () => { boxes()[0].props.onChange("Rash"); });
      expect(boxes().map((n) => n.props.value)).toEqual(["Rash", "Rash"]);
      await act(async () => { boxes()[1].props.onChange("Rash on arms"); });
      await rest();
      expect(kept(b)).toMatchObject([{ body: "Rash on arms" }]);
      // Part way to Today's write, it's saved on the visit's page, which then goes: only Today is left to write.
      await act(async () => { boxes()[0].props.onChange("Rash on arms?"); });
      await act(async () => { await vi.advanceTimersByTimeAsync(wordsRest / 2); });
      await act(async () => { await all("Button").filter((n) => n.props.title === "Add question")[1].props.onPress(); });
      expect([b.state.outbox.length, kept(b), boxes().map((n) => n.props.value)]).toEqual([1, [], ["", ""]]);
      await act(async () => renderer!.update(<><VisitQuestions visit={visit} /></>));
      await rest();
      expect([b.state.outbox.length, kept(b), boxes().map((n) => n.props.value)]).toEqual([1, [], [""]]);
    } finally { vi.useRealTimers(); }
  });
  it("keeps what she types during a slow save", async () => {
    const b = setup([]), commit = b.commit.getMockImplementation();
    let land = () => {};
    await mount(<VisitQuestions visit={visit} />);
    await type("First");
    b.commit.mockImplementationOnce((change: any) => new Promise<void>((done) => { land = () => { void commit(change).then(done); }; }));
    let pressing: Promise<void> | undefined;
    await act(async () => { pressing = all("Button")[0].props.onPress(); });
    await type("Second");
    await act(async () => { land(); await pressing; });
    expect(box().props.value).toBe("Second");
    await reopen();
    expect([box().props.value, b.state.outbox.length]).toEqual(["Second", 1]);
  });
  it("goes from the box when the phone's copy goes, as erasing Baby data or leaving the family does, in the same sign-in", async () => {
    const b = setup([]);
    await mount(<VisitQuestions visit={visit} />);
    await type("Private");
    await act(async () => renderer!.unmount());
    expect(kept(b)).toHaveLength(1);
    b.state = { ...b.state, drafts: {} };
    await mount(<VisitQuestions visit={visit} />);
    expect(box().props.value).toBe("");
  });
  it("not written yet, is never shown to another sign-in, or after her own space or family starts again", async () => {
    const b = setup([]), full = () => b.commit.mockRejectedValue(Error("Storage is full.")), working = b.commit.getMockImplementation();
    full();
    await mount(<VisitQuestions visit={visit} />);
    await type("Private");
    await act(async () => renderer!.unmount());
    await mount(<VisitQuestions visit={visit} />);
    // It couldn't be written, so it's still here to her.
    expect(box().props.value).toBe("Private");
    b.state = { ...b.state, bootstrap: { ...b.state.bootstrap!, generation: 2 } };
    await act(async () => renderer!.update(<VisitQuestions visit={visit} />));
    expect(box().props.value).toBe("");
    await type("Another");
    await reopen();
    expect(box().props.value).toBe("");
    b.commit.mockImplementation(working);
  });
  it("goes with the visit when it's moved to another baby", async () => {
    const b = setup([]);
    await mount(<VisitQuestions visit={visit} />);
    await type("Ask about fever");
    await act(async () => renderer!.update(<VisitQuestions visit={{ ...visit, child_id: "kai" }} />));
    expect(box().props.value).toBe("Ask about fever");
    await act(async () => { await all("Button")[0].props.onPress(); });
    expect(b.state.outbox).toMatchObject([{ record: { body: "Ask about fever", child_id: "kai" } }]);
    expect(kept(b)).toEqual([]);
  });
  it("typed the same again during a slow save, isn't kept as a second one, and is saved once from both places", async () => {
    vi.useFakeTimers();
    try {
      const b = setup([]), commit = b.commit.getMockImplementation(), rest = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
      const boxes = () => all("Field").filter((n) => n.props.label === label), adds = () => all("Button").filter((n) => n.props.title === "Add question");
      let land = () => {};
      await mount(<><VisitQuestions visit={visit} /><VisitQuestions visit={visit} /></>);
      await act(async () => { boxes()[1].props.onChange("Ask about rash"); });
      await rest(wordsRest);
      b.commit.mockImplementationOnce((change: any) => new Promise<void>((done) => { land = () => { void commit(change).then(done); }; }));
      let pressing: Promise<void> | undefined;
      await act(async () => { pressing = adds()[1].props.onPress(); });
      // Today knows the visit's page is already saving it.
      expect(adds().map((n) => n.props.busy)).toEqual([true, true]);
      await act(async () => { await adds()[0].props.onPress(); });
      await act(async () => { boxes()[0].props.onChange("Ask about rash?"); });
      await act(async () => { boxes()[0].props.onChange("Ask about rash"); });
      await rest(wordsRest * 2);
      await act(async () => { land(); await pressing; });
      await rest(wordsRest * 2);
      expect([b.state.outbox.length, kept(b), boxes().map((n) => n.props.value)]).toEqual([1, [], ["", ""]]);
    } finally { vi.useRealTimers(); }
  });
  it("is one write when both places leave at once", async () => {
    const b = setup([]);
    await mount(<><VisitQuestions visit={visit} /><VisitQuestions visit={visit} /></>);
    await type("Once");
    b.commit.mockClear();
    await act(async () => { for (const run of mock.appListeners) run("inactive"); });
    expect(b.commit).toHaveBeenCalledTimes(1);
    expect(kept(b)).toMatchObject([{ body: "Once" }]);
  });
  it("keeps the sharing choice with the words", async () => {
    const b = setup([record("visit", "event", { category: "appointment", timezone: guam })]);
    b.state = { ...b.state, records: b.state.records.map((row: BabyRecord) => ({ ...row, space_id: "fam" })), bootstrap: { ...b.state.bootstrap!, personal_space_id: "me",
      spaces: [{ id: "me", kind: "personal", role: "owner", generation: 1 }, { id: "fam", kind: "family", role: "parent", generation: 1, access_version: 1 }] as never } };
    const mine = () => all("Choice").find((n) => n.props.label === "Keep to myself")!;
    await mount(<VisitQuestions visit={visit} />);
    await type("Just mine");
    await act(async () => mine().props.onPress());
    await reopen();
    expect([box().props.value, mine().props.selected]).toEqual(["Just mine", true]);
    expect(kept(b)).toMatchObject([{ shared: false, space_id: "me" }]);
    // Saved, the choice stays for the next one, though she made it before the app closed.
    await act(async () => { await all("Button")[0].props.onPress(); });
    expect([box().props.value, mine().props.selected]).toEqual(["", true]);
  });
});

it("doesn't save an empty question, and its button says so", async () => {
  const b = setup([]);
  await mount(<VisitQuestions visit={{ id: "visit", child_id: null }} />);
  expect(all("Button")[0].props.disabled).toBe(true);
  await act(async () => { await all("Button")[0].props.onPress(); });
  expect(b.queue).not.toHaveBeenCalled();
});
it("keeps what the doctor said as a clinician instruction on this visit", async () => {
  const b = setup([]);
  await mount(<Page visit={{ id: "visit", child_id: null }} />);
  await add("In your words", "Save this note", "Come back in a week");
  expect(b.state.outbox[0]).toMatchObject({ record: { kind: "journal", body: "Come back in a week", data: { provenance: "clinician_instruction", event_id: "visit" } } });
});
it("takes what she's typed of the doctor's words to Journal's editor, to add a photo, still on this visit", async () => {
  const b = setup([record("visit", "event", { category: "appointment", timezone: guam })]);
  await mount(<Page visit={{ id: "visit", child_id: null }} />);
  await act(async () => { all("Field").find((n) => n.props.label === "In your words")!.props.onChange("Rash cream twice a day"); });
  await act(async () => { await all("Button").find((n) => n.props.title === "Add a photo with the doctor’s words")!.props.onPress(); });
  const [slot, draft] = Object.entries(b.state.drafts)[0] as [string, any];
  expect(draft).toMatchObject({ kind: "journal", body: "Rash cream twice a day", files: [], data: { provenance: "clinician_instruction", event_id: "visit" } });
  expect(mock.push).toHaveBeenCalledWith({ pathname: "/edit", params: { draft: slot, kind: "journal" } });
  expect(all("Field").find((n) => n.props.label === "In your words")!.props.value).toBe("");
  // The sheet goes first, then the editor opens on the page.
  expect(mock.push).toHaveBeenCalledTimes(1);
  // Papers are listed on the visit, added from Photo of a paper; "Your own notes" is gone from a visit.
  expect(all("VisitPapers")[0].props).toMatchObject({ event: { id: "visit" }, adding: false });
  expect(all("Copy").some((n) => n.props.children === "Your own notes")).toBe(false);
});
it("links a saved question to this visit with one tap, keeping the rest of it", async () => {
  const b = setup([{ ...record("loose", "question", { attachment_ids: ["a"] }), revision: 2 }]);
  await mount(<Page visit={{ id: "visit", child_id: null }} />);
  await act(async () => { await row("loose").props.onPress(); });
  expect(b.state.outbox[0]).toMatchObject({ type: "save", record: { id: "loose", revision: 2, data: { event_id: "visit", attachment_ids: ["a"] } } });
});
it("on Today, is one row under the visit that opens the question box in a sheet, on the date shown", async () => {
  const future = new Date(Date.now() + 86_400_000).toISOString(), b = setup([]);
  await mount(<TodayRow items={[appointment("v", future)]} />);
  expect(all("Field")).toHaveLength(0);
  expect(row("Questions for the doctor").props.detail).toBe("Write one down for this visit");
  await act(async () => row("Questions for the doctor").props.onPress());
  expect(mock.push).toHaveBeenCalledWith({ pathname: "/visit/[part]", params: { part: "question", id: "v", at: future } });
  // It says how many are saved, and leads with what she's typed and not added, at once.
  b.state = { ...b.state, records: [...b.state.records, record("q1", "question", { event_id: "v" }), record("q2", "question", { event_id: "v" })] };
  await act(async () => renderer!.update(<TodayRow items={[appointment("v", future)]} />));
  expect(row("Questions for the doctor").props.detail).toBe("2 saved for this visit · Add another");
  // Today stays on screen under the sheet, so the row follows as she types, before anything is written to the phone.
  await mount(<><TodayRow items={[appointment("v", future)]} /><TodaySheet items={[appointment("v", future)]} /></>);
  await act(async () => { all("Field")[0].props.onChange("Is this\nrash normal?"); });
  expect(row("Questions for the doctor").props.detail).toBe("Not added yet: Is this rash normal?");
});
it("has no row on Today for a caregiver, who can't ask on the family's visit", async () => {
  const b = setup([{ ...record("v", "event", { category: "appointment", timezone: guam }), space_id: "f" }]);
  b.state.bootstrap.spaces = [{ id: "f", kind: "family", role: "caregiver", generation: 1 }];
  await mount(<TodayRow items={[appointment("v", new Date(Date.now() + 86_400_000).toISOString())]} />);
  expect(renderer!.toJSON()).toBeNull();
});
it("in the sheet, takes the keyboard once it's still, closes after a save, and closes before opening a saved question", async () => {
  const saved = vi.fn(), order: string[] = [], open = (go: () => void) => { order.push("close"); go(); }, focus = vi.fn();
  const b = setup([]);
  const sheet = (arrived: boolean) => <VisitQuestions visit={{ id: "v", child_id: null }} arrived={arrived} onSaved={saved} open={open} />;
  await mount(sheet(false));
  all("Field")[0].props.inputRef.current = { focus };
  expect(focus).not.toHaveBeenCalled();
  await act(async () => renderer!.update(sheet(true)));
  expect(focus).toHaveBeenCalledTimes(1);
  await add("Add a question for the doctor", "Add question", "How much sleep?");
  expect(saved).toHaveBeenCalledTimes(1);
  // With questions saved already the keyboard would cover them, so it waits for a tap.
  b.state = { ...b.state, records: [record("q1", "question", { event_id: "v" })] };
  await mount(sheet(false));
  all("Field")[0].props.inputRef.current = { focus };
  await act(async () => renderer!.update(sheet(true)));
  expect(focus).toHaveBeenCalledTimes(1);
  mock.push.mockImplementationOnce(() => { order.push("open"); });
  await act(async () => row("q1").props.onPress());
  expect(order).toEqual(["close", "open"]);
});
it("shows nothing on Today when no appointment is coming", async () => {
  setup([]);
  await mount(<TodayRow items={[appointment("p", new Date(Date.now() + 86_400_000).toISOString(), "Party", "family")]} />);
  expect(renderer!.toJSON()).toBeNull();
});
it("in Journal, links every saved question to the next appointment with one tap", async () => {
  const b = setup([]), loose = [record("a", "question"), record("b", "question")];
  mock.upcoming = [appointment("v", new Date(Date.now() + 86_400_000).toISOString())];
  await mount(<LinkQuestions rows={[...loose, record("done", "question", { event_id: "other" })]} child={null} />);
  await act(async () => { await row("Add these 2 questions to OB visit").props.onPress(); });
  expect(b.state.outbox.map((m: any) => [m.record.id, m.record.data.event_id])).toEqual([["a", "v"], ["b", "v"]]);
  expect(mock.toast).toHaveBeenCalledWith("Added to OB visit.");
});
it("in Journal, links to the next visit of the baby the page shows, not Today's, and follows a switch (#1206)", async () => {
  const b = setup([]), soon = new Date(Date.now() + 86_400_000).toISOString();
  b.state = { ...b.state, selectedChild: "kai" };
  // Each baby's upcoming visits, as the API answers for that baby.
  mock.upcoming = [{ ...appointment("ana-visit", soon, "Ana checkup"), child_id: "ana", for: "ana" }, { ...appointment("kai-visit", soon, "Kai checkup"), child_id: "kai", for: "kai" }];
  const questions = [{ ...record("qa", "question"), child_id: "ana" }, { ...record("qk", "question"), child_id: "kai" }];
  await mount(<LinkQuestions rows={questions} child="ana" />);
  expect(row("Add this question to Ana checkup")).toBeTruthy();
  await act(async () => renderer!.update(<LinkQuestions rows={questions} child="kai" />));
  expect(row("Add this question to Kai checkup")).toBeTruthy();
  mock.upcoming = [];
});
it("in Journal, offers nothing with no appointment or no loose question", async () => {
  setup([]);
  await mount(<LinkQuestions rows={[record("a", "question")]} child={null} />);
  expect(renderer!.toJSON()).toBeNull();
  await act(async () => renderer!.unmount());
  mock.upcoming = [appointment("v", new Date(Date.now() + 86_400_000).toISOString())];
  await mount(<LinkQuestions rows={[record("done", "question", { event_id: "v" })]} child={null} />);
  expect(renderer!.toJSON()).toBeNull();
});
it("on a question: one tap onto the next visit, and once on one, the way back", async () => {
  const b = setup([]);
  mock.upcoming = [appointment("v", new Date(Date.now() + 86_400_000).toISOString())];
  await mount(<RecordVisit record={record("q", "question")} />);
  await act(async () => { await row("Add to OB visit").props.onPress(); });
  expect((b.state.outbox[0] as any).record.data.event_id).toBe("v");
  await act(async () => renderer!.unmount());
  const again = setup([]);
  await mount(<RecordVisit record={record("q", "question", { event_id: "v" })} />);
  await act(async () => { await row("Take off this visit").props.onPress(); });
  // Explicit null: the API keeps a link that's only left out.
  expect((again.state.outbox[0] as any).record.data.event_id).toBeNull();
});

it.each(["changed", "503", "lease"])("retries a linked appointment without reopening the note after %s", async failure => {
  const note = record("note", "journal", { event_id: "visit" }), b = setup([note]);
  const visit = record("visit", "event", { category: "appointment" });
  b.state.bootstrap.spaces = [{ id: "fam", kind: "family", role: "parent", generation: 1, access_version: 1 }];
  let version = 1;
  const interrupt = async () => {
    b.state = { ...b.state, changes: { cursor: {}, access: { fam: ++version } } };
    return visit;
  };
  let finish!: (value: BabyRecord) => void;
  b.api.record.mockImplementationOnce(interrupt)
    .mockImplementationOnce(failure === "changed" ? interrupt : async () => { throw new ApiError("temporary", failure === "lease" ? 410 : 503, failure === "lease"); })
    .mockReturnValueOnce(new Promise<BabyRecord>(resolve => { finish = resolve; }));
  await mount(<RecordVisit record={note} />);
  expect(b.api.record).toHaveBeenCalledTimes(2);
  expect(b.records).toEqual([note]);
  const retry = all("Button").find(button => button.props.title === "Try again");
  expect(retry).toBeDefined();
  await act(async () => { retry!.props.onPress(); });
  expect(b.api.record).toHaveBeenCalledTimes(3);
  expect(row("Linked appointment")).toBeUndefined();
  expect(all("Button").find(button => button.props.title === "Try again")?.props.disabled).toBe(true);
  await act(async () => { finish(visit); });
  expect(row("For visit")).toBeDefined();
  expect(all("Button").some(button => button.props.title === "Try again")).toBe(false);
});

it("does not restore a deleted Birth record through a delayed linked note", async () => {
  const note = { ...record("note", "journal", { event_id: "birth" }), space_id: "fam" };
  const birth = { ...record("birth", "event", { category: "other", birth_record: true }), space_id: "fam", generation: 1 };
  const b = setup([note]);
  b.state.bootstrap.spaces = [{ id: "fam", kind: "family", role: "parent", generation: 1, access_version: 1 }];
  let release!: (value: BabyRecord) => void;
  b.api.record.mockReturnValueOnce(new Promise<BabyRecord>(resolve => { release = resolve; })).mockResolvedValue(birth);
  await mount(<RecordVisit record={note} />);
  expect(b.api.record).toHaveBeenCalledWith("birth");
  b.state = applyChanges(b.state, {
    spaces: [{ id: "fam", generation: 1, access_version: 1, cursor: 2, has_more: false, reset: false,
      items: [{ id: "birth", removed: true, seq: 2 }] }],
    cursor: { fam: 2 }, removed_space_ids: [], has_more: false,
  }, () => "id").state;
  await act(async () => { release(birth); });
  expect(b.records.map((item: BabyRecord) => item.id)).toEqual(["note"]);
  expect(all("Button").some(button => button.props.title === "Try again")).toBe(false);
  expect(all("Copy").map(n => n.props.children)).toContain("Appointment unavailable. Your note stays in Journal.");
});

it("on measurements taken at a visit: the visit, a way off it that keeps them in Growth, and Growth's words when it's gone (#978)", async () => {
  const b = setup([]);
  await mount(<RecordVisit record={record("m", "growth", { weight: 11.5, weight_unit: "lb", event_id: "v" })} />);
  expect(row("Take off this visit").props.detail).toBe("It stays in Growth");
  await act(async () => { await row("Take off this visit").props.onPress(); });
  expect((b.state.outbox[0] as any).record).toMatchObject({ kind: "growth", data: { weight: 11.5, event_id: null } });
  await act(async () => renderer!.unmount());
  const gone = setup([]);
  gone.api.record = vi.fn(async () => { throw Error("Item unavailable"); });
  await mount(<RecordVisit record={record("m", "growth", { weight: 11.5, weight_unit: "lb", event_id: "gone" })} />);
  await act(async () => { await Promise.resolve(); });
  expect(all("Copy").map((n) => n.props.children)).toContain("Appointment unavailable. These measurements stay in Growth.");
});

describe("a half-typed question when the baby changes", () => {
  const soon = new Date(Date.now() + 86_400_000).toISOString(), forA = { ...appointment("a-visit", soon, "Noa's check"), child_id: "noa" }, forB = { ...appointment("b-visit", soon, "Kai's check"), child_id: "kai" };
  const prepared = () => setup([...[forA, forB].map((visit) => ({ ...record(visit.event_id, "event", { category: "appointment", timezone: guam }), child_id: visit.child_id }))]);
  const today = (items: EventOccurrence[]) => <TodaySheet items={items} />, label = "Add a question for the doctor";
  const type = (text: string) => act(async () => { all("Field").find((n) => n.props.label === label)!.props.onChange(text); });
  const value = () => all("Field").find((n) => n.props.label === label)!.props.value;
  const show = (items: EventOccurrence[]) => act(async () => { renderer!.update(today(items)); });
  it("doesn't carry it over to the other baby's appointment, and it's still there on the way back", async () => {
    const b = prepared();
    await mount(today([forA]));
    await type("Is this rash normal?");
    await show([forB]);
    expect(value()).toBe("");
    expect(all("Button")[0].props.disabled).toBe(true);
    await act(async () => { await all("Button")[0].props.onPress(); });
    expect(b.queue).not.toHaveBeenCalled();
    await show([forA]);
    expect(value()).toBe("Is this rash normal?");
    await act(async () => { await all("Button")[0].props.onPress(); });
    expect(b.state.outbox[0]).toMatchObject({ record: { child_id: "noa", data: { event_id: "a-visit" } } });
  });
  it("gives the input a new identity for each appointment, so nothing the keyboard holds carries over", async () => {
    prepared();
    await mount(today([forA]));
    const first = all("Field")[0].instance ?? (all("Field")[0] as any)._fiber.key;
    await show([forB]);
    expect((all("Field")[0] as any)._fiber.key).not.toBe(first);
    expect((all("Field")[0] as any)._fiber.key).toContain("b-visit");
  });
  it("saves to the appointment it was typed for even if the screen moves on while it saves, and clears only that one", async () => {
    const b = prepared();
    let land = () => {};
    b.commit.mockImplementation((change: (s: DeviceState) => DeviceState) => new Promise<void>((done) => { land = () => { b.state = change(b.state); done(); }; }));
    await mount(today([forA]));
    await type("For Noa");
    let pressing: Promise<void> | undefined;
    await act(async () => { pressing = all("Button")[0].props.onPress(); });
    await show([forB]);
    await type("For Kai");
    await act(async () => { land(); await pressing; });
    expect(b.state.outbox[0]).toMatchObject({ record: { body: "For Noa", child_id: "noa", data: { event_id: "a-visit" } } });
    expect(value()).toBe("For Kai");
    await show([forA]);
    expect(value()).toBe("");
  });
  it("shows a failure on the appointment that failed", async () => {
    const b = prepared();
    b.commit.mockRejectedValueOnce(Error("Storage is full."));
    await mount(today([forA]));
    await type("Keep me");
    await act(async () => { await all("Button")[0].props.onPress(); });
    expect(mock.toast).toHaveBeenCalledWith("Storage is full.");
    expect(all("Notice")).toHaveLength(0);
    // Her words stay with the appointment they were typed for.
    await show([forB]);
    await show([forA]);
    expect(value()).toBe("Keep me");
  });
  it("keeps it while the other baby has no appointment at all", async () => {
    prepared();
    await mount(today([forA]));
    await type("Still here");
    await act(async () => { renderer!.update(today([])); });
    expect(all("Field")).toHaveLength(0);
    await act(async () => { renderer!.update(today([forA])); });
    expect(value()).toBe("Still here");
  });
});

describe("which questions fit which visit", () => {
  const person = (id: string, child: string | null, data: BabyRecord["data"] = {}) => ({ ...record(id, "question", data), child_id: child });
  const children = [{ id: "noa", name: "Noa", revision: 1 }, { id: "kai", name: "Kai", revision: 1 }];
  const withChildren = (rows: BabyRecord[]) => { const b = setup(rows); b.state = { ...b.state, bootstrap: { ...b.state.bootstrap!, children } }; return b; };
  it("offers a baby's appointment only that baby's questions", async () => {
    withChildren([person("noas", "noa"), person("kais", "kai"), person("general", null)]);
    await mount(<Page visit={{ id: "visit", child_id: "noa" }} />);
    expect(row("noas")).toBeDefined();
    expect(row("general")).toBeUndefined();
    expect(row("kais")).toBeUndefined();
  });
  it("offers a parent's visit only the questions that parent asked as Me, never the babies' or the other parent's", async () => {
    const b = withChildren([person("noas", "noa"), person("mine", null), { ...person("leons", null), created_by: "leon" }, person("on-it", "kai", { event_id: "visit" })]);
    b.owner = "kami";
    await mount(<Page visit={{ id: "visit", child_id: null }} />);
    expect(row("mine").props.detail).toBe("Tap to add to this visit");
    expect(row("noas")).toBeUndefined();
    expect(row("leons")).toBeUndefined();
    // One already on it stays listed, whoever's it is.
    expect(row("on-it").props.detail).toBe("For Kai");
  });
  it("on Leon's phone, Kami's visit offers none of his questions, and his own visit takes them", async () => {
    const b = withChildren([{ ...person("leons", null), created_by: "leon" }]);
    b.owner = "leon";
    await mount(<Page visit={{ id: "visit", child_id: null, data: { for_member: "kami" }, created_by: "leon" }} />);
    expect(row("leons")).toBeUndefined();
    await act(async () => row("Doctor summary").props.onPress());
    expect(mock.push).toHaveBeenCalledWith(expect.objectContaining({ params: expect.objectContaining({ visitOnly: "1", visit: "visit" }) }));
    await act(async () => renderer!.unmount());
    // Made before visits named whose they are: its maker's.
    await mount(<Page visit={{ id: "visit", child_id: null, created_by: "leon" }} />);
    expect(row("leons")).toBeDefined();
  });
  it("in Journal, links only what fits the next appointment", async () => {
    const b = withChildren([]);
    mock.upcoming = [{ ...appointment("v", new Date(Date.now() + 86_400_000).toISOString()), child_id: "noa" }];
    await mount(<LinkQuestions rows={[person("noas", "noa"), person("kais", "kai"), person("general", null)]} child={null} />);
    await act(async () => { await row("Add this question to OB visit").props.onPress(); });
    expect(b.state.outbox.map((m: any) => m.record.id)).toEqual(["noas"]);
  });
  it("on a question, offers only a visit it fits", async () => {
    withChildren([]);
    mock.upcoming = [{ ...appointment("v", new Date(Date.now() + 86_400_000).toISOString()), child_id: "noa" }];
    await mount(<RecordVisit record={person("kais", "kai")} />);
    expect(renderer!.toJSON()).toBeNull();
  });
});

it("on a shot given at a visit that's gone, says it stays in Well visits & shots (#995)", async () => {
  const gone = setup([]);
  gone.api.record = vi.fn(async () => { throw Error("Item unavailable"); });
  await mount(<RecordVisit record={record("s", "custom", { label: "Shot", event_id: "gone" })} />);
  await act(async () => { await Promise.resolve(); });
  expect(all("Copy").map((n) => n.props.children)).toContain("Appointment unavailable. This shot stays in Well visits & shots.");
});

it("on her numbers from a visit that's gone, says they stay in Tracker, by her own link to a family's visit too", async () => {
  const gone = setup([]);
  gone.api.record = vi.fn(async () => { throw Error("Item unavailable"); });
  await mount(<RecordVisit record={record("w", "custom", { label: "My weight", own_event_id: "gone" })} />);
  await act(async () => { await Promise.resolve(); });
  expect(gone.api.record).toHaveBeenCalledWith("gone");
  expect(all("Copy").map((n) => n.props.children)).toContain("Appointment unavailable. Your numbers stay in Tracker.");
});
it("shows an older visit's Results read-only under What they said, and nothing for one with none", async () => {
  setup([record("visit", "event", { category: "appointment", results: "Iron is a little low", result_status: "received" })]);
  await mount(<VisitSections visit={{ id: "visit", child_id: null }} />);
  const words = () => all("Copy").map((n) => n.props.children);
  expect(words()).toEqual(expect.arrayContaining(["What they said", "Results (received)", "Iron is a little low"]));
  expect(all("Field").filter((n) => String(n.props.label).startsWith("Results"))).toHaveLength(0);
  await act(async () => renderer!.unmount());
  setup([record("visit", "event", { category: "appointment", results: " ", result_status: "unknown" })]);
  await mount(<VisitSections visit={{ id: "visit", child_id: null }} />);
  expect(words()).not.toContain("What they said");
});

describe("on an event that isn't an appointment any more", () => {
  const show = async (rows: BabyRecord[]) => { setup(rows); await mount(<VisitLinks visit={{ id: "was" }} />); };
  it("shows what's linked to it, each opening, and nothing to add", async () => {
    await show([record("sleep?", "question", { event_id: "was" }), record("rest", "journal", { event_id: "was", provenance: "clinician_instruction" })]);
    expect(all("Row").map((n) => n.props.title)).toEqual(["sleep?", "rest"]);
    expect(all("Field")).toHaveLength(0);
    await act(async () => row("sleep?").props.onPress());
    expect(mock.push).toHaveBeenCalledWith({ pathname: "/record/[id]", params: { id: "sleep?", fromVisit: "was" } });
  });
  it("reads them, in case this phone hasn't got them yet", async () => {
    await show([]);
    expect(useVisitRecords).toHaveBeenCalledWith("was", true);
  });
  it("still shows its papers and shots, with nothing to add (#995)", async () => {
    const was = record("was", "event", { category: "other", attachment_ids: ["paper"] });
    setup([was]);
    await mount(<VisitLinks visit={was} />);
    expect(all("VisitPapers")[0].props).toMatchObject({ event: { id: "was" }, adding: false });
    expect(all("VisitShots")[0].props).toMatchObject({ visit: { id: "was" } });
    expect(all("VisitShots")[0].props.adding).toBeFalsy();
  });
  it("lists the shots of the date shown, a moved one too, and comes back to the date she opened (#996)", async () => {
    mock.params = { at: "2026-11-08T00:00:00Z" };
    const was = { ...record("was", "event", { category: "other", recurrence: { frequency: "weekly" } }), occurred_at: "2026-11-09T00:00:00Z" };
    setup([was]);
    await mount(<VisitLinks visit={was} />);
    expect(all("VisitShots")[0].props).toMatchObject({ visit: { id: "was", occurred_at: "2026-11-09T00:00:00Z" }, at: "2026-11-08T00:00:00Z" });
  });
  it("leaves a birth record's papers to the event screen, so they show once (#986)", async () => {
    const birth = record("was", "event", { category: "other", birth_record: true, attachment_ids: ["paper"] });
    setup([birth]);
    await mount(<VisitLinks visit={birth} />);
    expect(all("VisitPapers")).toHaveLength(0);
  });
  it("shows nothing when nothing's linked, and leaves another visit's alone", async () => {
    await show([record("other", "question", { event_id: "elsewhere" })]);
    expect(all("Copy")).toHaveLength(0);
    expect(all("Row")).toHaveLength(0);
  });
});


describe("family visit capture", () => {
  const visit = { ...record("family-visit", "event"), space_id: "f", child_id: "baby", occurred_at: "2026-11-04T00:00:00Z" };
  // Most of these start her notes Just me, as Settings can; the profile's default has its own tests below.
  function family(role = "parent", shared = false) {
    const b = setup([visit]); b.owner = expect.getState().currentTestName;
    Object.assign(b.state.bootstrap, { profile: { ...b.state.bootstrap.profile, new_entries_shared: shared }, personal_space_id: "p", children: [{ id: "baby", name: "Baby", space_id: "f" }], spaces: [{ id: "p", kind: "personal", generation: 1 }, { id: "f", kind: "family", role, generation: 2 }] });
    return b;
  }
  it("keeps a Just me note in her Journal on the visit day, with only her own link to the visit", async () => {
    const b = family(); await mount(<Page visit={visit} />);
    await add("In your words", "Save this note", "My own words");
    expect(b.state.outbox[0]).toMatchObject({ space_id: "p", record: { kind: "journal", child_id: "baby", occurred_at: visit.occurred_at, data: { event_id: null, own_event_id: visit.id, just_me: true } } });
    expect(mock.toast).toHaveBeenCalledWith("Saved. Only you can see it, here and in Journal.", expect.objectContaining({ label: "Undo" }));
  });
  it("still shows her a note she kept to herself on the visit, and says so, under the box (UI-07)", async () => {
    const b = family(), sheet = <VisitSaid visit={visit} onSaved={mock.saved} open={(go) => go()} />; await mount(sheet);
    const box = (root: ReactTestInstance) => root.findAll((n) => String(n.type) === "Field" && n.props.label === "In your words")[0];
    await act(async () => { all("Field").find((n) => n.props.label === "In your words")!.props.onChange("Kept to myself"); });
    await expectNothingAboveMoves(renderer!, box, async () => {
      await all("Button").find((n) => n.props.title === "Save this note")!.props.onPress();
      // Saved in her personal space, as her phone then holds it.
      b.state.records.push({ ...b.state.outbox[0].record, space_id: "p" });
      renderer!.update(sheet);
    });
    // The sheet closes on Save, and the page lists it under What they said.
    expect(mock.saved).toHaveBeenCalledTimes(1);
    await act(async () => renderer!.unmount()); await mount(<VisitSections visit={visit} />);
    expect(row("Kept to myself").props.detail).toBe("Just me");
  });
  it("starts what the doctor said and her own notes where her new entries start (Settings)", async () => {
    const b = family("parent", true); await mount(<Page visit={visit} />);
    const shared = () => all("Choice").filter((n) => n.props.label === "Share with the family on this visit");
    expect(shared()[1].props.selected).toBe(true);
    await add("In your words", "Save this note", "Feed every 3 hours");
    expect(b.state.outbox[0]).toMatchObject({ space_id: "f", record: { kind: "journal", data: { event_id: visit.id, provenance: "clinician_instruction" } } });
    expect(b.state.outbox[0].record.data.own_event_id).toBeUndefined();
    await act(async () => renderer!.unmount());
    family("parent", false); await mount(<Page visit={visit} />);
    expect(all("Choice").filter((n) => n.props.label === "Keep to myself")[1].props.selected).toBe(true);
  });
  it("says what the two choices are for, above them, so on Today they don't read as a stray pair of boxes (#909)", async () => {
    family("parent", true); await mount(<Page visit={visit} />);
    const copies = all("Copy").map((n) => n.props.children);
    expect(copies).toContain("Who sees your question?");
    expect(copies).toContain("Who sees this note?");
    // The box comes first, then the heading just before its own choices, then the button (Leon's #909 review).
    const tree = JSON.stringify(renderer!.toJSON()), at = (text: string) => tree.indexOf(text);
    expect(at("Add a question for the doctor")).toBeLessThan(at("Who sees your question?"));
    expect(at("Who sees your question?")).toBeLessThan(at("Keep to myself"));
    expect(at("Keep to myself")).toBeLessThan(at("Add question"));
    expect(at("In your words")).toBeLessThan(at("Who sees this note?"));
    expect(at("Who sees this note?")).toBeLessThan(at("Save this note"));
    await act(async () => renderer!.unmount());
    // A caregiver has no choice to make, so no heading either.
    family("caregiver", true); await mount(<Page visit={visit} />);
    expect(all("Copy").map((n) => n.props.children)).not.toContain("Who sees your question?");
  });
  // An event's own notes, which a visit no longer has (D3a), on an event that isn't an appointment.
  it("follows a change to where her new entries start until she taps the note's own choice", async () => {
    const b = family("parent", false); await mount(<EventNotes event={visit} />);
    const choice = () => all("Choice").find((n) => n.props.label === "Share this new note with the family on this event")!;
    expect(choice().props.selected).toBe(false);
    b.state.bootstrap.profile = { ...b.state.bootstrap.profile, new_entries_shared: true };
    await act(async () => renderer!.update(<EventNotes event={visit} />));
    expect(choice().props.selected).toBe(true);
    await act(async () => choice().props.onPress());
    b.state.bootstrap.profile = { ...b.state.bootstrap.profile, new_entries_shared: true };
    await act(async () => renderer!.update(<EventNotes event={visit} />));
    expect(choice().props.selected).toBe(false);
  });
  it("lists her own notes kept from this visit only, and takes Write a note's draft there privately", async () => {
    const b = family();
    b.state.records.push({ ...record("mine", "journal", { just_me: true, own_event_id: visit.id }), space_id: "p" },
      { ...record("other-visit", "journal", { just_me: true, own_event_id: "elsewhere" }), space_id: "p" });
    await mount(<VisitSections visit={visit} />);
    // A note from before, under What they said, marked as hers.
    expect(row("mine").props.detail).toBe("Your own note · Just me");
    expect(all("Row").some((n) => n.props.title === "other-visit")).toBe(false);
    expect(all("Row").some((n) => n.props.title === "Write a note or add photos")).toBe(false);
    await act(async () => renderer!.unmount()); await mount(<EventNotes event={visit} />);
    expect(row("mine").props.detail).toBe("Just me");
    await act(async () => { await row("Write a note or add photos").props.onPress(); });
    const draft = Object.values(b.state.drafts)[0] as any;
    expect(draft).toMatchObject({ space_id: "p", data: { event_id: null, own_event_id: visit.id, provenance: "caregiver_observation" } });
  });
  it("shares only after the writer chooses to share that box", async () => {
    const b = family(); await mount(<Page visit={visit} />);
    const choices = all("Choice").filter((n) => n.props.label === "Share with the family on this visit");
    await act(async () => choices[1].props.onPress());
    await add("In your words", "Save this note", "For our family");
    expect(b.state.outbox[0]).toMatchObject({ space_id: "f", generation: 2, record: { kind: "journal", data: { event_id: visit.id } } });
    await act(async () => all("Choice").filter((n) => n.props.label === "Keep to myself")[0].props.onPress());
    await add("Add a question for the doctor", "Add question", "Private question");
    expect(b.state.outbox[1]).toMatchObject({ space_id: "p", record: { kind: "question", child_id: null, title: "Question for Baby", data: { event_id: null } } });
  });
  it("defaults questions Shared, keeps each choice after Save, and resets empty boxes on returning", async () => {
    const b = family(); await mount(<Page visit={visit} />);
    const shared = () => all("Choice").filter((n) => n.props.label === "Share with the family on this visit");
    expect(shared()[0].props.selected).toBe(true); expect(shared()[1].props.selected).toBe(false);
    await add("Add a question for the doctor", "Add question", "Shared question");
    expect(b.state.outbox[0]).toMatchObject({ space_id: "f", record: { kind: "question", data: { event_id: visit.id } } });
    await act(async () => shared()[1].props.onPress());
    await add("In your words", "Save this note", "Shared once");
    expect(shared()[1].props.selected).toBe(true);
    await act(async () => { for (const focus of mock.focuses) focus(); });
    expect(shared()[1].props.selected).toBe(false);
    expect(shared()[0].props.selected).toBe(true);
  });
  it.each(["visit", "Today"])("keeps a private question choice with its words across focus on %s", async (screen) => {
    const b = family(), upcoming = { ...appointment(visit.id, new Date(Date.now() + 86400000).toISOString()), child_id: "baby" };
    await mount(screen === "visit" ? <Page visit={visit} /> : <TodaySheet items={[upcoming]} />);
    const field = () => all("Field").find((n) => n.props.label === "Add a question for the doctor")!;
    await act(async () => field().props.onChange("Sensitive private question"));
    await act(async () => all("Choice").filter((n) => n.props.label === "Keep to myself")[0].props.onPress());
    await act(async () => { for (const focus of mock.focuses) focus(); });
    expect(field().props.value).toBe("Sensitive private question");
    expect(all("Choice").filter((n) => n.props.label === "Keep to myself")[0].props.selected).toBe(true);
    await act(async () => { await field().props.onSubmit(); });
    expect(b.state.outbox[0].space_id).toBe("p");
    await add("Add a question for the doctor", "Add question", "Second private question");
    expect(b.state.outbox[1].space_id).toBe("p");
    await act(async () => { for (const focus of mock.focuses) focus(); });
    expect(all("Choice").filter((n) => n.props.label === "Share with the family on this visit")[0].props.selected).toBe(true);
  });
  it("keeps a chosen shared note with its words across focus and after Save, then resets an empty box", async () => {
    const b = family(); await mount(<Page visit={visit} />);
    const shared = () => all("Choice").filter((n) => n.props.label === "Share with the family on this visit")[1];
    await act(async () => shared().props.onPress());
    await act(async () => all("Field").find((n) => n.props.label === "In your words")!.props.onChange("Chosen shared note"));
    await act(async () => { for (const focus of mock.focuses) focus(); });
    expect(shared().props.selected).toBe(true);
    await act(async () => { await all("Button").find((n) => n.props.title === "Save this note")!.props.onPress(); });
    await add("In your words", "Save this note", "Second shared note");
    expect(b.state.outbox.slice(-2).map((m: Mutation) => m.space_id)).toEqual(["f", "f"]);
    await act(async () => { for (const focus of mock.focuses) focus(); });
    expect(shared().props.selected).toBe(false);
  });
  it("restores the privacy choice when a visit with typed words remounts", async () => {
    const b = family(); await mount(<Page visit={visit} />);
    await act(async () => all("Field").find((n) => n.props.label === "Add a question for the doctor")!.props.onChange("Keep this private after remount"));
    await act(async () => all("Choice").filter((n) => n.props.label === "Keep to myself")[0].props.onPress());
    await act(async () => renderer!.unmount()); await mount(<Page visit={visit} />);
    expect(all("Choice").filter((n) => n.props.label === "Keep to myself")[0].props.selected).toBe(true);
    await act(async () => { await all("Button").find((n) => n.props.title === "Add question")!.props.onPress(); });
    expect(b.state.outbox[0]).toMatchObject({ space_id: "p", record: { kind: "question", child_id: null } });
  });
  it("uses series wording for both capture choices and the private confirmation", async () => {
    const b = family(), repeating = { ...visit, data: { recurrence: { frequency: "weekly" as const } } }; b.state.records = [repeating];
    await mount(<Page visit={repeating} />);
    expect(all("Choice").filter((n) => n.props.label === "Share with the family on this repeating visit")).toHaveLength(2);
    await act(async () => all("Choice").filter((n) => n.props.label === "Keep to myself")[0].props.onPress());
    await add("Add a question for the doctor", "Add question", "Private series question");
    expect(mock.toast).toHaveBeenCalledWith("Saved on this phone in Journal. Not attached to the shared repeating visit.");
  });
  it("narrows an in-progress shared note after a caregiver downgrade without widening it on return", async () => {
    const b = family(); await mount(<Page visit={visit} />);
    await act(async () => all("Choice").filter((n) => n.props.label === "Share with the family on this visit")[1].props.onPress());
    await act(async () => all("Field").find((n) => n.props.label === "In your words")!.props.onChange("Words kept through a role change"));
    b.state.bootstrap.spaces.find((space: any) => space.id === "f").role = "caregiver";
    await act(async () => renderer!.update(<Page visit={visit} />));
    await act(async () => { await all("Button").find((n) => n.props.title === "Save this note")!.props.onPress(); });
    expect(b.state.outbox[0]?.space_id).toBe("p");
    b.state.bootstrap.spaces.find((space: any) => space.id === "f").role = "parent";
    await act(async () => renderer!.update(<Page visit={visit} />));
    expect(all("Choice").filter((n) => n.props.label === "Keep to myself")[1].props.selected).toBe(true);
  });
  it("keeps a caregiver's retained Shared note private before passive narrowing effects run", async () => {
    const b = family(); await mount(<Page visit={visit} />);
    await act(async () => all("Choice").filter((n) => n.props.label === "Share with the family on this visit")[1].props.onPress());
    await act(async () => all("Field").find((n) => n.props.label === "In your words")!.props.onChange("Retained shared words"));
    await act(async () => renderer!.unmount());
    b.state.bootstrap.spaces.find((space: any) => space.id === "f").role = "caregiver";
    mock.deferEffects = true;
    await mount(<Page visit={visit} />);
    const said = all("Copy").map((n) => n.props.children).join(" ");
    expect(said).not.toContain("Shared with family on this visit.");
    expect(said).toContain("Only you will see it, here and in your Journal.");
    await act(async () => { await all("Button").find((n) => n.props.title === "Save this note")!.props.onPress(); });
    expect(b.state.outbox[0]).toMatchObject({ space_id: "p", record: { data: { event_id: null } } });
  });
  it("preserves a caregiver's permitted question capture on their own personal visit", async () => {
    const b = family("caregiver"), personal = { ...visit, id: "personal-visit", space_id: "p", child_id: null };
    b.state.records.push(personal);
    await mount(<VisitQuestions visit={personal} />);
    await add("Add a question for the doctor", "Add question", "For my own visit");
    expect(b.state.outbox[0]).toMatchObject({ space_id: "p", record: { kind: "question", data: { event_id: personal.id } } });
  });
  it.each(["caregiver", "demoted"])("lets a %s write her own note on the event, kept to herself, when new entries start Shared", async (who) => {
    const b = family(who === "caregiver" ? "caregiver" : "parent", true); await mount(<EventNotes event={visit} />);
    if (who === "demoted") {
      b.state.bootstrap.spaces.find((space: any) => space.id === "f").role = "caregiver";
      await act(async () => renderer!.update(<EventNotes event={visit} />));
    }
    expect(all("Choice").some((n) => n.props.label === "Share this new note with the family on this event")).toBe(false);
    await act(async () => { await row("Write a note or add photos").props.onPress(); });
    expect(mock.toast).not.toHaveBeenCalled();
    expect(Object.values(b.state.drafts)[0]).toMatchObject({ space_id: "p", shared: false, data: { event_id: null, own_event_id: visit.id } });
  });
  it("marks her own doctor's note Just me on an event that's no longer an appointment too", async () => {
    const b = family();
    b.state.records.push({ ...record("mine", "journal", { just_me: true, own_event_id: visit.id, provenance: "clinician_instruction" }), space_id: "p" });
    await mount(<VisitLinks visit={visit} />);
    expect(row("mine").props.detail).toBe("Just me");
  });
  it("doesn't offer a caregiver shared writing or doctor-question capture", async () => {
    const b = family("caregiver"); await mount(<Page visit={visit} />);
    expect(all("Choice")).toHaveLength(0);
    expect(all("Field").some((n) => n.props.label === "Add a question for the doctor")).toBe(false);
    await add("In your words", "Save this note", "My private note");
    expect(b.state.outbox[0]).toMatchObject({ space_id: "p", record: { kind: "journal", data: { event_id: null } } });
  });
});

it("does not offer a cross-space saved question on Today, in LinkQuestions, or in RecordVisit", async () => {
  const event = { ...record("family-v", "event"), space_id: "f" }, q = { ...record("private-q", "question"), space_id: "p" }, upcoming = appointment(event.id, new Date(Date.now() + 86400000).toISOString());
  setup([event, q]); mock.upcoming = [upcoming];
  await mount(<LinkQuestions rows={[q]} child={null} />); expect(all("Row")).toHaveLength(0);
  await act(async () => renderer!.unmount());
  await mount(<RecordVisit record={q} />); expect(all("Row")).toHaveLength(0);
  await act(async () => renderer!.unmount());
  const b = mock.baby;
  Object.assign(b.state.bootstrap, { personal_space_id: "p", spaces: [{ id: "p", kind: "personal", generation: 1 }, { id: "f", kind: "family", role: "parent", generation: 1 }] });
  await mount(<TodaySheet items={[upcoming]} />);
  await add("Add a question for the doctor", "Add question", "On Today");
  expect(b.state.outbox[0]).toMatchObject({ space_id: "f", record: { kind: "question", data: { event_id: event.id } } });
});

it.each(["today", "journal", "record"].flatMap(screen => [false, true].map(interrupted => ({ screen, interrupted }))))(
  "resolves an uncached event before $screen capture or linking (interrupted $interrupted)", async ({ screen, interrupted }) => {
  const question = { ...record("q", "question"), space_id: "f" }, event = { ...record("visit", "event", { category: "appointment", timezone: guam }), space_id: "f" }, b = setup([question]);
  let version = 1;
  const interrupt = async () => {
    b.state = { ...b.state, changes: { cursor: {}, access: { f: ++version } } };
    return event;
  };
  const read = vi.fn(async () => event);
  if (interrupted) read.mockImplementationOnce(interrupt).mockImplementationOnce(interrupt);
  b.current = () => true; b.api = { record: read, lease: () => ({}), assertLease: vi.fn() };
  b.state.bootstrap = { ...b.state.bootstrap, personal_space_id: "p", spaces: [{ id: "p", kind: "personal", role: "parent", generation: 1, access_version: 1 }, { id: "f", kind: "family", role: "parent", generation: 1, access_version: 1 }] };
  mock.upcoming = [appointment("visit", "2099-11-08T00:00:00Z")];
  await mount(screen === "today" ? <TodayRow items={mock.upcoming} /> : screen === "journal" ? <LinkQuestions rows={[question]} child={null} /> : <RecordVisit record={question} />);
  if (interrupted) {
    expect(b.api.record).toHaveBeenCalledTimes(2);
    const retry = all("Button").find(button => button.props.title === "Try again");
    expect(retry).toBeDefined();
    await act(async () => retry!.props.onPress());
    expect(b.api.record).toHaveBeenCalledTimes(3);
  }
  expect(b.api.record).toHaveBeenCalledWith("visit");
  if (screen === "today") { expect(row("Questions for the doctor")).toBeDefined(); await mount(<TodaySheet items={mock.upcoming} />); await add("Add a question for the doctor", "Add question", "saved from Today"); expect(b.state.outbox[0]).toMatchObject({ space_id: "f", record: { data: { event_id: "visit" } } }); }
  else expect(all("Row").some((node) => String(node.props.title).startsWith("Add "))).toBe(true);
});

it("carries a queued local attachment when linking before its first upload", async () => {
  const question = record("q", "question"), b = setup([record("visit", "event")]), file = { id: "picked", uri: "file:///not-uploaded.jpg" };
  b.state.outbox = [{ id: "first", type: "save", generation: 1, record: question, files: [file] }];
  mock.upcoming = [appointment("visit", "2099-11-08T00:00:00Z")]; await mount(<LinkQuestions rows={[question]} child={null} />);
  await act(async () => { await row("Add this question to OB visit").props.onPress(); });
  expect(b.state.outbox.at(-1).files).toEqual([file]);
});

it("carries the visit's actual date, repeat scope and all-day zone into its summary", async () => {
  setup([]); mock.params = { at: "2026-11-07T14:00:00Z" }; const visit = { ...record("series", "event", { timezone: "Pacific/Guam", all_day: true, recurrence: { frequency: "weekly" } }), occurred_at: "2026-11-14T14:00:00Z", title: "Family check" };
  await mount(<Page visit={visit} />);
  await act(async () => row("Doctor summary").props.onPress());
  expect(mock.push).toHaveBeenCalledWith({ pathname: "/doctor-summary", params: { child: undefined, visit: "series", visitTitle: "Family check", at: visit.occurred_at, visitAt: mock.params.at, series: "1", allDay: "1", eventZone: "Pacific/Guam" } });
});

it("labels repeating questions as series-wide and returns to the originating occurrence", async () => {
  const event = { ...record("series", "event", { recurrence: { frequency: "weekly" } }), occurred_at: "2026-11-01T00:00:00Z" }, q = record("series-q", "question", { event_id: "series" });
  setup([event, q]); mock.params = { at: "2026-11-15T00:00:00Z" };
  await mount(<Page visit={event} />);
  expect(JSON.stringify(renderer!.toJSON())).toContain("Questions for this repeating visit");
  expect(JSON.stringify(renderer!.toJSON())).toContain("every date of this repeating visit");
  await act(async () => row("series-q").props.onPress());
  expect(mock.push).toHaveBeenCalledWith({ pathname: "/record/[id]", params: { id: "series-q", fromVisit: "series", visitAt: mock.params.at } });
  await act(async () => renderer!.unmount());
  mock.params = { fromVisit: "series", visitAt: "2026-11-15T00:00:00Z" };
  await mount(<RecordVisit record={q} />);
  expect(row("For series · Repeats").props.detail).toContain("repeating visit");
  await act(async () => row("For series · Repeats").props.onPress());
  expect(mock.push).toHaveBeenCalledWith({ pathname: "/event/[id]", params: { id: "series", at: "2026-11-15T00:00:00Z" } });
});

it("carries a moved repeating date from Today by its original anchor", async () => {
  const start = new Date(Date.now() + 86400000).toISOString(), moved = new Date(Date.now() + 2 * 86400000).toISOString(), event = { ...record("repeat", "event", { recurrence: { frequency: "weekly" } }), occurred_at: start };
  setup([event]);
  await mount(<TodayRow items={[{ ...appointment(event.id, start), occurrence_start: moved, repeats: true }]} />);
  await act(async () => row("Questions for the doctor").props.onPress());
  expect(mock.push).toHaveBeenCalledWith({ pathname: "/visit/[part]", params: { part: "question", id: "repeat", at: start } });
});
it("fetches an uncached linked event and gives its real title and series action", async () => {
  const b = setup([]), q = record("q", "question", { event_id: "uncached" }), event = record("uncached", "event", { recurrence: { frequency: "weekly" } });
  b.api.record.mockResolvedValue(event);
  await mount(<RecordVisit record={q} />);
  await act(async () => renderer!.update(<RecordVisit record={q} />));
  expect(b.api.record).toHaveBeenCalledWith("uncached");
  expect(row("For uncached · Repeats")).toBeDefined(); expect(row("Take off this repeating visit")).toBeDefined();
  await act(async () => row("For uncached · Repeats").props.onPress());
  expect(mock.push).toHaveBeenCalledWith({ pathname: "/event/[id]", params: { id: "uncached" } });
});
it("uses series wording when adding saved questions, then taking them off", async () => {
  const event = record("repeat", "event", { recurrence: { frequency: "weekly" } }), q = record("loose", "question");
  setup([event, q]); await mount(<Page visit={event} />);
  await act(async () => row("loose").props.onPress());
  expect(mock.toast).toHaveBeenCalledWith("Added to this repeating visit.");
});

describe("the visit page (D3a)", () => {
  const visit = { ...record("checkup", "event", { category: "appointment", timezone: guam }), child_id: "baby" };
  const order = () => renderer!.root.findAll((n) => ["VisitActions", "VisitMeasurements", "VisitShots", "VisitPapers", "Copy"].includes(String(n.type)))
    .map((n) => String(n.type) === "Copy" ? n.props.children : String(n.type)).filter((it) => typeof it !== "string" || /^(Visit|What they said|Questions for the doctor)/.test(it));
  const stages = () => renderer!.root.findAll((n) => ["VisitActions", "VisitMeasurements", "VisitShots", "VisitPapers", "Copy", "NextSteps"].includes(String(n.type)))
    .map((n) => String(n.type) === "Copy" ? n.props.children : String(n.type)).filter((it) => typeof it !== "string" || /^(Visit|What they said|Questions for|At the visit|From the visit|NextSteps)/.test(it));
  const at = (day: string) => { vi.useFakeTimers({ toFake: ["Date"] }); vi.setSystemTime(new Date(`${day}T00:00:00Z`)); };
  afterEach(() => { vi.useRealTimers(); });
  it("puts questions first before the day, then what opens at the visit, with no note box or Your own notes on the page", async () => {
    at("2026-10-20");
    setup([visit, record("said", "journal", { event_id: "checkup", provenance: "clinician_instruction" }), { ...record("mine", "journal", { event_id: "checkup" }), created_by: "someone-else" }]);
    await mount(<VisitSections visit={visit}>{React.createElement("NextSteps")}</VisitSections>);
    expect(stages()).toEqual(["Questions for the doctor", "At the visit", "VisitActions", "VisitMeasurements", "VisitShots", "What they said", "VisitPapers", "NextSteps"]);
    expect(all("VisitActions")[0].props).toMatchObject({ visit: { id: "checkup" }, event: { id: "checkup" } });
    expect(all("VisitMeasurements")[0].props.adding).toBeFalsy();
    expect(all("VisitPapers")[0].props.adding).toBe(false);
    // Nothing to type into on the page itself: the keyboard would cover it, so its sheet does that.
    expect(all("Field")).toHaveLength(0);
    // A note from before keeps showing, under What they said, and says whose it was.
    expect(row("mine").props.detail).toBe("A parent’s note");
    expect(row("said").props.detail).toBeUndefined();
  });
  it("moves the same question row and next steps across both midnight transitions", async () => {
    at("2026-10-31");
    setup([visit]);
    const page = () => <VisitSections visit={visit}>{React.createElement("NextSteps")}</VisitSections>;
    await mount(page());
    const ask = row("Add a question"), steps = all("NextSteps")[0];
    expect(stages()[0]).toBe("Questions for the doctor");
    for (const day of ["2026-11-01", "2026-11-02"]) {
      vi.setSystemTime(new Date(day + "T02:00:00Z"));
      await act(async () => renderer!.update(page()));
      expect(stages()[0]).toBe(day.endsWith("01") ? "At the visit" : "From the visit");
      expect(row("Add a question")).toBe(ask);
      expect(all("NextSteps")[0]).toBe(steps);
    }
  });
  it("on the visit's day, leads with the buttons for what happens at it, then the questions to ask", async () => {
    // Nov 1 in Guam: the checkup's own day there, though it's still Oct 31 in UTC.
    vi.useFakeTimers({ toFake: ["Date"] }); vi.setSystemTime(new Date("2026-11-01T02:00:00Z"));
    setup([visit]);
    await mount(<VisitSections visit={visit}>{React.createElement("NextSteps")}</VisitSections>);
    expect(stages()).toEqual(["At the visit", "VisitActions", "VisitMeasurements", "VisitShots", "VisitPapers", "Questions for the doctor", "NextSteps"]);
  });
  it("after the visit, leads with what was saved, then Next steps, with the questions last", async () => {
    at("2026-11-08");
    setup([visit]);
    await mount(<VisitSections visit={visit}>{React.createElement("NextSteps")}</VisitSections>);
    expect(stages()).toEqual(["From the visit", "VisitActions", "VisitMeasurements", "VisitShots", "VisitPapers", "NextSteps", "Questions for the doctor"]);
  });
  it("goes by the date shown on a repeating visit: an earlier date is after it while the next is still before", async () => {
    at("2026-11-05");
    const series = { ...visit, data: { ...visit.data, recurrence: { frequency: "weekly" } } } as BabyRecord;
    setup([series]);
    await mount(<VisitSections visit={series} />);
    expect(stages()[0]).toBe("From the visit");
    await act(async () => renderer!.update(<VisitSections visit={{ ...series, occurred_at: "2026-11-08T00:00:00Z" }} />));
    expect(stages()[0]).toMatch(/^Questions for/);
  });
  describe("Growth chart from the visit", () => {
    const mia = { id: "baby", name: "Mia", birth_date: "2026-09-01", space_id: "fam" };
    const growth = () => all("Row").find((n) => n.props.title === "Growth chart");
    it("opens this baby's own chart, beside the doctor summary, before the visit", async () => {
      at("2026-10-20");
      setup([{ ...visit, space_id: "fam" }]);
      mock.baby.state.bootstrap.children = [mia, { id: "sib", name: "Kai", birth_date: "2025-01-01", space_id: "fam" }];
      await mount(<VisitSections visit={{ ...visit, space_id: "fam" }} />);
      expect(growth()!.props.detail).toBe("Mia’s weight, length and head circumference so far");
      await act(async () => growth()!.props.onPress());
      expect(mock.push).toHaveBeenLastCalledWith({ pathname: "/growth", params: { child: "baby" } });
    });
    it.each([["2026-10-19", "length"], ["2026-10-20", "height"]])("describes the growth chart with %s as today", async (today, label) => {
      at(today);
      const appointment = { ...visit, space_id: "fam" };
      setup([appointment]);
      mock.baby.state.bootstrap.children = [{ ...mia, name: "Juniper", birth_date: "2024-10-20" }];
      await mount(<VisitSections visit={appointment} />);
      expect(growth()!.props.detail).toBe(`Juniper’s weight, ${label} and head circumference so far`);
    });
    it.each([
      ["a detached visit", { detached: true }, [mia]],
      ["a visit for no child", { child_id: null }, [mia]],
      ["a baby not born yet", {}, [{ ...mia, birth_date: undefined, due_date: "2027-03-01" }]],
      ["a baby this account no longer sees", {}, []],
      ["a baby in another family", { space_id: "other" }, [mia]],
    ])("offers none on %s", async (_, change: Record<string, unknown>, children) => {
      at("2026-10-20");
      const { detached, ...rest } = change, shown = { ...visit, space_id: "fam", ...rest } as BabyRecord;
      setup([shown]);
      mock.baby.state.bootstrap.children = children;
      await mount(<VisitSections visit={shown} detached={!!detached} />);
      expect(growth()).toBeUndefined();
    });
  });
  it("keeps a long list of saved questions to three, with the rest one tap away, so it never buries the buttons", async () => {
    setup([visit, ...["one", "two", "three", "four", "five"].map((id) => ({ ...record(id, "question"), child_id: "baby" }))]);
    await mount(<VisitSections visit={visit} />);
    const saved = () => all("Row").filter((n) => n.props.icon === "add-circle-outline").map((n) => n.props.title);
    expect(saved()).toHaveLength(3);
    await act(async () => row("Show 2 more saved").props.onPress());
    expect(saved()).toHaveLength(5);
    expect(row("Show 2 more saved")).toBeUndefined();
  });
  it("adds what's saved below the buttons, so a save never moves them (UI-07)", async () => {
    const b = setup([visit]);
    await mount(<VisitSections visit={visit} />);
    const grid = (root: ReactTestInstance) => root.findAll((n) => String(n.type) === "VisitActions")[0];
    await expectNothingAboveMoves(renderer!, grid, () => {
      b.state.records.push(record("said", "journal", { event_id: "checkup", provenance: "clinician_instruction" }), record("shot", "custom", { label: "Shot", event_id: "checkup" }));
      renderer!.update(<VisitSections visit={visit} />);
    });
    expect(row("said")).toBeDefined();
  });
});

it("offers Undo for what they said, as Numbers and Shots do, and Undo takes the note back", async () => {
  const b = setup([]);
  await mount(<VisitSaid visit={{ id: "visit", child_id: null }} onSaved={mock.saved} open={(go) => go()} />);
  await add("In your words", "Save this note", "Come back in a week");
  const saved = b.state.outbox[0].record;
  expect(mock.toast).toHaveBeenCalledWith("Saved on this phone. Waiting to sync.", expect.objectContaining({ label: "Undo" }));
  await act(async () => { await mock.toast.mock.calls[0][1].onPress(); });
  expect(b.state.outbox.at(-1)).toMatchObject({ type: "delete", record: { id: saved.id } });
  expect(mock.toast).toHaveBeenLastCalledWith("Undone.");
  // A question added on the page has no Undo to offer.
  mock.toast.mockClear();
  await act(async () => renderer!.unmount());
  await mount(<VisitQuestions visit={{ id: "visit", child_id: null }} />);
  await add("Add a question for the doctor", "Add question", "When is tummy time?");
  expect(mock.toast).toHaveBeenCalledWith("Saved on this phone. Waiting to sync.");
});

describe("questions and the visits they're for (D3b review)", () => {
  const later = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString();
  const event = (id: string, extra: Partial<BabyRecord> = {}, data: BabyRecord["data"] = {}) =>
    ({ ...record(id, "event", { category: "appointment", timezone: guam, ...data }), space_id: "fam", ...extra }) as BabyRecord;
  const family = (b: any, role = "parent") => { b.owner = "kami"; b.state.bootstrap = { ...b.state.bootstrap, personal_space_id: "me",
    spaces: [{ id: "me", kind: "personal", role: "parent", generation: 1, access_version: 1 }, { id: "fam", kind: "family", role, generation: 1, access_version: 1 }],
    children: [{ id: "noa", name: "Noa", revision: 1, space_id: "fam", generation: 1, birth_date: "2026-11-01" }] }; };
  const leons = event("leons", { created_by: "leon" }), kamis = event("kamis", { created_by: "leon" }, { for_member: "kami" }), noas = event("noas", { child_id: "noa", created_by: "kami" });
  const upcoming = () => [{ ...appointment("leons", later(1), "Leon's checkup") }, { ...appointment("noas", later(2), "Noa's checkup"), child_id: "noa" }, { ...appointment("kamis", later(3), "Kami's OB visit") }];
  const mine = { ...record("q", "question"), space_id: "fam", created_by: "kami" };
  it("on a question, offers the next visit it fits, though someone else's is sooner", async () => {
    const b = setup([leons, kamis, noas]); family(b);
    mock.upcoming = upcoming();
    await mount(<RecordVisit record={mine} />);
    expect(all("Row").map((n) => n.props.title)).toEqual(["Add to Kami's OB visit"]);
  });
  it("in Journal, links her questions to the next visit they fit, though someone else's is sooner", async () => {
    const b = setup([leons, kamis, noas]); family(b);
    mock.upcoming = upcoming();
    await mount(<LinkQuestions rows={[mine]} child={null} />);
    expect(all("Row").map((n) => n.props.title)).toEqual(["Add this question to Kami's OB visit"]);
  });
  describe("Add → Question's visit row", () => {
    const draft = (extra: Partial<EditorDraft> = {}): EditorDraft => ({ id: "new", kind: "question", title: "", body: "", child_id: null, occurred_at: later(0), files: [], data: {}, ...extra });
    const show = async (d: EditorDraft, child?: string, restored?: boolean) => {
      const change = vi.fn((value: Partial<EditorDraft>) => { current = { ...current, ...value }; renderer!.update(<QuestionVisit draft={current} change={change} child={child} restored={restored} />); });
      let current = d;
      await mount(<QuestionVisit draft={current} change={change} child={child} restored={restored} />);
      return { change, now: () => current };
    };
    const chips = () => all("FilterChips")[0].props;
    it("starts on her own next visit, once, offers the babies' and never the other parent's", async () => {
      const b = setup([leons, kamis, noas]); family(b);
      mock.upcoming = upcoming();
      const { change, now } = await show(draft());
      expect(chips().options.map((o: { value: string }) => o.value)).toEqual(["", "noas", "kamis"]);
      expect(now()).toMatchObject({ child_id: null, data: { event_id: "kamis" } });
      // Not yet is hers to choose, and the default doesn't come back.
      await act(async () => chips().onChange(""));
      expect(now().data.event_id).toBeNull();
      expect(change).toHaveBeenCalledTimes(2);
    });
    it("offers only visits in the space the question goes to", async () => {
      const b = setup([leons, kamis, noas, { ...event("private", { space_id: "me", created_by: "kami" }) }]); family(b);
      mock.upcoming = [...upcoming(), appointment("private", later(4), "Private")];
      await show(draft({ shared: false }));
      expect(chips().options.map((o: { value: string }) => o.value)).toEqual(["", "private"]);
    });
    it("offers a caregiver none of the family's visits, which her questions can't go on", async () => {
      const b = setup([leons, kamis, noas]); family(b, "caregiver");
      mock.upcoming = upcoming();
      const { now } = await show(draft());
      expect(chips().options.map((o: { value: string }) => o.value)).toEqual([""]);
      expect(now().data.event_id).toBeUndefined();
    });
    it("keeps who a reopened draft is for, starting on that person's visit, never her own over it (CodeRabbit)", async () => {
      const b = setup([leons, kamis, noas]); family(b);
      mock.upcoming = upcoming();
      const reopened = await show(draft({ child_id: "noa", body: "Is this rash normal?" }), undefined, true);
      expect(reopened.now()).toMatchObject({ child_id: "noa", data: { event_id: "noas" } });
      await act(async () => renderer!.unmount());
      // With no visit of that person's, nothing's chosen for her.
      mock.upcoming = upcoming().filter((item) => item.event_id !== "noas");
      const none = await show(draft({ child_id: "noa" }), undefined, true);
      expect(none.now()).toMatchObject({ child_id: "noa" });
      expect(none.now().data.event_id).toBeUndefined();
    });
    it("keeps the baby a link named, starting on that baby's visit, and never changes a baby she picked", async () => {
      const b = setup([leons, kamis, noas]); family(b);
      mock.upcoming = upcoming();
      const linked = await show(draft({ child_id: "noa" }), "noa");
      expect(linked.now()).toMatchObject({ child_id: "noa", data: { event_id: "noas" } });
      await act(async () => renderer!.unmount());
      // Picked by her before the visits were read: nothing's chosen for her over it.
      mock.upcoming = [];
      const picked = await show(draft());
      await act(async () => picked.change({ child_id: "noa" }));
      mock.upcoming = upcoming();
      await act(async () => renderer!.update(<QuestionVisit draft={picked.now()} change={picked.change} />));
      expect(picked.now()).toMatchObject({ child_id: "noa" });
      expect(picked.now().data.event_id).toBeUndefined();
    });
  });
  it("keeps her numbers in sight on a visit that's no longer an appointment", async () => {
    setup([]);
    await mount(<VisitLinks visit={{ id: "was", child_id: null, created_by: "kami" }} />);
    expect(all("VisitNumbers")[0].props.visit).toMatchObject({ id: "was", child_id: null, created_by: "kami" });
  });
});

it("holds off a reload of Clerk the app would start by itself only until what's typed is on the phone", async () => {
  reloadSaves.clear();
  const b = setup([]);
  await mount(<OfflineAccount.Provider value={offlineSession}><VisitQuestions visit={{ id: "visit", child_id: null }} /></OfflineAccount.Provider>);
  expect(reloadSaves.size).toBe(0);
  await act(async () => all("Field")[0].props.onChange("Ask about"));
  expect(reloadSaves.size).toBe(1);
  // The reload itself writes it first.
  await act(async () => { await [...reloadSaves][0](); });
  expect(Object.values(b.state.drafts)).toMatchObject([{ body: "Ask about" }]);
  await act(async () => { renderer!.update(<OfflineAccount.Provider value={offlineSession}><VisitQuestions visit={{ id: "visit", child_id: null }} /></OfflineAccount.Provider>); });
  expect(reloadSaves.size).toBe(0);
  // What can't be written stops the reload, and goes on waiting.
  await act(async () => all("Field")[0].props.onChange("Ask about this"));
  b.commit.mockRejectedValueOnce(Error("Storage is full."));
  await act(async () => { await expect([...reloadSaves][0]()).rejects.toThrow("Storage is full."); });
  expect(reloadSaves.size).toBe(1);
  // Asked again, it's written.
  await act(async () => { await [...reloadSaves][0](); });
  expect(Object.values(b.state.drafts)).toMatchObject([{ body: "Ask about this" }]);
});
