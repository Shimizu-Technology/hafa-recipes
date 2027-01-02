import React from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { emptyState, type Child, type DeviceState } from "./models";
import { withPendingBirths, withoutBirth } from "./outbox";

const m = vi.hoisted(() => ({ baby: null as any, toast: vi.fn(), back: vi.fn(), push: vi.fn(), params: {} as Record<string, string>, keep: vi.fn(async (): Promise<void | boolean | "offline"> => undefined),
  alert: vi.fn(), remove: vi.fn(async () => true) }));
vi.mock("react-native", () => ({ View: "View", Alert: { alert: m.alert }, useWindowDimensions: () => ({ fontScale: 1 }) }));
vi.mock("../components/record-menu", () => ({ deleteWithUndo: m.remove }));
vi.mock("expo-crypto", () => ({ randomUUID: () => `id-${Math.random().toString(36).slice(2)}` }));
vi.mock("expo-router", () => ({ router: { back: m.back, push: m.push }, useLocalSearchParams: () => m.params }));
vi.mock("@/lib/context", () => ({ useBaby: () => m.baby }));
vi.mock("@/components/hospital-fields", () => ({ HospitalFields: "HospitalFields" }));
vi.mock("@/components/visit-papers", () => ({ VisitPapers: "VisitPapers" }));
vi.mock("@/components/record-row", () => ({ RecordRow: "RecordRow" }));
vi.mock("@/components/birth-day", () => ({ BirthTimeline: "BirthTimeline" }));
vi.mock("@/lib/use-events", () => ({ keepEvents: m.keep }));
vi.mock("../lib/today-care", () => ({ useTodayCare: () => ({ all: [] }) }));
vi.mock("@/components/ui", () => ({ Button: "Button", Choice: "Choice", Chips: "Chips", Copy: "Copy", Grouped: "Grouped", Loading: "Loading", Notice: "Notice", Screen: "Screen", tap: vi.fn(), useClosingToast: () => m.toast, useToast: () => m.toast }));
import BirthRecord from "../app/birth-record";
import { birthSyncId, goingHomeWrite, hepBWrite } from "./birth-sync";
import { optimisticRecord } from "./models";

const born = { id: "c", name: "Mia", birth_date: "2026-12-08", revision: 4, space_id: "fam",
  details: { weight_at_birth_g: 3402, hospital: { place: "Guam Memorial", apgar_1: 8 } } } as unknown as Child;

