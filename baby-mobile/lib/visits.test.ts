import { describe, expect, it } from "vitest";
import type { FamilyMember } from "./family";
import { emptyState, optimisticRecord, type BabyRecord, type Child, type DeviceState, type EventOccurrence, type RecordData } from "./models";
import { visitReturn, visitCapture, fitsVisit, hasItsBox, heldDrafts, holdDraft, looseQuestions, newQuestion, newVisitNote, nextAppointment, nextFitting, nextVisitDraft, numbersLink, parentsFrom, questionDefault, readParents, questionFits, questionVisits, questionWords, visitAfter, visitFollowUps, visitMember, visitNumbers, visitPeople, visitBaby, visitNotes, visitQuestions, withFittingVisit, withVisitLink, withVisitRows } from "./visits";

const guam = "Pacific/Guam", isQuestion = (item: BabyRecord) => item.kind === "question";
const row = (id: string, kind: BabyRecord["kind"], data: RecordData = {}, occurred_at = "2026-11-01T00:00:00Z", body = "") => optimisticRecord({ id, kind, title: id, body, child_id: null, occurred_at, data });
const when = (id: string, at: string, category: EventOccurrence["category"] = "appointment"): EventOccurrence => ({ event_id: id, original_start: at, occurrence_start: at, occurrence_end: null, all_day: false, timezone: guam, title: id, category, location: null, attendees: [], child_id: null, repeats: false, changed: false, revision: 1 });

describe("half-typed words on an appointment", () => {
  it("are still there when its screen opens again, for that visit and account", () => {
    holdDraft("kami:question", "visit:mia", "Is a tarry");
    holdDraft("kami:question", "other:mia", "Another");
    expect(heldDrafts("kami:question")).toEqual({ "visit:mia": "Is a tarry", "other:mia": "Another" });
    expect(heldDrafts("kami:note")).toEqual({});
    expect(heldDrafts("leon:question")).toEqual({});
  });
  it("clear once they're saved", () => {
    holdDraft("kami:question", "visit:mia", "");
    expect(heldDrafts("kami:question")["visit:mia"]).toBe("");
  });
});

