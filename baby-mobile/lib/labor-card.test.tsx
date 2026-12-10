import React from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { emptyState, type Child, type DeviceState } from "./models";
import type { FamilyMember } from "./family";

const m = vi.hoisted(() => ({ baby: null as any, toast: vi.fn(), push: vi.fn(), reader: false }));
vi.mock("react-native", () => ({ View: "View", Text: "Text", useWindowDimensions: () => ({ fontScale: 1 }), Linking: { openURL: vi.fn() },
  AccessibilityInfo: { isScreenReaderEnabled: async () => m.reader } }));
vi.mock("expo-crypto", () => ({ randomUUID: () => `id-${Math.random().toString(36).slice(2)}` }));
vi.mock("expo-router", () => ({ router: { push: m.push } }));
vi.mock("@/lib/context", () => ({ useBaby: () => m.baby }));
/** The sheet over the page, drawn only while it's open, as a Modal is. */
vi.mock("../components/sheet", () => ({ Sheet: ({ visible, children, ...props }: { visible: boolean; children?: React.ReactNode }) => visible ? React.createElement("Sheet", props, children) : null,
  SheetProblem: ({ children }: { children: string }) => children ? React.createElement("SheetProblem", null, children) : null }));
vi.mock("@/components/call-contact", () => ({ CallContact: "CallContact" }));
vi.mock("../components/medical-source", () => ({ MedicalSource: "MedicalSource" }));
vi.mock("../components/expecting-ask", () => ({ ExpectingAsk: "ExpectingAsk" }));
vi.mock("../components/ui", () => ({ Button: "Button", Choice: "Choice", Copy: "Copy", QuietRow: "QuietRow", Row: "Row", Section: "Section",
  tap: vi.fn(), useToast: () => m.toast }));
import { LaborCard, useLaborFamily } from "../components/labor-card";

const member = (id: string, role: "parent" | "caregiver", name: string): FamilyMember => ({ app_user_id: id, role, status: "active", access_version: 1, display_name: name });
const expecting = { id: "c", name: "Baby", due_date: "2026-12-10", birth_date: null, revision: 1, space_id: "fam",
  details: { expecting_member: "kami", expecting_confirmed: true } } as unknown as Child;
function setup({ family = true, news = true, contacts = {} as Record<string, unknown> } = {}) {
  let state = { ...emptyState(), bootstrap: { generation: 1, profile: { timezone: "Pacific/Guam" }, children: [expecting], contacts,
    reminders: news ? { push: true, family_news: true } : { push: true }, spaces: family ? [{ id: "fam", kind: "family", role: "parent", generation: 1 }] : [] } } as unknown as DeviceState;
  m.baby = { owner: "kami", records: [], get state() { return state; },
    api: { familyMembers: vi.fn(async () => ({ items: [member("kami", "parent", "Kami"), member("leon", "parent", "Leon"), member("nana", "caregiver", "Grandma")] })) },
    commit: vi.fn(async (change: (s: DeviceState) => DeviceState) => { state = change(state); }) };
}
let renderer: ReactTestRenderer | undefined;
const all = (type: string) => renderer!.root.findAll((node) => String(node.type) === type);
const button = (title: string) => all("Button").find((node) => node.props.title === title);
const words = () => all("Copy").map((node) => node.props.children).join(" | ");
function Card({ child, week, running }: { child: Child; week: number; running: boolean }) {
  return <LaborCard child={child} today={new Date(2026, 10, 15)} running={running} week={week} family={useLaborFamily(child)} />;
}
const mount = (child: Child = expecting, week = 36, running = false) =>
  act(async () => { renderer = create(<Card child={child} running={running} week={week} />); });
beforeEach(() => { vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true); m.toast.mockClear(); m.push.mockClear(); m.reader = false; setup(); });
afterEach(async () => { await act(async () => renderer?.unmount()); renderer = undefined; vi.unstubAllGlobals(); });

