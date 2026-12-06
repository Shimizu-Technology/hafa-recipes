import { describe, expect, it } from "vitest";
import {
  MAX_PEOPLE, addPerson, callLines, callSheetLines, canAddPerson, changePerson, contactRoute, draftHere, feverCallNumber, mergedPeople, moveOnSheet, movePerson, nextContactPrompt, peopleDestination, pinnedCall,
  peopleOn, peopleProblem, peopleToSend, removePerson, samePeople, savedPeople, toggleOnSheet, withPeopleDraft,
  mayHold, purgeEndedFamilies, withCareContacts, withContactDraft,
} from "./contacts";
import { fencedState } from "./outbox";
import type { Bootstrap, DeviceState, People, Person } from "./models";

// Leon's list, Dec 6 (#905).
const clinic: Person = { id: "c", name: "Dr. Sheih’s clinic", phone: "671-555-0100", note: "Not sure if it’s time, office hours", call: true, role: "doctor" };
const sheih: Person = { id: "s", name: "Dr. Sheih", phone: "671-555-0199", note: "Emergencies", call: true, role: "doctor_after_hours" };
const hospital: Person = { id: "g", name: "Guam Memorial", phone: "671-555-0103", note: "Where we’re delivering", call: false, role: "delivery" };
const list = (entries: Person[], call_sheet: string[] = []): People => ({ entries, call_sheet });
const today = new Date(2026, 11, 6);
const account = (extra: Partial<Bootstrap> = {}) => ({ active: true, contacts: {}, children: [{ id: "e", name: "Noa", revision: 1, due_date: "2027-02-01" }], spaces: [], personal_space_id: "p", ...extra }) as Bootstrap;
const withList = (people: People, care: object = {}) => account({ spaces: [{ id: "f", kind: "family", role: "parent", generation: 1, access_version: 1 }], care_contacts: { space_id: "f", epoch: "e1", revision: 3, shared: true, people, ...care } } as Partial<Bootstrap>);

describe("which API keeps a list", () => {
  it("only one that sends it, and an older build's fallback stays the doctor and delivery", () => {
    expect(peopleOn(withList(list([clinic])))).toBe(true);
    const older = account({ contacts: { doctor: { name: "Dr. Cruz", phone: "671-555-0101" }, delivery: { name: "GMH", phone: "671-555-0103" } }, care_contacts: { space_id: null, revision: 1, shared: false } });
    expect(peopleOn(older)).toBe(false);
    expect(savedPeople(older)).toBeUndefined();
    expect(callLines(older, today).map((line) => line.key)).toEqual(["doctor", "delivery"]);
    expect(callSheetLines(older, today).map((line) => line.contact.name)).toEqual(["GMH"]);
    expect(peopleDestination(older)).toBeNull();
  });
});

