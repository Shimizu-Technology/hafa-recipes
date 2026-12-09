import React from "react";
import { act, create, type ReactTestInstance, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { expectNothingAboveMoves } from "./expect-ui07";
import type { BabyRecord, RecordData, RecordPage } from "./models";

const m = vi.hoisted(() => ({ baby: null as any, gone: new Set<string>() }));
vi.mock("react-native", () => ({ View: "View" }));
vi.mock("expo-router", () => ({ Stack: { Screen: () => null } }));
vi.mock("@/lib/context", () => ({ useBaby: () => m.baby }));
vi.mock("../lib/use-gallery", () => ({ settledRecords: (state: { records: BabyRecord[] }) => state.records }));
vi.mock("../lib/use-care-summary", () => ({ useDeleted: () => m.gone }));
vi.mock("../lib/changes", () => ({ readAccessKey: () => "" }));
vi.mock("@/components/ui", () => ({ Button: "Button", Copy: "Copy", Empty: "Empty", Grouped: "Grouped", Loading: "Loading", Screen: "Screen" }));
vi.mock("@/components/header-search", () => ({ HeaderSearch: "HeaderSearch" }));
vi.mock("@/components/record-row", () => ({ RecordRow: "RecordRow" }));
vi.mock("@/components/tab-stack", () => ({ CareActions: "CareActions", headerActions: () => ({}) }));
vi.mock("@/components/tracker-day", () => ({ dayTitle: (day: string) => day }));
import Search from "../app/search";

const row = (id: string, kind: BabyRecord["kind"], title: string, data: RecordData = {}, occurred_at = "2026-12-08T20:00:00Z"): BabyRecord =>
  ({ id, kind, title, body: "", child_id: "mia", occurred_at, data, revision: 1, created_at: "", updated_at: "", space_id: "fam" });
const page = (items: BabyRecord[], has_more = false): RecordPage => ({ items, total: items.length, has_more });

let renderer: ReactTestRenderer | undefined;
const all = (type: string) => renderer!.root.findAll((n) => String(n.type) === type);
const shown = () => all("RecordRow").map((n) => n.props.record.id);
const line = () => all("Copy")[0].props.children;
async function type(words: string) {
  await act(async () => all("HeaderSearch")[0].props.onChange(words));
  await act(async () => { await vi.advanceTimersByTimeAsync(400); });
}
beforeEach(() => {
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
    expect(all("RecordRow").map((n) => n.props.pending)).toEqual([true, false]);
    expect(line()).toBe("Notes, questions, visits, logs, firsts and shots.");
    await type("moment");
    expect(shown()).toEqual([]);
    expect(all("Empty")[0].props.title).toBe("No matches");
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
});