describe("what belongs to a visit", () => {
  const rows = [row("q1", "question", { event_id: "visit" }, "2026-11-02T00:00:00Z"), row("q2", "question", { event_id: "visit" }, "2026-11-01T00:00:00Z"), row("other", "question", { event_id: "another" }), row("loose", "question"),
    row("said", "journal", { event_id: "visit", provenance: "clinician_instruction" }), row("mine", "journal", { event_id: "visit" }), row("diary", "journal", { provenance: "clinician_instruction" })];
  it("lists its questions in the order she wrote them, and only its own", () => {
    expect(visitQuestions(rows, "visit").map((item) => item.id)).toEqual(["q2", "q1"]);
  });
  it("lists only what the doctor said as after-visit notes", () => {
    expect(visitNotes(rows, "visit").map((item) => item.id)).toEqual(["said"]);
  });
  it("offers only questions on no visit to link", () => {
    expect(looseQuestions(rows, "kami").map((item) => item.id)).toEqual(["loose"]);
  });
  it("offers a child's visit only that child's questions, and a parent's visit only that parent's own", () => {
    const person = (id: string, child: string | null) => ({ ...row(id, "question"), child_id: child }), mixed = [person("noas", "noa"), person("kais", "kai"), person("general", null)];
    expect(looseQuestions(mixed, "kami", { child_id: "noa" }).map((item) => item.id)).toEqual(["noas"]);
    expect(looseQuestions(mixed, "kami", { child_id: null }).map((item) => item.id)).toEqual(["general"]);
  });
  it("lets go of a visit when the question moves to a baby it doesn't fit", () => {
    const visit = { ...row("visit", "event"), child_id: "noa" }, draft = { ...row("q", "question", { event_id: "visit" }), child_id: "kai", files: [], existing: true };
    expect(withFittingVisit(draft, [visit], "kami").data.event_id).toBeNull();
    expect(withFittingVisit({ ...draft, child_id: "noa" }, [visit], "kami").data.event_id).toBe("visit");
    expect(withFittingVisit(draft, [], "kami").data.event_id).toBe("visit");
    // A note keeps the API's looser rule: one about no baby fits any visit.
    expect(withFittingVisit({ ...draft, kind: "journal" as const, child_id: null }, [visit], "kami").data.event_id).toBe("visit");
  });
  it("lets go of another person's visit when a question's person changes, either way (D3b review)", () => {
    const noas = { ...row("noas", "event"), child_id: "noa" }, kamis = { ...row("kamis", "event", { for_member: "kami" }), created_by: "leon" },
      asked = (child: string | null, visit: string) => ({ ...row("q", "question", { event_id: visit }), child_id: child, created_by: "kami", files: [] });
    // Picked the baby's visit, then made it a question for Me: not hers to bring to the baby's checkup.
    expect(withFittingVisit(asked(null, "noas"), [noas, kamis], "kami").data.event_id).toBeNull();
    // Picked her own visit, then made it about the baby.
    expect(withFittingVisit(asked("noa", "kamis"), [noas, kamis], "kami").data.event_id).toBeNull();
    expect(withFittingVisit(asked(null, "kamis"), [noas, kamis], "kami").data.event_id).toBe("kamis");
    // Leon's question, asked on Kami's visit page, keeps its link while he edits only its words.
    const leons = { ...row("q", "question", { event_id: "kamis" }), created_by: "leon" };
    expect(withFittingVisit({ ...leons, body: "Reworded", files: [], existing: true }, [kamis, leons], "leon").data.event_id).toBe("kamis");
    expect(withFittingVisit({ ...leons, child_id: "noa", files: [], existing: true }, [kamis, leons], "leon").data.event_id).toBeNull();
  });
  it("reads a question in her whole words", () => {
    expect(questionWords(row("short", "question", {}, undefined, "All of it, however long"))).toBe("All of it, however long");
  });
});
describe("writing for a visit", () => {
  const visit = { id: "visit", child_id: "baby" };
  it("a question carries the event and the baby, and an untitled one is listed by its first words", () => {
    const long = "w".repeat(70), written = newQuestion("q", `  ${long}\nsecond line`, visit);
    expect(written).toMatchObject({ id: "q", kind: "question", child_id: "baby", data: { event_id: "visit" }, body: `${long}\nsecond line` });
    expect([...written.title]).toHaveLength(60);
    expect(written.data.provenance).toBeUndefined();
  });
  it("what the doctor said is a journal entry marked as a clinician instruction", () => {
    expect(newVisitNote("n", "Come back in a week", visit)).toMatchObject({ kind: "journal", title: "Come back in a week", body: "Come back in a week", data: { provenance: "clinician_instruction", event_id: "visit" } });
  });
});
describe("the next visit", () => {
  const items = [when("party", "2026-12-01T00:00:00Z", "family"), when("ob", "2026-12-03T00:00:00Z"), when("later", "2026-12-10T00:00:00Z")];
  it("looks past other events to the next appointment", () => {
    expect(nextAppointment(items, new Date("2026-11-30T00:00:00Z"), guam)?.event_id).toBe("ob");
  });
  it("finds the appointment after this one", () => {
    expect(visitAfter(items, items[1])?.event_id).toBe("later");
    expect(visitAfter(items, items[2])).toBeUndefined();
  });
  it("Book next keeps the name, place, time, length, person and reminders, and leaves the note, repeat and changes behind", () => {
    const source: BabyRecord = { ...optimisticRecord({ id: "ob", kind: "event", title: "OB visit", body: "Private note", child_id: "baby", occurred_at: "2026-11-02T00:00:00Z",
      data: { timezone: guam, category: "appointment", location: "Clinic", recurrence: { frequency: "weekly" }, reminder_minutes: [60], end: "2026-11-02T00:30:00Z", exceptions: [{ original_start: "2026-11-09T00:00:00Z", cancelled: true }] } }), revision: 3 },
      shown = { ...when("ob", "2026-11-16T00:00:00.000Z"), title: "OB visit", location: "Clinic", occurrence_end: "2026-11-16T00:30:00.000Z" },
      draft = nextVisitDraft("new", source, shown);
    expect(draft).toMatchObject({ id: "new", title: "OB visit", body: "", child_id: "baby", occurred_at: "2026-11-30T00:00:00.000Z", data: { location: "Clinic", reminder_minutes: [60], end: "2026-11-30T00:30:00.000Z", category: "appointment", timezone: guam } });
    expect(draft.existing).toBeUndefined();
    expect(draft.data.recurrence).toBeUndefined();
    expect(draft.data.exceptions).toBeUndefined();
  });
  it("Book next from an all-day visit stays all day, at that midnight", () => {
    const source = row("ob", "event", { timezone: guam, all_day: true }), shown = { ...when("ob", "2026-11-15T14:00:00.000Z"), all_day: true, occurrence_end: "2026-11-16T14:00:00.000Z" };
    expect(nextVisitDraft("new", source, shown)).toMatchObject({ occurred_at: "2026-11-29T14:00:00.000Z", data: { all_day: true, end: null } });
  });
  it("stamps space_id and generation on the next-visit draft (Nit 5)", () => {
    const source = { ...row("ob", "event", { timezone: guam, all_day: true }), space_id: "fam", generation: 3 },
      shown = { ...when("ob", "2026-11-15T14:00:00.000Z"), all_day: true, occurrence_end: "2026-11-16T14:00:00.000Z" };
    expect(nextVisitDraft("new", source, shown)).toMatchObject({ space_id: "fam", generation: 3 });
  });
});
describe("the phone's copy", () => {
  const state = (records: BabyRecord[], outbox: DeviceState["outbox"] = []) => ({ ...emptyState(), records, outbox }) as DeviceState;
  it("doesn't write when nothing changed", () => {
    const question = row("q", "question"), held = state([question, row("feed", "feeding")]);
    expect(withVisitRows(held, isQuestion, [question], true)).toBe(held);
  });
  it("adds what it read, and forgets only what a whole list shows is gone", () => {
    const fresh = row("fresh", "question"), gone = row("gone", "question"), queued = row("queued", "question"), feed = row("feed", "feeding"),
      held = state([gone, queued, feed], [{ id: "m", generation: 1, type: "save", record: queued, files: [] }]);
    expect(withVisitRows(held, isQuestion, [fresh], true).records.map((item) => item.id).sort()).toEqual(["feed", "fresh", "queued"]);
    expect(withVisitRows(held, isQuestion, [fresh], false).records.map((item) => item.id).sort()).toEqual(["feed", "fresh", "gone", "queued"]);
  });
  it("picks up a link the API took off when its event was deleted", () => {
    const linked = { ...row("q", "question", { event_id: "visit" }), revision: 1 }, cleared = { ...row("q", "question"), revision: 2 };
    expect(looseQuestions(withVisitRows(state([linked]), isQuestion, [cleared], true).records, "kami").map((item) => item.id)).toEqual(["q"]);
  });
});
describe("reading one visit's records", () => {
  it("forgets only what was on this visit and isn't any more, and leaves other journal entries alone", () => {
    const belongs = (item: BabyRecord) => item.data.event_id === "visit",
      kept = row("kept", "question", { event_id: "visit" }), gone = row("gone", "journal", { event_id: "visit" }), other = row("diary", "journal"), elsewhere = row("q", "question", { event_id: "other" }),
      held = { ...emptyState(), records: [kept, gone, other, elsewhere] } as DeviceState;
    expect(withVisitRows(held, belongs, [kept], true).records.map((item) => item.id).sort()).toEqual(["diary", "kept", "q"]);
  });
});

