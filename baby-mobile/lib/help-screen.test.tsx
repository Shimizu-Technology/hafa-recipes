import React from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
vi.mock("../components/health-note", () => ({ HealthNote: "HealthNote" }));

const mock = vi.hoisted(() => ({ open: vi.fn(async (_url: string) => undefined as unknown), toast: vi.fn(), push: vi.fn(), account: null as null | { state: { bootstrap?: unknown } } }));
vi.mock("react-native", () => ({ View: "View", Text: "Text", Pressable: "Pressable", Linking: { openURL: mock.open }, useWindowDimensions: () => ({ fontScale: 1 }) }));
vi.mock("expo-router", () => ({ router: { push: mock.push } }));
// Not the API, and no account to start with: the screen has to open with no account data and no signal.
vi.mock("@/lib/context", () => ({ useBabyIfSignedIn: () => mock.account }));
vi.mock("@/lib/timing", () => import("./timing"));
vi.mock("@/components/call-contact", () => import("../components/call-contact"));
vi.mock("@/lib/medical-wording", () => import("./medical-wording"));
vi.mock("@/components/ui", () => ({ Button: "Button", Copy: "Copy", QuietRow: "QuietRow", Screen: "Screen", Section: "Section", useToast: () => mock.toast }));
vi.mock("../components/ui", () => ({ Copy: "Copy", Icon: "Icon", PressTarget: "PressTarget", fonts: {}, useColors: () => ({}) }));
vi.mock("@/components/disclosure", () => import("../components/disclosure"));
vi.mock("@/components/medical-source", () => import("../components/medical-source"));
import Help, { HelpPage, helpTextLimit } from "../app/help";
import { cdcUrgentClosing, cdcUrgentOpening, cdcUrgentSigns, cdcWarningSignsSource, cdcWarningSignsUrl, helpLines } from "./medical-wording";

let renderer: ReactTestRenderer | undefined;
const buttons = () => renderer!.root.findAll((n) => String(n.type) === "Button");
const copy = () => renderer!.root.findAll((n) => String(n.type) === "Copy").map((n) => n.props.children);
const press = (label: string) => act(async () => buttons().find((n) => n.props.title === label)!.props.onPress());
beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true); vi.spyOn(console, "error").mockImplementation(() => undefined);
  mock.open.mockReset().mockResolvedValue(undefined); mock.toast.mockClear(); mock.push.mockClear(); mock.account = null;
  await act(async () => { renderer = create(<Help />); });
});
afterEach(async () => { await act(async () => renderer?.unmount()); renderer = undefined; vi.unstubAllGlobals(); vi.restoreAllMocks(); });

