import React from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
const f = vi.hoisted(() => {
  class ContactsChanged extends Error { constructor(readonly current: any) { super("These numbers were just changed on another phone."); } }
  class ApiError extends Error { constructor(message: string, readonly status: number) { super(message); } }
  return { boot: {} as any, latest: undefined as any, people: undefined as any, contact: undefined as any, doctors: undefined as any, commitError: undefined as Error | undefined, params: {} as { doctor?: string }, profile: vi.fn(), careContacts: vi.fn(), child: vi.fn(), refresh: vi.fn(async () => undefined),
    toast: vi.fn(), back: vi.fn(), ContactsChanged, ApiError };
});
vi.mock("react-native", () => ({ View: "View", useWindowDimensions: () => ({ fontScale: 1 }) }));
vi.mock("expo-router", () => ({ router: { back: f.back }, useLocalSearchParams: () => f.params }));
vi.mock("expo-crypto", () => ({ randomUUID: () => "new-person" }));
vi.mock("@/components/disclosure", () => ({ Disclosure: "Disclosure" }));
vi.mock("@/lib/context", () => ({ useBaby: () => ({ state: { bootstrap: f.boot, peopleDraft: f.people, contactDraft: f.contact, doctorDrafts: f.doctors }, latest: () => ({ bootstrap: f.latest ?? f.boot, contactDraft: f.contact, doctorDrafts: f.doctors }),
  api: { profile: f.profile, careContacts: f.careContacts, child: f.child }, refresh: f.refresh,
  commit: async (change: (s: any) => any) => { if (f.commitError) { const e = f.commitError; f.commitError = undefined; throw e; } const next = change({ bootstrap: f.boot, peopleDraft: f.people, contactDraft: f.contact, doctorDrafts: f.doctors }); f.boot = next.bootstrap; f.people = next.peopleDraft; f.contact = next.contactDraft; f.doctors = next.doctorDrafts; } }) }));
vi.mock("./api", () => ({ ContactsChanged: f.ContactsChanged, ApiError: f.ApiError }));
vi.mock("@/lib/models", () => import("./models"));
vi.mock("@/lib/timing", () => import("./timing"));
vi.mock("@/components/ui", () => ({ Button: "Button", Card: "Card", Choice: "Choice", Copy: "Copy", Field: "Field", Notice: "Notice",
  Screen: ({ children, footer }: { children: unknown; footer: unknown }) => [children, footer], useToast: () => f.toast }));
import PeopleScreen from "../app/people";
import { OfflineAccount, type OfflineSession } from "./offline-account";
const reloadSaves = new Set<() => Promise<unknown>>();
const offlineSession: OfflineSession = { account: { instance: "i", userId: "u", sessionId: "s" }, end: async () => {}, settles: () => () => {},
  flushes: (save) => { reloadSaves.add(save); return () => { reloadSaves.delete(save); }; } };

import { withoutFamily } from "./outbox";
import { applyChanges } from "./changes";
import { callLines, callSheetLines, purgeEndedFamilies, summaryDoctor } from "./contacts";
import { sanitizeFamilyAccess } from "./family-access";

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
// What she's told: a problem with Save in a toast (#1009), newest first, then a clash's line beside its box.
const notice = () => [...f.toast.mock.calls.map(([words]) => words).filter((words) => words !== "People to call are saved.").reverse(),
  ...view.root.findAll((n) => String(n.type) === "Notice").map((n) => n.props.children)];
beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  f.boot = { generation: 2, active: true, profile: { display_name: "Leon", timezone: "Pacific/Guam", ai_consent: true }, children: [{ id: "e", name: "Noa", due_date: "2030-01-01" }],
    spaces: [{ id: "f", kind: "family", role: "parent" }], contacts: {}, care_contacts: care(3, { entries: [clinic, late, hospital], call_sheet: ["doctor", "doctor-after-hours"] }) };
  f.latest = undefined; f.people = undefined; f.contact = undefined; f.doctors = undefined; f.commitError = undefined; f.params = {}; f.child.mockReset(); f.refresh.mockClear();
  f.profile.mockReset().mockResolvedValue(f.boot.profile); f.careContacts.mockReset(); f.toast.mockClear(); f.back.mockClear();
  await act(async () => { view = create(<PeopleScreen />); });
});
afterEach(async () => { await act(async () => view.unmount()); vi.unstubAllGlobals(); });