it("does not offer a private question for a family visit even when its baby fits", () => {
  expect(fitsVisit({ child_id: "baby", space_id: "p" }, { child_id: "baby", space_id: "f" })).toBe(false);
  expect(looseQuestions([{ ...row("q", "question"), space_id: "p" }], "kami", { child_id: null, space_id: "f" })).toEqual([]);
});

it("refuses caregiver family questions and shared notes inside the capture commit; refuses removed/unknown visits", () => {
  const event = { ...row("visit", "event"), space_id: "f" }, state = { ...emptyState(), records: [event], bootstrap: { generation: 1, personal_space_id: "p", profile: { timezone: "UTC" }, spaces: [{ id: "p", kind: "personal" }, { id: "f", kind: "family", role: "caregiver" }] } } as DeviceState;
  for (const [kind, share] of [["question", false], ["journal", true]] as const) expect(() => visitCapture(state, "n", kind, "words", event, share)).toThrow(/Keep your own note/);
  const removed = { ...state, bootstrap: { ...state.bootstrap!, spaces: state.bootstrap!.spaces!.filter((s) => s.id !== "f") } };
  expect(() => visitCapture(removed, "n", "journal", "words", event, false)).toThrow(/no longer available/);
  expect(() => visitCapture({ ...state, records: [] }, "n", "journal", "words", { id: "unknown", child_id: null }, false)).toThrow(/Open this visit/);
});
it("keeps an all-day visit's day in its event zone when the profile is elsewhere", () => {
  const event = { ...row("v", "event", { all_day: true, timezone: "Pacific/Guam" }), space_id: "f", occurred_at: "2026-11-14T14:00:00Z" }, state = { ...emptyState(), records: [event], bootstrap: { generation: 1, personal_space_id: "p", profile: { timezone: "America/Los_Angeles" }, spaces: [{ id: "p", kind: "personal" }, { id: "f", kind: "family", role: "parent" }] } } as DeviceState;
  const kept = visitCapture(state, "n", "journal", "words", event, false);
  expect(kept.occurred_at).toBe("2026-11-15T20:00:00.000Z");
  const test = { ...event, data: { ...event.data, completed_test: true } };
  const question = visitCapture({ ...state, records: [test] }, "q", "question", "Ask", test, false);
  expect(question.occurred_at).toBe("2026-11-15T02:00:00.000Z");
  expect(question.data.event_id).toBeNull();
});

