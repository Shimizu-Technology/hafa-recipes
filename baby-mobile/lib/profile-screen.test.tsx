import React from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
const f = vi.hoisted(() => {
  class ContactsChanged extends Error { constructor(readonly current: any) { super("These numbers were just changed on another phone."); } }
  return { params: {} as { open?: string }, boot: {} as any, draft: undefined as any, hold: undefined as Promise<void> | undefined, waiting: undefined as (() => void) | undefined, profile: vi.fn(), contacts: vi.fn(), careContacts: vi.fn(), toast: vi.fn(), back: vi.fn(), ContactsChanged };
});
vi.mock("react-native", () => ({ View: "View", useWindowDimensions: () => ({ fontScale: 1 }) }));
vi.mock("expo-router", () => ({ router: { back: f.back }, useLocalSearchParams: () => f.params }));
vi.mock("expo-crypto", () => ({ randomUUID: () => "new-person" }));
vi.mock("@/components/disclosure", () => ({ Disclosure: "Disclosure" }));
vi.mock("@/lib/context", () => ({ useBaby: () => ({ state: { bootstrap: f.boot, contactDraft: f.draft }, latest: () => ({ bootstrap: f.boot, contactDraft: f.draft }), api: { profile: f.profile, contacts: f.contacts, careContacts: f.careContacts },
  // Like the real one, what a write keeps is worked out first, and then it waits while `hold` does, as a slow write would.
  commit: async (change: (s: any) => any) => {
    const next = change({ bootstrap: f.boot, contactDraft: f.draft });
    if (f.hold) { f.waiting?.(); await f.hold; }
    f.boot = next.bootstrap; f.draft = next.contactDraft;
  } }) }));
vi.mock("./api", () => ({ ContactsChanged: f.ContactsChanged }));
vi.mock("@/lib/models", () => import("./models"));
vi.mock("@/lib/timing", () => import("./timing"));
vi.mock("@/components/ui", () => ({ Button: "Button", Copy: "Copy", Field: "Field", Notice: "Notice", Screen: ({ children, footer }: { children: unknown; footer: unknown }) => [children, footer], useToast: () => f.toast }));
import ProfileDetails from "../app/profile";

let view: ReactTestRenderer;
// Every renderer a test made, so none is left with a draft write waiting to land in the next test.
const mounted = new Set<ReactTestRenderer>();
const render = () => { view = create(<ProfileDetails />); mounted.add(view); };
const unmount = () => { view.unmount(); mounted.delete(view); };
const fields = () => view.root.findAll((n) => String(n.type) === "Field");
const sections = () => view.root.findAll((n) => String(n.type) === "Disclosure").map((n) => n.props.title);
const opened = () => view.root.findAll((n) => String(n.type) === "Disclosure" && n.props.startOpen).map((n) => n.props.title);
const type = (index: number, text: string) => act(async () => fields()[index].props.onChange(text));
const save = () => act(async () => view.root.findByType("Button" as React.ElementType).props.onPress());
const open = async (extra: object) => {
  f.boot = { generation: 2, active: true, profile: { display_name: "", timezone: "Pacific/Guam", ai_consent: true }, children: [{ id: "e", name: "Noa", due_date: "2030-01-01" }], ...extra };
  await act(async () => render());
};
afterEach(async () => {
  // Unmounting writes the draft; that has to finish before the next test resets it.
  for (const renderer of mounted) await act(async () => renderer.unmount());
  mounted.clear();
});
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  f.profile.mockReset().mockImplementation(async (value: object) => value);
  f.contacts.mockReset().mockImplementation(async (value: object) => ({ ...f.boot.contacts, ...value }));
  f.careContacts.mockReset(); f.draft = undefined; f.hold = undefined; f.waiting = undefined;
  f.toast.mockClear(); f.back.mockClear(); f.params = {};
});