it("shows the baby's doctor card first, then the list, with no doctor or delivery boxes of its own, saying which an older build shows", () => {
  expect(view.root.findAll((n) => String(n.type) === "Field").map((n) => n.props.label)).toEqual(["Doctor’s name", "Office phone", "After hours or emergency (optional)", "Name", "Phone", "When to call", "Name", "Phone", "When to call", "Name", "Phone", "When to call"]);
  // Marked as the baby's doctor, in a card like the people's, with no separate "Baby's doctor" form (#909 Q7).
  const card = view.root.findAll((n) => String(n.type) === "Card")[0];
  expect(card.findAll((n) => String(n.type) === "Copy")[0].props.children).toBe("Noa’s doctor");
  expect(view.root.findAll((n) => String(n.type) === "Copy").map((n) => n.props.children)).not.toContain("Baby’s doctor");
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
const personal = (people: object) => ({ ...f.boot, personal_space_id: "p", spaces: [{ id: "p", kind: "personal", role: "parent", generation: 2, access_version: 1 }], care_contacts: { space_id: null, epoch: null, revision: 0, shared: false, contacts: {}, people } });

it("after leaving the family, none of its numbers or notes show, and the draft is gone from this phone", async () => {
  await type("When to call", 1, "Only if bleeding");
  await act(async () => view.unmount());
  expect(f.people.people.entries[1].note).toBe("Only if bleeding");
  // The phone sees she's left: the family's rows go, and so does every draft for its contacts.
  const left = withoutFamily({ version: 1, bootstrap: f.boot, drafts: {}, records: [], imports: [], outbox: [], peopleDraft: f.people } as any, "f", () => "u");
  expect(left.peopleDraft).toBeUndefined();
  f.boot = personal({ entries: [], call_sheet: [] }); f.people = left.peopleDraft;
  await act(async () => { view = create(<PeopleScreen />); });
  const shown = JSON.stringify(values());
  for (const secret of ["671-555-0100", "671-555-0199", "671-555-0103", "Only if bleeding", "Office hours"]) expect(shown).not.toContain(secret);
  expect(f.people).toBeUndefined();
});

const device = (extra: object = {}) => ({ version: 1, bootstrap: f.boot, drafts: {}, records: [], imports: [], outbox: [], peopleDraft: f.people, ...extra }) as any;
const familySecrets = ["671-555-0100", "671-555-0199", "671-555-0103", "Only if bleeding", "Office hours", "Guam Memorial", "Dr. Sheih"];
const showsNothingOfTheFamily = async () => {
  for (const line of [...callLines(f.boot, new Date()), ...callSheetLines(f.boot, new Date())]) for (const secret of familySecrets) expect(JSON.stringify(line)).not.toContain(secret);
  await act(async () => { view = create(<PeopleScreen />); });
  const shown = JSON.stringify(values());
  for (const secret of familySecrets) expect(shown).not.toContain(secret);
};

it("once /changes says the family's gone, Help, the call sheet and Profile show nothing of it", async () => {
  await type("When to call", 1, "Only if bleeding");
  await act(async () => view.unmount());
  const { state } = applyChanges(device({ contactDraft: { generation: 2, to: { kind: "family", space_id: "f", epoch: "e1", revision: 3 }, edits: { doctor: { phone: "671-555-0111" } } } }),
    { spaces: [], cursor: {}, has_more: false, removed_space_ids: ["f"] }, () => "u");
  expect(state.bootstrap!.care_contacts).toBeUndefined();
  expect(state.bootstrap!.spaces).toEqual([]);
  expect(state.peopleDraft).toBeUndefined();
  expect(state.contactDraft).toBeUndefined();
  f.boot = state.bootstrap; f.people = state.peopleDraft;
  await showsNothingOfTheFamily();
});

it("made a caregiver in the same family: both drafts go, and nothing of the family's shows", async () => {
  await type("When to call", 1, "Only if bleeding");
  await act(async () => view.unmount());
  // The next bootstrap, merged: same family id, now as a caregiver, with her own (empty) record.
  const merged = purgeEndedFamilies(device({ bootstrap: { ...personal({ entries: [], call_sheet: [] }), spaces: [{ id: "f", kind: "family", role: "caregiver" }] },
    contactDraft: { generation: 2, to: { kind: "family", space_id: "f", epoch: "e1", revision: 3 }, edits: { doctor: { phone: "671-555-0111" } } } }));
  expect(merged.peopleDraft).toBeUndefined();
  expect(merged.contactDraft).toBeUndefined();
  f.boot = merged.bootstrap; f.people = undefined;
  await showsNothingOfTheFamily();
});

it("with her membership inactive and a parent's place still listed, nothing of the family's is held or shown", async () => {
  await type("When to call", 1, "Only if bleeding");
  await act(async () => view.unmount());
  const erased = purgeEndedFamilies(device({ bootstrap: { ...f.boot, active: false } }));
  expect(erased.peopleDraft).toBeUndefined();
  expect(erased.bootstrap!.care_contacts).toBeUndefined();
  f.boot = erased.bootstrap; f.people = erased.peopleDraft;
  await showsNothingOfTheFamily();
});

it("the same family id at a new generation is another family: the draft isn't shown and goes", async () => {
  await act(async () => view.unmount());
  f.boot = { ...f.boot, spaces: [{ id: "f", kind: "family", role: "parent", generation: 1 }] };
  await act(async () => { view = create(<PeopleScreen />); });
  await type("When to call", 1, "Only if bleeding");
  await act(async () => view.unmount());
  expect(f.people.to.space_generation).toBe(1);
  f.boot = { ...f.boot, spaces: [{ id: "f", kind: "family", role: "parent", generation: 2 }] };
  await act(async () => { view = create(<PeopleScreen />); });
  expect(JSON.stringify(values())).not.toContain("Only if bleeding");
  await act(async () => view.unmount());
  expect(f.people).toBeUndefined();
  await act(async () => { view = create(<PeopleScreen />); });
});

it("a save that answers after she's left reinstalls nothing of the family's", async () => {
  await type("When to call", 1, "Only if bleeding");
  f.careContacts.mockImplementation(async (body: any) => {
    // She's removed while it's on its way: the phone purges the family.
    const left = withoutFamily(device(), "f", () => "u");
    f.boot = left.bootstrap; f.people = left.peopleDraft;
    return care(4, body.people);
  });
  await press("Save");
  expect(f.boot.care_contacts).toBeUndefined();
  expect(f.people).toBeUndefined();
  await act(async () => view.unmount());
  expect(f.people).toBeUndefined();
});

it("a 409 that answers after she's left reinstalls nothing of the family's", async () => {
  await type("When to call", 1, "Only if bleeding");
  f.careContacts.mockImplementation(async () => {
    const left = withoutFamily(device(), "f", () => "u");
    f.boot = left.bootstrap; f.people = left.peopleDraft;
    throw new f.ContactsChanged(care(4, { entries: [clinic, late, hospital], call_sheet: [] }));
  });
  await press("Save");
  expect(f.boot.care_contacts).toBeUndefined();
  expect(f.people).toBeUndefined();
  await act(async () => view.unmount());
  expect(f.people).toBeUndefined();
});

it("doesn't show or keep a family draft still on the phone once she saves somewhere else", async () => {
  await type("When to call", 1, "Only if bleeding");
  await act(async () => view.unmount());
  f.boot = personal({ entries: [], call_sheet: [] });
  await act(async () => { view = create(<PeopleScreen />); });
  expect(JSON.stringify(values())).not.toContain("Only if bleeding");
  await act(async () => view.unmount());
  expect(f.people).toBeUndefined();
  await act(async () => { view = create(<PeopleScreen />); });
});

it("saves an unrelated change with someone on the list an older build emptied, and nothing of her profile", async () => {
  f.boot = { ...f.boot, care_contacts: care(3, { entries: [{ id: "doctor", note: "Clinic", call: true, role: "doctor" }, hospital], call_sheet: ["doctor"] }) };
  await act(async () => view.unmount());
  await act(async () => { view = create(<PeopleScreen />); });
  await type("When to call", 1, "Where we’re delivering");
  f.careContacts.mockImplementation(async (body: any) => care(4, body.people));
  await press("Save");
  expect(notice()).toEqual([]);
  expect(f.careContacts.mock.calls[0][0].people.entries[0]).toEqual({ id: "doctor", name: null, phone: null, note: "Clinic", call: false });
  expect(f.profile).not.toHaveBeenCalled();
  expect(f.toast).toHaveBeenCalledWith("People to call are saved.");
});

it("keeps a list change made while the list was saving, asks her to save again, and doesn't close", async () => {
  await type("When to call", 0, "Not sure if it’s time");
  let release!: () => void, saving!: Promise<unknown>;
  f.careContacts.mockImplementation((body: any) => new Promise((resolve) => { release = () => resolve(care(4, body.people)); }));
  await act(async () => { saving = Promise.resolve(view.root.findAll((n) => String(n.type) === "Button" && n.props.title === "Save")[0].props.onPress()); });
  await vi.waitFor(() => expect(f.careContacts).toHaveBeenCalled());
  await type("When to call", 1, "Only if bleeding");
  await act(async () => { release(); await saving; });
  expect(notice()[0]).toMatch(/What you changed while it was saving is kept here. Tap Save again/);
  expect(f.back).not.toHaveBeenCalled();
  expect(f.people.people.entries[1].note).toBe("Only if bleeding");
});

it("closes without a save or a toast when nothing changed", async () => {
  await press("Save");
  expect(f.careContacts).not.toHaveBeenCalled();
  expect(f.toast).not.toHaveBeenCalled();
  expect(f.back).toHaveBeenCalled();
});

it("leaves a doctor or delivery draft an older build kept on this phone as it is, and never sends it", async () => {
  await act(async () => view.unmount());
  const older = { generation: 2, to: { kind: "family", space_id: "f", epoch: "e1", revision: 3 }, base: {}, edits: { doctor: { after_hours_phone: "671-555-0188" } } };
  f.contact = older;
  await act(async () => { view = create(<PeopleScreen />); });
  await type("When to call", 1, "Emergencies");
  f.careContacts.mockImplementation(async (body: any) => care(4, body.people));
  await press("Save");
  expect(f.careContacts.mock.calls.map(([body]) => Object.keys(body).filter((key) => key === "people" || key === "doctor"))).toEqual([["people"]]);
  expect(f.contact).toEqual(older);
});

it("names each person on the call sheet's buttons the same way they're shown", async () => {
  await act(async () => view.unmount());
  f.boot = { ...f.boot, care_contacts: care(3, { entries: [{ id: "doctor", note: "Clinic", call: true, role: "doctor" }, hospital], call_sheet: ["delivery", "doctor"] }) };
  await act(async () => { view = create(<PeopleScreen />); });
  const labels = view.root.findAll((n) => String(n.type) === "Button").map((n) => n.props.accessibilityLabel);
  expect(labels).toEqual(expect.arrayContaining(["Call Person 1 earlier", "Call Person 1 later", "Call Guam Memorial earlier"]));
  expect(labels).not.toContain("Call Person 2 earlier");
});

it("a save answering after a newer list arrived doesn't put the older one back", async () => {
  await type("When to call", 1, "Emergencies");
  f.careContacts.mockImplementation(async (body: any) => {
    // A refresh brings revision 6 from another phone while this save is out.
    f.boot = { ...f.boot, care_contacts: care(6, { entries: [clinic, late, hospital, { id: "tita", name: "Tita", call: false }], call_sheet: ["doctor"] }) };
    return care(4, body.people);
  });
  await press("Save");
  expect(f.boot.care_contacts.revision).toBe(6);
  expect(f.boot.care_contacts.people.entries.map((one: any) => one.id)).toContain("tita");
});

it("a 409 pointing at her own record while she's still a parent keeps the family's list draft, unsent there", async () => {
  await type("When to call", 1, "Emergencies");
  f.careContacts.mockRejectedValueOnce(new f.ContactsChanged({ space_id: null, epoch: null, revision: 0, shared: false, contacts: {}, people: { entries: [], call_sheet: [] }, seed: "own" }));
  await press("Save");
  expect(notice()[0]).toMatch(/Can’t save the people to call right now/);
  expect(f.careContacts).toHaveBeenCalledTimes(1);
  expect(f.careContacts.mock.calls[0][0].space_id).toBe("f");
  await act(async () => view.unmount());
  expect(f.people.people.entries[1].note).toBe("Emergencies");
  expect(f.people.to.space_id).toBe("f");
  // Bootstrap gives her own record back while she's still a parent there: held, not shown.
  f.boot = { ...f.boot, care_contacts: { space_id: null, epoch: null, revision: 0, shared: false, contacts: {}, people: { entries: [], call_sheet: [] }, seed: "own" } };
  await act(async () => { view = create(<PeopleScreen />); });
  expect(JSON.stringify(values())).not.toContain("Emergencies");
  await act(async () => view.unmount());
  expect(f.people?.to.space_id).toBe("f");
  await act(async () => { view = create(<PeopleScreen />); });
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

describe("each baby's doctor, kept on the baby", () => {
  const kai = { id: "k", name: "Kai", revision: 4, birth_date: "2026-11-01", space_id: "f", details: { sex: "boy" } };
  const reopen = async () => { await act(async () => view.unmount()); await act(async () => { view = create(<PeopleScreen />); }); };
  beforeEach(async () => {
    f.boot = { ...f.boot, children: [kai] };
    f.child.mockImplementation(async (write: any) => ({ ...kai, revision: kai.revision + 1, details: { ...kai.details, ...write.details } }));
    await reopen();
  });
  it("saves only details.doctor, through the baby's own update, and caregiver Help and the summary read it", async () => {
    await type("Doctor’s name", 0, "Dr. Lee");
    await type("Office phone", 0, "671-555-0102");
    await press("Save");
    expect(f.careContacts).not.toHaveBeenCalled();
    expect(f.child).toHaveBeenCalledTimes(1);
    const [write, fence] = f.child.mock.calls[0];
    expect(write).toEqual({ id: "k", details: { doctor: { name: "Dr. Lee", phone: "671-555-0102" } }, revision: 4 });
    expect(fence).toBeDefined();
    const saved = f.boot.children[0];
    expect(saved.details).toEqual({ sex: "boy", doctor: { name: "Dr. Lee", phone: "671-555-0102" } });
    expect(f.toast).toHaveBeenCalledWith("People to call are saved.");
    expect(f.back).toHaveBeenCalled();
    // A caregiver in Kai's family: Help has the doctor, and so does the summary's page.
    const caregiver = { ...f.boot, spaces: [{ id: "p", kind: "personal" }, { id: "f", kind: "family", role: "caregiver" }], personal_space_id: "p", care_contacts: undefined };
    expect(callLines(caregiver, new Date(2026, 11, 6)).map((line) => [line.heading, line.contact.phone])).toEqual([["Kai’s doctor", "671-555-0102"]]);
    expect(summaryDoctor(saved, caregiver, new Date(2026, 11, 6))).toEqual({ name: "Dr. Lee", phone: "671-555-0102" });
  });
  it("won't save a doctor's number that can't be dialled, and sends nothing", async () => {
    await type("Office phone", 0, "soon");
    await press("Save");
    expect(f.child).not.toHaveBeenCalled();
    expect(notice()[0]).toMatch(/digits/);
  });
  it("says a problem with Save in a toast, so nothing appears above Save or pushes it down (#1009)", async () => {
    await type("Office phone", 0, "soon");
    await press("Save");
    expect(f.toast.mock.calls.at(-1)![0]).toMatch(/digits/);
    expect(view.root.findAll((n) => String(n.type) === "Notice")).toHaveLength(0);
  });
  it("keeps an after-hours number with the baby's doctor, for the fever line to call first (#893)", async () => {
    await type("Office phone", 0, "671-555-0102");
    await type("After hours or emergency (optional)", 0, "671-555-0911");
    await press("Save");
    expect(f.child.mock.calls[0][0]).toEqual({ id: "k", details: { doctor: { phone: "671-555-0102", after_hours_phone: "671-555-0911" } }, revision: 4 });
    expect(f.boot.children[0].details.doctor).toEqual({ phone: "671-555-0102", after_hours_phone: "671-555-0911" });
    expect(f.back).toHaveBeenCalled();
  });
  it("says so when an API from before #893 keeps the office number and drops the after-hours one, keeping what she typed", async () => {
    f.child.mockImplementation(async (write: any) => ({ ...kai, revision: 5, details: { ...kai.details, doctor: { phone: write.details.doctor.phone } } }));
    await type("Office phone", 0, "671-555-0102");
    await type("After hours or emergency (optional)", 0, "671-555-0911");
    await press("Save");
    expect(f.toast.mock.calls.at(-1)![0]).toBe("Kai’s doctor is saved, but not the after-hours number: Håfa needs an update before it can keep one. It’s still in its box.");
    expect(fields("After hours or emergency (optional)")[0].props.value).toBe("671-555-0911");
    expect(fields("Office phone")[0].props.value).toBe("671-555-0102");
    expect(f.back).not.toHaveBeenCalled();
  });
  it("never says an office number was saved when she gave only an after-hours one", async () => {
    f.child.mockImplementation(async () => ({ ...kai, revision: 5, details: { ...kai.details } }));
    await type("After hours or emergency (optional)", 0, "671-555-0911");
    await press("Save");
    expect(f.toast.mock.calls.at(-1)![0]).toBe("Kai’s after-hours number isn’t saved: Håfa needs an update before it can keep one. It’s still in its box.");
    expect(fields("After hours or emergency (optional)")[0].props.value).toBe("671-555-0911");
  });
  it("still saves the next baby's doctor after an older API drops one baby's after-hours number", async () => {
    const mia = { ...kai, id: "m", name: "Mia" };
    f.boot = { ...f.boot, children: [kai, mia] };
    f.child.mockImplementation(async (write: any) => ({ ...(write.id === "k" ? kai : mia), revision: 5, details: { doctor: { phone: write.details.doctor.phone } } }));
    await reopen();
    await type("Office phone", 0, "671-555-0102");
    await type("After hours or emergency (optional)", 0, "671-555-0911");
    await type("Office phone", 1, "671-555-0103");
    await press("Save");
    expect(f.child.mock.calls.map(([write]: any[]) => write.id)).toEqual(["k", "m"]);
    expect(f.toast.mock.calls.at(-1)![0]).toMatch(/^Kai’s doctor is saved, but not the after-hours number/);
  });
  it("clears a saved after-hours number with an explicit null, since the API keeps one a save leaves out (#893)", async () => {
    // As the live API answers: an after-hours number it was sent stays, and one left out stays too.
    f.boot = { ...f.boot, children: [{ ...kai, details: { ...kai.details, doctor: { name: "Dr. Lee", phone: "671-555-0102", after_hours_phone: "671-555-0911" } } }] };
    await reopen();
    expect(fields("After hours or emergency (optional)")[0].props.value).toBe("671-555-0911");
    await type("After hours or emergency (optional)", 0, "");
    await press("Save");
    expect(f.child.mock.calls[0][0]).toEqual({ id: "k", details: { doctor: { name: "Dr. Lee", phone: "671-555-0102", after_hours_phone: null } }, revision: 4 });
    expect(f.back).toHaveBeenCalled();
  });
  it("on the live API, keeps an after-hours number with no older-API note", async () => {
    await type("Office phone", 0, "671-555-0102");
    await type("After hours or emergency (optional)", 0, "671-555-0911");
    await press("Save");
    expect(f.toast.mock.calls.map(([words]: string[]) => words)).toEqual(["People to call are saved."]);
    expect(f.back).toHaveBeenCalled();
  });
  it("won't save an after-hours number that can't be dialled", async () => {
    await type("After hours or emergency (optional)", 0, "later");
    await press("Save");
    expect(f.child).not.toHaveBeenCalled();
    expect(notice()[0]).toMatch(/after-hours number doesn’t look right/);
  });
  it("re-reads the profile when another phone changed it, keeping what she typed", async () => {
    f.child.mockRejectedValueOnce(new f.ApiError("changed", 409));
    await type("Doctor’s name", 0, "Dr. Lee");
    await press("Save");
    expect(notice()[0]).toMatch(/Kai’s profile just changed on another phone/);
    expect(f.refresh).toHaveBeenCalled();
    expect(fields("Doctor’s name")[0].props.value).toBe("Dr. Lee");
    expect(f.back).not.toHaveBeenCalled();
  });
  it("opened for a baby's doctor, puts it first and in focus", async () => {
    f.params = { doctor: "k" };
    await reopen();
    const labels = view.root.findAll((n) => String(n.type) === "Field").map((n) => n.props.label);
    expect(labels[0]).toBe("Doctor’s name");
    expect(fields("Doctor’s name")[0].props.autoFocus).toBe(true);
  });
  const withDoctor = (doctor: object, revision = 5) => { f.boot = { ...f.boot, children: [{ ...kai, revision, details: { ...kai.details, doctor } }] }; };
  const redraw = () => act(async () => { view.update(<PeopleScreen />); });
  it("a name-only edit sends the newest number another phone saved meanwhile, never the one she saw", async () => {
    withDoctor({ name: "Dr. Lee", phone: "671-555-0102" }, 4);
    await redraw();
    await type("Doctor’s name", 0, "Dr. Lee Cruz");
    // The other parent's new number arrives in a refresh while she's typing.
    withDoctor({ name: "Dr. Lee", phone: "671-555-0199" });
    await redraw();
    expect(fields("Office phone")[0].props.value).toBe("671-555-0199");
    await press("Save");
    expect(f.child.mock.calls.at(-1)![0]).toEqual({ id: "k", details: { doctor: { name: "Dr. Lee Cruz", phone: "671-555-0199" } }, revision: 5 });
  });
  it("after a 409 and the reload it asks for, Save sends her name over the newest number", async () => {
    withDoctor({ name: "Dr. Lee", phone: "671-555-0102" }, 4);
    await redraw();
    await type("Doctor’s name", 0, "Dr. Lee Cruz");
    f.child.mockRejectedValueOnce(new f.ApiError("changed", 409));
    f.refresh.mockImplementationOnce(async () => { withDoctor({ name: "Dr. Lee", phone: "671-555-0199" }); });
    await press("Save");
    expect(notice()[0]).toMatch(/Kai’s profile just changed on another phone/);
    await redraw();
    expect(fields("Doctor’s name")[0].props.value).toBe("Dr. Lee Cruz");
    expect(fields("Office phone")[0].props.value).toBe("671-555-0199");
    await press("Save");
    expect(f.child).toHaveBeenCalledTimes(2);
    expect(f.child.mock.calls[1][0]).toEqual({ id: "k", details: { doctor: { name: "Dr. Lee Cruz", phone: "671-555-0199" } }, revision: 5 });
  });
  it("when both phones changed the number, shows theirs beside hers and sends nothing until she picks", async () => {
    withDoctor({ name: "Dr. Lee", phone: "671-555-0102" }, 4);
    await redraw();
    await type("Office phone", 0, "671-555-0150");
    withDoctor({ name: "Dr. Lee", phone: "671-555-0199" });
    await redraw();
    expect(notice()).toContain("Changed on another phone to 671-555-0199. Yours is 671-555-0150. Which should stay?");
    expect(fields("Office phone")[0].props.value).toBe("671-555-0150");
    await press("Save");
    expect(f.child).not.toHaveBeenCalled();
    expect(notice()).toContain("Kai’s doctor changed on another phone. Choose which to keep, then save.");
    await press("Keep your Kai’s office phone");
    expect(notice().some((one: string) => String(one).startsWith("Changed on another phone"))).toBe(false);
    await press("Save");
    expect(f.child.mock.calls[0][0]).toEqual({ id: "k", details: { doctor: { name: "Dr. Lee", phone: "671-555-0150" } }, revision: 5 });
  });
  it("taking the other phone's number drops her edit of it, leaving nothing to send", async () => {
    withDoctor({ name: "Dr. Lee", phone: "671-555-0102" }, 4);
    await redraw();
    await type("Office phone", 0, "671-555-0150");
    withDoctor({ name: "Dr. Lee", phone: "671-555-0199" });
    await redraw();
    await press("Use the newer Kai’s office phone");
    expect(fields("Office phone")[0].props.value).toBe("671-555-0199");
    await press("Save");
    expect(f.child).not.toHaveBeenCalled();
    expect(f.back).toHaveBeenCalled();
  });
  it("holds the doctor boxes still while Save is on its way, so nothing typed then is lost", async () => {
    let release!: () => void, saving!: Promise<unknown>;
    f.child.mockImplementationOnce((write: any) => new Promise((resolve) => { release = () => resolve({ ...kai, revision: 5, details: { ...kai.details, ...write.details } }); }));
    await type("Doctor’s name", 0, "Dr. Lee");
    expect(fields("Doctor’s name")[0].props.disabled).toBe(false);
    await act(async () => { saving = Promise.resolve(view.root.findAll((n) => String(n.type) === "Button" && n.props.title === "Save")[0].props.onPress()); });
    await vi.waitFor(() => expect(f.child).toHaveBeenCalled());
    expect(fields("Doctor’s name")[0].props.disabled).toBe(true);
    expect(fields("Office phone")[0].props.disabled).toBe(true);
    await act(async () => { release(); await saving; });
    expect(fields("Doctor’s name")[0].props.disabled).toBe(false);
  });
  it("opened for the second of two babies, puts that baby's card first and the other after", async () => {
    const mia = { id: "m", name: "Mia", revision: 2, birth_date: "2026-11-01", space_id: "f", details: {} };
    f.boot = { ...f.boot, children: [mia, kai] };
    f.params = { doctor: "k" };
    await reopen();
    const cards = view.root.findAll((n) => String(n.type) === "Card" && n.findAll((m) => String(m.type) === "Field" && m.props.label === "Doctor’s name").length > 0);
    expect(cards.map((card) => card.findAll((m) => String(m.type) === "Copy")[0].props.children)).toEqual(["Kai’s doctor", "Mia’s doctor"]);
    expect(fields("Doctor’s name").map((n) => n.props.autoFocus)).toEqual([true, false]);
    f.params = {};
    await reopen();
    expect(view.root.findAll((n) => String(n.type) === "Card" && n.findAll((m) => String(m.type) === "Field" && m.props.label === "Doctor’s name").length > 0)
      .map((card) => card.findAll((m) => String(m.type) === "Copy")[0].props.children)).toEqual(["Mia’s doctor", "Kai’s doctor"]);
  });
  const saveButton = () => view.root.findAll((n) => String(n.type) === "Button" && n.props.title === "Save")[0];
  it("keeps Save held after a 409 until the newest copy has loaded, so no second request goes out", async () => {
    let loaded!: () => void, saving!: Promise<unknown>;
    f.child.mockRejectedValueOnce(new f.ApiError("changed", 409));
    // The other parent added only a number, so nothing she typed clashes.
    f.refresh.mockImplementationOnce(() => new Promise<undefined>((resolve) => { loaded = () => { withDoctor({ phone: "671-555-0199" }); resolve(undefined); }; }));
    await type("Doctor’s name", 0, "Dr. Lee Cruz");
    await act(async () => { saving = Promise.resolve(saveButton().props.onPress()); });
    await vi.waitFor(() => expect(f.refresh).toHaveBeenCalled());
    expect(saveButton().props.busy).toBe(true);
    expect(fields("Doctor’s name")[0].props.disabled).toBe(true);
    await act(async () => { await saveButton().props.onPress(); });
    expect(f.child).toHaveBeenCalledTimes(1);
    await act(async () => { loaded(); await saving; });
    await redraw();
    expect(saveButton().props.busy).toBe(false);
    expect(notice()[0]).toMatch(/Kai’s profile just changed on another phone/);
    expect(fields("Office phone")[0].props.value).toBe("671-555-0199");
  });
  it("says to try again when the newest copy can't load after a 409, keeping her typing", async () => {
    f.child.mockRejectedValueOnce(new f.ApiError("changed", 409));
    f.refresh.mockRejectedValueOnce(new Error("offline"));
    await type("Doctor’s name", 0, "Dr. Lee Cruz");
    await press("Save");
    expect(notice()[0]).toMatch(/the newest copy couldn’t load\. Your typing is kept\. Try Save again/);
    expect(fields("Doctor’s name")[0].props.value).toBe("Dr. Lee Cruz");
    expect(saveButton().props.busy).toBe(false);
  });
  it("a save's answer arriving after a refresh with a newer revision leaves the newer baby in place", async () => {
    withDoctor({ name: "Dr. Lee", phone: "671-555-0102" }, 4);
    await redraw();
    let answer!: () => void, saving!: Promise<unknown>;
    f.child.mockImplementationOnce((write: any) => new Promise((resolve) => { answer = () => resolve({ ...kai, revision: 5, details: { ...kai.details, ...write.details } }); }));
    await type("Doctor’s name", 0, "Dr. Lee Cruz");
    await act(async () => { saving = Promise.resolve(saveButton().props.onPress()); });
    await vi.waitFor(() => expect(f.child).toHaveBeenCalled());
    // The other parent saved after her: a refresh brings revision 6 with their number before her answer lands.
    withDoctor({ name: "Dr. Lee Cruz", phone: "671-555-0199" }, 6);
    await act(async () => { answer(); await saving; });
    expect(f.boot.children[0].revision).toBe(6);
    expect(f.boot.children[0].details.doctor).toEqual({ name: "Dr. Lee Cruz", phone: "671-555-0199" });
  });
  it("a save's answer for a baby now in another space, or another generation of it, isn't put over what's held", async () => {
    let answer!: () => void, saving!: Promise<unknown>;
    f.child.mockImplementationOnce(() => new Promise((resolve) => { answer = () => resolve({ ...kai, revision: 9, details: { doctor: { name: "Dr. Lee" } } }); }));
    await type("Doctor’s name", 0, "Dr. Lee");
    await act(async () => { saving = Promise.resolve(saveButton().props.onPress()); });
    await vi.waitFor(() => expect(f.child).toHaveBeenCalled());
    f.boot = { ...f.boot, children: [{ ...kai, space_id: "p", revision: 1 }] };
    await act(async () => { answer(); await saving; });
    expect(f.boot.children[0]).toEqual({ ...kai, space_id: "p", revision: 1 });
  });
  it("gives a caregiver no doctor boxes, as the baby's profile doesn't", async () => {
    f.boot = { ...f.boot, spaces: [{ id: "p", kind: "personal" }, { id: "f", kind: "family", role: "caregiver" }], personal_space_id: "p" };
    await reopen();
    expect(fields("Doctor’s name")).toHaveLength(0);
  });
  it("keeps the doctor draft per baby across Back and reopen, and clears it on Save", async () => {
    const mia = { id: "m", name: "Mia", revision: 2, birth_date: "2026-11-01", space_id: "f", details: {} };
    f.boot = { ...f.boot, children: [mia, kai] };
    f.child.mockImplementation(async (write: any) => {
      const target = write.id === "m" ? mia : kai;
      return { ...target, revision: target.revision + 1, details: { ...target.details, ...write.details } };
    });
    await reopen();
    await type("Doctor’s name", 0, "Dr. Cruz");
    await type("Doctor’s name", 1, "Dr. Lee");
    await type("Office phone", 1, "671-555-0102");
    // Go Back immediately before Save: nothing sent, drafts persisted per baby.
    await act(async () => view.unmount());
    expect(f.child).not.toHaveBeenCalled();
    expect(f.doctors).toBeDefined();
    expect(Object.keys(f.doctors).sort()).toEqual(["k", "m"]);
    // Reopen: both babies' doctor drafts are restored.
    await act(async () => { view = create(<PeopleScreen />); });
    expect(fields("Doctor’s name").map((n) => n.props.value)).toEqual(["Dr. Cruz", "Dr. Lee"]);
    expect(fields("Office phone").map((n) => n.props.value)).toEqual(["", "671-555-0102"]);
    // Save clears the persisted drafts.
    await press("Save");
    expect(f.child).toHaveBeenCalledTimes(2);
    expect(f.doctors).toBeUndefined();
    expect(f.back).toHaveBeenCalled();
  });
  it("restored doctor draft keeps #919 per-field intent: name-only edit sends the newest phone saved meanwhile", async () => {
    withDoctor({ name: "Dr. Lee", phone: "671-555-0102" }, 4);
    await redraw();
    await type("Doctor’s name", 0, "Dr. Lee Cruz");
    await act(async () => view.unmount());
    // Another phone changes the office phone while she's away.
    withDoctor({ name: "Dr. Lee", phone: "671-555-0199" }, 5);
    await act(async () => { view = create(<PeopleScreen />); });
    expect(fields("Doctor’s name")[0].props.value).toBe("Dr. Lee Cruz");
    expect(fields("Office phone")[0].props.value).toBe("671-555-0199");
    await press("Save");
    expect(f.child).toHaveBeenCalledTimes(1);
    expect(f.child.mock.calls[0][0]).toEqual({ id: "k", details: { doctor: { name: "Dr. Lee Cruz", phone: "671-555-0199" } }, revision: 5 });
    expect(f.doctors).toBeUndefined();
  });
  it("restored doctor draft keeps #919 conflict prompt and clears persisted draft when discarded via Use theirs", async () => {
    withDoctor({ name: "Dr. Lee", phone: "671-555-0102" }, 4);
    await redraw();
    await type("Office phone", 0, "671-555-0150");
    await act(async () => view.unmount());
    // Another phone changes the same field while she's away.
    withDoctor({ name: "Dr. Lee", phone: "671-555-0199" }, 5);
    await act(async () => { view = create(<PeopleScreen />); });
    expect(notice()).toContain("Changed on another phone to 671-555-0199. Yours is 671-555-0150. Which should stay?");
    await press("Save");
    expect(f.child).not.toHaveBeenCalled();
    // Choosing Use theirs discards her edit and clears the persisted draft.
    await press("Use the newer Kai’s office phone");
    expect(fields("Office phone")[0].props.value).toBe("671-555-0199");
    await act(async () => view.unmount());
    expect(f.doctors).toBeUndefined();
    await act(async () => { view = create(<PeopleScreen />); });
    expect(fields("Office phone")[0].props.value).toBe("671-555-0199");
  });
  it("purges family doctor drafts on family loss via sanitizeFamilyAccess and withoutFamily, keeping personal baby drafts", async () => {
    const mine = { id: "p-kid", name: "Noa", revision: 1, birth_date: "2026-11-01", space_id: "p", details: {} };
    f.boot = { ...f.boot, personal_space_id: "p", spaces: [{ id: "p", kind: "personal", role: "parent", generation: 2 }, { id: "f", kind: "family", role: "parent", generation: 1 }], children: [mine, kai] };
    await reopen();
    await type("Doctor’s name", 0, "Dr. Own");
    await type("Doctor’s name", 1, "Dr. Family");
    await act(async () => view.unmount());
    expect(Object.keys(f.doctors).sort()).toEqual(["k", "p-kid"]);
    // sanitizeFamilyAccess on family loss drops Kai's family doctor draft and keeps Noa's personal one.
    const sanitized = sanitizeFamilyAccess({
      version: 4, fileUploads: {}, records: [], outbox: [], drafts: {}, imports: [], selectedChild: null,
      bootstrap: { ...f.boot, spaces: [{ id: "p", kind: "personal", role: "parent", generation: 2 }] },
      doctorDrafts: f.doctors,
    } as any);
    expect(Object.keys(sanitized.doctorDrafts ?? {})).toEqual(["p-kid"]);
    // withoutFamily drops Kai's family doctor draft and keeps Noa's personal one.
    const left = withoutFamily({
      version: 4, fileUploads: {}, records: [], outbox: [], drafts: {}, imports: [], selectedChild: null,
      bootstrap: f.boot, doctorDrafts: f.doctors,
    } as any, "f", () => "u");
    expect(Object.keys(left.doctorDrafts ?? {})).toEqual(["p-kid"]);
  });
  it("keeps her doctor typing when the phone can't write the saved doctor", async () => {
    await type("Doctor’s name", 0, "Dr. Kept");
    f.commitError = Error("Storage is full.");
    await press("Save");
    expect(f.child).toHaveBeenCalledTimes(1);
    expect(notice().join()).toContain("isn’t saved yet");
    expect(fields("Doctor’s name")[0].props.value).toBe("Dr. Kept");
    await reopen();
    expect(f.doctors?.k?.edits.name?.value).toBe("Dr. Kept");
  });
  it("persists the doctor draft after the 400 ms debounce without unmounting", async () => {
    vi.useFakeTimers();
    try {
      await type("Doctor’s name", 0, "Dr. Debounced");
      expect(f.doctors).toBeUndefined();
      await act(async () => { vi.advanceTimersByTime(400); });
      expect(f.doctors?.k?.edits).toEqual({ name: { value: "Dr. Debounced", over: "" } });
    } finally {
      vi.useRealTimers();
    }
  });
  it("typing back to the saved value clears that field from the doctor draft", async () => {
    withDoctor({ name: "Dr. Lee", phone: "671-555-0102" }, 4);
    await redraw();
    await type("Doctor’s name", 0, "Dr. Lee Cruz");
    await act(async () => view.unmount());
    expect(f.doctors?.k?.edits).toEqual({ name: { value: "Dr. Lee Cruz", over: "Dr. Lee" } });
    await act(async () => { view = create(<PeopleScreen />); });
    await type("Doctor’s name", 0, "Dr. Lee");
    await act(async () => view.unmount());
    expect(f.doctors).toBeUndefined();
    await act(async () => { view = create(<PeopleScreen />); });
  });
  it("a restored draft whose over equals the new saved value sends cleanly with no conflict prompt", async () => {
    withDoctor({ name: "Dr. Lee", phone: "671-555-0102" }, 4);
    await redraw();
    await type("Doctor’s name", 0, "Dr. Lee Cruz");
    await act(async () => view.unmount());
    // Profile revision moved on another phone, while doctor.name still equals `over`.
    withDoctor({ name: "Dr. Lee", phone: "671-555-0102" }, 5);
    await act(async () => { view = create(<PeopleScreen />); });
    expect(notice()).toEqual([]);
    await press("Save");
    expect(f.child).toHaveBeenCalledTimes(1);
    expect(f.child.mock.calls[0][0]).toEqual({ id: "k", details: { doctor: { name: "Dr. Lee Cruz", phone: "671-555-0102" } }, revision: 5 });
    expect(f.doctors).toBeUndefined();
    expect(f.back).toHaveBeenCalled();
  });
  it("prunes a stale personal doctor draft for a baby no longer on this phone instead of blocking Save", async () => {
    const gone = { id: "gone", name: "Noa", revision: 1, birth_date: "2026-11-01", space_id: "p", details: {} };
    f.boot = { ...f.boot, personal_space_id: "p", spaces: [{ id: "p", kind: "personal", role: "parent", generation: 2 }, { id: "f", kind: "family", role: "parent", generation: 1 }], children: [gone, kai] };
    await reopen();
    await type("Doctor’s name", 0, "Dr. Gone");
    await type("Doctor’s name", 1, "Dr. Lee");
    // Personal baby `gone` disappears before Save is tapped.
    f.boot = { ...f.boot, children: [kai] };
    await press("Save");
    expect(notice()).toEqual([]);
    expect(f.child).toHaveBeenCalledTimes(1);
    expect(f.child.mock.calls[0][0].id).toBe("k");
    expect(f.doctors).toBeUndefined();
    expect(f.back).toHaveBeenCalled();
  });
  it("keeps a family baby's doctor draft when that baby is missing while access is unconfirmed", async () => {
    const away = { id: "away", name: "Noa", revision: 1, birth_date: "2026-11-01", space_id: "f", generation: 1, details: {} };
    f.boot = { ...f.boot, personal_space_id: "p", spaces: [{ id: "p", kind: "personal", role: "parent", generation: 2 }, { id: "f", kind: "family", role: "parent", generation: 1 }], children: [away, kai] };
    await reopen();
    await type("Doctor’s name", 0, "Dr. Away");
    // The family baby is missing from a bootstrap that doesn't say which spaces she holds.
    f.boot = { ...f.boot, spaces: undefined, children: [kai] };
    await press("Save");
    expect(f.child).not.toHaveBeenCalled();
    await reopen();
    expect(f.doctors?.away?.edits).toEqual({ name: { value: "Dr. Away", over: "" } });
  });
  it("shows Discard changes only when a restored doctor draft exists, and clears it on press", async () => {
    const discardButtons = () => view.root.findAll((n) => String(n.type) === "Button" && n.props.title === "Discard changes");
    withDoctor({ name: "Dr. Lee", phone: "671-555-0102" }, 4);
    await redraw();
    // Fresh typing has no Discard changes link yet.
    await type("Doctor’s name", 0, "Dr. Lee Cruz");
    expect(discardButtons()).toHaveLength(0);
    // Go Back and reopen: restored draft shows Discard changes.
    await act(async () => view.unmount());
    await act(async () => { view = create(<PeopleScreen />); });
    expect(discardButtons()).toHaveLength(1);
    expect(fields("Doctor’s name")[0].props.value).toBe("Dr. Lee Cruz");
    // Tapping Discard changes restores the saved value, hides the button, and clears persisted draft.
    await press("Discard changes to Kai’s doctor");
    expect(fields("Doctor’s name")[0].props.value).toBe("Dr. Lee");
    expect(discardButtons()).toHaveLength(0);
    expect(f.doctors).toBeUndefined();
  });
});

describe("the contraction call sheet's choices (#909 Q7)", () => {
  const reopen = async () => { await act(async () => view.unmount()); await act(async () => { view = create(<PeopleScreen />); }); };
  const choices = () => view.root.findAll((n) => String(n.type) === "Choice").map((n) => n.props.label);
  it("are shown while a baby is on the way", () => {
    expect(choices()).toContain("On the contraction call sheet");
    expect(choices()).toContain("Where we’ll deliver");
    expect(view.root.findAll((n) => String(n.type) === "Copy").map((n) => n.props.children)).toContain("Contraction call sheet order");
  });
  it("are hidden once the baby is born, keeping what they hold, and come back for a next pregnancy", async () => {
    const kai = { id: "k", name: "Kai", revision: 4, birth_date: "2026-11-01", space_id: "f", details: {} };
    f.boot = { ...f.boot, children: [kai] };
    await reopen();
    expect(choices()).not.toContain("On the contraction call sheet");
    expect(choices()).not.toContain("Where we’ll deliver");
    expect(choices()).toContain("Call button");
    expect(view.root.findAll((n) => String(n.type) === "Copy").map((n) => n.props.children)).not.toContain("Contraction call sheet order");
    f.careContacts.mockImplementation(async (body: any) => care(4, body.people));
    await type("When to call", 0, "Office hours only");
    await press("Save");
    expect(f.careContacts.mock.calls[0][0].people.call_sheet).toEqual(["doctor", "doctor-after-hours"]);
    f.boot = { ...f.boot, children: [kai, { id: "e2", name: "Baby two", due_date: "2030-01-01" }] };
    await reopen();
    expect(choices()).toContain("On the contraction call sheet");
  });
});

it("marks and unmarks Where we’ll deliver, one at a time, including legacy delivery entry", async () => {
  const deliveryChoices = () => view.root.findAll((n) => String(n.type) === "Choice" && n.props.label === "Where we’ll deliver");
  // Legacy migrated hospital entry starts selected; others are not.
  expect(deliveryChoices().map((n) => n.props.selected)).toEqual([false, false, true]);
  // Marking another entry moves the marker (only one at a time).
  await choose("Where we’ll deliver", 0);
  expect(deliveryChoices().map((n) => n.props.selected)).toEqual([true, false, false]);
  // Toggling the marked entry again unmarks it (none selected).
  await choose("Where we’ll deliver", 0);
  expect(deliveryChoices().map((n) => n.props.selected)).toEqual([false, false, false]);
  // Save sends explicit delivery: false for the cleared entries so server clears stored marker.
  f.careContacts.mockImplementation(async (body: any) => care(4, body.people));
  await press("Save");
  expect(f.careContacts).toHaveBeenCalledTimes(1);
  expect(f.careContacts.mock.calls[0][0].people.entries).toEqual([
    sent({ ...clinic, delivery: false }),
    sent(late),
    sent({ ...hospital, delivery: false }),
  ]);
});

it("keeps what she typed when she goes straight Back and opens it again from the other way in, with nothing sent", async () => {
  // Opened from Help's Edit: she changes a note and leaves at once, before the draft's timer runs.
  await type("When to call", 1, "Only if bleeding");
  await act(async () => view.unmount());
  // Opened again from Settings → People to call: the same screen, the same draft.
  await act(async () => { view = create(<PeopleScreen />); });
  expect(fields("When to call")[1].props.value).toBe("Only if bleeding");
  expect(f.careContacts).not.toHaveBeenCalled();
  expect(f.profile).not.toHaveBeenCalled();
  expect(f.child).not.toHaveBeenCalled();
});

it("saves her half-typed changes at once when Clerk is about to reload under it offline, and says when it couldn't", async () => {
  await act(async () => view.unmount());
  reloadSaves.clear();
  await act(async () => { view = create(<OfflineAccount.Provider value={offlineSession}><PeopleScreen /></OfflineAccount.Provider>); });
  await type("Name", 0, "Dr. Sheih’s clinic");
  expect(reloadSaves.size).toBe(1);
  const [save] = reloadSaves;
  await act(async () => { await save(); });
  expect(f.people.people.entries[0].name).toBe("Dr. Sheih’s clinic");
  f.commitError = Error("disk full");
  await expect(save()).rejects.toThrow("disk full");
});