it("calls and texts the numbers it lists, each one tappable", async () => {
  const expected: [string, string][] = [
    ["Call 911", "tel:911"], ["Call 988", "tel:988"], ["Text 988", "sms:988"],
    ["Call 1-833-TLC-MAMA (1-833-852-6262)", "tel:18338526262"], ["Text 1-833-TLC-MAMA (1-833-852-6262)", "sms:18338526262"], ["Call 911 now for your baby", "tel:911"],
  ];
  expect(buttons().map((n) => n.props.title)).toEqual(expected.map(([label]) => label));
  for (const [label, url] of expected) {
    await press(label);
    expect(mock.open).toHaveBeenLastCalledWith(url);
  }
});
it("over a log form, closes back to it and leaves the list as it is", async () => {
  await signedIn({ contacts: {}, children: [expecting], care_contacts: { space_id: null, revision: 0, shared: false, people: { entries: [], call_sheet: [] } } });
  const on = (type: string) => renderer!.root.findAll((n) => String(n.type) === type);
  expect(buttons().map((n) => n.props.title)).toContain("Edit");
  expect(on("QuietRow")).not.toHaveLength(0);
  await act(async () => { renderer!.update(<HelpPage over />); });
  expect(renderer!.root.findAll((n) => String(n.type) === "Screen")[0].props).toMatchObject({ back: false, close: true });
  expect(buttons().map((n) => n.props.title)).not.toContain("Edit");
  expect(renderer!.root.findAll((n) => String(n.type) === "QuietRow")).toHaveLength(0);
});
const signedIn = async (bootstrap: object) => {
  mock.account = { state: { bootstrap: { profile: { timezone: "Pacific/Guam" }, children: [], ...bootstrap } } };
  await act(async () => { renderer!.update(<Help />); });
};
const quiet = () => renderer!.root.findAll((n) => String(n.type) === "QuietRow").map((n) => n.props.title);
const expecting = { id: "b", name: "Noa", due_date: "2030-01-01" };
const hasContacts = { doctor: { name: "Dr. Cruz", phone: "671-555-0101" }, delivery: { name: "Guam Memorial", phone: "671-555-0103" } };
it("with an API that doesn't keep them, shows and asks nothing new, signed in or not", async () => {
  const before = buttons().map((n) => n.props.title);
  await signedIn({ children: [expecting] });
  expect(buttons().map((n) => n.props.title)).toEqual(before);
  expect(quiet()).toEqual([]);
});
it("keeps 911 first, then her own numbers, then 988 and the hotline in their order, each dialling only digits", async () => {
  await signedIn({ contacts: hasContacts, children: [{ ...expecting, details: { doctor: { name: "Dr. Lee", phone: "(671) 555-0102 ext 4" } } }] });
  expect(buttons().map((n) => n.props.title)).toEqual(["Call 911", "Call Dr. Cruz\n671-555-0101", "Call Dr. Lee\n(671) 555-0102 ext 4", "Call Guam Memorial\n671-555-0103", "Call 988", "Text 988", "Call 1-833-TLC-MAMA (1-833-852-6262)", "Text 1-833-TLC-MAMA (1-833-852-6262)", "Call 911 now for your baby"]);
  await press("Call Dr. Lee\n(671) 555-0102 ext 4");
  expect(mock.open).toHaveBeenLastCalledWith("tel:6715550102");
  expect(copy()).toEqual(expect.arrayContaining(["Your doctor", "Noa’s doctor", "Where you plan to deliver"]));
  expect(quiet()).toEqual([]);
});
// Leon's list, Dec 6 (#905).
const listed = { entries: [
  { id: "c", name: "Dr. Sheih’s clinic", phone: "671-555-0100", note: "Not sure if it’s time, office hours", call: true, role: "doctor" },
  { id: "s", name: "Dr. Sheih", phone: "671-555-0199", note: "Emergencies", call: true },
  { id: "g", name: "Guam Memorial", phone: "671-555-0103", note: "Where we’re delivering", call: false },
], call_sheet: ["c", "s"] };
it("with the people to call, keeps 911 first and shows everyone in their order, with when to call and no button where she said none", async () => {
  await signedIn({ contacts: { doctor: { name: "Dr. Sheih’s clinic", phone: "671-555-0100" } }, care_contacts: { space_id: "f", revision: 2, shared: true, people: listed },
    spaces: [{ id: "f", kind: "family", role: "parent" }], children: [{ ...expecting, details: { doctor: { name: "Dr. Lee", phone: "671-555-0102" } } }] });
  const titles = buttons().map((n) => n.props.title);
  expect(titles[0]).toBe("Call 911");
  expect(titles.filter((title) => title.includes("671-555-01"))).toEqual(["Call Dr. Sheih’s clinic\n671-555-0100", "Call Dr. Sheih\n671-555-0199", "Call Dr. Lee\n671-555-0102"]);
  expect(titles.indexOf("Call Dr. Sheih’s clinic\n671-555-0100")).toBeLessThan(titles.indexOf("Call 988"));
  const words = copy();
  expect(words.indexOf("Dr. Sheih’s clinic")).toBeLessThan(words.indexOf("Dr. Sheih"));
  expect(words.indexOf("Dr. Sheih")).toBeLessThan(words.indexOf("Guam Memorial"));
  expect(words).toEqual(expect.arrayContaining(["Not sure if it’s time, office hours", "Emergencies", "Where we’re delivering", "671-555-0103", "Noa’s doctor"]));
  expect(titles.some((title) => title.includes("Guam Memorial"))).toBe(false);
  await press("Call Dr. Sheih\n671-555-0199");
  expect(mock.open).toHaveBeenLastCalledWith("tel:6715550199");
});
it("shows a name with no number as text, with no call button, wherever its call button was left", async () => {
  await signedIn({ contacts: { doctor: { name: "Dr. Sheih" } }, care_contacts: { space_id: null, revision: 2, shared: false,
    people: { entries: [{ id: "doctor", name: "Dr. Sheih", note: "Office hours", call: true, role: "doctor" }], call_sheet: ["doctor"] } }, children: [expecting] });
  expect(copy()).toEqual(expect.arrayContaining(["Dr. Sheih", "Office hours"]));
  expect(buttons().some((n) => n.props.title.includes("Sheih"))).toBe(false);
});
it("asks for people to call, not a doctor, once the API keeps a list and it's empty", async () => {
  await signedIn({ contacts: {}, care_contacts: { space_id: null, revision: 0, shared: false, people: { entries: [], call_sheet: [] } }, children: [expecting] });
  expect(quiet()).toEqual(["Add people to call"]);
  await act(async () => renderer!.root.findByType("QuietRow" as React.ElementType).props.onPress());
  expect(mock.push).toHaveBeenLastCalledWith("/people");
});
const label = (n: { props: { title?: string; accessibilityLabel?: string; children?: unknown } }) => String(n.props.accessibilityLabel ?? n.props.title ?? n.props.children);
const order = () => renderer!.root.findAll((n) => String(n.type) === "Button" || String(n.type) === "Copy").map(label);
it("puts People to call right under 911, before 988, with Edit there opening the one list", async () => {
  await signedIn({ contacts: {}, care_contacts: { space_id: "f", revision: 2, shared: true, people: listed }, spaces: [{ id: "f", kind: "family", role: "parent" }], children: [expecting] });
  const shown = order(), at = (text: string) => shown.indexOf(text);
  expect(at("Call 911")).toBe(0);
  expect(at("People to call")).toBeGreaterThan(at("Call 911"));
  expect(at("Edit people to call")).toBeGreaterThan(at("People to call"));
  expect(at("Call Dr. Sheih’s clinic, 671-555-0100")).toBeGreaterThan(at("Edit people to call"));
  expect(at("988 Suicide & Crisis Lifeline")).toBeGreaterThan(at("Call Dr. Sheih, 671-555-0199"));
  expect(buttons().filter((n) => n.props.title === "Edit")).toHaveLength(1);
  await press("Edit");
  expect(mock.push).toHaveBeenLastCalledWith("/people");
});
it("gives a caregiver no Edit, and someone signed out no People to call at all", async () => {
  expect(copy()).not.toContain("People to call");
  await signedIn({ contacts: {}, personal_space_id: "p", spaces: [{ id: "p", kind: "personal" }, { id: "f", kind: "family", role: "caregiver" }],
    care_contacts: { space_id: null, revision: 0, shared: false, people: { entries: [], call_sheet: [] } },
    children: [{ id: "b", name: "Noa", space_id: "f", birth_date: "2026-01-01", details: { doctor: { phone: "671-555-0102" } } }] });
  expect(copy()).toContain("People to call");
  expect(buttons().some((n) => n.props.title === "Edit")).toBe(false);
});
it("labels the office and after-hours numbers, office first, and dials each", async () => {
  const sheih = { name: "Dr. Sheih", phone: "671-555-0100", after_hours_phone: "671-555-0199" };
  await signedIn({ contacts: { doctor: sheih }, care_contacts: { space_id: "f", revision: 1, shared: true }, spaces: [{ id: "f", kind: "family", role: "parent" }], children: [expecting] });
  const mine = buttons().map((n) => n.props.title).filter((title) => title.includes("671-555-01"));
  expect(mine).toEqual(["Call Dr. Sheih, office\n671-555-0100", "Call after hours or emergency\n671-555-0199"]);
  expect(copy()).toContain("Pregnancy doctor");
  await press("Call after hours or emergency\n671-555-0199");
  expect(mock.open).toHaveBeenLastCalledWith("tel:6715550199");
  await press("Call Dr. Sheih, office\n671-555-0100");
  expect(mock.open).toHaveBeenLastCalledWith("tel:6715550100");
  expect(buttons().find((n) => n.props.title.startsWith("Call after hours"))!.props.accessibilityLabel).toBe("Call after hours or emergency, 671-555-0199");
});
it("gives their number in words if the device can't dial it", async () => {
  await signedIn({ contacts: hasContacts, children: [expecting] });
  mock.open.mockRejectedValueOnce(Error("no phone"));
  await press("Call Dr. Cruz\n671-555-0101");
  expect(mock.toast.mock.calls[0][0]).toContain("The number is 671-555-0101.");
});
it("asks for nothing before the API keeps a list, since the doctor and delivery boxes are gone", async () => {
  await signedIn({ contacts: {}, children: [expecting] });
  expect(quiet()).toEqual([]);
});
it("takes a parent to the baby's doctor in People to call", async () => {
  await signedIn({ contacts: {}, care_contacts: { space_id: null, revision: 2, shared: false, people: { entries: [listed.entries[0]], call_sheet: [] } }, children: [{ id: "b", name: "Noa", birth_date: "2026-01-01" }] });
  expect(quiet()).toEqual(["Add Noa’s doctor"]);
  await act(async () => renderer!.root.findByType("QuietRow" as React.ElementType).props.onPress());
  expect(mock.push).toHaveBeenLastCalledWith({ pathname: "/people", params: { doctor: "b" } });
});
it("lets a caregiver call the baby's doctor, and asks them for nothing", async () => {
  await signedIn({ contacts: {}, personal_space_id: "p", spaces: [{ id: "p", kind: "personal" }, { id: "f", kind: "family", role: "caregiver" }],
    children: [{ id: "b", name: "Noa", space_id: "f", birth_date: "2026-01-01", details: { doctor: { phone: "671-555-0102" } } }] });
  expect(buttons().map((n) => n.props.title)).toContain("Call 671-555-0102");
  expect(quiet()).toEqual([]);
});
it("gives the number in words if the device can't dial it", async () => {
  mock.open.mockRejectedValueOnce(Error("no phone"));
  await press("Call 911");
  expect(mock.toast.mock.calls[0][0]).toContain("The number is 911.");
});
it("has CDC's 15 signs in order, each opening CDC's own detail, with attribution and a link", async () => {
  expect(cdcUrgentSigns).toHaveLength(15);
  const titled = renderer!.root.findAll((n) => String(n.type) === "Pressable").filter((n) => cdcUrgentSigns.some((sign) => sign.title === n.props.accessibilityLabel));
  expect(titled.map((n) => n.props.accessibilityLabel)).toEqual(cdcUrgentSigns.map((sign) => sign.title));
  expect(copy()).not.toContain(cdcUrgentSigns[10].detail);
  await act(async () => titled[10].props.onPress());
  expect(copy()).toContain(cdcUrgentSigns[10].detail);
  expect(cdcUrgentSigns[10].detail).toContain("There is no specific number of movements that is considered normal.");
  const source = renderer!.root.findAll((n) => String(n.type) === "PressTarget").find((n) => n.props.accessibilityLabel === `Source: ${cdcWarningSignsSource}`)!;
  await act(async () => source.props.onPress());
  expect(mock.open).toHaveBeenLastCalledWith(cdcWarningSignsUrl);
});
it("keeps 911, 988 and the hotline before reviewed health wording and its disclosure", () => {
  const tree = JSON.stringify(renderer!.toJSON());
  expect(tree.indexOf("Call 911")).toBeLessThan(tree.indexOf("Call 988"));
  expect(tree.indexOf("Call 988")).toBeLessThan(tree.indexOf("Call 1-833"));
  expect(tree.indexOf("Call 1-833")).toBeLessThan(tree.indexOf("When your baby seems unwell"));
  expect(tree.indexOf("Text 1-833")).toBeLessThan(tree.indexOf("We haven’t confirmed"));
  expect(tree.indexOf("When your baby seems unwell")).toBeLessThan(tree.indexOf("HealthNote"));
  expect(copy().join(" ")).toContain("100.4°F (38°C)");
});
it("keeps CDC's sentences word for word", () => {
  expect(cdcUrgentOpening).toBe("Urgent maternal warning signs, during pregnancy and in the year after delivery. Seek medical care immediately if you experience any signs or symptoms that are listed below. The symptoms below can be a sign of a life-threatening condition.");
  expect(cdcUrgentSigns[3]).toEqual({ title: "Fever of 100.4°F or higher", detail: "You have a temperature of 100.4°F (38°C) or higher." });
  expect(cdcUrgentSigns[5].title).toBe("Thoughts about harming yourself or your baby");
});

