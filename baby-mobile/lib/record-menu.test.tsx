import React from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { emptyState, type BabyRecord, type DeviceState, type Mutation } from "./models";
import { pendingRecords } from "./outbox";

const scope = vi.hoisted(() => ({ account: null as any, reader: false, toast: vi.fn(), alert: vi.fn(), back: vi.fn() }));
vi.mock("react-native", () => ({
  Alert: { alert: (...args: unknown[]) => scope.alert(...args) },
  Platform: { OS: "ios" }, Share: { share: vi.fn() },
  AccessibilityInfo: { isScreenReaderEnabled: async () => scope.reader },
}));
vi.mock("expo-router", () => ({ Stack: { Screen: () => null }, router: { back: () => scope.back(), push: vi.fn() } }));
vi.mock("expo-crypto", () => { let id = 0; return { randomUUID: () => `id-${++id}` }; });
vi.mock("@/lib/context", () => ({ useBaby: () => scope.account }));
vi.mock("@/lib/models", () => import("./models"));
vi.mock("@/lib/outbox", () => import("./outbox"));
vi.mock("@/components/category-picker", () => ({ CategoryPicker: () => null }));
vi.mock("@/components/ui", () => ({ useToast: () => scope.toast }));
vi.mock("@/components/tab-stack", () => ({ headerActions: () => ({}) }));
vi.mock("../components/detail-chrome", () => ({ MenuButton: () => null, ActionSheet: "ActionSheet" }));
import { RecordMenu, undoableDelete } from "../components/record-menu";

const start = new Date("2026-11-04T17:00:00.000Z");
let renderer: ReactTestRenderer | undefined;
function setup(records: BabyRecord[]) {
  const b = {
    get records() { return pendingRecords(b.state); },
    state: { ...emptyState(), records, bootstrap: { generation: 2, active: true, ai_available: false, children: [], profile: { display_name: "K", timezone: "Pacific/Guam", ai_consent: false } } } as DeviceState,
    commit: vi.fn(async (change: (state: DeviceState) => DeviceState) => { b.state = change(b.state); }),
    queue: vi.fn(async (m: Mutation) => { b.state = { ...b.state, outbox: [...b.state.outbox, m] }; }),
    sync: vi.fn(async () => undefined),
  };
  scope.account = b;
  return b;
}
const row = (kind: BabyRecord["kind"], id = kind) => ({ id, kind, title: kind, body: "", child_id: "baby", occurred_at: start.toISOString(), data: {}, revision: 2, created_at: "", updated_at: "" }) as BabyRecord;
async function remove(record: BabyRecord, title: string) {
  await act(async () => { renderer = create(<RecordMenu record={record} title={title} onError={vi.fn()} />); });
  const sheet = renderer!.root.findByType("ActionSheet" as React.ElementType);
  await act(async () => { await sheet.props.actions.find((action: { title: string }) => action.title === "Delete").onPress(); });
}

beforeEach(() => {
  vi.useFakeTimers({ now: start });
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  scope.reader = false; scope.toast.mockReset(); scope.alert.mockReset(); scope.back.mockReset();
});
afterEach(async () => { await act(async () => renderer?.unmount()); renderer = undefined; vi.useRealTimers(); vi.unstubAllGlobals(); });

it("deletes a log at once with no confirm, goes back, and offers Undo for as long as the delete is held", async () => {
  const b = setup([row("diaper")]);
  await remove(row("diaper"), "Diaper");
  expect(scope.alert).not.toHaveBeenCalled();
  expect(scope.back).toHaveBeenCalledOnce();
  expect(pendingRecords(b.state)).toEqual([]);
  const [message, action] = scope.toast.mock.calls[0];
  expect(message).toBe("Diaper deleted.");
  expect(action).toMatchObject({ label: "Undo", until: start.getTime() + 6000 });
  expect(b.state.outbox[0]).toMatchObject({ type: "delete", hold_until: new Date(start.getTime() + 6500).toISOString() });
  await act(async () => { await action.onPress(); });
  expect(pendingRecords(b.state)).toEqual([row("diaper")]);
  expect(scope.toast).toHaveBeenLastCalledWith("Undone.");
});

it("gives VoiceOver 20 seconds to reach Undo", async () => {
  scope.reader = true;
  const b = setup([row("medicine")]);
  await remove(row("medicine"), "Medicine");
  expect(scope.toast.mock.calls[0][1].until).toBe(start.getTime() + 20_000);
  expect(b.state.outbox[0]).toMatchObject({ hold_until: new Date(start.getTime() + 20_500).toISOString() });
});

it("still asks first before deleting a journal entry or a saved post", async () => {
  const b = setup([row("journal")]);
  await remove(row("journal"), "Journal entry");
  expect(scope.alert).toHaveBeenCalledWith("Delete this entry?", expect.any(String), expect.any(Array));
  expect(b.state.outbox).toEqual([]);
  expect(["feeding", "sleep", "diaper", "medicine", "temperature"].every((kind) => undoableDelete({ kind: kind as BabyRecord["kind"] }))).toBe(true);
  expect(["journal", "source", "contraction"].some((kind) => undoableDelete({ kind: kind as BabyRecord["kind"] }))).toBe(false);
});