it.each([true, false])("keeps the effective occurrence all-day value over the base (%s)", (allDay) => {
  const event = { ...row("visit", "event", { all_day: !allDay, timezone: "Pacific/Honolulu" }), space_id: "f" },
    state = { ...emptyState(), records: [event], bootstrap: { personal_space_id: "p", generation: 1, children: [], profile: { timezone: guam }, spaces: [{ id: "f", kind: "family", role: "parent" }] } } as unknown as DeviceState,
    at = "2026-11-08T09:30:00Z", visit = { ...event, occurred_at: at, data: { ...event.data, all_day: allDay } };
  expect(visitCapture(state, "q", "question", "my words", visit, false).occurred_at).toBe(allDay ? "2026-11-07T02:00:00.000Z" : at);
});

describe("a note she keeps to herself from a family visit", () => {
  const event = { ...row("visit", "event"), space_id: "f", child_id: "baby" }, state = { ...emptyState(), records: [event],
    bootstrap: { generation: 1, personal_space_id: "p", children: [], profile: { timezone: guam }, spaces: [{ id: "p", kind: "personal" }, { id: "f", kind: "family", role: "parent" }] } } as unknown as DeviceState;
  it("keeps her own link to the visit, never the family's, and a private question keeps neither", () => {
    expect(visitCapture(state, "n", "journal", "words", event, false).data).toMatchObject({ event_id: null, own_event_id: "visit", just_me: true });
    expect(visitCapture(state, "n", "journal", "words", event, true).data).toEqual({ event_id: "visit", provenance: "clinician_instruction" });
    expect(visitCapture(state, "q", "question", "words", event, false).data.own_event_id).toBeUndefined();
  });
  it("is listed with what the doctor said on that visit only", () => {
    const mine = row("mine", "journal", { own_event_id: "visit", event_id: null, provenance: "clinician_instruction" });
    expect(visitNotes([mine, row("other", "journal", { own_event_id: "elsewhere", provenance: "clinician_instruction" })], "visit").map((item) => item.id)).toEqual(["mine"]);
  });
  it("follows where Journal's editor puts it: on the visit in its space, her own link in hers, never on a family copy", () => {
    const note = (space_id: string, data: RecordData, child_id: string | null = "baby") => ({ kind: "journal" as const, child_id, space_id, data });
    expect(withVisitLink(note("f", { event_id: null, own_event_id: "visit" }), [event], "p").data).toEqual({ event_id: "visit" });
    expect(withVisitLink(note("p", { event_id: "visit" }), [event], "p").data).toEqual({ event_id: null, own_event_id: "visit" });
    expect(withVisitLink(note("p", { own_event_id: "visit" }), [event], "p").data).toEqual({ event_id: null, own_event_id: "visit" });
    expect(withVisitLink(note("other", { own_event_id: "visit" }), [event], "p").data).toEqual({ event_id: null });
    // On another baby it comes off the visit, as a question does.
    expect(withVisitLink(note("p", { own_event_id: "visit" }, "kai"), [event], "p").data).toEqual({ event_id: null, own_event_id: null });
    // Nothing to follow, or a visit this phone doesn't hold: left as it is in her space.
    expect(withVisitLink(note("p", { just_me: true }), [event], "p").data).toEqual({ just_me: true });
    expect(withVisitLink(note("p", { own_event_id: "gone" }), [event], "p").data).toEqual({ own_event_id: "gone" });
  });
  it("drops her link from a family copy even when the visit was deleted or isn't on this phone", () => {
    const shared = { kind: "journal" as const, child_id: null, space_id: "f", data: { event_id: null, own_event_id: "gone", provenance: "clinician_instruction" as const } };
    expect(withVisitLink(shared, [], "p").data).toEqual({ event_id: null, provenance: "clinician_instruction" });
  });
});
it("takes a baby's numbers only on a visit for a born baby in its space", () => {
  const born = { id: "mia", name: "Mia", birth_date: "2026-12-10", space_id: "f" } as Child, bump = { id: "bump", name: "Bump", due_date: "2027-06-01", space_id: "f" } as Child;
  expect(visitBaby([born], { id: "ob", child_id: null }, "2026-12-20")).toBeUndefined();
  expect(visitBaby([born, bump], { id: "c", child_id: "mia", space_id: "f" }, "2026-12-20")).toBe(born);
  expect(visitBaby([born], { id: "c", child_id: "mia", space_id: "other" }, "2026-12-20")).toBeUndefined();
  expect(visitBaby([bump], { id: "c", child_id: "bump" }, "2026-12-20")).toBeUndefined();
});
it("does not invent an occurrence for old series-only links or a different visit", () => {
  expect(visitReturn("visit")).toEqual({ id: "visit" });
  expect(visitReturn("visit", "other", "2026-11-15T00:00:00Z")).toEqual({ id: "visit" });
  expect(visitReturn("visit", "visit", "bad-date")).toEqual({ id: "visit" });
});