describe("Help and the call sheet", () => {
  it("Help has everyone in order with their own words, then the babies' doctors", () => {
    const lines = callLines({ ...withList(list([clinic, sheih, hospital])), children: [{ id: "k", name: "Kai", revision: 1, birth_date: "2026-11-01", details: { doctor: { name: "Dr. Lee", phone: "671-555-0102" } } }] } as Bootstrap, today);
    expect(lines.map((line) => [line.heading, line.note, line.dial])).toEqual([
      ["Dr. Sheih’s clinic", "Not sure if it’s time, office hours", true], ["Dr. Sheih", "Emergencies", true], ["Guam Memorial", "Where we’re delivering", false], ["Kai’s doctor", undefined, undefined]]);
  });
  it("the call sheet has only those she chose, in her order", () => {
    expect(callSheetLines(withList(list([clinic, sheih, hospital], ["c", "s"])), today).map((line) => line.heading)).toEqual(["Dr. Sheih’s clinic", "Dr. Sheih"]);
    expect(callSheetLines(withList(list([clinic, sheih, hospital], ["s", "c"])), today).map((line) => line.heading)).toEqual(["Dr. Sheih", "Dr. Sheih’s clinic"]);
    expect(callSheetLines(withList(list([clinic, sheih, hospital])), today)).toEqual([]);
  });
  it("pins the first on the call sheet to the timer, only with a number and a call button (#912)", () => {
    const pinned = (people: People) => pinnedCall(callSheetLines(withList(people), today))?.heading ?? null;
    expect(pinned(list([clinic, sheih, hospital], ["c", "s"]))).toBe("Dr. Sheih’s clinic");
    expect(pinned(list([clinic, sheih, hospital], ["s", "c"]))).toBe("Dr. Sheih");
    // The first one is who she chose: someone later never takes their place.
    expect(pinned(list([{ ...clinic, call: false }, sheih], ["c", "s"]))).toBeNull();
    expect(pinned(list([{ ...clinic, phone: "" }, sheih], ["c", "s"]))).toBeNull();
    expect(pinned(list([{ ...clinic, phone: undefined }, sheih], ["c", "s"]))).toBeNull();
    expect(pinned(list([hospital], ["g"]))).toBeNull();
    expect(pinned(list([clinic, sheih]))).toBeNull();
    // An older API: where she plans to deliver.
    expect(pinnedCall(callSheetLines(account({ contacts: { delivery: { name: "GMH", phone: "671-555-0103" } } }), today))?.contact.name).toBe("GMH");
    expect(pinnedCall(callSheetLines(account({ contacts: { delivery: { name: "GMH" } } }), today))).toBeNull();
  });
  it("shows a name with no number as text, and a call button only with a number", () => {
    const lines = callLines(withList(list([{ id: "d", name: "Dr. Sheih", call: true, role: "doctor" }, { id: "e", note: "Clinic", call: true, role: "doctor_after_hours" }])), today);
    expect(lines.map((line) => [line.heading, line.note, line.contact.phone])).toEqual([["Dr. Sheih", undefined, undefined], ["", "Clinic", undefined]]);
  });
  it("asks for people to call only while the list is empty", () => {
    expect(nextContactPrompt(withList(list([])), today, () => true)).toEqual({ title: "Add people to call" });
    expect(nextContactPrompt(withList(list([hospital])), today, () => true)).toBeNull();
  });
  it("once a baby's here, asks for their doctor, opening that baby's, until one with a number is saved on the baby", () => {
    const kai = { id: "k", name: "Kai", revision: 1, birth_date: "2026-11-01" }, born = (people: People, details = {}) => ({ ...withList(people), children: [{ ...kai, details }] }) as Bootstrap;
    expect(nextContactPrompt(born(list([clinic, hospital])), today, () => true)).toEqual({ title: "Add Kai’s doctor", child: "k" });
    // Someone added to the list isn't the baby's doctor: only the baby's own doctor counts.
    expect(nextContactPrompt(born(list([clinic, { id: "l", name: "Dr. Lee", phone: "671-555-0102", call: true }])), today, () => true)).toEqual({ title: "Add Kai’s doctor", child: "k" });
    expect(nextContactPrompt(born(list([clinic]), { doctor: { name: "Dr. Lee" } }), today, () => true)).toEqual({ title: "Add Kai’s doctor", child: "k" });
    expect(nextContactPrompt(born(list([clinic]), { doctor: { name: "Dr. Lee", phone: "671-555-0102" } }), today, () => true)).toBeNull();
    // Nothing to someone who can't change the baby, or before the API keeps a list.
    expect(nextContactPrompt(born(list([clinic])), today, () => false)).toBeNull();
    expect(nextContactPrompt(account({ contacts: {}, care_contacts: { space_id: null, revision: 1, shared: false } } as Partial<Bootstrap>), today, () => true)).toBeNull();
  });
  it("the fever line calls only the baby's own saved doctor, never anyone on the list, and with none it's Help (#889)", () => {
    const kai = { id: "k", name: "Kai", revision: 1, birth_date: "2026-11-01" },
      lee: Person = { id: "l", name: "Dr. Lee, pediatrician", phone: "671-555-0102", note: "Anytime", call: true },
      people = withList(list([clinic, sheih, lee, hospital]));
    expect(feverCallNumber({ ...kai, details: { doctor: { name: "Dr. Cruz", phone: "671-555-0101" } } }, people)).toMatchObject({ heading: "Kai’s doctor", contact: { phone: "671-555-0101" } });
    expect(feverCallNumber({ ...kai, details: {} }, people)).toBeNull();
    expect(feverCallNumber(undefined, people)).toBeNull();
  });
});

