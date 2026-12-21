import React from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({ records: [] as unknown[], outbox: [] as unknown[] }));
vi.mock("react-native", () => ({ View: "View" }));
vi.mock("expo-router", () => ({ Stack: { Screen: () => null }, router: { push: vi.fn(), replace: vi.fn(), setParams: vi.fn() }, useLocalSearchParams: () => ({}) }));
vi.mock("@/lib/context", () => ({ useBaby: () => ({ owner: "k", state: { outbox: m.outbox, selectedChild: "juniper", bootstrap: { children: [{ id: "juniper", name: "Juniper" }] } } }) }));
vi.mock("../lib/use-history-page", () => ({ useHistoryPage: () => ({ records: m.records, loading: false, historyError: "", refresh: vi.fn(), more: false, retry: vi.fn(), loadMore: vi.fn() }) }));
vi.mock("../lib/use-open-journal", () => ({ careFilters: ["care", "feeding", "spit_up", "diaper", "sleep", "contraction"] }));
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
beforeEach(() => { vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true); m.outbox = []; });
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