it("against an API that doesn't keep contacts, asks for her name only and never calls for them", async () => {
  await open({});
  expect(fields().map((n) => n.props.label)).toEqual(["Your name"]);
  expect(fields()[0].props.autoFocus).toBe(true);
  await type(0, " Kami ");
  await save();
  expect(f.profile.mock.calls[0][0]).toEqual({ display_name: "Kami", timezone: expect.any(String) });
  expect(f.contacts).not.toHaveBeenCalled();
  expect(f.back).toHaveBeenCalled();
});
it("sends only the contact she touched, so another phone's edit stays", async () => {
  await open({ contacts: { delivery: { name: "GMH", phone: "671-555-0103" } } });
  expect(sections()).toEqual(["Your doctor", "Where you plan to deliver"]);
  await type(1, "Dr. Cruz");
  await type(2, "671-555-0101");
  await save();
  expect(f.contacts).toHaveBeenCalledWith({ doctor: { name: "Dr. Cruz", phone: "671-555-0101" } }, 2, "personal");
  expect(f.boot.contacts).toEqual({ doctor: { name: "Dr. Cruz", phone: "671-555-0101" }, delivery: { name: "GMH", phone: "671-555-0103" } });
});
const sheih = { name: "Dr. Sheih", phone: "671-555-0100", after_hours_phone: "671-555-0199" };
// `contacts` is his own profile copy, which only builds before #875 show.
const familys = (revision = 4, epoch: string | null = "e1") => ({ contacts: {}, care_contacts: { space_id: "f", epoch, revision, shared: true, contacts: { doctor: sheih } }, spaces: [{ id: "f", kind: "family", role: "parent" }] });
const notice = () => view.root.findAll((n) => String(n.type) === "Notice").map((n) => n.props.children).join(" ");
it("against an API that keeps them, offers an after-hours number, says who else sees them, and sends only what changed", async () => {
  await open(familys());
  expect(sections()).toEqual(["Pregnancy doctor", "Where you plan to deliver"]);
  expect(fields().map((n) => n.props.label)).toEqual(["Your name", "Doctor’s name", "Office phone", "After-hours or emergency phone (optional)", "Place’s name", "Main phone", "After-hours or emergency phone (optional)"]);
  expect(fields()[3].props.value).toBe("671-555-0199");
  expect(view.root.findAll((n) => String(n.type) === "Copy").map((n) => n.props.children).join(" ")).toContain("The other parents in your family see it too. Caregivers don’t");
  f.careContacts.mockResolvedValue({ space_id: "f", epoch: "e1", revision: 5, shared: true, contacts: { doctor: { ...sheih, after_hours_phone: "671-555-0188" }, delivery: { after_hours_phone: "671-555-0177" } } });
  await type(3, "671-555-0188");
  await type(6, "671-555-0177");
  await save();
  expect(f.careContacts).toHaveBeenCalledWith({ space_id: "f", expected_epoch: "e1", expected_revision: 4, doctor: { after_hours_phone: "671-555-0188" }, delivery: { after_hours_phone: "671-555-0177" } }, 2);
  expect(f.contacts).not.toHaveBeenCalled();
  expect(f.boot.care_contacts).toMatchObject({ space_id: "f", revision: 5, shared: true });
  expect(f.boot.care_contacts.contacts.doctor.after_hours_phone).toBe("671-555-0188");
  expect(f.boot.contacts).toEqual({});
  expect(f.draft).toBeUndefined();
});
it("saves the numbers before her name, and a family's first save names the seed it showed", async () => {
  await open({ ...familys(0), care_contacts: { ...familys(0).care_contacts, seed: "kami-newest" } });
  const order: string[] = [];
  f.careContacts.mockImplementation(async () => { order.push("contacts"); return { space_id: "f", revision: 1, shared: true, contacts: {} }; });
  f.profile.mockImplementation(async (value: object) => { order.push("profile"); return value; });
  await type(0, "Kami");
  await type(3, "671-555-0188");
  await save();
  expect(order).toEqual(["contacts", "profile"]);
  expect(f.careContacts.mock.calls[0][0]).toEqual({ space_id: "f", expected_epoch: "e1", expected_revision: 0, seed: "kami-newest", doctor: { after_hours_phone: "671-555-0188" } });
  expect(f.back).toHaveBeenCalled();
});
it("saves against the revision she started typing on, even if a newer one arrives meanwhile", async () => {
  await open(familys(4));
  await type(2, "671-555-0111");
  f.boot = { ...f.boot, care_contacts: { space_id: "f", epoch: "e1", revision: 5, shared: true, contacts: { doctor: sheih } } };
  await act(async () => { view.update(<ProfileDetails />); });
  f.careContacts.mockResolvedValue({ space_id: "f", revision: 6, shared: true, contacts: {} });
  await save();
  expect(f.careContacts.mock.calls[0][0]).toMatchObject({ expected_revision: 4, doctor: { phone: "671-555-0111" } });
});
it("when another phone saved first, shows the newest numbers under what she typed, and Save sends just her field", async () => {
  await open(familys(4));
  await type(3, "671-555-0188");
  const newest = { doctor: { name: "Dr. Sheih", phone: "671-555-0111", after_hours_phone: "671-555-0199" } };
  f.careContacts.mockRejectedValue(new f.ContactsChanged({ space_id: "f", epoch: "e1", revision: 5, shared: true, contacts: newest }));
  await save();
  expect(notice()).toContain("just changed on another phone");
  expect(f.boot.care_contacts.contacts).toEqual(newest);
  expect(f.boot.care_contacts.revision).toBe(5);
  expect(fields()[2].props.value).toBe("671-555-0111");
  expect(fields()[3].props.value).toBe("671-555-0188");
  expect(f.draft).toMatchObject({ to: { kind: "family", space_id: "f", epoch: "e1", revision: 5 }, edits: { doctor: { after_hours_phone: "671-555-0188" } } });
  expect(f.back).not.toHaveBeenCalled();
  f.careContacts.mockResolvedValue({ space_id: "f", revision: 6, shared: true, contacts: {} });
  await save();
  expect(f.careContacts.mock.calls[1][0]).toEqual({ space_id: "f", expected_epoch: "e1", expected_revision: 5, doctor: { after_hours_phone: "671-555-0188" } });
  expect(f.draft).toBeUndefined();
});
it("keeps what she types while a 409's newest numbers are being written to this phone", async () => {
  await open(familys(4));
  await type(3, "671-555-0188");
  const newest = { doctor: { name: "Dr. Sheih", phone: "671-555-0111", after_hours_phone: "671-555-0199" } };
  f.careContacts.mockRejectedValue(new f.ContactsChanged({ space_id: "f", epoch: "e1", revision: 5, shared: true, contacts: newest }));
  let release!: () => void, writing = false;
  f.hold = new Promise<void>((resolve) => { release = resolve; });
  f.waiting = () => { writing = true; };
  await save();
  // The rebase has worked out what it keeps and is waiting on this phone's write. She keeps typing.
  expect(writing).toBe(true);
  await type(1, "Dr. Sheih MD");
  await act(async () => { f.hold = undefined; release(); });
  expect(notice()).toContain("just changed on another phone");
  expect(fields()[1].props.value).toBe("Dr. Sheih MD");
  expect(fields()[2].props.value).toBe("671-555-0111");
  expect(fields()[3].props.value).toBe("671-555-0188");
  expect(f.draft).toEqual({ generation: 2, to: { kind: "family", space_id: "f", epoch: "e1", revision: 5 }, base: newest, edits: { doctor: { name: "Dr. Sheih MD", after_hours_phone: "671-555-0188" } } });
  f.careContacts.mockResolvedValue({ space_id: "f", epoch: "e1", revision: 6, shared: true, contacts: {} });
  await save();
  expect(f.careContacts.mock.calls[1][0]).toEqual({ space_id: "f", expected_epoch: "e1", expected_revision: 5, doctor: { name: "Dr. Sheih MD", after_hours_phone: "671-555-0188" } });
});
it("keeps what she types while a save is on its way, and asks her to save that too", async () => {
  await open(familys(4));
  await type(3, "671-555-0188");
  let answer!: (state: object) => void;
  f.careContacts.mockReturnValue(new Promise((resolve) => { answer = resolve; }));
  await save();
  await type(4, "GMH");
  await act(async () => answer({ space_id: "f", epoch: "e1", revision: 5, shared: true, contacts: { doctor: { ...sheih, after_hours_phone: "671-555-0188" } } }));
  expect(fields()[4].props.value).toBe("GMH");
  expect(fields()[3].props.value).toBe("671-555-0188");
  expect(notice()).toContain("Tap Save again");
  expect(f.back).not.toHaveBeenCalled();
  expect(f.draft).toEqual({ generation: 2, to: { kind: "family", space_id: "f", epoch: "e1", revision: 5 }, base: { doctor: { ...sheih, after_hours_phone: "671-555-0188" } }, edits: { delivery: { name: "GMH" } } });
  f.careContacts.mockResolvedValue({ space_id: "f", epoch: "e1", revision: 6, shared: true, contacts: {} });
  await save();
  expect(f.careContacts.mock.calls[1][0]).toEqual({ space_id: "f", expected_epoch: "e1", expected_revision: 5, delivery: { name: "GMH" } });
  expect(f.draft).toBeUndefined();
  expect(f.back).toHaveBeenCalled();
});
it("keeps a family draft when 069 is reverted and run again, so the revision went back, and saves it on the next Save", async () => {
  await open(familys(4));
  await type(2, "671-555-0111");
  await type(3, "671-555-0188");
  // The family's record is back, from the parents' own copies, at revision 0.
  const restarted = { space_id: "f", epoch: "e2", revision: 0, shared: true, contacts: { doctor: { name: "Leon's own", phone: "671-555-0122" } }, seed: "kami" };
  f.careContacts.mockRejectedValue(new f.ContactsChanged(restarted));
  await save();
  expect(notice()).toContain("just changed on another phone");
  // A 409's new epoch isn't installed over what this phone holds (#905): only a fresher bootstrap brings one in.
  expect(f.boot.care_contacts).toMatchObject({ epoch: "e1", revision: 4 });
  expect(fields()[2].props.value).toBe("671-555-0111");
  expect(fields()[3].props.value).toBe("671-555-0188");
  expect(f.back).not.toHaveBeenCalled();
  await act(async () => unmount());
  expect(f.draft).toMatchObject({ to: { kind: "family", space_id: "f", epoch: "e2", revision: 0, seed: "kami" }, edits: { doctor: { phone: "671-555-0111", after_hours_phone: "671-555-0188" } } });
  await act(async () => render());
  f.careContacts.mockResolvedValue({ space_id: "f", epoch: "e2", revision: 1, shared: true, contacts: {} });
  await save();
  expect(f.careContacts.mock.calls[1][0]).toEqual({ space_id: "f", expected_epoch: "e2", expected_revision: 0, seed: "kami", doctor: { phone: "671-555-0111", after_hours_phone: "671-555-0188" } });
  expect(f.draft).toBeUndefined();
  expect(f.back).toHaveBeenCalled();
});
it("keeps what she typed during a save of her own numbers on her own record when the family's record arrives before the answer, and never sends it there", async () => {
  await open({ contacts: { doctor: { name: "Dr. A", phone: "671-555-0101" } }, spaces: [{ id: "f", kind: "family", role: "parent" }] });
  await type(2, "671-555-0111");
  let answer!: (value: object) => void;
  f.contacts.mockReturnValueOnce(new Promise((resolve) => { answer = resolve; }));
  await save();
  expect(f.contacts).toHaveBeenCalledWith({ doctor: { name: "Dr. A", phone: "671-555-0111" } }, 2, "personal");
  await type(2, "671-555-0122");
  // The API accepted it, then rolled forward, and his family's record reached this phone before the answer did.
  f.boot = { ...f.boot, ...familys(4) };
  await act(async () => answer({ doctor: { name: "Dr. A", phone: "671-555-0111" } }));
  expect(notice()).toContain("can’t be saved right now");
  expect(fields()[2].props.value).toBe("671-555-0122");
  expect(f.back).not.toHaveBeenCalled();
  expect(f.draft).toEqual({ generation: 2, to: { kind: "personal", space_id: null, epoch: null, revision: null }, base: { doctor: { name: "Dr. A", phone: "671-555-0111" } }, edits: { doctor: { phone: "671-555-0122" } } });
  await save();
  expect(notice()).toContain("Can’t save these numbers right now");
  expect(f.contacts).toHaveBeenCalledTimes(1);
  expect(f.careContacts).not.toHaveBeenCalled();
});
it("with no signal, or an API that turns the save down, says it isn't saved and keeps what she typed for next time", async () => {
  await open(familys(4));
  await type(3, "671-555-0188");
  f.careContacts.mockRejectedValue(Object.assign(new Error("offline"), { status: 404 }));
  await save();
  expect(notice()).toContain("aren’t saved yet");
  expect(f.contacts).not.toHaveBeenCalled();
  await act(async () => unmount());
  expect(f.draft).toMatchObject({ generation: 2, to: { kind: "family", space_id: "f", epoch: "e1", revision: 4 }, edits: { doctor: { after_hours_phone: "671-555-0188" } } });
  await act(async () => render());
  expect(fields()[3].props.value).toBe("671-555-0188");
  f.careContacts.mockResolvedValue({ space_id: "f", revision: 5, shared: true, contacts: {} });
  await save();
  expect(f.careContacts.mock.calls[1][0]).toMatchObject({ expected_revision: 4 });
  expect(f.draft).toBeUndefined();
});
it("keeps an after-hours draft when a refresh from an API rolled back stops offering /care-contacts, and never sends it the older way", async () => {
  await open(familys(4));
  await type(3, "671-555-0188");
  await act(async () => unmount());
  f.boot = { ...f.boot, contacts: { doctor: { name: "Leon's own", phone: "671-555-0122" } }, care_contacts: undefined };
  await act(async () => render());
  await save();
  expect(notice()).toContain("Can’t save the after-hours number right now");
  expect(f.contacts).not.toHaveBeenCalled();
  expect(f.careContacts).not.toHaveBeenCalled();
  expect(f.boot.contacts).toEqual({ doctor: { name: "Leon's own", phone: "671-555-0122" } });
  expect(f.back).not.toHaveBeenCalled();
  await act(async () => unmount());
  expect(f.draft).toMatchObject({ to: { kind: "family", space_id: "f", epoch: "e1", revision: 4 }, edits: { doctor: { after_hours_phone: "671-555-0188" } } });
  // Back on an API that has it, it goes where it was typed for.
  f.boot = { ...f.boot, care_contacts: { space_id: "f", epoch: "e1", revision: 4, shared: true, contacts: { doctor: sheih } } };
  f.careContacts.mockResolvedValue({ space_id: "f", revision: 5, shared: true, contacts: {} });
  await act(async () => render());
  await save();
  expect(f.careContacts.mock.calls[0][0]).toEqual({ space_id: "f", expected_epoch: "e1", expected_revision: 4, doctor: { after_hours_phone: "671-555-0188" } });
  expect(f.draft).toBeUndefined();
});
it("keeps a family draft when 069 is reverted and the 409 points at her own record, and never sends it there", async () => {
  await open(familys(4));
  await type(3, "671-555-0188");
  const own = { space_id: null, epoch: null, revision: 0, shared: false, contacts: { doctor: { name: "Leon's own", phone: "671-555-0122" } }, seed: "own" };
  f.careContacts.mockRejectedValue(new f.ContactsChanged(own));
  await save();
  expect(notice()).toContain("Can’t save the after-hours number right now");
  // Her own record in a 409 isn't installed over the family's this phone holds (#905); a fresher bootstrap brings it.
  expect(f.boot.care_contacts).toMatchObject({ space_id: "f", epoch: "e1", revision: 4 });
  expect(f.back).not.toHaveBeenCalled();
  expect(fields()[3].props.value).toBe("671-555-0188");
  // Saving again never sends the family's draft to her own record: only to the family's, which turns it down again.
  await save();
  expect(f.careContacts.mock.calls.every(([body]) => body.space_id === "f")).toBe(true);
  expect(f.contacts).not.toHaveBeenCalled();
  await act(async () => unmount());
  expect(f.draft).toMatchObject({ to: { kind: "family", space_id: "f", epoch: "e1", revision: 4 }, edits: { doctor: { after_hours_phone: "671-555-0188" } } });
  // 069 back: it goes to the family's record, against the revision it was typed on.
  f.boot = { ...f.boot, ...familys(4) };
  f.careContacts.mockReset().mockResolvedValue({ space_id: "f", epoch: "e1", revision: 5, shared: true, contacts: {} });
  await act(async () => render());
  await save();
  expect(f.careContacts.mock.calls[0][0]).toEqual({ space_id: "f", expected_epoch: "e1", expected_revision: 4, doctor: { after_hours_phone: "671-555-0188" } });
  expect(f.draft).toBeUndefined();
});
it("keeps a draft typed for her own numbers before /care-contacts when the family's record appears, and never sends it there", async () => {
  await open({ contacts: { doctor: { name: "Leon's own", phone: "671-555-0122" } }, spaces: [{ id: "f", kind: "family", role: "parent" }] });
  await type(2, "671-555-0111");
  await act(async () => unmount());
  expect(f.draft).toMatchObject({ to: { kind: "personal", space_id: null, epoch: null, revision: null } });
  // The API now has /care-contacts, and he's a parent of family f, whose record is at revision 4.
  f.boot = { ...f.boot, ...familys(4) };
  await act(async () => render());
  await save();
  expect(notice()).toContain("Can’t save these numbers right now");
  expect(f.careContacts).not.toHaveBeenCalled();
  expect(f.contacts).not.toHaveBeenCalled();
  expect(f.back).not.toHaveBeenCalled();
  await act(async () => unmount());
  expect(f.draft).toMatchObject({ to: { kind: "personal", space_id: null, revision: null }, edits: { doctor: { phone: "671-555-0111" } } });
});
it("moves a draft typed for her own numbers the older way onto her own record at /care-contacts, and sends it only after she's seen it", async () => {
  await open({ contacts: { doctor: { name: "Dr. A", phone: "671-555-0101" } } });
  await type(2, "671-555-0111");
  await act(async () => unmount());
  f.boot = { ...f.boot, care_contacts: { space_id: null, epoch: null, revision: 3, shared: false, contacts: { doctor: { name: "Dr. A", phone: "671-555-0199" } } } };
  await act(async () => render());
  await save();
  expect(notice()).toContain("changed since you started typing");
  expect(f.careContacts).not.toHaveBeenCalled();
  expect(f.contacts).not.toHaveBeenCalled();
  expect(fields()[2].props.value).toBe("671-555-0111");
  f.careContacts.mockResolvedValue({ space_id: null, epoch: null, revision: 4, shared: false, contacts: {} });
  await save();
  expect(f.careContacts.mock.calls[0][0]).toEqual({ space_id: null, expected_epoch: null, expected_revision: 3, doctor: { phone: "671-555-0111" } });
  expect(f.draft).toBeUndefined();
});
// #905: a family's numbers are only on this phone while she's an active parent there, so a draft for it goes once she isn't.
const familyDraftGone = async () => {
  expect(JSON.stringify(fields().map((field) => field.props.value))).not.toContain("671-555-0188");
  await save();
  expect(f.careContacts).not.toHaveBeenCalled();
  expect(f.contacts).not.toHaveBeenCalled();
  await act(async () => unmount());
  expect(f.draft).toBeUndefined();
};
it("drops a family draft, unshown and unsent, once the family is gone", async () => {
  await open(familys(4));
  await type(3, "671-555-0188");
  await act(async () => unmount());
  // She left the family: bootstrap now names her own record.
  f.boot = { ...f.boot, care_contacts: { space_id: null, epoch: null, revision: 2, shared: false, contacts: {} }, spaces: [] };
  await act(async () => render());
  await familyDraftGone();
});
it("drops a family draft, unshown and unsent, once another family replaces it", async () => {
  await open(familys(4));
  await type(3, "671-555-0188");
  await act(async () => unmount());
  f.boot = { ...f.boot, care_contacts: { space_id: "g", epoch: "e9", revision: 4, shared: true, contacts: { doctor: sheih } }, spaces: [{ id: "g", kind: "family", role: "parent" }] };
  await act(async () => render());
  await familyDraftGone();
});
it("drops a family draft once she's made a caregiver there, with the same family id", async () => {
  await open(familys(4));
  await type(3, "671-555-0188");
  await act(async () => unmount());
  f.boot = { ...f.boot, care_contacts: { space_id: null, epoch: null, revision: 0, shared: false, contacts: {} }, spaces: [{ id: "f", kind: "family", role: "caregiver" }] };
  await act(async () => render());
  await familyDraftGone();
});
it("can't write a family draft back from a mounted screen after she leaves", async () => {
  await open(familys(4));
  await type(3, "671-555-0188");
  // While the screen is up, the phone hears she's left and drops the draft; the screen still holds it, and writes it as it goes.
  f.boot = { ...f.boot, care_contacts: undefined, spaces: [] }; f.draft = undefined;
  await act(async () => unmount());
  expect(f.draft).toBeUndefined();
});
it("sends a family draft against the epoch it was typed on, so a record that started over (069 reverted and run again) turns it down", async () => {
  await open(familys(2));
  await type(3, "671-555-0188");
  await act(async () => unmount());
  // 069 ran again and two saves later it's at revision 2 again, under a new epoch.
  f.boot = { ...f.boot, ...familys(2, "e2") };
  await act(async () => render());
  f.careContacts.mockRejectedValue(new f.ContactsChanged({ space_id: "f", epoch: "e2", revision: 2, shared: true, contacts: { doctor: sheih } }));
  await save();
  expect(f.careContacts.mock.calls[0][0]).toMatchObject({ space_id: "f", expected_epoch: "e1", expected_revision: 2 });
  expect(notice()).toContain("just changed on another phone");
  expect(fields()[3].props.value).toBe("671-555-0188");
  expect(f.draft).toMatchObject({ to: { space_id: "f", epoch: "e2", revision: 2 }, edits: { doctor: { after_hours_phone: "671-555-0188" } } });
});
it("against an older API, offers no after-hours box and saves the way it always did", async () => {
  await open({ contacts: { doctor: { name: "Dr. Sheih", phone: "671-555-0100" } }, spaces: [{ id: "f", kind: "family", role: "parent" }] });
  expect(fields().map((n) => n.props.label)).not.toContain("After-hours or emergency phone (optional)");
  await type(1, "Dr. Sheih MD");
  await save();
  expect(f.contacts).toHaveBeenCalledWith({ doctor: { name: "Dr. Sheih MD", phone: "671-555-0100" } }, 2, "personal");
  expect(f.careContacts).not.toHaveBeenCalled();
});
it("won't save an after-hours number that can't be dialled", async () => {
  await open({ contacts: {}, care_contacts: { space_id: null, revision: 0, shared: false } });
  await type(3, "her cell");
  await save();
  expect(f.careContacts).not.toHaveBeenCalled();
  expect(notice()).toMatch(/after-hours number/);
});
it("sends the latest of what she didn't touch, not what was there when the screen opened", async () => {
  await open({ contacts: { doctor: { name: "Dr. A", phone: "671-555-0101" }, delivery: { name: "GMH", phone: "671-555-0103" } } });
  // Another phone saves a new doctor, and this phone hears about it while the screen is open.
  f.boot = { ...f.boot, contacts: { doctor: { name: "Dr. B", phone: "671-555-0199" }, delivery: { name: "Naval", phone: "671-555-0177" } } };
  await act(async () => { view.update(<ProfileDetails />); });
  expect(fields()[2].props.value).toBe("671-555-0199");
  await type(1, "Dr. Bea");
  await save();
  expect(f.contacts).toHaveBeenCalledWith({ doctor: { name: "Dr. Bea", phone: "671-555-0199" } }, 2, "personal");
});
it("sends neither a name nor permission she didn't edit", async () => {
  await open({ contacts: {} });
  await save();
  expect(f.profile.mock.calls[0][0]).toEqual({ timezone: expect.any(String) });
});
it("doesn't send a profile contact save when nothing changed", async () => {
  await open({ contacts: { doctor: { name: "Dr. Cruz", phone: "671-555-0101" } } });
  await save();
  expect(f.profile).toHaveBeenCalled();
  expect(f.contacts).not.toHaveBeenCalled();
});
it("clears a contact when both boxes are emptied", async () => {
  await open({ contacts: { doctor: { name: "Dr. Cruz", phone: "671-555-0101" } } });
  await type(1, "");
  await type(2, "");
  await save();
  expect(f.contacts).toHaveBeenCalledWith({ doctor: null }, 2, "personal");
});
it("keeps what she typed and says so kindly when a number can't be dialled", async () => {
  await open({ contacts: {} });
  await type(2, "soon");
  await save();
  expect(f.profile).not.toHaveBeenCalled();
  expect(f.back).not.toHaveBeenCalled();
  expect(fields()[2].props.value).toBe("soon");
  expect(view.root.findAll((n) => String(n.type) === "Notice")[0].props.children).toMatch(/Try just the digits/);
});
it("turns down a pasted name with a line break, kindly", async () => {
  await open({ contacts: {} });
  await type(1, "Dr.\nCruz");
  await save();
  expect(f.profile).not.toHaveBeenCalled();
  expect(view.root.findAll((n) => String(n.type) === "Notice")[0].props.children).toMatch(/line break/);
});
it("shows a caregiver neither, unless one is already saved", async () => {
  const spaces = [{ id: "p", kind: "personal" }, { id: "f", kind: "family", role: "caregiver" }];
  await open({ contacts: {}, spaces });
  expect(sections()).toEqual([]);
  await open({ contacts: { doctor: { phone: "671-555-0101" } }, spaces });
  expect(sections()).toEqual(["Your doctor"]);
});
it("asks for where she plans to deliver only until the baby's here", async () => {
  await open({ contacts: {}, children: [{ id: "b", name: "Kai", birth_date: "2026-01-01" }] });
  expect(sections()).toEqual(["Your doctor"]);
});
it("keeps empty sections shut, and opens the one she came for or one already filled in", async () => {
  await open({ contacts: {} });
  expect(opened()).toEqual([]);
  f.params = { open: "delivery" };
  await open({ contacts: { doctor: { phone: "671-555-0101" } } });
  expect(opened()).toEqual(["Your doctor", "Where you plan to deliver"]);
  expect(fields()[0].props.autoFocus).toBe(false);
});