it("says the maternal hotline's connection from Guam isn't confirmed, until a Guam test is recorded", () => {
  const hotline = helpLines.find((line) => line.name === "National Maternal Mental Health Hotline")!;
  expect(hotline.note).toMatch(/Guam/);
  expect(hotline.note).toContain("988 for crisis support");
  expect(hotline.note).toContain("In an emergency, call 911.");
  expect(copy()).toContain(hotline.note);
});


it("ships AAP baby emergency/ER signs and CDC warnings after the existing numbers", () => {
  const text = JSON.stringify(renderer!.toJSON());
  expect(text.indexOf("Text 1-833")).toBeLessThan(text.indexOf("Call 911 now for these baby emergency signs"));
  for (const sign of ["Not breathing or severe trouble breathing", "Blue or gray lips", "Can’t be woken", "not moving or very weak", "grunting with each breath", "Green vomit", "Floppy", "weak suck", "weak or strange cry", "fewer than 3 stools", "Fewer than 6 wet diapers", "5 days old", "weight loss after day 5", "Skin that looks yellow"])
    expect(text).toContain(sign);
  expect(text).toContain("warning signs, not a feeding schedule");
  expect(text).toContain("mouth, ear and forehead");
  expect(text).toContain("underarm fever may have a lower cutoff");
  expect(text).toContain("do not give fever medicine before being seen");
});