describe("whose a visit and a question are (D3b)", () => {
  const visit = (id: string, extra: Partial<BabyRecord> = {}, data: RecordData = {}) => ({ ...row(id, "event", { category: "appointment", ...data }), space_id: "fam", ...extra });
  const asked = (id: string, by: string | undefined, child: string | null = null) => ({ ...row(id, "question"), space_id: "fam", child_id: child, created_by: by });
  it("a parent's visit is the parent it names, else whoever booked it, and a baby's is no parent's", () => {
    expect(visitMember(visit("v", { created_by: "leon" }, { for_member: "kami" }), "leon")).toBe("kami");
    expect(visitMember(visit("v", { created_by: "kami" }), "leon")).toBe("kami");
    // Not synced yet: this phone's own.
    expect(visitMember(visit("v", { created_by: undefined }), "kami")).toBe("kami");
    expect(visitMember(visit("v", { child_id: "noa", created_by: "kami" }), "kami")).toBeUndefined();
  });
  it("a question asked as Me fits only its asker's visit, and a baby's only that baby's", () => {
    const kamis = visit("kv", { created_by: "leon" }, { for_member: "kami" }), leons = visit("lv", { created_by: "leon" }), noas = visit("nv", { child_id: "noa", created_by: "kami" });
    expect(questionFits(asked("q", "kami"), kamis, "kami")).toBe(true);
    // Leon's question never lands on the visit he booked for Kami.
    expect(questionFits(asked("q", "leon"), kamis, "leon")).toBe(false);
    expect(questionFits(asked("q", "leon"), leons, "leon")).toBe(true);
    // Her pregnancy question doesn't show up on the newborn's checkup, nor the baby's on hers.
    expect(questionFits(asked("q", "kami"), noas, "kami")).toBe(false);
    expect(questionFits(asked("q", "kami", "noa"), kamis, "kami")).toBe(false);
    expect(questionFits(asked("q", "kami", "noa"), noas, "kami")).toBe(true);
    // A private question never fits the family's visit.
    expect(questionFits({ ...asked("q", "kami"), space_id: "me" }, kamis, "kami")).toBe(false);
  });
  it("Add → Question offers the asker's own visits and the babies', never the other parent's, and starts on the asker's", () => {
    const rows = [visit("kv", { created_by: "leon" }, { for_member: "kami" }), visit("lv", { created_by: "leon" }), visit("nv", { child_id: "noa", created_by: "kami" })],
      items = [{ ...when("nv", "2026-12-12T00:00:00Z"), child_id: "noa" }, when("lv", "2026-12-13T00:00:00Z"), when("kv", "2026-12-14T00:00:00Z"), when("kv", "2026-12-21T00:00:00Z"), when("class", "2026-12-11T00:00:00Z", "other")];
    const kamis = questionVisits(items, rows, "kami");
    expect(kamis.map((item) => item.event_id)).toEqual(["nv", "kv"]);
    expect(questionDefault(kamis)?.event_id).toBe("kv");
    const leons = questionVisits(items, rows, "leon");
    expect(leons.map((item) => item.event_id)).toEqual(["nv", "lv"]);
    expect(questionDefault(leons)?.event_id).toBe("lv");
    // With no visit of her own, the baby's next one.
    expect(questionDefault(questionVisits(items.filter((item) => item.event_id !== "kv"), rows, "kami"))?.event_id).toBe("nv");
  });
  it("lists her numbers from the visit, by its own link or her link to the family's, and the follow-ups made from it", () => {
    const rows = [{ ...row("bp", "custom", { label: "Blood pressure", own_event_id: "v" }, "2026-12-02T00:00:00Z") }, row("w", "custom", { label: "My weight", event_id: "v" }, "2026-12-01T00:00:00Z"),
      row("shot", "custom", { label: "Shot", event_id: "v" }), { ...row("other", "custom", { label: "My weight", event_id: "v" }), child_id: "noa" },
      row("later", "event", { from_visit: "v" }, "2026-12-20T00:00:00Z"), row("sooner", "event", { from_visit: "v" }, "2026-12-10T00:00:00Z"), row("else", "event", { from_visit: "x" })];
    expect(visitNumbers(rows, "v").map((item) => item.id)).toEqual(["w", "bp"]);
    expect(visitFollowUps(rows, "v").map((item) => item.event_id)).toEqual(["sooner", "later"]);
  });
  it("links her numbers directly to a visit in her own space, and by her own link to a family's", () => {
    expect(numbersLink({ id: "v", space_id: "me" }, "me")).toEqual({ event_id: "v" });
    expect(numbersLink({ id: "v" }, undefined)).toEqual({ event_id: "v" });
    expect(numbersLink({ id: "v", space_id: "fam" }, "me")).toEqual({ own_event_id: "v" });
  });
  it("books the next visit for the same parent", () => {
    const shown = { ...when("v", "2026-12-01T00:00:00Z"), all_day: false };
    expect(nextVisitDraft("n", { ...visit("v", { created_by: "leon" }, { for_member: "kami", timezone: guam }) }, shown).data.for_member).toBe("kami");
    expect(nextVisitDraft("n", { ...visit("v", { created_by: "kami" }, { timezone: guam }) }, shown).data.for_member).toBe("kami");
    expect(nextVisitDraft("n", { ...visit("v", { child_id: "noa", created_by: "kami" }, { timezone: guam }) }, shown).data).not.toHaveProperty("for_member");
  });
  it("names the family's other active parents, and whoever the visit is for already, from the first draw", () => {
    const members = [{ app_user_id: "kami", role: "parent", status: "active", display_name: "Kami" }, { app_user_id: "leon", role: "parent", status: "active", display_name: " " },
      { app_user_id: "lola", role: "caregiver", status: "active", display_name: "Lola" }, { app_user_id: "ex", role: "parent", status: "left", display_name: "Ex" }] as const;
    expect(parentsFrom(members)).toEqual([{ id: "kami", name: "Kami" }, { id: "leon", name: "" }]);
    expect(visitPeople(parentsFrom(members), "kami", "kami", { leon: "Leon S" })).toEqual([{ id: "leon", name: "Leon S" }]);
    // Before the family is read, a visit for Leon still shows his chip by the name the bootstrap holds.
    expect(visitPeople([], "kami", "leon", { leon: "Leon" })).toEqual([{ id: "leon", name: "Leon" }]);
  });
  it("shows a follow-up whose first date moved with Just this one where it went, and opens that date (CodeRabbit)", () => {
    const moved = row("f", "event", { from_visit: "v", timezone: guam, all_day: true, recurrence: { frequency: "weekly", interval: 1 },
      exceptions: [{ original_start: "2026-12-09T14:00:00Z", overrides: { start: "2026-12-11T14:00:00Z" } }] }, "2026-12-09T14:00:00Z"),
      other = row("g", "event", { from_visit: "v", timezone: guam, all_day: true }, "2026-12-10T14:00:00Z");
    const [first, second] = visitFollowUps([moved, other], "v");
    expect([first.event_id, second.event_id]).toEqual(["g", "f"]);
    expect(second).toMatchObject({ original_start: expect.stringMatching(/^2026-12-09T14:00:00/), occurrence_start: expect.stringMatching(/^2026-12-1[12]/) });
  });
  it("keeps the newest read of a family's parents when an older one answers late (CodeRabbit)", async () => {
    let state = { ...emptyState(), bootstrap: { spaces: [{ id: "fam", kind: "family", role: "parent", generation: 2, access_version: 1 }] } } as unknown as DeviceState;
    const answers: ((names: string[]) => void)[] = [],
      b = { api: { lease: () => 1, assertLease: () => undefined,
        familyMembers: () => new Promise<{ items: FamilyMember[] }>((done) => { answers.push((names) => done({ items: names.map((id) => ({ app_user_id: id, role: "parent", status: "active", access_version: 1, display_name: id })) })); }) },
        commit: async (change: (s: DeviceState) => DeviceState) => { state = change(state); } };
    const older = readParents(b, { id: "fam", generation: 2 }), newer = readParents(b, { id: "fam", generation: 2 });
    // Leon was a parent when the first read began, and removed by the second.
    answers[1](["kami"]); await newer;
    answers[0](["kami", "leon"]); await older;
    expect(state.familyParents).toEqual({ "fam:2": [{ id: "kami", name: "kami" }] });
  });
  it("matches no asker who has left to a visit nobody is named on", () => {
    const visit = { ...row("v", "event"), space_id: "fam", created_by: null }, question = { ...row("q", "question"), space_id: "fam", created_by: null };
    expect(questionFits(question, visit, "kami")).toBe(false);
  });
  it("offers the next visit that fits, not the soonest of anyone's", () => {
    const rows = [{ ...row("leons", "event"), created_by: "leon" }, { ...row("kamis", "event", { for_member: "kami" }), created_by: "leon" }],
      items = [when("leons", "2026-12-12T00:00:00Z"), when("unheld", "2026-12-13T00:00:00Z"), when("kamis", "2026-12-14T00:00:00Z")],
      mine = (visit: BabyRecord) => visitMember(visit, "kami") === "kami";
    // One this phone doesn't hold yet is read before anything is offered for it.
    expect(nextFitting(items, rows, new Date("2026-12-10T00:00:00Z"), guam, mine)?.event_id).toBe("unheld");
    expect(nextFitting(items.filter((item) => item.event_id !== "unheld"), rows, new Date("2026-12-10T00:00:00Z"), guam, mine)?.event_id).toBe("kamis");
  });
  it("reads a family's parents for the account and family it was asked for, only while she's still a parent there", async () => {
    let state = { ...emptyState(), bootstrap: { spaces: [{ id: "fam", kind: "family", role: "parent", generation: 2, access_version: 1 }] } } as unknown as DeviceState, lease = 1;
    const b = { api: { lease: () => lease, assertLease: (held: never) => { if (held !== lease) throw Error("Your account changed."); },
      familyMembers: async () => ({ items: [{ app_user_id: "leon", role: "parent" as const, status: "active" as const, access_version: 1, display_name: "Leon" }] }) },
      commit: async (change: (s: DeviceState) => DeviceState) => { state = change(state); } };
    await readParents(b, { id: "fam", generation: 2 });
    expect(state.familyParents).toEqual({ "fam:2": [{ id: "leon", name: "Leon" }] });
    // Demoted while it was read: nothing's kept.
    state = { ...state, familyParents: undefined, bootstrap: { spaces: [{ id: "fam", kind: "family", role: "caregiver", generation: 2, access_version: 2 }] } } as unknown as DeviceState;
    await readParents(b, { id: "fam", generation: 2 });
    expect(state.familyParents).toBeUndefined();
    // Another account by the time it answers.
    const slow = { ...b, api: { ...b.api, familyMembers: async () => { lease = 2; return { items: [] }; } } };
    await expect(readParents(slow, { id: "fam", generation: 2 })).rejects.toThrow("Your account changed.");
  });
});

it("lists a half-typed question in Journal only when it has no box: its visit is gone, no appointment, or a family's she's a caregiver in", () => {
  const slot = "visit-words:question:visit", visit = (category: string) => [{ id: "other", data: {}, space_id: "fam" }, { id: "visit", data: { category } as RecordData, space_id: "fam" }],
    as = (role: string) => ({ spaces: [{ id: "fam", kind: "family", role, generation: 1 }] as never });
  expect(hasItsBox(slot, visit("appointment"), as("parent"))).toBe(true);
  expect(hasItsBox(slot, visit("appointment").slice(0, 1), as("parent"))).toBe(false);
  expect(hasItsBox(slot, visit("other"), as("parent"))).toBe(false);
  expect(hasItsBox(slot, visit("appointment"), as("caregiver"))).toBe(false);
  expect(hasItsBox("visit-note:visit", visit("appointment"), as("parent"))).toBe(false);
});