it("tells Leon in one tap, with Undo, and only Leon", async () => {
  await mount();
  await act(async () => { await button("Tell Leon")!.props.onPress(); });
  expect(m.baby.state.pendingNews).toMatchObject([{ news: "labor", child_id: "c", to: ["leon"] }]);
  // Held while Undo is on screen, so Undo really takes it back.
  expect(new Date(m.baby.state.pendingNews[0].hold_until).getTime()).toBeGreaterThan(Date.now());
  // Nothing promised yet: whether Leon's phone shows it is the API's answer, said once it's gone.
  expect(m.toast.mock.calls[0][0]).toBe("Telling Leon.");
  expect(m.toast.mock.calls[0][1].until).toBeLessThan(new Date(m.baby.state.pendingNews[0].hold_until).getTime());
  expect(m.baby.state.pendingNews[0].names).toMatchObject({ leon: "Leon", nana: "Grandma" });
  expect(button("Told Leon. Tell again")).toBeTruthy();
  await act(async () => { m.toast.mock.calls[0][1].onPress(); });
  expect(m.baby.state.pendingNews).toEqual([]);
});
it("with no signal, still tells her partner once she's back online", async () => {
  m.baby.api.familyMembers = vi.fn(async () => { throw new Error("offline"); });
  await mount();
  await act(async () => { await button("Tell your partner")!.props.onPress(); });
  expect(m.baby.state.pendingNews).toMatchObject([{ news: "labor", to: [], parents: true }]);
  expect(m.toast.mock.calls[0][0]).toBe("Your partner will be told once you’re back online.");
});
it("doesn't offer it to a caregiver in this family who's a parent somewhere else", async () => {
  setup();
  m.baby.state.bootstrap.spaces = [{ id: "fam", kind: "family", role: "caregiver", generation: 1 }, { id: "other", kind: "family", role: "parent", generation: 1 }];
  await mount();
  expect(all("Button")).toHaveLength(0);
});
it("adds Grandma when she chooses to, from a sheet over the page, so nothing under the timer moves (UI-07, #1009)", async () => {
  await mount();
  const page = () => JSON.stringify(renderer!.toJSON(), (_, value) => Array.isArray(value) ? value.filter((one) => one?.type !== "Sheet") : value);
  const before = page();
  await act(async () => { button("Tell someone else too")!.props.onPress(); });
  expect(all("Sheet")[0].findAll((node) => String(node.type) === "Choice").map((node) => node.props.label)).toEqual(["Grandma"]);
  expect(page()).toEqual(before);
  await act(async () => { all("Choice")[0].props.onPress(); });
  await act(async () => { await button("Tell Grandma")!.props.onPress(); });
  expect(m.baby.state.pendingNews[0].to).toEqual(["nana"]);
  expect(all("Sheet")).toEqual([]);
  // The partner button still says what it does: it tells Leon, and Leon hasn't been told.
  expect(button("Tell Leon")).toBeTruthy();
  expect(button("Told Grandma. Tell again")).toBeUndefined();
});
it("rests the sheet while the news is kept, and says why in it when it can't be, keeping who she ticked (#1051 review)", async () => {
  await mount();
  let fail!: () => void;
  m.baby.commit = vi.fn(() => new Promise<void>((_, reject) => { fail = () => reject(Error("full")); }));
  await act(async () => { button("Tell someone else too")!.props.onPress(); });
  await act(async () => { all("Choice")[0].props.onPress(); });
  await act(async () => { void button("Tell Grandma")!.props.onPress(); });
  expect(all("Sheet")[0].props.busy).toBe(true);
  expect(button("Tell Grandma")!.props.busy).toBe(true);
  expect(button("Cancel")!.props.disabled).toBe(true);
  await act(async () => { fail(); });
  expect(all("Sheet")).toHaveLength(1);
  expect(all("Choice")[0].props.selected).toBe(true);
  expect(all("SheetProblem")[0].props.children).toBe("That couldn’t be kept on this phone. Try again.");
  // Straight under Tell, above Cancel.
  const order = all("Sheet")[0].children.map((node) => typeof node === "string" ? node : String(node.type) === "Button" ? node.props.title : typeof node.type === "function" ? "SheetProblem" : String(node.type));
  expect(order.slice(-3)).toEqual(["Tell Grandma", "SheetProblem", "Cancel"]);
  expect(m.toast).not.toHaveBeenCalled();
  expect(button("Cancel")!.props.disabled).toBe(false);
});
it("stays open when Cancel or a tap above lands in the same moment as Tell, and keeps who she ticked as it was (#1054)", async () => {
  await mount();
  let done!: () => void;
  m.baby.commit = vi.fn(() => new Promise<void>((resolve) => { done = resolve; }));
  await act(async () => { button("Tell someone else too")!.props.onPress(); });
  await act(async () => { all("Choice")[0].props.onPress(); });
  // All from the same frame: Cancel and the sheet still have the props they had before Tell was tapped.
  const sheet = all("Sheet")[0], cancel = button("Cancel")!;
  await act(async () => { void button("Tell Grandma")!.props.onPress(); cancel.props.onPress(); sheet.props.onClose(); });
  expect(all("Sheet")).toHaveLength(1);
  expect(all("Choice").map((node) => node.props.disabled)).toEqual([true]);
  await act(async () => { done(); });
});
it("names 5-1-1 only from 37 weeks, as a source's guidance with her provider first", async () => {
  await mount(expecting, 36);
  expect(words()).not.toContain("5-1-1");
  expect(words()).toContain("Your provider’s instructions come first.");
  await act(async () => renderer!.unmount());
  await mount(expecting, 38);
  expect(words()).toContain("Many hospitals use “5-1-1”");
  expect(all("MedicalSource").map((node) => node.props.source)).toContain("Cleveland Clinic");
  await act(async () => renderer!.unmount());
  await mount(expecting, undefined as unknown as number);
  expect(words()).not.toContain("5-1-1");
});
it("without a family, offers to invite her partner, but not mid-contraction", async () => {
  setup({ family: false });
  await mount();
  expect(button("Tell Leon")).toBeUndefined();
  expect(all("QuietRow").map((node) => node.props.title)).toContain("Invite your partner to tell them from here");
  await act(async () => renderer!.unmount());
  await mount(expecting, 36, true);
  expect(all("QuietRow").map((node) => [node.props.title, node.props.disabled])).toContainEqual(["Invite your partner to tell them from here", true]);
  expect(all("QuietRow").every((node) => node.props.disabled)).toBe(true);
});
it("has her doctor’s number and the bag one tap away, and leaves where she delivers to the call sheet", async () => {
  setup({ contacts: { delivery: { name: "GMH", phone: "671-555-0103" }, doctor: { name: "Dr. Cruz", phone: "671-555-0101" } } });
  await mount();
  expect(all("CallContact").map((node) => node.props.line.key)).toEqual(["doctor"]);
  await act(async () => { all("Row")[0].props.onPress(); });
  expect(m.push).toHaveBeenCalledWith("/hospital-bag");
});
describe("on Leon's phone, where Kami is the one in labor", () => {
  const hers = expecting;
  beforeEach(() => { m.baby.owner = "leon"; m.baby.state.bootstrap.people = { kami: "Kami", leon: "Leon", nana: "Grandma" }; });
  it("never ticks Kami, but doesn't hide her either: she's in the list with Grandma", async () => {
    await mount(hers);
    expect(all("Button").map((node) => node.props.title)).toEqual(["Tell your family"]);
    await act(async () => { button("Tell your family")!.props.onPress(); });
    expect(all("Choice").map((node) => [node.props.label, node.props.selected])).toEqual([["Kami", false], ["Grandma", false]]);
    await act(async () => { all("Choice")[1].props.onPress(); });
    await act(async () => { await button("Tell Grandma")!.props.onPress(); });
    expect(m.baby.state.pendingNews[0].to).toEqual(["nana"]);
  });
  it("with just the two of them, Kami can still be picked, but nothing is pressed for her", async () => {
    m.baby.api.familyMembers = vi.fn(async () => ({ items: [member("kami", "parent", "Kami"), member("leon", "parent", "Leon")] }));
    await mount(hers);
    expect(all("Button").map((node) => node.props.title)).toEqual(["Tell your family"]);
  });
  it("if Kami isn't clearly the other parent, the words stay everyday ones", async () => {
    // She's a caregiver here, say, or the profile was added by someone who has left.
    m.baby.api.familyMembers = vi.fn(async () => ({ items: [member("kami", "caregiver", "Kami"), member("leon", "parent", "Leon"), member("nana", "caregiver", "Grandma")] }));
    await mount(hers, 38);
    expect(words()).toContain("Your provider’s instructions come first.");
    expect(words()).not.toContain("Kami’s provider");
  });
  it("reads when to call about Kami, by name", async () => {
    await mount(hers, 38);
    expect(words()).toContain("Kami’s provider’s instructions come first.");
    expect(words()).toContain("Call Kami’s doctor or midwife right away");
    expect(words()).not.toContain("you’re in labor");
  });
  it("asks where Kami plans to deliver, not where \"you\" do", async () => {
    await mount(hers, 38);
    expect(all("QuietRow").map((node) => node.props.title)).toEqual(["Add where Kami plans to deliver"]);
  });
  it("with no signal, doesn't offer \"Tell your partner\", which would mean Kami", async () => {
    m.baby.api.familyMembers = vi.fn(async () => { throw new Error("offline"); });
    await mount(hers);
    expect(button("Tell your partner")).toBeUndefined();
  });
});
describe("Leon added the pregnancy, so the API guessed him: on Kami's phone", () => {
  const leonGuessed = { ...expecting, details: { expecting_member: "leon", expecting_confirmed: false } } as Child;
  it("nothing reads as Leon's labor: everyday words, the question, and nobody pressed", async () => {
    await mount(leonGuessed, 38);
    expect(all("ExpectingAsk")).toHaveLength(1);
    expect(words()).not.toContain("Leon’s");
    expect(words()).toContain("The provider’s instructions come first.");
    expect(all("Button").map((node) => node.props.title)).toEqual(["Tell your family"]);
  });
  it("with no signal, \"Tell your partner\" is still there for her", async () => {
    m.baby.api.familyMembers = vi.fn(async () => { throw new Error("offline"); });
    await mount(leonGuessed);
    expect(button("Tell your partner")).toBeTruthy();
    expect(words()).not.toContain("Leon’s");
  });
});
describe("until the family says who's expecting", () => {
  // Kami's own guess of herself, unconfirmed: on her phone that's not settled yet.
  const unsettled = { ...expecting, details: { expecting_member: "kami", expecting_confirmed: false } } as Child;
  it("asks once, uses everyday words, and ticks nobody", async () => {
    await mount(unsettled, 38);
    expect(all("ExpectingAsk")).toHaveLength(1);
    expect(words()).toContain("The provider’s instructions come first.");
    expect(words()).toContain("Call the doctor or midwife right away");
    expect(words()).not.toContain("Your provider’s");
    // No "Tell Leon" pressed for her: she picks.
    expect(all("Button").map((node) => node.props.title)).toEqual(["Tell your family"]);
  });
  it("with no signal, \"Tell your partner\" still works: whoever presses it is telling the other parents", async () => {
    m.baby.api.familyMembers = vi.fn(async () => { throw new Error("offline"); });
    await mount(unsettled);
    expect(button("Tell your partner")).toBeTruthy();
  });
});
it("with VoiceOver on, holds the news as long as Undo is really there", async () => {
  m.reader = true;
  await mount();
  const before = Date.now();
  await act(async () => { await button("Tell Leon")!.props.onPress(); });
  const hold = new Date(m.baby.state.pendingNews[0].hold_until).getTime() - before;
  expect(hold).toBeGreaterThanOrEqual(20_500);
  expect(m.toast.mock.calls[0][1].until - before).toBeGreaterThanOrEqual(20_000);
  expect(m.toast.mock.calls[0][1].until).toBeLessThan(before + hold);
  expect(before + hold - m.toast.mock.calls[0][1].until).toBe(500);
});
it("says nothing about telling anyone once the baby is born", async () => {
  await mount({ ...expecting, birth_date: "2026-12-08" } as Child);
  expect(all("Button")).toHaveLength(0);
});
