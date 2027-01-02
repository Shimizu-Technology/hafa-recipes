import React from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { emptyState, optimisticRecord, type BabyRecord, type DeviceState, type EditorDraft, type Mutation } from "./models";
import { pendingRecords } from "./outbox";
import { formFrom } from "./more-logs";
import { goingHomeWrite } from "./birth-sync";
import { birthEntries, measuredOn } from "./growth-chart";

const mock = vi.hoisted(() => ({ baby: null as any, params: {} as Record<string, string>, dismissTo: vi.fn(), toast: vi.fn(), dismiss: vi.fn(), ids: 0, reader: false }));
vi.mock("expo-image", () => ({ Image: "Image" }));
vi.mock("react-native", () => ({ View: "View", Image: "Image", Text: "Text", Pressable: "Pressable", useWindowDimensions: () => ({ fontScale: 1 }), Alert: { alert: vi.fn() }, AppState: { addEventListener: () => ({ remove() {} }) }, Platform: { OS: "ios" }, Modal: "Modal", useColorScheme: () => "light", AccessibilityInfo: { isScreenReaderEnabled: async () => mock.reader } }));
vi.mock("@react-native-community/datetimepicker", () => ({ default: "DateTimePicker" }));
vi.mock("@/components/tab-stack", () => ({ CareActions: "CareActions", headerActions: () => ({}) }));
vi.mock("expo-router", () => ({ Stack: { Screen: () => null }, useNavigation: () => ({ addListener: (_: string, arrive: () => void) => { queueMicrotask(arrive); return () => {}; } }), useNavigationContainerRef: () => ({ getRootState: () => undefined }), useLocalSearchParams: () => mock.params, router: { push: vi.fn(), back: vi.fn(), dismissTo: mock.dismissTo } }));
vi.mock("expo-crypto", () => ({ randomUUID: () => `uuid-${++mock.ids}` }));
vi.mock("expo-document-picker", () => ({}));
vi.mock("../components/photo-viewer", () => ({ PhotoViewer: "PhotoViewer" }));
vi.mock("expo-image-picker", () => ({}));
vi.mock("@/lib/context", () => ({ useBaby: () => mock.baby }));
vi.mock("@/lib/events", () => import("./events"));
vi.mock("@/lib/models", () => import("./models"));
vi.mock("@/lib/outbox", () => import("./outbox"));
vi.mock("@/lib/tracker", () => import("./tracker"));
vi.mock("@/lib/timing", () => import("./timing"));
vi.mock("@/lib/care-format", () => import("./care-format"));
vi.mock("@/lib/care-glance", () => import("./care-glance"));
vi.mock("@/lib/quick-care", () => import("./quick-care"));
vi.mock("@/lib/visits", () => import("./visits"));
vi.mock("@/lib/files", () => ({ preserveFile: vi.fn(), removeLocal: vi.fn() }));
vi.mock("@/lib/reminders", () => ({ requestReminders: vi.fn() }));
vi.mock("@/components/collection-sources", () => ({ CollectionSources: "CollectionSources" }));
vi.mock("@/components/event-fields", () => ({ EventFields: "EventFields" }));
vi.mock("@/components/visit-sections", () => ({ QuestionVisit: "QuestionVisit" }));
vi.mock("../components/log-fields", () => ({ LogFields: "LogFields" }));
vi.mock("../components/journal-composer", () => ({ JournalComposer: "JournalComposer", ComposerOpening: "ComposerOpening" }));
vi.mock("../components/saved-thumb", () => ({ SavedThumb: "SavedThumb" }));
vi.mock("@/components/date-field", () => import("../components/date-field"));
const ui = vi.hoisted(() => ({ fonts: {}, typeScale: {}, radii: {}, tap: () => undefined, Icon: "Icon", PressTarget: "PressTarget", Button: "Button", Card: "Card", Chips: "Chips", Choice: "Choice", Copy: "Copy", Field: "Field", Loading: "Loading", Notice: "Notice", Section: "Section",
  Screen: ({ children, footer }: { children: unknown; footer?: unknown }) => [children, footer], useClosingToast: () => mock.toast, useToast: () => mock.toast, useColors: () => ({}) }));
vi.mock("@/components/ui", () => ui);
vi.mock("../components/ui", () => ui);
// Delete in the editor has its own tests (record-menu, event-screen).
vi.mock("../components/delete-entry", () => ({ useDeleteEntry: () => null, screensToLeave: () => 1 }));
import Edit from "../app/edit";

