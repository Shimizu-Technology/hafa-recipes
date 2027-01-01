import React from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({ records: [] as unknown[], cached: [] as { kind: string }[], params: {} as { filter?: string }, outbox: [] as unknown[] }));
vi.mock("react-native", () => ({ View: "View" }));
vi.mock("expo-router", () => ({ Stack: { Screen: () => null }, router: { push: vi.fn(), replace: vi.fn(), setParams: vi.fn() }, useLocalSearchParams: () => m.params }));
vi.mock("@/lib/context", () => ({ useBaby: () => ({ owner: "k", records: m.cached, state: { outbox: m.outbox, selectedChild: "juniper", bootstrap: { children: [{ id: "juniper", name: "Juniper" }] } } }) }));
vi.mock("../lib/use-history-page", () => ({ useHistoryPage: () => ({ records: m.records, loading: false, historyError: "", refresh: vi.fn(), more: false, retry: vi.fn(), loadMore: vi.fn() }) }));
vi.mock("../lib/spaces", () => ({ assignmentLabel: () => "Juniper" }));
vi.mock("@/components/ui", () => ({ Button: "Button", Copy: "Copy", FilterChips: "FilterChips", Grouped: "Grouped", Empty: "Empty", Loading: "Loading", Notice: "Notice", QuietRow: "QuietRow", Screen: "Screen" }));
vi.mock("@/components/header-search", () => ({ HeaderSearch: "HeaderSearch" }));
vi.mock("@/components/child-filter", () => ({ ChildFilter: "ChildFilter", everyBaby: "all" }));
vi.mock("@/components/sync-status", () => ({ SyncStatus: "SyncStatus" }));
vi.mock("@/components/tab-stack", () => ({ CareActions: "CareActions", headerActions: () => ({}) }));
vi.mock("../components/row-menu", () => ({ RecordMenuRow: "RecordMenuRow" }));
vi.mock("../components/record-menu", () => ({ DeleteQuestions: "DeleteQuestions" }));
import CareLogs from "../app/care-logs";

let renderer: ReactTestRenderer | undefined;
const all = (type: string) => renderer!.root.findAll((n) => String(n.type) === type);
beforeEach(() => { vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true); m.outbox = []; m.records = []; m.cached = []; m.params = {}; });
afterEach(async () => { await act(async () => renderer?.unmount()); renderer = undefined; vi.unstubAllGlobals(); });

it("gives each care log, older pages too, its long-press row, and asks a co-parent's Still delete? here", async () => {
  const feed = { id: "juniper-feed", kind: "feeding", child_id: "juniper", data: { method: "bottle" } },
    older = { id: "juniper-older", kind: "diaper", child_id: "juniper", data: { type: "wet" } };
  m.records = [feed, older];
  m.outbox = [{ type: "save", record: feed }];
  await act(async () => { renderer = create(<CareLogs />); });
  expect(all("DeleteQuestions")).toHaveLength(1);
  // No rows of its own: each is read against the phone's, so a newer feed than the page shows still counts.
  expect(all("RecordMenuRow").map((n) => [n.props.record.id, n.props.pending, "rows" in n.props])).toEqual([
    ["juniper-feed", true, false], ["juniper-older", false, false]]);
});

it.each([["medicine", "Medicine"], ["temperature", "Temperature"], ["pumping", "Pumping"]])(
  "offers %s with a loaded log or when opened on that filter", async (kind, label) => {
    const chips = () => all("FilterChips")[0].props;
    const labels = () => chips().options.map((option: { label: string }) => option.label);
    await act(async () => { renderer = create(<CareLogs />); });
    expect(labels()).not.toContain(label);
    m.cached = [{ kind }];
    await act(async () => renderer!.update(<CareLogs />));
    expect(labels().at(-1)).toBe(label);
    m.cached = [];
    m.params = { filter: kind };
    await act(async () => renderer!.update(<CareLogs key={kind} />));
    expect(chips().value).toBe(kind);
    expect(labels().at(-1)).toBe(label);
  },
);