describe("the birth record (#986)", () => {
  let renderer: ReactTestRenderer | undefined;
  const all = (type: string) => renderer!.root.findAll((node) => String(node.type) === type);
  function setup(role = "parent", child: Child = born) {
    let state = { ...emptyState(), bootstrap: { generation: 4, profile: { timezone: "Pacific/Guam" }, children: [child],
      spaces: [{ id: "fam", kind: "family", role, generation: 1 }] } } as unknown as DeviceState;
    m.baby = { owner: "kami", records: [], get state() { return state; }, sync: vi.fn(),
      commit: vi.fn(async (change: (s: DeviceState) => DeviceState) => { state = change(state); }) };
  }
  beforeEach(() => { vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true); m.alert.mockReset(); m.remove.mockClear(); m.keep.mockReset(); m.keep.mockResolvedValue(undefined); m.toast.mockClear(); m.back.mockClear(); m.params = { id: "c" }; setup(); });
  afterEach(async () => { await act(async () => renderer?.unmount()); renderer = undefined; vi.unstubAllGlobals(); });
  const mount = async () => { await act(async () => { renderer = create(<BirthRecord />); }); };
  const save = () => act(async () => { await all("Screen")[0].props.footer.props.onPress(); });

  it("starts from what's saved, and keeps a change on this phone first, whole, with the date it already has", async () => {
    await mount();
    expect(all("HospitalFields")[0].props.form).toMatchObject({ place: "Guam Memorial", apgar1: "8" });
    expect(all("Copy")[0].props.children).toContain("caregivers don’t");
    await act(async () => { all("HospitalFields")[0].props.onChange({ apgar5: "9", blood: "A+" }); });
    await save();
    const [change] = m.baby.state.outbox;
    expect(change).toMatchObject({ type: "child_birth", child_id: "c", birth_date: "2026-12-08", previous: "2026-12-08",
      details: { hospital: { apgar_5: 9, blood_type: "A+" } }, previous_details: { hospital: { apgar_5: null, blood_type: null } } });
    expect(Object.keys(change.details)).toEqual(["hospital"]);
    // Shown at once, and Undo-style removal puts the old answers back.
    expect(withPendingBirths(m.baby.state).bootstrap!.children[0].details!.hospital).toMatchObject({ apgar_5: 9 });
    expect(withoutBirth(m.baby.state, change).bootstrap!.children[0].details!.hospital).toEqual({ place: "Guam Memorial", apgar_1: 8 });
    expect(m.toast).toHaveBeenCalledWith("Birth record saved.");
    expect(m.back).toHaveBeenCalled();
  });
  it("keeps a 3010 g going-home weight intact when opened in US units or when switching units", async () => {
    setup("parent", { ...born, details: { ...born.details, hospital: { discharge_weight_g: 3010 } } });
    m.baby.units = "us";
    await mount();
    const fields = () => all("HospitalFields")[0].props;
    expect(fields()).toMatchObject({ unit: "imperial", form: { lb: "6", oz: "10.2" } });
    await act(async () => { fields().onWeightUnitChange("grams"); });
    expect(fields()).toMatchObject({ unit: "grams", form: { g: "3010" } });
    await act(async () => { fields().onWeightUnitChange("imperial"); });
    await act(async () => { fields().onChange({ notes: "Packed the papers." }); });
    await save();
    expect(m.baby.state.outbox[0].details.hospital).toEqual({ notes: "Packed the papers." });
    expect(withPendingBirths(m.baby.state).bootstrap!.children[0].details?.hospital?.discharge_weight_g).toBe(3010);
  });
  it("shows the papers first, on the birth record once there is one, or on a new one with the same id each time", async () => {
    await mount();
    const first = all("VisitPapers")[0].props;
    expect(first).toMatchObject({ on: "birth", event: { kind: "event", revision: 0, child_id: "c", space_id: "fam", data: { birth_record: true, attachment_ids: [] } } });
    await act(async () => { renderer!.update(<BirthRecord />); });
    expect(all("VisitPapers")[0].props.event.id).toBe(first.event.id);
    const saved = { ...first.event, id: "rec", revision: 3, data: { ...first.event.data, attachment_ids: ["paper"] } },
      other = { ...saved, id: "dup", created_at: "2099-01-01T00:00:00.000Z", data: { ...saved.data, attachment_ids: ["late"] } },
      unrelated = { ...saved, id: "x", data: { ...saved.data, birth_record: false } };
    m.baby.records = [other, unrelated, saved];
    await act(async () => { renderer!.update(<BirthRecord />); });
    // Two phones each made one with no signal: every paper still shows, the first record leading.
    expect(all("VisitPapers").map((n) => n.props.event.id)).toEqual(["rec", "dup"]);
  });
  it("reads every event before making a new birth record, so the other phone's isn't made twice (#986 review)", async () => {
    let finish!: () => void;
    m.keep.mockImplementation(() => new Promise<void>((resolve) => { finish = resolve; }));
    await act(async () => { renderer = create(<BirthRecord />); });
    expect(m.keep).toHaveBeenCalledTimes(1);
    expect(all("VisitPapers")).toHaveLength(0);
    expect(all("Loading")).toHaveLength(1);
    // The read brought the other phone's birth record: that's the one papers go on.
    const theirs = { id: "theirs", kind: "event", child_id: "c", created_at: "2026-12-08T00:00:00Z", data: { birth_record: true } };
    m.baby.records = [theirs];
    await act(async () => { finish(); });
    expect(all("VisitPapers").map((n) => n.props.event.id)).toEqual(["theirs"]);
  });
  it("withdraws a fresh holder when this child's empty lookup becomes disputed", async () => {
    await mount();
    m.baby.state.birthLookupPending = ["sibling"];
    await act(async () => { renderer!.update(<BirthRecord />); });
    expect(all("VisitPapers")).toHaveLength(1);
    m.baby.state.birthLookupPending = ["c"];
    await act(async () => { renderer!.update(<BirthRecord />); });
    expect(all("VisitPapers")).toHaveLength(0);
    m.keep.mockImplementationOnce(async () => { m.baby.state.birthLookupPending = []; return true; });
    await act(async () => { all("Button").find(button => button.props.title === "Try again")!.props.onPress(); });
    expect(all("VisitPapers")).toHaveLength(1);
  });
  it("does not offer a new paper holder when an open record disappears during a refresh", async () => {
    m.baby.records = [{ id: "rec", kind: "event", child_id: "c", data: { birth_record: true } }];
    await mount();
    expect(all("VisitPapers")[0].props.event.id).toBe("rec");
    m.keep.mockResolvedValueOnce("offline");
    m.baby.records = [];
    await act(async () => { renderer!.update(<BirthRecord />); });
    expect(m.keep).toHaveBeenCalledTimes(1);
    expect(all("VisitPapers")).toHaveLength(0);
    expect(all("Button").some(button => button.props.title === "Try again")).toBe(true);
  });
  it("offers a retry instead of duplicate papers after two superseded calendar reads", async () => {
    m.keep.mockResolvedValueOnce(false).mockImplementationOnce(async () => {
      m.baby.records = [{ id: "existing", kind: "event", child_id: "c", data: { birth_record: true } }];
      return true;
    });
    await mount();
    expect(all("VisitPapers")).toHaveLength(0);
    await act(async () => { all("Button").find(button => button.props.title === "Try again")!.props.onPress(); });
    expect(m.keep).toHaveBeenCalledTimes(2);
    expect(all("VisitPapers").map(node => node.props.event.id)).toEqual(["existing"]);
  });
  it("keeps paper creation closed when a manual retry goes offline", async () => {
    m.keep.mockResolvedValueOnce(false).mockResolvedValueOnce("offline");
    await mount();
    await act(async () => { all("Button").find(button => button.props.title === "Try again")!.props.onPress(); });
    expect(all("VisitPapers")).toHaveLength(0);
    expect(all("Button").some(button => button.props.title === "Try again")).toBe(true);
  });
  it("with no signal, still lets her add the first paper", async () => {
    m.keep.mockResolvedValue("offline");
    await mount();
    expect(all("VisitPapers")[0].props.event).toMatchObject({ revision: 0, data: { birth_record: true } });
  });
  it("doesn't read again when a birth record is already on this phone", async () => {
    m.baby.records = [{ id: "rec", kind: "event", child_id: "c", created_at: "2026-12-08T00:00:00Z", data: { birth_record: true } }];
    await mount();
    expect(m.keep).not.toHaveBeenCalled();
  });
  it("takes off just the fields she empties, and sends nothing when nothing changed", async () => {
    await mount();
    await save();
    expect(m.baby.state.outbox).toHaveLength(0);
    expect(m.back).toHaveBeenCalledTimes(1);
    await act(async () => { all("HospitalFields")[0].props.onChange({ place: "", apgar1: "" }); });
    await save();
    expect(m.baby.state.outbox[0].details).toEqual({ hospital: { place: null, apgar_1: null } });
    // Shown at once as cleared here, with nothing left.
    expect(withPendingBirths(m.baby.state).bootstrap!.children[0].details!.hospital).toBeNull();
  });
  it("an untouched save, or one that changes a field, keeps the other parent's newer answers (CodeRabbit on #1000)", async () => {
    await mount();
    const newer = { place: "Guam Memorial", apgar_1: 8, blood_type: "O+", vitamin_k: false };
    m.baby.state.bootstrap.children = [{ ...born, details: { ...born.details, hospital: newer } }];
    await save();
    expect(m.baby.state.outbox).toHaveLength(0);
    await act(async () => { all("HospitalFields")[0].props.onChange({ apgar5: "9" }); });
    await save();
    // Just her change: the API puts it over the other parent's answers, and the phone shows them together meanwhile.
    expect(m.baby.state.outbox[0].details).toEqual({ hospital: { apgar_5: 9 } });
    expect(withPendingBirths(m.baby.state).bootstrap!.children[0].details!.hospital).toEqual({ ...newer, apgar_5: 9 });
  });
  it("keeps saved \"not given\" answers through a save that changes something else", async () => {
    setup("parent", { ...born, details: { hospital: { place: "Home", hep_b: false, vitamin_k: false, newborn_screening: false } } } as unknown as Child);
    await mount();
    await act(async () => { all("HospitalFields")[0].props.onChange({ apgar1: "7" }); });
    await save();
    expect(m.baby.state.outbox[0].details).toEqual({ hospital: { apgar_1: 7 } });
    expect(withPendingBirths(m.baby.state).bootstrap!.children[0].details!.hospital).toEqual({ place: "Home", hep_b: false, vitamin_k: false, newborn_screening: false, apgar_1: 7 });
  });
  it("keeps its units while she types, so a bottle in other units meanwhile can't empty her weight (CodeRabbit on #1000)", async () => {
    await mount();
    expect(all("HospitalFields")[0].props.unit).toBe("imperial");
    await act(async () => { all("HospitalFields")[0].props.onChange({ lb: "7", oz: "1", grams: null }); });
    m.baby.records = [{ id: "bottle", kind: "feeding", child_id: "c", occurred_at: "2026-12-09T00:00:00Z", created_at: "2026-12-09T00:00:00Z", data: { method: "bottle", amount: 60, unit: "ml" } }];
    await act(async () => { renderer!.update(<BirthRecord />); });
    expect(all("HospitalFields")[0].props.unit).toBe("imperial");
    await save();
    expect(m.baby.state.outbox[0].details.hospital).toMatchObject({ discharge_weight_g: 3203 });
  });
  it("a false answer stays when she clears another field, and Undo after the partner's change takes off only hers (#986 round 4)", async () => {
    setup("parent", { ...born, details: { hospital: { place: "Home", hep_b: false } } } as unknown as Child);
    await mount();
    await act(async () => { all("HospitalFields")[0].props.onChange({ place: "", apgar1: "8" }); });
    await save();
    const [change] = m.baby.state.outbox;
    expect(change.details).toEqual({ hospital: { place: null, apgar_1: 8 } });
    // The partner's answer lands meanwhile; taking hers back leaves it, and the false.
    m.baby.state.bootstrap.children = [{ ...born, details: { hospital: { apgar_1: 8, hep_b: false, blood_type: "O+" } } }];
    expect(withoutBirth(m.baby.state, change).bootstrap!.children[0].details!.hospital).toEqual({ place: "Home", hep_b: false, blood_type: "O+" });
  });
  it("says what to fix in a toast, so nothing moves, and saves nothing", async () => {
    await mount();
    await act(async () => { all("HospitalFields")[0].props.onChange({ apgar1: "80" }); });
    await save();
    expect(m.toast.mock.calls[0][0]).toContain("Apgar");
    expect(all("Notice")).toHaveLength(0);
    expect(m.baby.state.outbox).toHaveLength(0);
  });
  it("is the parents': a caregiver is told so and sees no fields", async () => {
    setup("caregiver");
    await mount();
    expect(all("HospitalFields")).toHaveLength(0);
    expect(all("BirthTimeline")).toHaveLength(0);
    expect(all("Notice")[0].props.children).toBe("Only a parent can see and change the birth record.");
  });
  it("shows the birth day's timeline, and opens it to add or change a time (Kami, Dec 9)", async () => {
    await mount();
    expect(all("BirthTimeline")[0].props.child).toMatchObject({ id: "c" });
    await act(async () => { all("Button").find((node) => node.props.title === "Add or change the birth day")!.props.onPress(); });
    expect(m.push).toHaveBeenCalledWith({ pathname: "/birth-day", params: { child: "c" } });
  });
  describe("feeds Shots and the Growth chart (D4)", () => {
    const part = (prop: "hepBRow" | "weightNote") => { let drawn!: ReactTestRenderer; act(() => { drawn = create(all("HospitalFields")[0].props[prop]); }); return drawn.root; },
      hepLine = () => part("hepBRow").findByType("Choice" as never).props.detail,
      note = () => part("weightNote").findAllByType("Copy" as never)[0].props.children,
      queued = () => m.baby.state.outbox.map((change: any) => change.type === "save" ? change.record : change.type);
    it("ticking Hep B puts the shot in Shots in the same write as the record, and the row then opens it", async () => {
      await mount();
      expect(hepLine()).toBe("Tick it to add it to Shots");
      { const tick = part("hepBRow").findByType("Choice" as never).props; await act(async () => { tick.onPress(); }); }
      expect(hepLine()).toBe("Goes in Shots when you save");
      await save();
      expect(queued()).toEqual(["child_birth", { ...hepBWrite(born, "2026-12-08", "Pacific/Guam") }]);
      setup("parent", { ...born, details: { hospital: { hep_b: true } } } as unknown as Child);
      m.baby.records = [optimisticRecord(hepBWrite(born, "2026-12-08", "Pacific/Guam"))];
      await mount();
      expect(hepLine()).toBe("In Shots");
      { const open = part("hepBRow").findByType("Button" as never).props; await act(async () => { open.onPress(); }); }
      expect(m.push).toHaveBeenCalledWith({ pathname: "/record/[id]", params: { id: birthSyncId("c", "hep_b") } });
    });
    it("unticking Hep B asks whether to take it off Shots, and only Take it off deletes it, with Undo", async () => {
      setup("parent", { ...born, details: { hospital: { hep_b: true } } } as unknown as Child);
      const shot = optimisticRecord(hepBWrite(born, "2026-12-08", "Pacific/Guam"));
      m.baby.records = [shot];
      await mount();
      { const tick = part("hepBRow").findByType("Choice" as never).props; await act(async () => { tick.onPress(); }); }
      const [title, , buttons] = m.alert.mock.calls[0];
      expect(title).toBe("Also take it off Shots?");
      expect(buttons.map((one: any) => one.text)).toEqual(["Keep in Shots", "Take it off"]);
      await act(async () => { buttons[1].onPress(); });
      expect(hepLine()).toBe("Comes off Shots when you save");
      await save();
      expect(m.remove).toHaveBeenCalledWith(m.baby, m.toast, [shot], "Hep B shot");
      expect(m.baby.state.outbox[0].details).toEqual({ hospital: { hep_b: null } });
    });
    it("unticking with only a Hep B she typed herself asks nothing and takes nothing off (review #5)", async () => {
      setup("parent", { ...born, details: { hospital: { hep_b: true } } } as unknown as Child);
      m.baby.records = [optimisticRecord({ id: "typed", kind: "custom", title: "Hep B", body: "", child_id: "c", occurred_at: "2026-12-08T03:00:00.000Z", data: { label: "Shot" } })];
      await mount();
      expect(hepLine()).toBe("In Shots");
      { const tick = part("hepBRow").findByType("Choice" as never).props; await act(async () => { tick.onPress(); }); }
      expect(m.alert).not.toHaveBeenCalled();
      await save();
      expect(m.remove).not.toHaveBeenCalled();
    });
    it("keeping it in Shots deletes nothing", async () => {
      setup("parent", { ...born, details: { hospital: { hep_b: true } } } as unknown as Child);
      m.baby.records = [optimisticRecord(hepBWrite(born, "2026-12-08", "Pacific/Guam"))];
      await mount();
      { const tick = part("hepBRow").findByType("Choice" as never).props; await act(async () => { tick.onPress(); }); }
      await act(async () => { m.alert.mock.calls[0][2][0].onPress(); });
      await save();
      expect(m.remove).not.toHaveBeenCalled();
      expect(m.toast).toHaveBeenCalledWith("Birth record saved.");
    });
    it("puts the going-home weight on the Growth chart only with its day, and says so under the weight", async () => {
      await mount();
      expect(note()).toBe("");
      await act(async () => { all("HospitalFields")[0].props.onChange({ lb: "7", oz: "1", grams: null }); });
      expect(note()).toBe("Add the day you went home to put this on the Growth chart");
      await act(async () => { all("HospitalFields")[0].props.onChange({ home: "2026-12-10" }); });
      expect(note()).toBe("Also on the Growth chart");
      await save();
      expect(queued()).toEqual(["child_birth", goingHomeWrite(born, { discharge_weight_g: 3203, discharge_date: "2026-12-10" }, "Pacific/Guam")]);
    });
    it("a changed going-home weight edits its entry, and one left after the details were cleared can be removed", async () => {
      const entry = { ...optimisticRecord(goingHomeWrite(born, { discharge_weight_g: 3200, discharge_date: "2026-12-10" }, "Pacific/Guam")), revision: 2 };
      setup("parent", { ...born, details: { hospital: { discharge_weight_g: 3200, discharge_date: "2026-12-10" } } } as unknown as Child);
      m.baby.state.birthSynced = { [entry.id]: { id: entry.id, child: "c", applied: "3200@2026-12-10" } };
      m.baby.state.records = m.baby.records = [entry];
      await mount();
      await act(async () => { all("HospitalFields")[0].props.onChange({ lb: "7", oz: "4", grams: null }); });
      await save();
      expect(queued()[1]).toMatchObject({ id: entry.id, revision: 2, data: { weight: 3.289, weight_unit: "kg" } });
      setup("parent", { ...born, details: { hospital: { place: "GMH" } } } as unknown as Child);
      m.baby.records = [entry];
      await mount();
      expect(note()).toBe("Still on the Growth chart");
      { const remove = part("weightNote").findByType("Button" as never).props; await act(async () => { remove.onPress(); }); }
      expect(m.remove).toHaveBeenCalledWith(m.baby, m.toast, [entry], "Going-home weight");
    });
  });
  it("needs the birth first", async () => {
    setup("parent", { ...born, birth_date: null } as Child);
    await mount();
    expect(all("HospitalFields")).toHaveLength(0);
    expect(all("Notice")[0].props.children).toContain("Add the birth from Today first");
  });
});