describe("changing the list", () => {
  const three = list([clinic, sheih, hospital], ["c"]);
  it("adds up to eight of her own besides the doctor and delivery entries, and edits only the one she's in", () => {
    const added = addPerson(three, "n");
    expect(added.entries.at(-1)).toEqual({ id: "n", name: "", phone: "", note: "", call: true });
    const mine = Array.from({ length: MAX_PEOPLE }, (_, i): Person => ({ id: `p${i}`, name: `P${i}`, call: false })), full = list([...mine, clinic, sheih, hospital]);
    expect(canAddPerson(list([...mine.slice(1), clinic, sheih, hospital]))).toBe(true);
    expect(canAddPerson(full)).toBe(false);
    expect(addPerson(full, "x")).toBe(full);
    expect(peopleProblem(full, full)).toBe("");
    expect(peopleProblem(list([...mine, { id: "p9", name: "P9", call: false }]), full)).toMatch(/Up to 8 people/);
    expect(changePerson(three, "s", { note: "Labor at night" }).entries.map((one) => one.note)).toEqual([clinic.note, "Labor at night", hospital.note]);
  });
  it("moves up and down, and not past either end", () => {
    expect(movePerson(three, "g", -1).entries.map((one) => one.id)).toEqual(["c", "g", "s"]);
    expect(movePerson(three, "c", -1).entries.map((one) => one.id)).toEqual(["c", "s", "g"]);
    expect(movePerson(three, "g", 1).entries.map((one) => one.id)).toEqual(["c", "s", "g"]);
  });
  it("chooses who's on the call sheet and its order apart from Help's", () => {
    const both = toggleOnSheet(three, "s");
    expect(both.call_sheet).toEqual(["c", "s"]);
    expect(moveOnSheet(both, "s", -1).call_sheet).toEqual(["s", "c"]);
    expect(moveOnSheet(both, "s", -1).entries.map((one) => one.id)).toEqual(["c", "s", "g"]);
    expect(toggleOnSheet(both, "c").call_sheet).toEqual(["s"]);
  });
  it("removing someone takes them off the call sheet too", () => {
    expect(removePerson(three, "c")).toEqual(list([sheih, hospital], []));
  });
  it("says what stops a save, by name, only about someone she changed", () => {
    const none = list([]);
    expect(peopleProblem(three, three)).toBe("");
    expect(peopleProblem(list([{ id: "a", name: " ", phone: "", call: false }]), none)).toMatch(/name or a number/);
    expect(peopleProblem(list([{ ...sheih, phone: "soon" }]), none)).toMatch(/^Dr. Sheih: That number doesn’t look right/);
    // With no number, a call button just doesn't show.
    expect(peopleProblem(list([{ ...hospital, phone: "", call: true }]), none)).toBe("");
    // An entry an older build emptied, or a name with no number, doesn't stop her saving anything else.
    const emptied: Person = { id: "doctor", note: "Clinic", call: true, role: "doctor" }, saved = list([emptied, { ...sheih, phone: "soon" }]);
    // Its note or call preference can change; its name or number, once touched, has to say who it is.
    expect(peopleProblem(changePerson(saved, "doctor", { call: false, note: "Front desk" }), saved)).toBe("");
    expect(peopleProblem(changePerson(saved, "doctor", { name: " " }), saved)).toBe("");
    expect(peopleProblem(changePerson(changePerson(saved, "doctor", { phone: "671-555-0100" }), "doctor", { phone: "" }), saved)).toBe("");
    expect(peopleProblem(changePerson(list([{ ...clinic }]), "c", { name: "", phone: "" }), list([clinic]))).toMatch(/name or a number/);
    expect(peopleToSend(saved).entries[0]).toEqual({ id: "doctor", name: null, phone: null, note: "Clinic", call: false });
    expect(peopleProblem(addPerson(saved, "n"), saved)).toMatch(/name or a number/);
    expect(peopleProblem(changePerson(addPerson(saved, "n"), "n", { name: "Mom" }), saved)).toBe("");
  });
  it("sends what she typed cleaned up like any number, and never a role", () => {
    expect(peopleToSend(list([{ id: "a", name: " Mom ", phone: "671‑555‑0150", note: " ", call: true, role: "doctor" }], ["a", "gone"]))).toEqual(
      list([{ id: "a", name: "Mom", phone: "671-555-0150", note: null, call: true }], ["a"]));
    expect(samePeople(three, list([{ ...clinic, name: "Dr. Sheih’s clinic " }, sheih, hospital], ["c"]))).toBe(true);
  });
});

