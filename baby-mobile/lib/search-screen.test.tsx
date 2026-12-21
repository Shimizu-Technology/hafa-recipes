import React from "react";
import { act, create, type ReactTestInstance, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { expectNothingAboveMoves } from "./expect-ui07";
import type { BabyRecord, RecordData, RecordPage } from "./models";

const m = vi.hoisted(() => ({ baby: null as any, gone: new Set<string>(), push: vi.fn(), params: {} as Record<string, string> }));
vi.mock("react-native", () => ({ View: "View" }));
vi.mock("expo-router", () => ({ Stack: { Screen: () => null }, router: { push: m.push }, useLocalSearchParams: () => m.params }));
vi.mock("@/lib/context", () => ({ useBaby: () => m.baby }));
vi.mock("../lib/use-gallery", () => ({
  settledRecords: (state: { records: BabyRecord[] }) => state.records,
  // Its rule (lib/use-gallery.ts): a row /changes said left its space since the read started is gone.
  stillThere: (rows: BabyRecord[], seen: ReadonlySet<string>, state: { removed?: string[] }) =>
    rows.filter((one) => !state.removed?.includes(`${one.space_id}:${one.id}`) || seen.has(`${one.space_id}:${one.id}`)),
}));
vi.mock("../lib/use-care-summary", () => ({ useDeleted: () => m.gone }));
vi.mock("../lib/changes", () => ({ readAccessKey: () => "" }));
vi.mock("@/components/ui", () => ({ Button: "Button", Copy: "Copy", Empty: "Empty", Grouped: "Grouped", Loading: "Loading", Row: "Row", Screen: "Screen" }));
vi.mock("@/components/header-search", () => ({ HeaderSearch: "HeaderSearch" }));
vi.mock("../components/row-menu", () => ({ RecordMenuRow: "RecordMenuRow" }));
vi.mock("../components/record-menu", () => ({ DeleteQuestions: "DeleteQuestions" }));
vi.mock("@/components/tab-stack", () => ({ CareActions: "CareActions", headerActions: () => ({}) }));
vi.mock("@/components/tracker-day", () => ({ dayTitle: (day: string) => day }));
import Search from "../app/search";

const row = (id: string, kind: BabyRecord["kind"], title: string, data: RecordData = {}, occurred_at = "2026-12-08T20:00:00Z"): BabyRecord =>
  ({ id, kind, title, body: "", child_id: "mia", occurred_at, data, revision: 1, created_at: "", updated_at: "", space_id: "fam" });
const page = (items: BabyRecord[], has_more = false): RecordPage => ({ items, total: items.length, has_more });

let renderer: ReactTestRenderer | undefined;
const all = (type: string) => renderer!.root.findAll((n) => String(n.type) === type);
const shown = () => all("RecordMenuRow").map((n) => n.props.record.id);
// The first Copy holds the status line's room, hidden; the one over it says what's true now.
const line = () => all("Copy")[1].props.children;
const rerender = async () => { await act(async () => renderer!.update(<Search />)); };
async function type(words: string) {
  await act(async () => all("HeaderSearch")[0].props.onChange(words));
  await act(async () => { await vi.advanceTimersByTimeAsync(400); });
}
beforeEach(() => {
  m.params = {};
  vi.useFakeTimers({ now: new Date("2026-12-09T02:00:00Z") });
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  m.gone = new Set();
  m.baby = {
    owner: "me", online: true, unreachable: false, current: () => true,
    state: { outbox: [], records: [], bootstrap: { generation: 1, children: [], profile: { timezone: "Pacific/Guam" } } },
    records: [],
    api: { lease: () => 1, assertLease: () => undefined, search: vi.fn(async () => page([])) },
  };
});
afterEach(async () => { await act(async () => renderer?.unmount()); renderer = undefined; vi.useRealTimers(); vi.unstubAllGlobals(); });

describe("Search everything (D6)", () => {
  it("lists a log read from the API as a long-press row, and asks a co-parent's Still delete? here", async () => {
    m.baby.api.search = vi.fn(async () => page([row("juniper-diaper", "diaper", "Diaper", { type: "wet" })]));
    await act(async () => { renderer = create(<Search />); });
    expect(all("DeleteQuestions")).toHaveLength(1);
    await type("diaper");
    expect(all("RecordMenuRow").map((n) => n.props.record.id)).toEqual(["juniper-diaper"]);
  });

  it("opens with the field focused, on its empty state", async () => {
    await act(async () => { renderer = create(<Search />); });
    expect(all("HeaderSearch")[0].props).toMatchObject({ autoFocus: true, placeholder: "Search everything" });
    expect(all("Empty")[0].props.title).toBe("Search everything");
    expect(m.baby.api.search).not.toHaveBeenCalled();
  });

  it("asks the API for every kind it covers, drops flag-only hits, and merges what's waiting to sync", async () => {
    const waiting = row("w", "question", "Ask about the paper", {}, "2026-12-09T01:00:00Z");
    m.baby.state.outbox = [{ type: "save", record: waiting }];
    m.baby.records = [waiting, row("old", "journal", "An old paper on the phone")];
    m.baby.api.search = vi.fn(async () => page([row("visit", "event", "Checkup", { results: "Thursday's paper" }), row("flag", "journal", "Bath", { moment: true })]));
    await act(async () => { renderer = create(<Search />); });
    await type("paper");
    const [q, kind, child, filters] = m.baby.api.search.mock.calls[0];
    expect([q, kind, child]).toEqual(["paper", undefined, undefined]);
    expect(filters).toMatchObject({ limit: 30, offset: 0 });
    expect(filters.kinds).toEqual(expect.arrayContaining(["journal", "question", "event", "milestone", "custom"]));
    expect(filters.kinds).not.toContain("source");
    // Online, the phone's settled copy isn't listed by itself: the API's rows are the answer.
    expect(shown()).toEqual(["w", "visit"]);
    expect(all("RecordMenuRow").map((n) => n.props.pending)).toEqual([true, false]);
    expect(line()).toBe("Notes, questions, visits, logs, firsts and shots.");
    // A word that names no place in the app, so the empty state is the answer.
    await type("swaddle");
    expect(shown()).toEqual([]);
    expect(all("Empty")[0].props.title).toBe("No matches");
  });

  it("finds the app's own places by everyday words, above her entries, with no No matches under them (#909)", async () => {
    m.baby.api.search = vi.fn(async () => page([]));
    await act(async () => { renderer = create(<Search />); });
    // No baby yet: there's no album to open.
    await type("photos");
    expect(all("Row")).toEqual([]);
    m.baby.state.bootstrap.children = [{ id: "mia", name: "Mia", birth_date: "2026-11-20" }];
    await rerender();
    expect(all("Row").map((n) => n.props.title)).toEqual(["Photos & papers"]);
    expect(all("Empty")).toEqual([]);
    // The album opens on the baby, as Today's row does.
    await act(async () => all("Row")[0].props.onPress());
    expect(m.push).toHaveBeenLastCalledWith({ pathname: "/photos", params: { child: "mia" } });
    await type("doctor");
    expect(all("Row").map((n) => n.props.title)).toEqual(["Doctor summary"]);
    // Offline too: the places are on the phone.
    m.baby.online = false;
    await type("911");
    expect(all("Row").map((n) => n.props.title)).toEqual(["Help"]);
    await type("swaddle");
    expect(all("Row")).toEqual([]);
    expect(all("Empty")[0].props.title).toBe("No matches");
    // The line under the box stops at one and a half times its size, so at the largest text the matches stay above the keyboard.
    expect(all("Copy").filter((n) => n.props.kind === "small" && n.props.limit === 1.5)).toHaveLength(2);
  });

  it("opens hospital screening and visit results for the selected child, even offline", async () => {
    m.baby.online = false;
    m.baby.state.bootstrap.children = [{ id: "first", name: "A", birth_date: "2021-04-01" }, { id: "second", name: "B", birth_date: "2026-10-01" }];
    m.baby.state.selectedChild = "second";
    await act(async () => { renderer = create(<Search />); });
    await type("hearing test");
    expect(all("Row").map(n => n.props.title)).toEqual(["Birth record", "Well visits & shots"]);
    await act(async () => all("Row")[0].props.onPress());
    expect(m.push).toHaveBeenLastCalledWith({ pathname: "/birth-record", params: { id: "second" } });
    m.baby.state.selectedChild = "first";
    await rerender();
    await type("dentist");
    await act(async () => all("Row")[0].props.onPress());
    expect(m.push).toHaveBeenLastCalledWith({ pathname: "/well-visits", params: { child: "first" } });
  });

  it("opens its places on the baby the page it came from shows, not Today's, and never on a sibling of one gone (#1206)", async () => {
    m.baby.online = false;
    m.baby.state.bootstrap.children = [{ id: "first", name: "A", birth_date: "2021-04-01" }, { id: "second", name: "B", birth_date: "2026-10-01" }];
    m.baby.state.selectedChild = "first";
    m.params = { child: "second" };
    await act(async () => { renderer = create(<Search />); });
    await type("journal");
    expect(all("Row")[0].props.detail).toMatch(/^B · /);
    await act(async () => all("Row")[0].props.onPress());
    expect(m.push).toHaveBeenLastCalledWith({ pathname: "/journal", params: expect.objectContaining({ child: "second" }) });
    await act(async () => renderer!.unmount());
    // Opened from a Tracker on a baby since gone: nothing that opens on one baby is offered, so neither Journal nor Doctor
    // summary can land on Today's A instead. What isn't anyone's still is.
    m.params = { child: "gone" };
    await act(async () => { renderer = create(<Search />); });
    for (const words of ["journal", "doctor summary", "lists", "feeds"]) {
      await type(words);
      expect(all("Row"), words).toEqual([]);
    }
    await type("911");
    expect(all("Row").map((n) => n.props.title)).toEqual(["Help"]);
  });

  it("keeps reading while pages come back short, then offers Load more", async () => {
    const flags = (from: number) => Array.from({ length: 30 }, (_, n) => row(`f${from + n}`, "journal", "Photo", { moment: true }));
    m.baby.api.search = vi.fn(async (_q: string, _k: unknown, _c: unknown, { offset }: { offset: number }) =>
      offset === 0 ? page(flags(0), true) : page([row("hit", "journal", "A moment by the window"), ...flags(30).slice(1)], true));
    await act(async () => { renderer = create(<Search />); });
    await type("moment");
    expect(m.baby.api.search.mock.calls.map((call: any[]) => call[3].offset).slice(0, 2)).toEqual([0, 30]);
    expect(shown()).toEqual(["hit"]);
    expect(all("Button").some((n) => n.props.title === "Load more matches")).toBe(true);
  });

  it("offline, searches what's on the phone and says so in one line, moving nothing (UI-07)", async () => {
    m.baby.records = [row("bp", "custom", "", { label: "Blood pressure" }), row("feed", "feeding", "Bottle")];
    await act(async () => { renderer = create(<Search />); });
    const results = (root: ReactTestInstance) => root.findAll((n) => ["Empty", "Loading"].includes(String(n.type)) || (String(n.type) === "View" && !!n.props.style?.gap))[0];
    await expectNothingAboveMoves(renderer!, results, async () => { m.baby.online = false; await type("blood"); });
    expect(line()).toBe("Offline. Searching what’s on this phone.");
    expect(shown()).toEqual(["bp"]);
    expect(m.baby.api.search).not.toHaveBeenCalled();
  });

  it("falls back to the phone when the API can't be reached", async () => {
    m.baby.records = [row("note", "journal", "Fever note")];
    m.baby.api.search = vi.fn(async () => { throw Error("offline"); });
    await act(async () => { renderer = create(<Search />); });
    await type("fever");
    expect(line()).toBe("Couldn’t reach Håfa. Searching what’s on this phone.");
    expect(shown()).toEqual(["note"]);
  });

  it("shows what's on the phone after a few seconds when the server hangs, and the server's answer when it comes (QA build 73 P4)", async () => {
    m.baby.records = [row("note", "journal", "Fever note")];
    let answer: (p: RecordPage) => void = () => undefined;
    m.baby.api.search = vi.fn(() => new Promise<RecordPage>((done) => { answer = done; }));
    await act(async () => { renderer = create(<Search />); });
    await type("fever");
    expect(all("Loading")).toHaveLength(1);
    // Well short of the request's own 45 seconds.
    await act(async () => { await vi.advanceTimersByTimeAsync(7000); });
    expect(all("Loading")).toHaveLength(0);
    expect(line()).toBe("Håfa is slow. Showing what’s on this phone for now.");
    expect(shown()).toEqual(["note"]);
    // Still listening: the server's rows replace the phone's once they arrive.
    await act(async () => { answer(page([row("visit", "event", "Fever visit")])); });
    expect(line()).toBe("Notes, questions, visits, logs, firsts and shots.");
    expect(shown()).toEqual(["visit"]);
    expect(m.baby.api.search).toHaveBeenCalledTimes(1);
  });

  it("with nothing on the phone during the slow fallback, says it's still waiting on Håfa, not to come back online (#1060 review)", async () => {
    let answer: (p: RecordPage) => void = () => undefined;
    m.baby.api.search = vi.fn(() => new Promise<RecordPage>((done) => { answer = done; }));
    await act(async () => { renderer = create(<Search />); });
    await type("swaddle");
    await act(async () => { await vi.advanceTimersByTimeAsync(7000); });
    expect(line()).toBe("Håfa is slow. Showing what’s on this phone for now.");
    expect(all("Empty")[0].props).toMatchObject({ title: "No matches", body: "Nothing on this phone matches yet. Still waiting on Håfa." });
    await act(async () => { answer(page([])); });
    expect(all("Empty")[0].props.body).toBe("Try a different word.");
    // Offline keeps its own words.
    m.baby.online = false;
    await rerender();
    expect(all("Empty")[0].props.body).toBe("Nothing on this phone matches. Try again once you’re online.");
  });

  it("clears the slow timer once the read settles, so none is left running (#1060 review)", async () => {
    m.baby.api.search = vi.fn(async () => page([row("visit", "event", "Fever visit")]));
    await act(async () => { renderer = create(<Search />); });
    await type("fever");
    expect(shown()).toEqual(["visit"]);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("starts the wait over for new words typed during the slow fallback, and shows the newest read's answer only (#1060 review)", async () => {
    m.baby.records = [row("note", "journal", "Fever note"), row("bath", "journal", "Bath time")];
    const answers: Record<string, (p: RecordPage) => void> = {};
    m.baby.api.search = vi.fn((q: string) => new Promise<RecordPage>((done) => { answers[q] = done; }));
    await act(async () => { renderer = create(<Search />); });
    await type("fever");
    await act(async () => { await vi.advanceTimersByTimeAsync(7000); });
    expect(shown()).toEqual(["note"]);
    // New words: back to waiting on Håfa for them, with the usual line, until their own 7 seconds pass.
    await type("bath");
    expect(line()).toBe("Notes, questions, visits, logs, firsts and shots.");
    expect(all("Loading")).toHaveLength(1);
    await act(async () => { await vi.advanceTimersByTimeAsync(7000); });
    expect(line()).toBe("Håfa is slow. Showing what’s on this phone for now.");
    expect(shown()).toEqual(["bath"]);
    // The first read's late answer doesn't land over the newer words.
    await act(async () => { answers.fever(page([row("visit", "event", "Fever visit")])); });
    expect(shown()).toEqual(["bath"]);
    await act(async () => { answers.bath(page([row("bath-api", "journal", "Bath at grandma's")])); });
    expect(shown()).toEqual(["bath-api"]);
  });

  it("keeps out a row /changes removed while the slow read was still on its way (#1060 review)", async () => {
    m.baby.latest = () => m.baby.state;
    let answer: (p: RecordPage) => void = () => undefined;
    m.baby.api.search = vi.fn(() => new Promise<RecordPage>((done) => { answer = done; }));
    await act(async () => { renderer = create(<Search />); });
    await type("checkup");
    await act(async () => { await vi.advanceTimersByTimeAsync(7000); });
    // A partner moves the visit to Just me during the fallback, then the server's answer, read before that, arrives.
    m.baby.state = { ...m.baby.state, removed: ["fam:v"] };
    await rerender();
    await act(async () => { answer(page([row("v", "event", "Checkup"), row("n", "journal", "Checkup note")])); });
    expect(shown()).toEqual(["n"]);
  });

  it("drops a result a partner moved to Just me without waiting for new words (#1039)", async () => {
    m.baby.api.search = vi.fn(async () => page([row("v", "event", "Checkup"), row("n", "journal", "Checkup note")]));
    await act(async () => { renderer = create(<Search />); });
    await type("checkup");
    expect(shown()).toEqual(["n", "v"]);
    // A /changes pass says it left the family's space, with no new access version.
    m.baby.state = { ...m.baby.state, removed: ["fam:v"] };
    await rerender();
    expect(shown()).toEqual(["n"]);
    // An access version a /changes pass has seen asks again.
    m.baby.state = { ...m.baby.state, changes: { access: { fam: 2 } } };
    await rerender();
    await act(async () => { await vi.advanceTimersByTimeAsync(400); });
    expect(m.baby.api.search).toHaveBeenCalledTimes(2);
  });

  it("never lands an older Load more over a newer read of the same words (#1039)", async () => {
    const hits = Array.from({ length: 20 }, (_, n) => row(`h${n}`, "journal", "A moment", {}, `2026-12-08T${String(n).padStart(2, "0")}:00:00Z`));
    let release: (p: RecordPage) => void = () => undefined;
    m.baby.api.search = vi.fn(async (_q: string, _k: unknown, _c: unknown, { offset }: { offset: number }) =>
      offset === 0 ? page(hits, true) : new Promise<RecordPage>((done) => { release = done; }));
    await act(async () => { renderer = create(<Search />); });
    await type("moment");
    await act(async () => { all("Button").find((n) => n.props.title === "Load more matches")!.props.onPress(); });
    // She changes the words and comes back to them while that page is still on its way.
    await type("momen");
    await type("moment");
    expect(shown()).toHaveLength(20);
    await act(async () => { release(page([row("stale", "journal", "A moment, older", {}, "2026-12-01T00:00:00Z")], false)); });
    expect(shown()).not.toContain("stale");
  });

  it("lists one taken out and put back before Load more read it again, and keeps out one taken out since (#1039)", async () => {
    const hits = Array.from({ length: 20 }, (_, n) => row(`h${n}`, "journal", "A moment", {}, `2026-12-08T${String(n).padStart(2, "0")}:00:00Z`));
    m.baby.api.search = vi.fn(async (_q: string, _k: unknown, _c: unknown, { offset }: { offset: number }) =>
      offset === 0 ? page(hits, true) : page([row("back", "journal", "A moment again", {}, "2026-12-01T00:00:00Z")], false));
    m.baby.latest = () => m.baby.state;
    await act(async () => { renderer = create(<Search />); });
    await type("moment");
    // A partner moved "back" to Just me and back (its removal stays on the list), and took h0 back since the first read.
    m.baby.state = { ...m.baby.state, removed: ["fam:back", "fam:h0"] };
    await act(async () => { await all("Button").find((n) => n.props.title === "Load more matches")!.props.onPress(); });
    expect(shown()).toContain("back");
    expect(shown()).not.toContain("h0");
    expect(shown()).toHaveLength(20);
  });

  it("says a batch of only flag hits isn't the end while there's more to read (#1039)", async () => {
    m.baby.api.search = vi.fn(async () => page([row("f", "journal", "Photo", { moment: true })], true));
    await act(async () => { renderer = create(<Search />); });
    await type("moment");
    expect(all("Empty")[0].props.title).toBe("No matches yet");
    expect(all("Button").map((n) => n.props.title)).toEqual(["Load more matches"]);
  });

  it("keeps room for the longest status line at any text size, whatever it says (#1039)", async () => {
    await act(async () => { renderer = create(<Search />); });
    const room = all("Copy")[0];
    expect(room.props.children).toBe("Couldn’t reach Håfa. Searching what’s on this phone.");
    expect(room.parent!.props).toMatchObject({ accessibilityElementsHidden: true, style: { opacity: 0 } });
    expect(all("Copy")[1].parent!.props.style).toMatchObject({ position: "absolute", top: 0 });
  });
});