it("ships R5 choking, passing-out and infant breathing routes after urgent numbers", () => {
  const text = JSON.stringify(renderer!.toJSON());
  for (const sign of ["Choked on something that could be stuck in the throat.", "Passed out.", "Any trouble breathing in a baby under 1 year."])
    expect(text).toContain(sign);
  expect(text.indexOf("Text 1-833")).toBeLessThan(text.indexOf("Choked on something"));
  expect(text.indexOf("Choked on something")).toBeLessThan(text.indexOf("Go to the ER now for these baby signs"));
  expect(text.indexOf("Go to the ER now for these baby signs")).toBeLessThan(text.indexOf("Any trouble breathing in a baby under 1 year."));
  expect(text.indexOf("Any trouble breathing in a baby under 1 year.")).toBeLessThan(text.indexOf("HealthNote"));
});

it("has a short How to after every number and warning sign, each folded until she opens it (#909)", async () => {
  const tree = JSON.stringify(renderer!.toJSON());
  expect(tree.indexOf("Urgent maternal warning signs")).toBeLessThan(tree.indexOf("How to use Håfa Baby"));
  expect(tree.indexOf("How to use Håfa Baby")).toBeLessThan(tree.indexOf("HealthNote"));
  const topic = (title: string) => renderer!.root.findAll((n) => String(n.type) === "Pressable" && n.props.accessibilityLabel === title)[0];
  expect(["Log a feed, diaper or sleep", "Take back what you just saved", "Change or delete something", "Time contractions", "Call someone",
    "Get ready for a checkup", "Share with your family", "Make the words bigger", "Give vitamin D or a medicine", "See what someone else logged",
    "Add a photo", "Find a photo or a paper", "Write down a checkup", "Find anything"].every((title) => !!topic(title))).toBe(true);
  expect(copy()).not.toContain("Open it, then tap Edit at the top right. Delete is at the bottom, or in Details for a journal entry.");
  await act(async () => topic("Change or delete something").props.onPress());
  expect(copy()).toContain("Open it, then tap Edit at the top right. Delete is at the bottom, or in Details for a journal entry.");
  // Photos have one name on Today, Add and here, and Today's places are near the top now (#909).
  await act(async () => topic("Find a photo or a paper").props.onPress());
  expect(copy()).toContain("On Today, tap Photos & papers. Every photo and paper is there, newest first.");
});