describe("when someone else saved first", () => {
  const base = list([clinic, sheih, hospital], ["c"]);
  it("keeps what she changed and takes everything else from theirs", () => {
    const mine = changePerson(addPerson(base, "mom"), "mom", { name: "Mom", phone: "671-555-0150" });
    const theirs = list([{ ...clinic, phone: "671-555-0111" }, sheih], ["c", "s"]);
    expect(mergedPeople(base, mine, theirs)).toEqual(list([{ ...clinic, phone: "671-555-0111" }, sheih, { id: "mom", name: "Mom", phone: "671-555-0150", note: "", call: true }], ["c", "s"]));
  });
  it("for someone they both changed, only the fields she changed are hers, so the other phone's new number stays", () => {
    const mine = changePerson(base, "c", { note: "Before 5 only" });
    const merged = mergedPeople(base, mine, list([{ ...clinic, phone: "671-555-0111" }, sheih, hospital], ["c"]));
    expect(merged.entries[0]).toEqual({ ...clinic, phone: "671-555-0111", note: "Before 5 only" });
    // And the other way round: her number over their note.
    const other = mergedPeople(base, changePerson(base, "c", { phone: "671-555-0122" }), list([{ ...clinic, note: "Weekdays" }, sheih, hospital], ["c"]));
    expect(other.entries[0]).toEqual({ ...clinic, phone: "671-555-0122", note: "Weekdays" });
  });
  it("her own edit wins for that person, and her order and call sheet win when she changed them", () => {
    const mine = moveOnSheet(toggleOnSheet(movePerson(changePerson(base, "s", { note: "Nights" }), "g", -1), "g"), "g", -1);
    const theirs = list([clinic, { ...sheih, note: "Weekends" }, hospital, { id: "t", name: "Tita", call: false }], []);
    const merged = mergedPeople(base, mine, theirs);
    expect(merged.entries.map((one) => [one.id, one.note])).toEqual([["c", clinic.note], ["g", hospital.note], ["s", "Nights"], ["t", undefined]]);
    // Her addition on their sheet, which no longer has the clinic.
    expect(merged.call_sheet).toEqual(["g"]);
  });
  it("makes her call-sheet adds and removals on their sheet, and keeps theirs", () => {
    const mine = toggleOnSheet(toggleOnSheet(base, "c"), "s");
    const merged = mergedPeople(base, mine, list([clinic, sheih, hospital], ["g", "c"]));
    expect(merged.call_sheet).toEqual(["g", "s"]);
    // Their deleting someone she just added to the sheet takes them off it.
    expect(mergedPeople(base, toggleOnSheet(base, "s"), list([clinic, hospital], ["c"])).call_sheet).toEqual(["c"]);
    // And one phone deleting A while the other adds B to the sheet keeps B.
    const a = list([clinic, sheih, hospital], ["c"]);
    expect(mergedPeople(a, toggleOnSheet(a, "g"), list([sheih, hospital], [])).call_sheet).toEqual(["g"]);
  });
  it("someone they removed stays removed if she only changed a note, and comes back if she changed their number", () => {
    const theirs = list([clinic, hospital], ["c"]);
    expect(mergedPeople(base, changePerson(base, "s", { note: "Nights" }), theirs).entries.map((one) => one.id)).toEqual(["c", "g"]);
    expect(mergedPeople(base, changePerson(base, "s", { phone: "671-555-0177" }), theirs).entries.map((one) => [one.id, one.phone])).toEqual(
      [["c", "671-555-0100"], ["g", "671-555-0103"], ["s", "671-555-0177"]]);
  });
  it("keeps her reorder of people they both have, with their additions after, in their order", () => {
    const a: Person = { id: "a", name: "A", call: false }, b: Person = { id: "b", name: "B", call: false }, c: Person = { id: "c", name: "C", call: false }, d: Person = { id: "d", name: "D", call: false };
    expect(mergedPeople(list([a, b]), list([b, a]), list([a, b, c])).entries.map((one) => one.id)).toEqual(["b", "a", "c"]);
    expect(mergedPeople(list([a, b]), list([b, a, d]), list([a, b, c])).entries.map((one) => one.id)).toEqual(["b", "a", "d", "c"]);
    expect(mergedPeople(list([a, b]), list([b, a]), list([c, a, b])).entries.map((one) => one.id)).toEqual(["b", "a", "c"]);
    // Without a reorder of hers, theirs stands, and her additions follow.
    expect(mergedPeople(list([a, b]), list([a, b, d]), list([b, a, c])).entries.map((one) => one.id)).toEqual(["b", "a", "c", "d"]);
  });
  it("keeps her call-sheet reorder when the other phone only changed a note", () => {
    const two = list([clinic, hospital], ["c", "g"]), mine = moveOnSheet(two, "g", -1);
    const merged = mergedPeople(two, mine, list([{ ...clinic, note: "Weekdays" }, hospital], ["c", "g"]));
    expect(merged.call_sheet).toEqual(["g", "c"]);
    expect(merged.entries[0].note).toBe("Weekdays");
    expect(samePeople(merged, list([{ ...clinic, note: "Weekdays" }, hospital], ["c", "g"]))).toBe(false);
    // Her reorder among those kept, with their addition kept in its place.
    const three = list([clinic, sheih, hospital], ["c", "s"]);
    expect(mergedPeople(three, moveOnSheet(three, "s", -1), list([clinic, sheih, hospital], ["c", "g", "s"])).call_sheet).toEqual(["s", "g", "c"]);
  });
  it("someone she removed comes back if they changed them since, and stays gone if not", () => {
    const mine = removePerson(removePerson(base, "g"), "s");
    const merged = mergedPeople(base, mine, list([clinic, sheih, { ...hospital, phone: "671-555-0333" }], ["c"]));
    expect(merged.entries.map((one) => one.id)).toEqual(["c", "g"]);
  });
});

