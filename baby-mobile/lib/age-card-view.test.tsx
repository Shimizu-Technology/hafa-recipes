import React from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Child, DeviceState } from "./models";

const m = vi.hoisted(() => ({ baby: null as any, records: [] as any[], push: vi.fn(), openEvent: vi.fn(), toast: vi.fn(), fontScale: 1 }));
vi.mock("react-native", () => ({ View: "View", Text: "Text", useWindowDimensions: () => ({ fontScale: m.fontScale }) }));
vi.mock("expo-router", () => ({ router: { push: m.push } }));
vi.mock("@/lib/context", () => ({ useBaby: () => m.baby }));
vi.mock("../lib/outbox", () => ({ pendingRecords: () => m.records }));
vi.mock("../components/event-row", () => ({ openEvent: m.openEvent }));
vi.mock("../components/medical-source", () => ({ MedicalSource: "MedicalSource" }));
vi.mock("../components/ui", () => ({ Button: "Button", Copy: "Copy", Grouped: "Grouped", Icon: "Icon", PressTarget: "PressTarget", Row: "Row", Section: "Section",
  fonts: {}, radii: {}, typeScale: {}, useColors: () => ({}), useToast: () => m.toast }));
import { AgeCard } from "../components/age-card";
import { agePage } from "./age-guide";

const juniper = { id: "juniper", name: "Juniper", revision: 1, birth_date: "2026-12-04", due_date: null, space_id: "f" } as unknown as Child;
const today = new Date(2026, 11, 25), now = new Date("2026-12-25T06:00:00+10:00"), zone = "Pacific/Guam";
let renderer: ReactTestRenderer | undefined;
function setup(role: "parent" | "caregiver" = "parent", hiddenToday: string[] = []) {
  let current = { hiddenToday, bootstrap: { children: [juniper], profile: { timezone: "Pacific/Guam" },
    spaces: [{ id: "p", kind: "personal", role: "parent" }, { id: "f", kind: "family", role }] } } as unknown as DeviceState;
  m.baby = { get state() { return current; }, records: [], commit: vi.fn(async (change: (s: DeviceState) => DeviceState) => { current = change(current); }) };
}
const mount = (child: Child = juniper) => act(async () => { renderer = create(<AgeCard child={child} today={today} now={now} />); });
const said = () => renderer!.root.findAll((n) => String(n.type) === "Copy" || String(n.type) === "Text").map((n) => [n.props.children].flat().join("")).filter((text) => text !== "Hide");
const link = () => renderer!.root.findAll((n) => String(n.type) === "PressTarget").find((n) => n.props.accessibilityHint === "Opens the age page")!;
const hide = () => renderer!.root.findAll((n) => n.props.accessibilityLabel === "Hide the age card" && String(n.type) === "PressTarget");

beforeEach(() => { vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true); m.records = []; m.push.mockClear(); m.openEvent.mockClear(); m.toast.mockClear(); m.fontScale = 1; setup(); });
afterEach(async () => { await act(async () => renderer?.unmount()); renderer = undefined; vi.unstubAllGlobals(); });

describe("on Today", () => {
  it("leads with her age, then her name and birth date, this age's one line, the next checkup and the page", async () => {
    await mount();
    const page = agePage(juniper.birth_date, { now, timeZone: zone })!;
    expect(said().slice(0, 6)).toEqual(["3 weeks", "Juniper · born Dec 4", page.card.text, "Next: 1-month well visit", "Around Jan 4, 2027 · suggested by AAP", "What’s common at 3 weeks"]);
    await act(async () => link().props.onPress());
    expect(m.push).toHaveBeenCalledWith({ pathname: "/age", params: { child: "juniper" } });
  });
  it("opens the next checkup: the visit once it's booked, or Well visits until then", async () => {
    const next = () => renderer!.root.findAll((n) => String(n.type) === "PressTarget").find((n) => /^Next: /.test(n.props.accessibilityLabel ?? ""))!;
    await mount();
    expect(next().props.accessibilityLabel).toBe("Next: 1-month well visit, Around Jan 4, 2027 · suggested by AAP");
    await act(async () => next().props.onPress());
    expect(m.push).toHaveBeenCalledWith({ pathname: "/well-visits", params: { child: "juniper" } });
    await act(async () => renderer!.unmount());
    m.records = [{ id: "v2", kind: "event", title: "1 month checkup", body: "", child_id: "juniper", occurred_at: "2027-01-06T00:00:00Z", revision: 1, data: { category: "appointment" } }];
    await mount();
    expect(next().props.accessibilityLabel).toBe("Next: 1 month checkup, Booked · Jan 6, 2027");
    await act(async () => next().props.onPress());
    expect(m.openEvent).toHaveBeenCalledWith(expect.objectContaining({ event_id: "v2" }));
  });
  it("adds her age from the due date when she was born early", async () => {
    await mount({ ...juniper, birth_date: "2026-10-30", details: { weeks_at_birth: 34 } } as unknown as Child);
    expect(said()[1]).toMatch(/^Juniper · born Oct 30 · \d+ weeks from due date$/);
  });
  it("from 2 swaps the line for a safety one, and from 6 opens checkups and safety", async () => {
    const two = { ...juniper, birth_date: "2024-06-01" } as Child, seven = { ...juniper, birth_date: "2019-06-01" } as Child;
    await mount(two);
    expect(said()).toContain(agePage(two.birth_date, { now, timeZone: zone })!.cardSafety.text);
    expect(said()).not.toContain(agePage(two.birth_date, { now, timeZone: zone })!.card.text);
    expect(link().props.accessibilityLabel).toBe("What’s common at 2 years");
    await act(async () => renderer!.unmount());
    await mount(seven);
    expect(said()).toEqual(expect.arrayContaining(["7 years", "Next: Yearly checkup", "Checkups and safety at 7 years"]));
  });
  it("has nothing to show before the birth date", async () => {
    await mount({ ...juniper, birth_date: "2027-01-10" } as Child);
    expect(renderer!.toJSON()).toBeNull();
  });
});

describe("hiding it", () => {
  it("hides with Undo, and Buttons & cards brings it back", async () => {
    await mount();
    await act(async () => hide()[0].props.onPress());
    expect(m.baby.state.hiddenToday).toEqual(["age_card"]);
    expect(m.toast.mock.calls[0][0]).toBe("Age card hidden. Buttons & cards brings it back.");
    await act(async () => { renderer!.update(<AgeCard child={juniper} today={today} now={now} />); });
    expect(renderer!.toJSON()).toBeNull();
    await act(async () => m.toast.mock.calls[0][1].onPress());
    expect(m.baby.state.hiddenToday).toEqual([]);
  });
  it("stays hidden for whoever hid “Day N” before", async () => {
    setup("parent", ["day_of_life"]);
    await mount();
    expect(renderer!.toJSON()).toBeNull();
  });
  it("gives a caregiver the card without Hide, since only a parent can bring it back", async () => {
    setup("caregiver");
    await mount();
    expect(said()[0]).toBe("3 weeks");
    expect(hide()).toHaveLength(0);
  });
});