it("keeps every number's name and button whole at the largest text: they grow to twice their size, no further (#909)", async () => {
  await signedIn({ contacts: hasContacts, children: [{ ...expecting, details: { doctor: { name: "Dr. Santos (pediatrician)", phone: "671-555-0142" } } }] });
  expect(helpTextLimit).toBe(2);
  expect(buttons().map((n) => n.props.maxFontSizeMultiplier)).toEqual(buttons().map(() => helpTextLimit));
  const labels = renderer!.root.findAll((n) => String(n.type) === "Copy" && n.props.kind === "label");
  for (const name of ["People to call", "988 Suicide & Crisis Lifeline", "Call 911 now for these baby emergency signs"]) {
    expect(labels.find((n) => n.props.children === name)?.props.limit, name).toBe(helpTextLimit);
  }
  // A person's name over their button, from People to call.
  expect(labels.filter((n) => n.props.limit === helpTextLimit).length).toBeGreaterThan(3);
});

it("describes where Help lives accurately and uses American spelling in How to", async () => {
  const topic = (title: string) => renderer!.root.findAll((n) => String(n.type) === "Pressable" && n.props.accessibilityLabel === title)[0];
  await act(async () => topic("Call someone").props.onPress());
  expect(copy()).toContainEqual(expect.stringContaining("Tap Help at the top of any tab, any log and most pages (not while you set up a profile or write a note)."));
  await act(async () => topic("Log a feed, diaper or sleep").props.onPress());
  const all = copy().join(" ");
  expect(all).not.toContain("at the top of any screen");
  expect(all).toContain("photo, color or a note");
  expect(all).not.toContain("photo, colour or a note");
});

it("shows 'Add Juniper’s doctor' only when Juniper has no saved doctor with a number", async () => {
  const people = { entries: [listed.entries[0]], call_sheet: [] };
  await signedIn({
    contacts: {},
    care_contacts: { space_id: null, revision: 2, shared: false, people },
    children: [{ id: "j", name: "Juniper", birth_date: "2026-01-01" }],
  });
  expect(quiet()).toEqual(["Add Juniper’s doctor"]);
  await signedIn({
    contacts: {},
    care_contacts: { space_id: null, revision: 2, shared: false, people },
    children: [{ id: "j", name: "Juniper", birth_date: "2026-01-01", details: { doctor: { name: "Dr. Cruz", phone: "671-555-0101" } } }],
  });
  expect(quiet()).toEqual([]);
});
