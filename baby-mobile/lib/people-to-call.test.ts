import { describe, expect, it } from "vitest";
import {
  MAX_PEOPLE, addPerson, callLines, callSheetLines, changePerson, contactRoute, mergedPeople, moveOnSheet, movePerson, nextContactPrompt, peopleDestination,
  peopleOn, peopleProblem, peopleToSend, removePerson, samePeople, savedPeople, toggleOnSheet, withPeopleDraft,
} from "./contacts";
import type { Bootstrap, DeviceState, People, Person } from "./models";

// Leon's list, Dec 6 (#905).
const clinic: Person = { id: "c", name: "Dr. Sheih’s clinic", phone: "671-555-0100", note: "Not sure if it’s time, office hours", call: true, role: "doctor" };
const sheih: Person = { id: "s", name: "Dr. Sheih", phone: "671-555-0199", note: "Emergencies", call: true, role: "doctor_after_hours" };
const hospital: Person = { id: "g", name: "Guam Memorial", phone: "671-555-0103", note: "Where we’re delivering", call: false, role: "delivery" };
const list = (entries: Person[], call_sheet: string[] = []): People => ({ entries, call_sheet });
const today = new Date(2026, 11, 6);
const account = (extra: Partial<Bootstrap> = {}) => ({ contacts: {}, children: [{ id: "e", name: "Noa", revision: 1, due_date: "2027-02-01" }], spaces: [], personal_space_id: "p", ...extra }) as Bootstrap;
const withList = (people: People, care: object = {}) => account({ care_contacts: { space_id: "f", epoch: "e1", revision: 3, shared: true, people, ...care } });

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
  it("asks for people to call only while the list is empty", () => {
    expect(nextContactPrompt(withList(list([])), today, () => true)).toEqual({ title: "Add people to call", open: "people" });
    expect(nextContactPrompt(withList(list([hospital])), today, () => true)).toBeNull();
  });
});

describe("changing the list", () => {
  const three = list([clinic, sheih, hospital], ["c"]);
  it("adds up to eight, each with a call button, and edits only the one she's in", () => {
    const added = addPerson(three, "n");
    expect(added.entries.at(-1)).toEqual({ id: "n", name: "", phone: "", note: "", call: true });
    const full = list(Array.from({ length: MAX_PEOPLE }, (_, i) => ({ id: `p${i}`, name: `P${i}`, call: false })));
    expect(addPerson(full, "x")).toBe(full);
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
  it("says what stops a save, by name", () => {
    expect(peopleProblem(three)).toBe("");
    expect(peopleProblem(list([{ id: "a", name: " ", phone: "", call: false }]))).toMatch(/name or a number/);
    expect(peopleProblem(list([{ ...sheih, phone: "soon" }]))).toMatch(/^Dr. Sheih: That number doesn’t look right/);
    expect(peopleProblem(list([{ ...hospital, phone: "", call: true }]))).toMatch(/^Guam Memorial: add a number for the call button/);
    expect(peopleProblem(list([{ ...hospital, call: false, phone: "" }]))).toBe("");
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
  it("her own edit wins for that person, and her order and call sheet win when she changed them", () => {
    const mine = moveOnSheet(toggleOnSheet(movePerson(changePerson(base, "s", { note: "Nights" }), "g", -1), "g"), "g", -1);
    const theirs = list([clinic, { ...sheih, note: "Weekends" }, hospital, { id: "t", name: "Tita", call: false }], []);
    const merged = mergedPeople(base, mine, theirs);
    expect(merged.entries.map((one) => [one.id, one.note])).toEqual([["c", clinic.note], ["g", hospital.note], ["s", "Nights"], ["t", undefined]]);
    expect(merged.call_sheet).toEqual(["g", "c"]);
  });
  it("someone she removed comes back if they changed them since, and stays gone if not", () => {
    const mine = removePerson(removePerson(base, "g"), "s");
    const merged = mergedPeople(base, mine, list([clinic, sheih, { ...hospital, phone: "671-555-0333" }], ["c"]));
    expect(merged.entries.map((one) => one.id)).toEqual(["c", "g"]);
  });
});

describe("where a list is saved", () => {
  it("only to the record it was started for, and kept while it differs from where it started", () => {
    const started = peopleDestination(withList(list([clinic])))!;
    expect(contactRoute(started, peopleDestination(withList(list([clinic]))))).toEqual({ via: "care", to: started });
    expect(contactRoute(started, peopleDestination(withList(list([clinic]), { space_id: null, epoch: null, shared: false })))).toEqual({ via: "stranded" });
    expect(contactRoute(started, peopleDestination(account({ care_contacts: { space_id: "f", revision: 3, shared: true } })))).toEqual({ via: "stranded" });
    const state = { bootstrap: { generation: 2 } } as DeviceState, draft = { generation: 2, to: started, base: list([clinic]), people: list([clinic, sheih]) };
    expect(withPeopleDraft(state, draft, 2).peopleDraft).toEqual(draft);
    expect(withPeopleDraft({ ...state, peopleDraft: draft }, { ...draft, people: list([clinic]) }, 2).peopleDraft).toBeUndefined();
    expect(withPeopleDraft(state, draft, 3)).toBe(state);
  });
});
