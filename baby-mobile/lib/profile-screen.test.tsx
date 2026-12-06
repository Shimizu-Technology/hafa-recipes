import React from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
const f = vi.hoisted(() => ({ boot: {} as any, draft: undefined as any, people: undefined as any, profile: vi.fn(), contacts: vi.fn(), careContacts: vi.fn(), toast: vi.fn(), back: vi.fn() }));
vi.mock("react-native", () => ({ View: "View", useWindowDimensions: () => ({ fontScale: 1 }) }));
vi.mock("expo-router", () => ({ router: { back: f.back } }));
vi.mock("@/lib/context", () => ({ useBaby: () => ({ state: { bootstrap: f.boot, contactDraft: f.draft, peopleDraft: f.people }, api: { profile: f.profile, contacts: f.contacts, careContacts: f.careContacts },
  commit: async (change: (s: any) => any) => { const next = change({ bootstrap: f.boot, contactDraft: f.draft, peopleDraft: f.people }); f.boot = next.bootstrap; f.draft = next.contactDraft; f.people = next.peopleDraft; } }) }));
vi.mock("@/lib/models", () => import("./models"));
vi.mock("@/components/ui", () => ({ Button: "Button", Copy: "Copy", Field: "Field", Notice: "Notice", Screen: ({ children, footer }: { children: unknown; footer: unknown }) => [children, footer], useToast: () => f.toast }));
import ProfileDetails from "../app/profile";

let view: ReactTestRenderer;
const fields = () => view.root.findAll((n) => String(n.type) === "Field");
const type = (index: number, text: string) => act(async () => fields()[index].props.onChange(text));
const save = () => act(async () => view.root.findByType("Button" as React.ElementType).props.onPress());
// Leon's numbers, as an older build saved them and #905's list holds them.
const sheih = { name: "Dr. Sheih", phone: "671-555-0100", after_hours_phone: "671-555-0199" }, memorial = { name: "Guam Memorial", phone: "671-555-0103" };
const listed = { entries: [{ id: "doctor", name: "Dr. Sheih", phone: "671-555-0100", note: "Office hours", call: true, role: "doctor" }], call_sheet: ["doctor"] };
const open = async (extra: object = {}) => {
  f.boot = { generation: 2, active: true, profile: { display_name: "", timezone: "Pacific/Guam", ai_consent: true }, children: [{ id: "e", name: "Noa", due_date: "2030-01-01" }],
    spaces: [{ id: "f", kind: "family", role: "parent" }], contacts: { doctor: sheih, delivery: memorial },
    care_contacts: { space_id: "f", epoch: "e1", revision: 3, shared: true, contacts: { doctor: sheih, delivery: memorial }, people: listed }, ...extra };
  await act(async () => { view = create(<ProfileDetails />); });
};
afterEach(async () => { await act(async () => view.unmount()); vi.unstubAllGlobals(); });
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  f.profile.mockReset().mockImplementation(async (value: object) => ({ ...f.boot.profile, ...value }));
  f.contacts.mockReset(); f.careContacts.mockReset(); f.draft = undefined; f.people = undefined; f.toast.mockClear(); f.back.mockClear();
});

it("asks for her name only: no doctor or delivery boxes, and no list, which has its own screen", async () => {
  await open();
  expect(fields().map((n) => n.props.label)).toEqual(["Your name"]);
  expect(fields()[0].props.autoFocus).toBe(true);
  const shown = JSON.stringify(view.toJSON());
  for (const gone of ["Dr. Sheih", "671-555-0100", "Guam Memorial", "Where you plan to deliver", "People to call"]) expect(shown).not.toContain(gone);
});
it("saves her name and leaves the saved doctor, delivery and list exactly as they were", async () => {
  await open();
  const before = JSON.stringify({ contacts: f.boot.contacts, care: f.boot.care_contacts });
  await type(0, " Kami ");
  await save();
  expect(f.profile.mock.calls[0][0]).toEqual({ display_name: "Kami", timezone: expect.any(String) });
  expect(f.contacts).not.toHaveBeenCalled();
  expect(f.careContacts).not.toHaveBeenCalled();
  expect(JSON.stringify({ contacts: f.boot.contacts, care: f.boot.care_contacts })).toBe(before);
  expect(f.toast).toHaveBeenCalledWith("Your details are saved.");
  expect(f.back).toHaveBeenCalled();
});
it("never sends a doctor or delivery draft an older build kept, and leaves it on this phone", async () => {
  const older = { generation: 2, to: { kind: "family", space_id: "f", epoch: "e1", revision: 3 }, base: {}, edits: { doctor: { phone: "671-555-0111" } } };
  f.draft = older;
  await open();
  await save();
  expect(f.contacts).not.toHaveBeenCalled();
  expect(f.careContacts).not.toHaveBeenCalled();
  expect(f.draft).toEqual(older);
});
it("never sends a list draft from here, which is People to call's to save", async () => {
  f.people = { generation: 2, to: { kind: "family", space_id: "f", epoch: "e1", revision: 3 }, base: listed, people: { ...listed, entries: [{ ...listed.entries[0], note: "Emergencies" }] } };
  await open();
  await save();
  expect(f.careContacts).not.toHaveBeenCalled();
  expect(f.people.people.entries[0].note).toBe("Emergencies");
});
it("sends neither a name she didn't edit nor anything else", async () => {
  await open({ profile: { display_name: "Leon", timezone: "Pacific/Guam" } });
  expect(fields()[0].props.autoFocus).toBe(false);
  await save();
  expect(f.profile.mock.calls[0][0]).toEqual({ timezone: expect.any(String) });
});
it("with no signal, says so and stays", async () => {
  await open();
  f.profile.mockRejectedValueOnce(new TypeError("Network request failed"));
  await type(0, "Kami");
  await save();
  expect(view.root.findAll((n) => String(n.type) === "Notice")).toHaveLength(1);
  expect(f.back).not.toHaveBeenCalled();
  expect(fields()[0].props.value).toBe("Kami");
});
