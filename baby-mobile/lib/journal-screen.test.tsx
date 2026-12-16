import React from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({ baby: { owner: "me", state: { outbox: [], drafts: {}, selectedChild: null, bootstrap: { generation: 1, children: [] } }, api: {}, sync: async () => undefined, current: () => true } }));
vi.mock("react-native", () => ({ View: "View" }));
vi.mock("expo-router", () => ({ Stack: { Screen: () => null }, router: { push: vi.fn(), setParams: vi.fn() }, useFocusEffect: () => undefined, useLocalSearchParams: () => ({}) }));
vi.mock("@/lib/context", () => ({ useBaby: () => m.baby }));
vi.mock("@/lib/models", () => ({ messageFor: String }));
vi.mock("@/lib/outbox", () => ({ replaceRecord: vi.fn() }));
vi.mock("@/lib/history", () => ({ createHistoryPager: () => ({ reset: () => 1, snapshot: () => ({ ids: null, more: false, ticket: 1 }), cancel() {}, current: () => true }), historyRows: () => [] }));
vi.mock("@/components/ui", () => ({ Button: "Button", Copy: "Copy", HeaderAction: "HeaderAction", FilterChips: "FilterChips", Grouped: "Grouped", Empty: "Empty", Loading: "Loading", Notice: "Notice", Row: "Row", Screen: "Screen" }));
vi.mock("@/components/header-search", () => ({ HeaderSearch: "HeaderSearch" }));
vi.mock("../lib/journal-title", () => ({ firstWords: String, writtenTitle: String }));
vi.mock("../lib/concerns", () => ({ concernLabel: String, isConcern: () => false }));
vi.mock("../lib/moments", () => ({ isMoment: () => false, momentLabel: String }));
vi.mock("../lib/spaces", () => ({ babyLabel: String }));
vi.mock("@/components/record-row", () => ({ RecordRow: "RecordRow" }));
vi.mock("@/components/child-filter", () => ({ ChildFilter: "ChildFilter", everyBaby: "all" }));
vi.mock("@/components/sync-status", () => ({ SyncStatus: "SyncStatus" }));
vi.mock("@/components/visit-sections", () => ({ LinkQuestions: "LinkQuestions" }));
vi.mock("@/components/tab-stack", () => ({ CareActions: "CareActions", headerActions: () => ({}) }));
import { JournalContent } from "../app/journal";

let renderer: ReactTestRenderer | undefined;
beforeEach(() => { vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true); });
afterEach(async () => { await act(async () => renderer?.unmount()); renderer = undefined; vi.unstubAllGlobals(); });

it("switching chips moves nothing above the chips she tapped, and the sync line keeps its room (UI-07)", async () => {
  await act(async () => { renderer = create(<JournalContent />); });
  const chips = () => renderer!.root.findAll((n) => String(n.type) === "FilterChips")[0];
  const above = () => {
    const nodes = renderer!.root.findAll((n) => typeof n.type === "string");
    return nodes.slice(0, nodes.indexOf(chips())).map((n) => [n.type, n.props.title ?? n.props.placeholder ?? null]);
  };
  expect(renderer!.root.findAll((n) => String(n.type) === "SyncStatus").map((n) => n.props.reserve)).toEqual([true]);
  // Journal is her writing only (D5): Care logs is its own page.
  expect(chips().props.options.map((o: { label: string }) => o.label)).toEqual(["Timeline", "All writing", "Notes", "Doctor questions"]);
  const before = above();
  // Bring in pregnancy notes is offered, under the chips.
  const offer = () => renderer!.root.findAll((n) => String(n.type) === "Row" && n.props.title === "Bring in pregnancy notes");
  expect(offer()).toHaveLength(1);
  expect(before.map(([type]) => type)).not.toContain("Row");
  for (const value of ["question", "timeline", "writing", "journal"]) {
    await act(async () => chips().props.onChange(value));
    expect(chips().props.value).toBe(value);
    expect(offer()).toHaveLength(1);
    expect(above().map(([type]) => type)).toEqual(before.map(([type]) => type));
  }
});