// Her name saves first. Whatever a refresh brings while it does, the older save is built from what she typed over.
// `rendered: false` is a refresh this phone holds that the screen hasn't drawn yet: the save still reads it.
const duringNameSave = async (refreshed: object, rendered = true) => {
  let finish!: (value: object) => void;
  f.profile.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
  await act(async () => { void view.root.findByType("Button" as React.ElementType).props.onPress(); });
  f.boot = { ...f.boot, ...refreshed };
  if (rendered) await act(async () => view.update(<ProfileDetails />));
  await act(async () => finish({ display_name: "", timezone: "Pacific/Guam" }));
};
it("holds a personal draft when a refresh during her name save brings the family's record, and never sends it there or with its numbers", async () => {
  await open({ contacts: { doctor: { name: "Dr. A", phone: "671-555-0101" } }, spaces: [{ id: "f", kind: "family", role: "parent" }] });
  await type(1, "Dr. Edited");
  await duringNameSave(familys(4));
  expect(f.contacts).not.toHaveBeenCalled();
  expect(f.careContacts).not.toHaveBeenCalled();
  expect(notice()).toContain("Can’t save these numbers right now");
  expect(f.back).not.toHaveBeenCalled();
  await act(async () => unmount());
  expect(f.draft).toEqual({ generation: 2, to: { kind: "personal", space_id: null, epoch: null, revision: null }, base: { doctor: { name: "Dr. A", phone: "671-555-0101" } }, edits: { doctor: { name: "Dr. Edited" } } });
});
it("holds a personal draft when a refresh during her name save puts other numbers under the contact she touched", async () => {
  await open({ contacts: { doctor: { name: "Dr. A", phone: "671-555-0101" } } });
  await type(1, "Dr. Edited");
  await duringNameSave({ contacts: { doctor: { name: "Dr. Sheih", phone: "671-555-0100" } } });
  expect(f.contacts).not.toHaveBeenCalled();
  expect(notice()).toContain("changed since you started typing");
  expect(fields()[1].props.value).toBe("Dr. Edited");
  expect(fields()[2].props.value).toBe("671-555-0100");
  // Seen, it goes over the numbers she saw.
  await save();
  expect(f.contacts).toHaveBeenCalledWith({ doctor: { name: "Dr. Edited", phone: "671-555-0100" } }, 2, "personal");
});
it("holds a personal draft on a refresh during her name save the screen hasn't drawn yet, when it moves where a save goes", async () => {
  await open({ contacts: { doctor: { name: "Dr. A", phone: "671-555-0101" } }, spaces: [{ id: "f", kind: "family", role: "parent" }] });
  await type(1, "Dr. Edited");
  await duringNameSave(familys(4), false);
  expect(f.contacts).not.toHaveBeenCalled();
  expect(f.careContacts).not.toHaveBeenCalled();
  expect(notice()).toContain("Can’t save these numbers right now");
});
it("holds a personal draft on a refresh during her name save the screen hasn't drawn yet, when it changes the contact she touched", async () => {
  await open({ contacts: { doctor: { name: "Dr. A", phone: "671-555-0101" } } });
  await type(1, "Dr. Edited");
  await duringNameSave({ contacts: { doctor: { name: "Dr. Sheih", phone: "671-555-0100" } } }, false);
  expect(f.contacts).not.toHaveBeenCalled();
  expect(notice()).toContain("changed since you started typing");
});
it("builds the older save from the numbers she typed over, whatever a refresh during her name save brings", async () => {
  await open({ contacts: { doctor: { name: "Dr. A", phone: "671-555-0101" }, delivery: { name: "GMH", phone: "671-555-0103" } } });
  await type(1, "Dr. Edited");
  await duringNameSave({ contacts: { doctor: { name: "Dr. A", phone: "671-555-0101" }, delivery: { name: "Naval", phone: "671-555-0177" } } });
  expect(f.contacts).toHaveBeenCalledTimes(1);
  expect(f.contacts).toHaveBeenCalledWith({ doctor: { name: "Dr. Edited", phone: "671-555-0101" } }, 2, "personal");
});
it("holds a draft an older build kept without its base until she's seen it over the newest numbers", async () => {
  f.draft = { generation: 2, to: { kind: "personal", space_id: null, epoch: null, revision: null }, edits: { doctor: { name: "Dr. Edited" } } };
  await open({ contacts: { doctor: { name: "Dr. Sheih", phone: "671-555-0100" } } });
  await save();
  expect(f.contacts).not.toHaveBeenCalled();
  expect(notice()).toContain("changed since you started typing");
  expect(f.draft).toMatchObject({ base: { doctor: { name: "Dr. Sheih", phone: "671-555-0100" } }, edits: { doctor: { name: "Dr. Edited" } } });
  await save();
  expect(f.contacts).toHaveBeenCalledWith({ doctor: { name: "Dr. Edited", phone: "671-555-0100" } }, 2, "personal");
});