describe("whose contacts this phone holds", () => {
  const parent = { id: "f", kind: "family" as const, role: "parent" as const, generation: 1, access_version: 1 };
  const draftFor = (space_generation?: number) => ({ generation: 2, to: { kind: "family" as const, space_id: "f", epoch: "e1", revision: 3, ...(space_generation ? { space_generation } : {}) },
    base: list([clinic]), people: list([{ ...clinic, note: "Secret" }]) });
  const legacyFor = (space_generation?: number) => ({ generation: 2, to: { kind: "family" as const, space_id: "f", epoch: "e1", revision: 3, ...(space_generation ? { space_generation } : {}) }, edits: { doctor: { phone: "671-555-0111" } } });
  const holding = (bootstrap: object) => ({ bootstrap: { ...withList(list([clinic])), generation: 2, ...bootstrap }, peopleDraft: draftFor(1), contactDraft: legacyFor(1), records: [] }) as unknown as DeviceState;
  it("mirrors the API: an active membership, and an active parent's place in that family", () => {
    expect(mayHold({ active: true, spaces: [parent] }, "f")).toBe(true);
    expect(mayHold({ active: true, spaces: [parent] }, null)).toBe(true);
    expect(mayHold({ active: false, spaces: [parent] }, "f")).toBe(false);
    expect(mayHold({ spaces: [parent] }, "f")).toBe(false);
    expect(mayHold({ active: true, spaces: [{ ...parent, role: "caregiver" }] }, "f")).toBe(false);
    expect(mayHold({ active: true, spaces: [parent] }, "f", 2)).toBe(false);
  });
  it("with her membership inactive (erased on an older build) and a parent's place still listed, holds and shows none of the family's", () => {
    const erased = purgeEndedFamilies(holding({ active: false, spaces: [parent] }));
    expect(erased.bootstrap?.care_contacts).toBeUndefined();
    expect(erased.peopleDraft).toBeUndefined();
    expect(erased.contactDraft).toBeUndefined();
    expect(callLines(erased.bootstrap, today).concat(callSheetLines(erased.bootstrap, today)).map((line) => line.heading)).not.toContain("Dr. Sheih’s clinic");
    const later = withCareContacts(erased, withList(list([clinic])).care_contacts!);
    expect(later.bootstrap?.care_contacts).toBeUndefined();
    expect(withContactDraft(erased, legacyFor(1), 2).contactDraft).toBeUndefined();
  });
  it("treats the same family id at a new generation as another family: its drafts go, and its record stays", () => {
    const next = purgeEndedFamilies(holding({ spaces: [{ ...parent, generation: 2 }] }));
    expect(next.peopleDraft).toBeUndefined();
    expect(next.contactDraft).toBeUndefined();
    expect(next.bootstrap?.care_contacts?.space_id).toBe("f");
    expect(draftHere(draftFor(1), { ...withList(list([clinic])), generation: 2, spaces: [{ ...parent, generation: 2 }] } as Bootstrap)).toBe(false);
    expect(draftHere(draftFor(1), { ...withList(list([clinic])), generation: 2, spaces: [parent] } as Bootstrap)).toBe(true);
    // A save answered for generation 1 isn't written over generation 2.
    expect(withCareContacts(next, { ...next.bootstrap!.care_contacts!, revision: 9 }, 1).bootstrap?.care_contacts?.revision).toBe(3);
    // And the bootstrap merge that sees the new generation takes everything of the old one.
    const fenced = fencedState({ ...holding({ spaces: [parent] }), drafts: {}, outbox: [], imports: [], changes: undefined } as DeviceState,
      { generation: 2, spaces: [{ ...parent, generation: 2 }] } as Bootstrap);
    expect(fenced.peopleDraft).toBeUndefined();
    expect(fenced.contactDraft).toBeUndefined();
  });
  it("never lets a save's late answer put back an older list, or a new epoch or record that only a bootstrap brings", () => {
    const state = holding({ spaces: [parent] }), held = state.bootstrap!.care_contacts!;
    expect(withCareContacts(state, { ...held, revision: 2 }).bootstrap?.care_contacts?.revision).toBe(3);
    expect(withCareContacts(state, { ...held, revision: 3 }).bootstrap?.care_contacts?.revision).toBe(3);
    expect(withCareContacts(state, { ...held, revision: 4 }).bootstrap?.care_contacts?.revision).toBe(4);
    expect(withCareContacts(state, { ...held, epoch: "e2", revision: 9 }).bootstrap?.care_contacts?.epoch).toBe("e1");
    expect(withCareContacts(state, { space_id: null, epoch: null, revision: 9, shared: false }).bootstrap?.care_contacts?.space_id).toBe("f");
    const none = { ...state, bootstrap: { ...state.bootstrap!, care_contacts: undefined } };
    expect(withCareContacts(none, held).bootstrap?.care_contacts).toEqual(held);
  });
  it("records the family's generation in where a draft is for", () => {
    expect(peopleDestination(withList(list([clinic])))?.space_generation).toBe(1);
  });
});

