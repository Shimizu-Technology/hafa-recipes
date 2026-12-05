import React from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
const f = vi.hoisted(() => {
  class ContactsChanged extends Error { constructor(readonly current: any) { super("These numbers were just changed on another phone."); } }
  return { boot: {} as any, latest: undefined as any, people: undefined as any, profile: vi.fn(), careContacts: vi.fn(), toast: vi.fn(), back: vi.fn(), ContactsChanged };
});
vi.mock("react-native", () => ({ View: "View", useWindowDimensions: () => ({ fontScale: 1 }) }));
vi.mock("expo-router", () => ({ router: { back: f.back }, useLocalSearchParams: () => ({}) }));
vi.mock("expo-crypto", () => ({ randomUUID: () => "new-person" }));
vi.mock("@/components/disclosure", () => ({ Disclosure: "Disclosure" }));
vi.mock("@/lib/context", () => ({ useBaby: () => ({ state: { bootstrap: f.boot, peopleDraft: f.people }, latest: () => ({ bootstrap: f.latest ?? f.boot }), api: { profile: f.profile, careContacts: f.careContacts },
  commit: async (change: (s: any) => any) => { const next = change({ bootstrap: f.boot, peopleDraft: f.people }); f.boot = next.bootstrap; f.people = next.peopleDraft; } }) }));
vi.mock("./api", () => ({ ContactsChanged: f.ContactsChanged }));
vi.mock("@/lib/models", () => import("./models"));
vi.mock("@/lib/timing", () => import("./timing"));
vi.mock("@/components/ui", () => ({ Button: "Button", Card: "Card", Choice: "Choice", Copy: "Copy", Field: "Field", Notice: "Notice",
  Screen: ({ children, footer }: { children: unknown; footer: unknown }) => [children, footer], useToast: () => f.toast }));
import ProfileDetails from "../app/profile";
import { withoutFamily } from "./outbox";

// Leon's list as the API made it from his old doctor and delivery, before anyone changed it.
const clinic = { id: "doctor", name: "Dr. Sheih", phone: "671-555-0100", note: "Office hours", call: true, role: "doctor" };
const late = { id: "doctor-after-hours", name: "Dr. Sheih", phone: "671-555-0199", note: "After hours or emergencies", call: true, role: "doctor_after_hours" };
const hospital = { id: "delivery", name: "Guam Memorial", phone: "671-555-0103", note: "Where you plan to deliver", call: true, role: "delivery" };
const sent = ({ role: _, ...one }: any) => ({ ...one, note: one.note || null });
const care = (revision: number, people: object) => ({ space_id: "f", epoch: "e1", revision, shared: true, contacts: {}, people });

let view: ReactTestRenderer;
const fields = (label: string) => view.root.findAll((n) => String(n.type) === "Field" && n.props.label === label);
const press = (label: string, index = 0) => act(async () => view.root.findAll((n) => String(n.type) === "Button" && (n.props.accessibilityLabel ?? n.props.title) === label)[index].props.onPress());
const choose = (label: string, index: number) => act(async () => view.root.findAll((n) => String(n.type) === "Choice" && n.props.label === label)[index].props.onPress());
const type = (label: string, index: number, text: string) => act(async () => fields(label)[index].props.onChange(text));
const notice = () => view.root.findAll((n) => String(n.type) === "Notice").map((n) => n.props.children);
beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  f.boot = { generation: 2, profile: { display_name: "Leon", timezone: "Pacific/Guam", ai_consent: true }, children: [{ id: "e", name: "Noa", due_date: "2030-01-01" }],
    spaces: [{ id: "f", kind: "family", role: "parent" }], contacts: {}, care_contacts: care(3, { entries: [clinic, late, hospital], call_sheet: ["doctor", "doctor-after-hours"] }) };
  f.latest = undefined; f.people = undefined;
  f.profile.mockReset().mockResolvedValue(f.boot.profile); f.careContacts.mockReset(); f.toast.mockClear(); f.back.mockClear();
  await act(async () => { view = create(<ProfileDetails />); });
});
afterEach(async () => { await act(async () => view.unmount()); vi.unstubAllGlobals(); });