const child = { id: "baby", name: "Noa", revision: 1, birth_date: "2026-12-08", details: { sex: "girl", weight_at_birth_g: 3402, hospital: { discharge_weight_g: 3100, discharge_date: "2026-12-08" } } };
// Made again after she deleted the first: a random id, so only its title says it's the going-home weight.
const remade = { ...optimisticRecord(goingHomeWrite(child, { discharge_weight_g: 3100, discharge_date: "2026-12-08" }, "Pacific/Guam", "remade")), revision: 1 };
let renderer: ReactTestRenderer | undefined;
function setup(records: BabyRecord[]) {
  const account: any = {
    owner: "o", online: true, state: { ...emptyState(), records, bootstrap: { generation: 1, active: true, ai_available: false, children: [child], profile: { display_name: "", timezone: "Pacific/Guam", ai_consent: false } } } as unknown as DeviceState,
    get records() { return pendingRecords(account.state); }, current: () => true, sync: vi.fn(), api: { record: vi.fn() },
    commit: vi.fn(async (change: (s: DeviceState) => DeviceState) => { account.state = change(account.state); }),
    queue: vi.fn(async (change: Mutation) => { account.state = { ...account.state, outbox: [...account.state.outbox, change] }; }),
    saveDraft: vi.fn(async (key: string, draft: EditorDraft | null) => { const drafts = { ...account.state.drafts }; if (draft) drafts[key] = draft; else delete drafts[key]; account.state = { ...account.state, drafts }; }),
  };
  mock.baby = account;
  return account;
}
const all = (type: string) => renderer!.root.findAll((n) => String(n.type) === type);
beforeEach(() => { vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true); vi.spyOn(console, "error").mockImplementation(() => undefined); vi.clearAllMocks(); mock.toast.mockImplementation(() => mock.dismiss); mock.ids = 0; mock.params = { id: "remade" }; });
afterEach(async () => { await act(async () => renderer?.unmount()); renderer = undefined; vi.unstubAllGlobals(); vi.restoreAllMocks(); });

it.each([false, true])("edits a metric growth record in US units with a length change of %s", async (changeLength) => {
  const data = { weight: 3.01, weight_unit: "kg", length: 51, length_unit: "cm", head: 34.3, head_unit: "cm" } as const;
  const growth = { ...remade, id: "growth", title: "Growth", data };
  const b = setup([growth]);
  b.units = "us";
  mock.params = { id: "growth" };
  await act(async () => { renderer = create(React.createElement(Edit)); });
  const fields = all("LogFields")[0].props;
  expect(fields.standing).toBe(false);
  expect(fields.start).toMatchObject({ weightUnit: "lb", lb: "6", oz: "10.2", lengthUnit: "in", length: "20.08", headUnit: "in" });
  if (changeLength) await act(async () => { fields.onChange({ ...fields.start, length: "21" }); });
  await act(async () => { await all("Button").find((n) => n.props.title === "Save changes")!.props.onPress(); });
  expect(b.records.find((row: BabyRecord) => row.id === growth.id)?.data).toEqual(changeLength ? { ...data, length: 53.3 } : data);
});

it("shows and updates saved head circumference on an older child's visit measurement", async () => {
  const data = { length: 120, length_unit: "cm", head: 51, head_unit: "cm", event_id: "visit" } as const;
  const growth = { ...remade, id: "growth", title: "Growth", body: "School checkup", child_id: "juniper", data };
  const visit = { ...optimisticRecord({ id: "visit", kind: "event", title: "Checkup", body: "", child_id: "juniper",
    occurred_at: growth.occurred_at, data: { category: "appointment" } }), revision: 1 };
  const b = setup([growth, visit]);
  b.state.bootstrap.children.push({ id: "juniper", name: "Juniper", birth_date: "2019-10-01", revision: 1 });
  mock.params = { id: growth.id };
  await act(async () => { renderer = create(React.createElement(Edit)); });
  const fields = all("LogFields")[0].props;
  expect(fields).toMatchObject({ standing: true, start: { head: "51", headUnit: "cm" } });
  await act(async () => fields.onChange({ ...fields.start, head: "52" }));
  await act(async () => { await all("Button").find((n) => n.props.title === "Save changes")!.props.onPress(); });
  expect(b.records.find((row: BabyRecord) => row.id === growth.id)).toMatchObject({ body: growth.body, data: { ...data, head: 52 } });
});

it("editing a going-home weight made again keeps it the going-home weight, so At birth stays the birth's (D4 review round 2)", async () => {
  const b = setup([remade]);
  await act(async () => { renderer = create(React.createElement(Edit)); });
  const form = formFrom("growth", remade.data, remade.title);
  await act(async () => all("LogFields")[0].props.onChange({ ...form, weightUnit: "kg", kg: "3.2", savedWeight: undefined }));
  await act(async () => { await all("Button").find((n) => n.props.title === "Save changes")!.props.onPress(); });
  const saved = b.records.find((row: BabyRecord) => row.id === "remade");
  expect(saved).toMatchObject({ title: "Going home", data: { weight: 3.2, weight_unit: "kg" } });
  expect(birthEntries(b.records, child, "Pacific/Guam")).toEqual([]);
  const points = measuredOn(b.records, child, "girls", "weight", "Pacific/Guam");
  expect(points.map((point) => [point.atBirth ?? false, point.goingHome ?? false])).toEqual([[true, false], [false, true]]);
});