describe("where a list is saved", () => {
  it("only to the record it was started for, and kept while it differs from where it started", () => {
    const started = peopleDestination(withList(list([clinic])))!;
    expect(contactRoute(started, peopleDestination(withList(list([clinic]))))).toEqual({ via: "care", to: started });
    expect(contactRoute(started, peopleDestination(withList(list([clinic]), { space_id: null, epoch: null, shared: false })))).toEqual({ via: "stranded" });
    expect(contactRoute(started, peopleDestination(account({ care_contacts: { space_id: "f", revision: 3, shared: true } })))).toEqual({ via: "stranded" });
    const state = { bootstrap: { ...withList(list([clinic])), generation: 2 } } as DeviceState, draft = { generation: 2, to: started, base: list([clinic]), people: list([clinic, sheih]) };
    expect(withPeopleDraft(state, draft, 2).peopleDraft).toEqual(draft);
    expect(withPeopleDraft({ ...state, peopleDraft: draft }, { ...draft, people: list([clinic]) }, 2).peopleDraft).toBeUndefined();
    expect(withPeopleDraft(state, draft, 3)).toBe(state);
  });
  it("never shows or keeps a draft once she saves somewhere else, such as after leaving the family", () => {
    const family = { ...withList(list([clinic])), generation: 2 }, started = peopleDestination(family)!, draft = { generation: 2, to: started, base: list([clinic]), people: list([{ ...clinic, note: "Secret" }]) };
    expect(draftHere(draft, family)).toBe(true);
    expect(draftHere({ ...draft, to: { ...started, revision: 9 } }, family)).toBe(true);
    const left = { ...withList(list([]), { space_id: null, epoch: null, shared: false }), spaces: [], generation: 2 };
    expect(draftHere(draft, left)).toBe(false);
    expect(draftHere(draft, { ...family, generation: 3 })).toBe(false);
    expect(withPeopleDraft({ bootstrap: left, peopleDraft: draft } as unknown as DeviceState, draft, 2).peopleDraft).toBeUndefined();
    // Still a parent there, with her own record in its place (069 reverted): it waits, unshown.
    const reverted = { ...withList(list([]), { space_id: null, epoch: null, shared: false }), generation: 2 };
    expect(draftHere(draft, reverted)).toBe(false);
    expect(withPeopleDraft({ bootstrap: reverted } as DeviceState, draft, 2).peopleDraft).toEqual(draft);
  });
});