it("shows the list in place of the doctor and delivery boxes, saying which an older build shows", () => {
  expect(view.root.findAll((n) => String(n.type) === "Disclosure").map((n) => n.props.title)).toEqual(["People to call"]);
  expect(fields("Name").map((n) => n.props.value)).toEqual(["Dr. Sheih", "Dr. Sheih", "Guam Memorial"]);
  const words = view.root.findAll((n) => String(n.type) === "Copy").map((n) => n.props.children);
  expect(words).toContain("Older versions of the app show this as where you plan to deliver.");
  expect(words.join(" ")).toContain("The other parents in your family see it too.");
});

it("renames, rewrites when to call, turns off a call button, reorders the call sheet and saves the whole list once", async () => {
  await type("Name", 0, "Dr. Sheih’s clinic");
  await type("When to call", 0, "Not sure if it’s time, office hours");
  await type("When to call", 1, "Emergencies");
  await choose("Call button", 2);
  await press("Call Dr. Sheih earlier");
  f.careContacts.mockImplementation(async (body: any) => care(4, body.people));
  await press("Save");
  expect(f.careContacts).toHaveBeenCalledTimes(1);
  const [body, generation] = f.careContacts.mock.calls[0];
  expect(generation).toBe(2);
  expect(body).toEqual({ space_id: "f", expected_epoch: "e1", expected_revision: 3, people: {
    entries: [sent({ ...clinic, name: "Dr. Sheih’s clinic", note: "Not sure if it’s time, office hours" }), sent({ ...late, note: "Emergencies" }), sent({ ...hospital, call: false })],
    call_sheet: ["doctor-after-hours", "doctor"] } });
  expect(f.boot.care_contacts.revision).toBe(4);
  expect(f.people).toBeUndefined();
  expect(f.back).toHaveBeenCalled();
});

it("moves people up and down and removes them, off the call sheet too", async () => {
  await press("Move Guam Memorial up");
  expect(fields("Name").map((n) => n.props.value)).toEqual(["Dr. Sheih", "Guam Memorial", "Dr. Sheih"]);
  await press("Remove Dr. Sheih", 0);
  f.careContacts.mockImplementation(async (body: any) => care(4, body.people));
  await press("Save");
  expect(f.careContacts.mock.calls[0][0].people).toEqual({ entries: [sent(hospital), sent(late)], call_sheet: ["doctor-after-hours"] });
});

it("won't save someone added and left empty, and says why", async () => {
  await press("Add someone to call");
  expect(fields("Name")).toHaveLength(4);
  await press("Save");
  expect(f.careContacts).not.toHaveBeenCalled();
  expect(notice()[0]).toMatch(/name or a number/);
  await type("Name", 3, "Mom");
  await type("Phone", 3, "671-555-0150");
  f.careContacts.mockImplementation(async (body: any) => care(4, body.people));
  await press("Save");
  expect(f.careContacts.mock.calls[0][0].people.entries.at(-1)).toEqual({ id: "new-person", name: "Mom", phone: "671-555-0150", note: null, call: true });
});

it("on a 409 keeps every change, shows theirs too, and saves against what's there now", async () => {
  await type("When to call", 1, "Emergencies");
  const theirs = { entries: [{ ...clinic, phone: "671-555-0111" }, late, hospital, { id: "tita", name: "Tita", phone: "671-555-0160", call: true }], call_sheet: ["doctor"] };
  f.careContacts.mockRejectedValueOnce(new f.ContactsChanged(care(4, theirs)));
  await press("Save");
  expect(notice()[0]).toMatch(/Someone else just changed the people to call/);
  expect(fields("Phone").map((n) => n.props.value)).toEqual(["671-555-0111", "671-555-0199", "671-555-0103", "671-555-0160"]);
  expect(fields("When to call")[1].props.value).toBe("Emergencies");
  expect(f.people.base).toEqual(theirs);
  expect(f.back).not.toHaveBeenCalled();
  f.careContacts.mockImplementation(async (body: any) => care(5, body.people));
  await press("Save");
  const again = f.careContacts.mock.calls[1][0];
  expect(again.expected_revision).toBe(4);
  expect(again.people.entries.map((one: any) => [one.id, one.note])).toEqual([["doctor", "Office hours"], ["doctor-after-hours", "Emergencies"], ["delivery", "Where you plan to deliver"], ["tita", null]]);
  expect(again.people.call_sheet).toEqual(["doctor"]);
});

const values = () => view.root.findAll((n) => String(n.type) === "Field").map((n) => n.props.value);
const personal = (people: object) => ({ ...f.boot, spaces: [], care_contacts: { space_id: null, epoch: null, revision: 0, shared: false, contacts: {}, people } });

it("after leaving the family, none of its numbers or notes show, and the draft is gone from this phone", async () => {
  await type("When to call", 1, "Only if bleeding");
  await act(async () => view.unmount());
  expect(f.people.people.entries[1].note).toBe("Only if bleeding");
  // The phone sees she's left: the family's rows go, and so does every draft for its contacts.
  const left = withoutFamily({ version: 1, bootstrap: f.boot, drafts: {}, records: [], imports: [], outbox: [], peopleDraft: f.people } as any, "f", () => "u");
  expect(left.peopleDraft).toBeUndefined();
  f.boot = personal({ entries: [], call_sheet: [] }); f.people = left.peopleDraft;
  await act(async () => { view = create(<ProfileDetails />); });
  const shown = JSON.stringify(values());
  for (const secret of ["671-555-0100", "671-555-0199", "671-555-0103", "Only if bleeding", "Office hours"]) expect(shown).not.toContain(secret);
  expect(f.people).toBeUndefined();
});

it("doesn't show or keep a family draft still on the phone once she saves somewhere else", async () => {
  await type("When to call", 1, "Only if bleeding");
  await act(async () => view.unmount());
  f.boot = personal({ entries: [], call_sheet: [] });
  await act(async () => { view = create(<ProfileDetails />); });
  expect(JSON.stringify(values())).not.toContain("Only if bleeding");
  await act(async () => view.unmount());
  expect(f.people).toBeUndefined();
  await act(async () => { view = create(<ProfileDetails />); });
});

it("saves her name and an unrelated change with someone on the list an older build emptied", async () => {
  f.boot = { ...f.boot, care_contacts: care(3, { entries: [{ id: "doctor", note: "Clinic", call: true, role: "doctor" }, hospital], call_sheet: ["doctor"] }) };
  await act(async () => view.unmount());
  await act(async () => { view = create(<ProfileDetails />); });
  await type("Your name", 0, "Leon S");
  await type("When to call", 1, "Where we’re delivering");
  f.careContacts.mockImplementation(async (body: any) => care(4, body.people));
  await press("Save");
  expect(notice()).toEqual([]);
  expect(f.careContacts.mock.calls[0][0].people.entries[0]).toEqual({ id: "doctor", name: null, phone: null, note: "Clinic", call: true });
  expect(f.profile).toHaveBeenCalledWith(expect.objectContaining({ display_name: "Leon S" }), 2);
});

it("keeps the changes on this phone and sends nothing once the API no longer keeps a list or the record moved", async () => {
  await type("When to call", 1, "Emergencies");
  f.latest = { ...f.boot, care_contacts: { space_id: "f", epoch: "e1", revision: 3, shared: true, contacts: {} } };
  await press("Save");
  expect(f.careContacts).not.toHaveBeenCalled();
  expect(notice()[0]).toMatch(/Can’t save the people to call right now/);
  expect(fields("When to call")[1].props.value).toBe("Emergencies");
  f.latest = { ...f.boot, care_contacts: care(0, f.boot.care_contacts.people), spaces: [] };
  f.latest.care_contacts = { ...f.latest.care_contacts, space_id: null, epoch: null, shared: false };
  await press("Save");
  expect(f.careContacts).not.toHaveBeenCalled();
});
