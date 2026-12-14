import { describe, expect, it } from "vitest";
import { comingUpEvents, allDayChanged, attendeesFrom, eventKindName, herCategories, chooseCategory, categoryChoices, dayName, dayTimeline, detailsLine, detailsSet, doctorVisit, reminderChoices, reminderName, selectedSuggestion, usedEventNames, eventOccurrences, eventsByDay, eventWhen, eventWrite, newEvent, nextEvent, occurrenceAt, occurrenceDraft, onNewDay, quickEvent, seriesFull, splitEvent, startingAt, visibleEvents, withEventRows, withoutDate, withoutFuture , movesAwayFromDateChanges } from "./events";
import { emptyState, optimisticRecord, type BabyRecord, type DeviceState, type EditorDraft, type EventOccurrence, type Mutation, type RecordData } from "./models";
import { advancePending, pendingRecords, producedRevision, queuedChain, settledDraft, settledSplit, waitingForEarlier, withoutChain } from "./outbox";
import { recordDay } from "./tracker";

const guam = "Pacific/Guam";
const event = (id: string, occurred_at: string, data: RecordData, extra: Partial<BabyRecord> = {}): BabyRecord =>
  ({ ...optimisticRecord({ id, kind: "event", title: "Class", body: "", child_id: null, occurred_at, data: { timezone: guam, ...data } }), revision: 3, ...extra });
const seen = (rows: readonly EventOccurrence[]) => rows.map((item) => [item.original_start, item.occurrence_start, item.occurrence_end, item.all_day, item.title, item.location]
  .map((part) => (typeof part === "string" && /^\d{4}-/.test(part) ? new Date(part).getTime() : part)));
/** Printed by the API's own `occurrences_of` for these events, so this phone and the service can't drift apart unnoticed. */
const fromApi: Record<string, { start: string; data: RecordData; got: (string | boolean | null)[][]; first: string; last: string }> = {"monthEnd":{"start":"2027-01-31T09:00:00+10:00","data":{"timezone":"Pacific/Guam","recurrence":{"frequency":"monthly","interval":1}},"got":[["2027-01-31T09:00:00+10:00","2027-01-31T09:00:00+10:00",null,false,"T",null],["2027-02-28T09:00:00+10:00","2027-02-28T09:00:00+10:00",null,false,"T",null],["2027-03-31T09:00:00+10:00","2027-03-31T09:00:00+10:00",null,false,"T",null],["2027-04-30T09:00:00+10:00","2027-04-30T09:00:00+10:00",null,false,"T",null],["2027-05-31T09:00:00+10:00","2027-05-31T09:00:00+10:00",null,false,"T",null],["2027-06-30T09:00:00+10:00","2027-06-30T09:00:00+10:00",null,false,"T",null],["2027-07-31T09:00:00+10:00","2027-07-31T09:00:00+10:00",null,false,"T",null],["2027-08-31T09:00:00+10:00","2027-08-31T09:00:00+10:00",null,false,"T",null],["2027-09-30T09:00:00+10:00","2027-09-30T09:00:00+10:00",null,false,"T",null],["2027-10-31T09:00:00+10:00","2027-10-31T09:00:00+10:00",null,false,"T",null],["2027-11-30T09:00:00+10:00","2027-11-30T09:00:00+10:00",null,false,"T",null],["2027-12-31T09:00:00+10:00","2027-12-31T09:00:00+10:00",null,false,"T",null],["2028-01-31T09:00:00+10:00","2028-01-31T09:00:00+10:00",null,false,"T",null],["2028-02-29T09:00:00+10:00","2028-02-29T09:00:00+10:00",null,false,"T",null]],"first":"2026-10-01","last":"2029-03-14"},"dst":{"start":"2027-03-07T09:30:15+00:00","data":{"timezone":"America/New_York","recurrence":{"frequency":"weekly","interval":1},"end":"2027-03-07T10:30:15+00:00"},"got":[["2027-03-07T04:30:15-05:00","2027-03-07T04:30:15-05:00","2027-03-07T05:30:15-05:00",false,"T",null],["2027-03-14T04:30:15-04:00","2027-03-14T04:30:15-04:00","2027-03-14T05:30:15-04:00",false,"T",null],["2027-03-21T04:30:15-04:00","2027-03-21T04:30:15-04:00","2027-03-21T05:30:15-04:00",false,"T",null],["2027-03-28T04:30:15-04:00","2027-03-28T04:30:15-04:00","2027-03-28T05:30:15-04:00",false,"T",null],["2027-04-04T04:30:15-04:00","2027-04-04T04:30:15-04:00","2027-04-04T05:30:15-04:00",false,"T",null],["2027-04-11T04:30:15-04:00","2027-04-11T04:30:15-04:00","2027-04-11T05:30:15-04:00",false,"T",null]],"first":"2026-10-01","last":"2027-04-14"},"gap":{"start":"2027-03-07T07:30:00+00:00","data":{"timezone":"America/New_York","recurrence":{"frequency":"daily","interval":7}},"got":[["2027-03-07T02:30:00-05:00","2027-03-07T02:30:00-05:00",null,false,"T",null],["2027-03-14T03:30:00-04:00","2027-03-14T03:30:00-04:00",null,false,"T",null],["2027-03-21T02:30:00-04:00","2027-03-21T02:30:00-04:00",null,false,"T",null],["2027-03-28T02:30:00-04:00","2027-03-28T02:30:00-04:00",null,false,"T",null],["2027-04-04T02:30:00-04:00","2027-04-04T02:30:00-04:00",null,false,"T",null],["2027-04-11T02:30:00-04:00","2027-04-11T02:30:00-04:00",null,false,"T",null]],"first":"2026-10-01","last":"2027-04-14"},"leap":{"start":"2028-02-29T00:00:00+10:00","data":{"timezone":"Pacific/Guam","all_day":true,"recurrence":{"frequency":"yearly","interval":1}},"got":[["2028-02-29T00:00:00+10:00","2028-02-29T00:00:00+10:00","2028-03-01T00:00:00+10:00",true,"T",null],["2029-02-28T00:00:00+10:00","2029-02-28T00:00:00+10:00","2029-03-01T00:00:00+10:00",true,"T",null]],"first":"2026-10-01","last":"2029-03-14"},"exceptions":{"start":"2026-11-02T10:00:00+10:00","data":{"timezone":"Pacific/Guam","recurrence":{"frequency":"weekly","interval":2,"until":"2027-01-31"},"end":"2026-11-02T11:00:00+10:00","exceptions":[{"original_start":"2026-11-16T00:00:00Z","cancelled":true},{"original_start":"2026-11-30T00:00:00Z","overrides":{"start":"2026-12-01T02:00:00Z","title":"Moved","location":"Clinic"}},{"original_start":"2026-12-14T00:00:00Z","overrides":{"all_day":true,"start":"2026-12-13T14:00:00Z"}},{"original_start":"2026-12-28T00:00:00Z","overrides":{"end":null}}]},"got":[["2026-11-02T10:00:00+10:00","2026-11-02T10:00:00+10:00","2026-11-02T11:00:00+10:00",false,"T",null],["2026-11-30T10:00:00+10:00","2026-12-01T12:00:00+10:00","2026-12-01T13:00:00+10:00",false,"Moved","Clinic"],["2026-12-14T10:00:00+10:00","2026-12-14T00:00:00+10:00","2026-12-15T00:00:00+10:00",true,"T",null],["2026-12-28T10:00:00+10:00","2026-12-28T10:00:00+10:00",null,false,"T",null],["2027-01-11T10:00:00+10:00","2027-01-11T10:00:00+10:00","2027-01-11T11:00:00+10:00",false,"T",null],["2027-01-25T10:00:00+10:00","2027-01-25T10:00:00+10:00","2027-01-25T11:00:00+10:00",false,"T",null]],"first":"2026-10-01","last":"2027-04-14"},"multiDay":{"start":"2026-12-24T00:00:00+10:00","data":{"timezone":"Pacific/Guam","all_day":true,"end":"2026-12-27T00:00:00+10:00","recurrence":{"frequency":"yearly","interval":1}},"got":[["2026-12-24T00:00:00+10:00","2026-12-24T00:00:00+10:00","2026-12-27T00:00:00+10:00",true,"T",null],["2027-12-24T00:00:00+10:00","2027-12-24T00:00:00+10:00","2027-12-27T00:00:00+10:00",true,"T",null],["2028-12-24T00:00:00+10:00","2028-12-24T00:00:00+10:00","2028-12-27T00:00:00+10:00",true,"T",null]],"first":"2026-10-01","last":"2029-03-14"},"lateFold":{"start":"2026-11-01T06:30:00+00:00","data":{"timezone":"America/New_York","recurrence":{"frequency":"weekly","interval":1}},"got":[["2027-10-31T01:30:00-04:00","2027-10-31T01:30:00-04:00",null,false,"T",null],["2027-11-07T01:30:00-05:00","2027-11-07T01:30:00-05:00",null,false,"T",null],["2027-11-14T01:30:00-05:00","2027-11-14T01:30:00-05:00",null,false,"T",null]],"first":"2027-10-30","last":"2027-11-15"},"earlyFold":{"start":"2026-11-01T05:30:00+00:00","data":{"timezone":"America/New_York","recurrence":{"frequency":"weekly","interval":1}},"got":[["2027-10-31T01:30:00-04:00","2027-10-31T01:30:00-04:00",null,false,"T",null],["2027-11-07T01:30:00-04:00","2027-11-07T01:30:00-04:00",null,false,"T",null],["2027-11-14T01:30:00-05:00","2027-11-14T01:30:00-05:00",null,false,"T",null]],"first":"2027-10-30","last":"2027-11-15"},"lateFoldDaily":{"start":"2026-11-01T06:30:15+00:00","data":{"timezone":"America/New_York","recurrence":{"frequency":"daily","interval":1},"end":"2026-11-01T07:00:15+00:00"},"got":[["2026-11-01T01:30:15-05:00","2026-11-01T01:30:15-05:00","2026-11-01T02:00:15-05:00",false,"T",null],["2026-11-02T01:30:15-05:00","2026-11-02T01:30:15-05:00","2026-11-02T02:00:15-05:00",false,"T",null],["2026-11-03T01:30:15-05:00","2026-11-03T01:30:15-05:00","2026-11-03T02:00:15-05:00",false,"T",null]],"first":"2026-10-31","last":"2026-11-03"},"lateFoldChanges":{"start":"2026-11-01T06:30:00+00:00","data":{"timezone":"America/New_York","recurrence":{"frequency":"weekly","interval":1},"exceptions":[{"original_start":"2027-10-31T05:30:00+00:00","cancelled":true},{"original_start":"2027-11-07T06:30:00+00:00","overrides":{"title":"Changed"}},{"original_start":"2027-11-14T06:30:00+00:00","overrides":{"start":"2027-11-14T08:00:00+00:00"}},{"original_start":"2027-11-07T05:30:00+00:00","overrides":{"title":"Not a date it has"}}]},"got":[["2027-10-24T01:30:00-04:00","2027-10-24T01:30:00-04:00",null,false,"T",null],["2027-11-07T01:30:00-05:00","2027-11-07T01:30:00-05:00",null,false,"Changed",null],["2027-11-14T01:30:00-05:00","2027-11-14T03:00:00-05:00",null,false,"T",null]],"first":"2027-10-24","last":"2027-11-20"},"anchored":{"start":"2027-02-28T09:00:00+10:00","data":{"timezone":"Pacific/Guam","recurrence":{"frequency":"monthly","interval":1,"anchor":"2027-01-31"}},"got":[["2027-02-28T09:00:00+10:00","2027-02-28T09:00:00+10:00",null,false,"T",null],["2027-03-31T09:00:00+10:00","2027-03-31T09:00:00+10:00",null,false,"T",null],["2027-04-30T09:00:00+10:00","2027-04-30T09:00:00+10:00",null,false,"T",null],["2027-05-31T09:00:00+10:00","2027-05-31T09:00:00+10:00",null,false,"T",null],["2027-06-30T09:00:00+10:00","2027-06-30T09:00:00+10:00",null,false,"T",null]],"first":"2027-01-01","last":"2027-06-30"},"anchoredLeap":{"start":"2029-02-28T00:00:00+10:00","data":{"timezone":"Pacific/Guam","all_day":true,"recurrence":{"frequency":"yearly","interval":1,"anchor":"2028-02-29"}},"got":[["2029-02-28T00:00:00+10:00","2029-02-28T00:00:00+10:00","2029-03-01T00:00:00+10:00",true,"T",null],["2030-02-28T00:00:00+10:00","2030-02-28T00:00:00+10:00","2030-03-01T00:00:00+10:00",true,"T",null],["2031-02-28T00:00:00+10:00","2031-02-28T00:00:00+10:00","2031-03-01T00:00:00+10:00",true,"T",null],["2032-02-29T00:00:00+10:00","2032-02-29T00:00:00+10:00","2032-03-01T00:00:00+10:00",true,"T",null]],"first":"2028-01-01","last":"2032-12-31"}};

describe("working out occurrences as the API does", () => {
  it.each(Object.keys(fromApi))("%s", (name) => {
    const { start, data, got, first, last } = fromApi[name],
      rows = eventOccurrences({ id: "e", title: "T", child_id: null, revision: 1, occurred_at: start, data }, first, last, "UTC");
    expect(seen(rows).slice(0, got.length)).toEqual(seen(got.map(([original_start, occurrence_start, occurrence_end, all_day, title, location]) =>
      ({ original_start, occurrence_start, occurrence_end, all_day, title, location }) as EventOccurrence)));
  });
  it("finds a repeat begun long ago without walking from its start", () => {
    const rows = eventOccurrences(event("old", "2001-01-01T00:00:00Z", { recurrence: { frequency: "daily" } }), "2026-12-01", "2026-12-03", guam);
    expect(rows).toHaveLength(3);
  });
  it("stops at the repeat's last day, on the event's calendar", () => {
    const rows = eventOccurrences(event("e", "2026-11-02T00:00:00Z", { recurrence: { frequency: "weekly", until: "2026-11-16" } }), "2026-11-01", "2026-12-31", guam);
    expect(rows.map((item) => item.occurrence_start)).toEqual(["2026-11-02T00:00:00.000Z", "2026-11-09T00:00:00.000Z", "2026-11-16T00:00:00.000Z"]);
  });
  it("places an all-day event on its own calendar day, wherever the family's clock is", () => {
    const row = event("e", "2026-11-20T14:00:00Z", { all_day: true }), [item] = eventOccurrences(row, "2026-11-20", "2026-11-22", guam);
    expect([...eventsByDay([item], "2026-11-01", "2026-11-30", "America/New_York").keys()]).toEqual(["2026-11-21"]);
  });
  it("shows a multi-day event on each day, clipped to the range", () => {
    const row = event("e", "2026-12-23T14:00:00Z", { all_day: true, end: "2026-12-26T14:00:00Z" }), items = eventOccurrences(row, "2026-12-01", "2026-12-31", guam);
    expect([...eventsByDay(items, "2026-12-25", "2026-12-31", guam).keys()]).toEqual(["2026-12-25", "2026-12-26"]);
  });
});

describe("one queued change for a split", () => {
  const series = event("class", "2026-11-02T00:00:00Z", { recurrence: { frequency: "weekly" } }, { revision: 4 }),
    split: Extract<Mutation, { type: "event_split" }> = { id: "next", generation: 1, type: "event_split", from_start: "2026-11-16T00:00:00Z", files: [],
      series: { ...series, data: { ...series.data, recurrence: { frequency: "weekly", until: "2026-11-15" } } }, event: { ...event("next", "2026-11-16T00:00:00Z", { recurrence: { frequency: "weekly" } }, { title: "New" }), revision: undefined } },
    saved = (id: string, revision: number): Extract<Mutation, { type: "save" }> => ({ id: `edit-${id}`, generation: 1, type: "save", record: { ...event(id, "2026-11-16T00:00:00Z", {}), revision }, files: [] }),
    state = (outbox: Mutation[]) => ({ ...emptyState(), records: [series], outbox }) as DeviceState;
  it("shows both parts straight away and nothing is left behind when it's discarded", () => {
    const shown = pendingRecords(state([split]));
    expect(shown.map((row) => [row.id, row.data.recurrence?.until ?? null]).sort()).toEqual([["class", "2026-11-15"], ["next", null]]);
    expect(eventOccurrences(shown.find((row) => row.id === "class")!, "2026-11-01", "2026-11-30", guam).map((item) => item.occurrence_start)).toHaveLength(2);
    expect(withoutChain(state([split]), split).outbox).toEqual([]);
    expect(pendingRecords(withoutChain(state([split]), split)).map((row) => [row.id, row.data.recurrence?.until ?? null])).toEqual([["class", null]]);
  });
  it("holds later changes to either part until it lands, and takes them with it if discarded", () => {
    const later = [saved("class", 4), saved("next", 0)], outbox = [split, ...later];
    expect(later.map((m) => waitingForEarlier(outbox, m))).toEqual([true, true]);
    expect(waitingForEarlier(outbox, split)).toBe(false);
    expect(queuedChain(outbox, split).map((m) => m.id)).toEqual(["next", "edit-class", "edit-next"]);
    expect(withoutChain(state(outbox), split).outbox).toEqual([]);
  });
  it("follows earlier changes to the series, and later ones follow it", () => {
    const edit = saved("class", 4), done = { ...series, revision: 5 };
    expect(advancePending(split, edit, done)).toMatchObject({ series: { revision: 5 } });
    expect(advancePending(saved("class", 4), split, { ...series, revision: 5 })).toMatchObject({ record: { revision: 5 } });
    expect(advancePending(saved("next", 0), split, { ...event("next", "2026-11-16T00:00:00Z", {}), revision: 1 })).toMatchObject({ record: { revision: 1 } });
  });
  it("doesn't drop either part from the phone's copy while it waits", () => {
    const kept = withEventRows({ ...state([split]), records: [series, event("next", "2026-11-16T00:00:00Z", {})] }, [event("other", "2026-11-20T00:00:00Z", {})], true);
    expect(kept.records.map((row) => row.id).sort()).toEqual(["class", "next", "other"]);
  });
  it("gives each part its own revision for an editor that was open on it", () => {
    expect(producedRevision(split, series)).toBe(5);
    expect(producedRevision(split, event("next", "2026-11-16T00:00:00Z", {}))).toBe(1);
    const open = (id: string, revision: number): EditorDraft => ({ ...event(id, "2026-11-16T00:00:00Z", {}), revision, files: [], existing: true, base: { after: ["next"] } }),
      settled = { ...emptyState(), records: [], settled: { next: settledSplit(split) } } as DeviceState;
    expect(settledDraft(open("class", 4), settled).revision).toBe(5);
    expect(settledDraft(open("next", 0), settled).revision).toBe(1);
  });
});

describe("what a screen shows", () => {
  const remote = (id: string, at: string): EventOccurrence => ({ event_id: id, original_start: at, occurrence_start: at, occurrence_end: null, all_day: false, timezone: guam, title: "From API", category: null, location: null, attendees: [], child_id: null, repeats: false, changed: false, revision: 1 });
  const state = (records: BabyRecord[], outbox: Mutation[] = []) => ({ ...emptyState(), records, outbox }) as DeviceState;
  const save = (record: BabyRecord): Mutation => ({ id: "m-" + record.id, generation: 1, type: "save", record, files: [] });
  const none = new Set<string>();
  it("hides stale occurrences after sync removes an event, except a live moved copy", () => {
    const at = "2026-12-01T00:00:00Z";
    const rows = visibleEvents({ ...state([event("moved", at, {}, { space_id: "other" })]), removed: ["fam:a", "fam:moved"] },
      [remote("a", at), remote("moved", at)], none, none, null, "2026-12-01", "2026-12-31", guam);
    expect(rows.map(item => item.event_id)).toEqual(["moved"]);
  });
  it("trusts the API for events this phone hasn't changed", () => {
    const rows = visibleEvents(state([event("a", "2026-12-01T00:00:00Z", {})]), [remote("a", "2026-12-01T00:00:00Z")], none, none, null, "2026-12-01", "2026-12-31", guam);
    expect(rows.map((item) => item.title)).toEqual(["From API"]);
  });
  it("shows an event saved with no signal, before and after a relaunch, from this phone's copy", () => {
    const fresh = state([], [save(event("new", "2026-12-20T00:00:00Z", {}, { title: "Baptism", revision: 0 }))]);
    // A relaunch restores this same state, and the API can't be asked.
    const again = JSON.parse(JSON.stringify(fresh));
    expect(visibleEvents(again, undefined, none, none, null, "2026-12-01", "2026-12-31", guam).map((item) => item.title)).toEqual(["Baptism"]);
  });
  it("keeps a change on screen while the next answer is on its way", () => {
    const moved = event("a", "2026-12-05T00:00:00Z", {}, { title: "Moved" }), rows = visibleEvents(state([moved]), [remote("a", "2026-12-01T00:00:00Z")], new Set(["a"]), none, null, "2026-12-01", "2026-12-31", guam);
    expect(rows.map((item) => [item.title, item.occurrence_start])).toEqual([["Moved", "2026-12-05T00:00:00.000Z"]]);
  });
  it("takes a queued delete off straight away, and one that's just left the queue too", () => {
    const row = event("a", "2026-12-01T00:00:00Z", {}), queued = state([row], [{ id: "d", generation: 1, type: "delete", record: row }]);
    expect(visibleEvents(queued, undefined, none, none, null, "2026-12-01", "2026-12-31", guam)).toEqual([]);
    expect(visibleEvents(state([]), [remote("a", "2026-12-01T00:00:00Z")], none, new Set(["a"]), null, "2026-12-01", "2026-12-31", guam)).toEqual([]);
  });
  it("filters to one baby and the whole family", () => {
    const rows = [event("mine", "2026-12-01T00:00:00Z", {}, { child_id: "baby" }), event("other", "2026-12-02T00:00:00Z", {}, { child_id: "other" }), event("all", "2026-12-03T00:00:00Z", {})];
    expect(visibleEvents(state(rows), undefined, none, none, "baby", "2026-12-01", "2026-12-31", guam).map((item) => item.event_id)).toEqual(["mine", "all"]);
    expect(visibleEvents(state(rows), undefined, none, none, null, "2026-12-01", "2026-12-31", guam)).toHaveLength(3);
  });
  it("keeps a visit up as next while she's in the room, then moves on", () => {
    const visit = remote("v", "2026-12-01T00:00:00Z"), later = remote("l", "2026-12-08T00:00:00Z");
    expect(nextEvent([visit, later], new Date("2026-12-01T01:00:00Z"), guam)?.event_id).toBe("v");
    expect(nextEvent([visit, later], new Date("2026-12-01T04:00:00Z"), guam)?.event_id).toBe("l");
  });
  it("keeps a doctor's visit on Today until the end of its day on the family's clock, then moves on", () => {
    // 9:00 in Guam, with an end at 9:30.
    const visit = { ...remote("v", "2026-11-30T23:00:00Z"), category: "appointment" as const, occurrence_end: "2026-11-30T23:30:00Z" }, later = remote("l", "2026-12-08T00:00:00Z");
    const bookings = [visit, { ...visit, completed_test: true }, later, later, later];
    expect(comingUpEvents(bookings, new Date("2026-12-01T05:00:00Z"), guam)).toEqual([visit, later, later, later]);
    expect(nextEvent([{ ...visit, completed_test: true }, later], new Date("2026-12-01T05:00:00Z"), guam)?.event_id).toBe("l");
    // 3 PM and 11:59 PM the same day.
    expect(nextEvent([visit, later], new Date("2026-12-01T05:00:00Z"), guam)?.event_id).toBe("v");
    expect(nextEvent([visit, later], new Date("2026-12-01T13:59:00Z"), guam)?.event_id).toBe("v");
    expect(nextEvent([visit, later], new Date("2026-12-01T14:00:00Z"), guam)?.event_id).toBe("l");
    // Another kind of event still goes once it's over.
    expect(nextEvent([{ ...visit, category: "family" as const }, later], new Date("2026-12-01T05:00:00Z"), guam)?.event_id).toBe("l");
  });
  it("keeps an all-day event as next until its day is over", () => {
    const whole = { ...remote("w", "2026-11-30T14:00:00Z"), all_day: true, occurrence_end: "2026-12-01T14:00:00Z" };
    expect(nextEvent([whole], new Date("2026-12-01T13:00:00Z"), guam)?.event_id).toBe("w");
    expect(nextEvent([whole], new Date("2026-12-01T15:00:00Z"), guam)).toBeUndefined();
  });
  it("says when in plain words", () => {
    const at = remote("a", "2026-12-01T00:00:00Z");
    expect(eventWhen(at, "2026-12-01", guam)).toContain("Today · 10:00");
    expect(eventWhen({ ...at, all_day: true, occurrence_start: "2026-12-01T14:00:00Z", occurrence_end: "2026-12-02T14:00:00Z" }, "2026-12-01", guam)).toBe("Tomorrow · All day");
    expect(dayName("2027-01-05", "2026-12-01")).toContain("2027");
  });
  it("puts a day in order: all-day first, timed among the logs, in either direction", () => {
    const log = (id: string, occurred_at: string) => optimisticRecord({ id, kind: "diaper", title: "", body: "", child_id: "baby", occurred_at, data: { type: "wet" } }),
      morning = log("morning", "2026-12-01T00:00:00Z"), night = log("night", "2026-12-01T10:00:00Z"), visit = remote("visit", "2026-12-01T05:00:00Z"), whole = { ...remote("whole", "2026-11-30T14:00:00Z"), all_day: true },
      ids = (rows: ReturnType<typeof dayTimeline>) => rows.map((row) => ("event_id" in row ? row.event_id : row.id));
    expect(ids(dayTimeline([night, morning], [whole, visit], true))).toEqual(["whole", "night", "visit", "morning"]);
    expect(ids(dayTimeline([morning, night], [whole, visit], false))).toEqual(["whole", "morning", "visit", "night"]);
  });
});

describe("saving an edit", () => {
  const skipped = { original_start: "2026-11-23T00:00:00Z", cancelled: true },
    series = event("s", "2026-11-02T00:00:00Z", { recurrence: { frequency: "weekly" }, reminder_minutes: [60], category: "family", exceptions: [skipped] }),
    draftOn = (at: string, scope: "one" | "future"): EditorDraft => ({ ...series, files: [], existing: true, ...occurrenceDraft(series, at, scope) });
  it("keeps exceptions and reminder_minutes on an ordinary edit, and on one date's change", () => {
    const one = eventWrite({ ...draftOn("2026-11-09T00:00:00Z", "one"), title: "Moved class" });
    expect(one.title).toBe("Class");
    expect(one.occurred_at).toBe(series.occurred_at);
    expect(one.data.reminder_minutes).toEqual([60]);
    expect(one.data.exceptions).toEqual([skipped, { original_start: "2026-11-09T00:00:00.000Z", cancelled: false, overrides: { title: "Moved class" } }]);
    const whole = eventWrite({ ...series, title: "Renamed", files: [], existing: true });
    expect(whole.data).toMatchObject({ reminder_minutes: [60], exceptions: [skipped] });
  });
  it("adds to a date's earlier change rather than replacing it, and leaves a date with no change alone", () => {
    const changed = { ...series, data: { ...series.data, exceptions: [{ original_start: "2026-11-09T00:00:00Z", cancelled: false, overrides: { location: "Clinic" } }] } },
      draft: EditorDraft = { ...changed, files: [], existing: true, ...occurrenceDraft(changed, "2026-11-09T00:00:00Z", "one") };
    expect(draft.data.location).toBe("Clinic");
    expect(eventWrite({ ...draft, title: "New" }).data.exceptions?.[0].overrides).toEqual({ location: "Clinic", title: "New" });
    expect(eventWrite(draftOn("2026-11-16T00:00:00Z", "one")).data.exceptions).toEqual([skipped]);
  });
  it("gives a moved all-day date its start, as the API requires", () => {
    const draft = draftOn("2026-11-09T00:00:00Z", "one"), overrides = eventWrite({ ...draft, ...allDayChanged(draft, true) }).data.exceptions?.at(-1)?.overrides;
    expect(overrides).toEqual({ all_day: true, start: "2026-11-08T14:00:00.000Z" });
  });
  it("All future from the first date edits the series itself", () => {
    const draft = draftOn(series.occurred_at, "future");
    expect(splitEvent(draft, "next")).toBeUndefined();
    expect(eventWrite({ ...draft, title: "Renamed" })).toMatchObject({ title: "Renamed", data: { reminder_minutes: [60], exceptions: [skipped] } });
  });
  it("All future from a later date ends this series and starts the next, and neither loses a thing", () => {
    const draft = { ...draftOn("2026-11-16T00:00:00Z", "future"), title: "New class" }, ended = eventWrite(draft), next = splitEvent(draft, "next")!;
    expect(ended).toMatchObject({ title: "Class", occurred_at: series.occurred_at, data: { reminder_minutes: [60], recurrence: { frequency: "weekly", until: "2026-11-15" }, exceptions: [] } });
    expect(next).toMatchObject({ id: "next", title: "New class", occurred_at: "2026-11-16T00:00:00.000Z", data: { reminder_minutes: [60], category: "family", recurrence: { frequency: "weekly" }, exceptions: [skipped] } });
  });
  it("never carries the birth record's mark into a split (#986)", () => {
    const draft = draftOn("2026-11-16T00:00:00Z", "future");
    expect(splitEvent({ ...draft, data: { ...draft.data, birth_record: true } }, "next")!.data).not.toHaveProperty("birth_record");
  });
  it("drops a change whose date the next series no longer has", () => {
    const draft = draftOn("2026-11-16T00:00:00Z", "future"), later = { ...draft, ...startingAt(draft, "2026-11-16T02:00:00.000Z") };
    expect(splitEvent(later, "next")!.data.exceptions).toEqual([]);
    expect(splitEvent({ ...draft, data: { ...draft.data, recurrence: null } }, "next")!.data.exceptions).toEqual([]);
  });
  it("goes on counting from the first date, so renaming from Feb 28 of a Jan 31 repeat keeps March 31", () => {
    const row = event("rent", "2027-01-30T23:00:00Z", { recurrence: { frequency: "monthly" } }),
      draft: EditorDraft = { ...row, files: [], existing: true, ...occurrenceDraft(row, "2027-02-27T23:00:00Z", "future"), title: "Renamed" },
      next = splitEvent(draft, "next")!;
    expect(next.data.recurrence).toMatchObject({ frequency: "monthly", anchor: "2027-01-31" });
    expect(eventOccurrences({ ...row, ...next, revision: 1 }, "2027-02-01", "2027-05-31", guam).map((item) => recordDay(item.occurrence_start, guam)))
      .toEqual(["2027-02-28", "2027-03-31", "2027-04-30", "2027-05-31"]);
    // Splitting again further on needs nothing to remember once the date is whole again.
    const from: EditorDraft = { ...row, ...next, revision: 1, files: [], existing: true, ...occurrenceDraft({ ...row, ...next, revision: 1 }, "2027-03-30T23:00:00Z", "future") };
    expect(splitEvent(from, "later")!.data.recurrence).not.toHaveProperty("anchor");
  });
  it("brings a leap-day birthday back to Feb 29 after a split in another year", () => {
    const row = event("bday", "2028-02-28T14:00:00Z", { all_day: true, recurrence: { frequency: "yearly" } }),
      draft: EditorDraft = { ...row, files: [], existing: true, ...occurrenceDraft(row, "2029-02-27T14:00:00Z", "future") },
      next = splitEvent(draft, "next")!;
    expect(eventOccurrences({ ...row, ...next, revision: 1 }, "2029-01-01", "2032-12-31", guam).map((item) => recordDay(item.occurrence_start, guam)))
      .toEqual(["2029-02-28", "2030-02-28", "2031-02-28", "2032-02-29"]);
  });
  it("starts counting afresh only when she moves the date or changes the repeat", () => {
    const row = event("rent", "2027-01-30T23:00:00Z", { recurrence: { frequency: "monthly" } }),
      draft: EditorDraft = { ...row, files: [], existing: true, ...occurrenceDraft(row, "2027-02-27T23:00:00Z", "future") };
    // Only a new time of day: it's the same date, so the count carries on.
    expect(splitEvent({ ...draft, ...startingAt(draft, "2027-02-28T01:00:00.000Z") }, "next")!.data.recurrence).toMatchObject({ anchor: "2027-01-31" });
    expect(splitEvent({ ...draft, ...startingAt(draft, "2027-03-04T23:00:00.000Z") }, "next")!.data.recurrence).not.toHaveProperty("anchor");
    expect(splitEvent({ ...draft, data: { ...draft.data, recurrence: { frequency: "weekly" } } }, "next")!.data.recurrence).not.toHaveProperty("anchor");
    expect(splitEvent({ ...draft, data: { ...draft.data, recurrence: { frequency: "monthly", interval: 2 } } }, "next")!.data.recurrence).not.toHaveProperty("anchor");
  });
  it("lets go of a first date a whole-series edit no longer leads from", () => {
    const row = event("rent", "2027-02-27T23:00:00Z", { recurrence: { frequency: "monthly", anchor: "2027-01-31" } }), draft: EditorDraft = { ...row, files: [], existing: true };
    expect(eventWrite({ ...draft, title: "Renamed" }).data.recurrence).toMatchObject({ anchor: "2027-01-31" });
    expect(eventWrite({ ...draft, occurred_at: "2027-03-03T23:00:00.000Z" }).data.recurrence).not.toHaveProperty("anchor");
    expect(eventWrite({ ...draft, data: { ...draft.data, recurrence: { frequency: "weekly", interval: 3, anchor: "2027-01-31" } } }).data.recurrence).not.toHaveProperty("anchor");
  });
  it("keeps a timed series' length when it splits", () => {
    const long = event("l", "2026-11-02T00:00:00Z", { recurrence: { frequency: "weekly" }, end: "2026-11-02T01:30:00Z" }),
      draft: EditorDraft = { ...long, files: [], existing: true, ...occurrenceDraft(long, "2026-11-16T00:00:00Z", "future") };
    expect(splitEvent(draft, "next")!.data.end).toBe("2026-11-16T01:30:00.000Z");
  });
  it("takes one date off, or that date and all later, or says that's the whole event", () => {
    expect(withoutDate(series, "2026-11-09T00:00:00Z").data.exceptions).toEqual([skipped, { original_start: "2026-11-09T00:00:00.000Z", cancelled: true, overrides: null }]);
    expect(withoutFuture(series, "2026-11-16T00:00:00Z")?.data).toMatchObject({ reminder_minutes: [60], recurrence: { until: "2026-11-15" } });
    expect(withoutFuture(series, series.occurred_at)).toBeNull();
    const after = withoutDate(series, "2026-11-09T00:00:00Z");
    expect(eventOccurrences(after, "2026-11-02", "2026-11-30", guam).map((item) => item.occurrence_start)).toEqual(["2026-11-02T00:00:00.000Z", "2026-11-16T00:00:00.000Z", "2026-11-30T00:00:00.000Z"]);
  });
  it("shows the date she opened, or the first if that date is gone", () => {
    expect(occurrenceAt(series, "2026-11-09T00:00:00Z").occurrence_start).toBe("2026-11-09T00:00:00.000Z");
    expect(occurrenceAt(series, "2026-11-23T00:00:00Z").occurrence_start).toBe("2026-11-02T00:00:00.000Z");
    expect(occurrenceAt(series, "2026-11-10T00:00:00Z").occurrence_start).toBe("2026-11-02T00:00:00.000Z");
  });
  it("counts a split's new series against the limit of 200", () => {
    const rows = Array.from({ length: 199 }, (_, n) => event(`r${n}`, series.occurred_at, { recurrence: { frequency: "daily" } }));
    expect(seriesFull([...rows, series], { ...series, files: [], existing: true })).toBe(false);
    expect(seriesFull([...rows, series], { ...draftOn("2026-11-16T00:00:00Z", "future") })).toBe(true);
    expect(seriesFull([...rows, series, event("one", series.occurred_at, {})], { ...newEvent("n", null, "2026-12-01", guam), data: { timezone: guam, recurrence: { frequency: "daily" } } })).toBe(true);
    expect(seriesFull([...rows, series], newEvent("n", null, "2026-12-01", guam))).toBe(false);
  });
});

describe("filling in a new event", () => {
  const draft = newEvent("n", null, "2026-12-20", guam);
  it("starts as all day on the day she tapped, in the family's clock", () => {
    expect(draft).toMatchObject({ occurred_at: "2026-12-19T14:00:00.000Z", data: { all_day: true, timezone: guam } });
  });
  it("a kind fills in its name and category, an appointment gets a time, and a birthday repeats until she picks something else", () => {
    expect(quickEvent(draft, "Baptism")).toMatchObject({ title: "Baptism", data: { category: "celebration", all_day: true } });
    const visit = { ...draft, ...quickEvent(draft, doctorVisit) };
    expect(visit).toMatchObject({ occurred_at: "2026-12-19T23:00:00.000Z", data: { category: "appointment", all_day: false } });
    const birthday = { ...draft, ...quickEvent(draft, "Birthday") };
    expect(birthday.data.recurrence?.frequency).toBe("yearly");
    expect(quickEvent(birthday, "Baptism").data?.recurrence).toBeNull();
  });
  it("picking a time drops the seconds, so each date of a repeat lands exactly", () => {
    const timed = { ...draft, ...allDayChanged(draft, false) };
    expect(startingAt(timed, "2026-12-20T01:02:03.456Z").occurred_at).toBe("2026-12-20T01:02:00.000Z");
  });
  it("moves a kept draft to the day she tapped", () => {
    expect(onNewDay(draft, "2027-01-05").occurred_at).toBe("2027-01-04T14:00:00.000Z");
    const visit = { ...draft, ...quickEvent(draft, doctorVisit) };
    expect(onNewDay(visit, "2027-01-05").occurred_at).toBe("2027-01-04T23:00:00.000Z");
  });
});

describe("the phone's copy of events", () => {
  const care = optimisticRecord({ id: "care", kind: "diaper", title: "", body: "", child_id: null, occurred_at: "2026-11-01T00:00:00Z", data: {} });
  it("doesn't write when nothing changed", () => {
    const row = event("a", "2026-12-01T00:00:00Z", {}), state = { ...emptyState(), records: [row, care] } as DeviceState;
    expect(withEventRows(state, [row], true)).toBe(state);
  });
  it("adds new ones and forgets one that's gone, but not other records or a queued one", () => {
    const old = event("gone", "2026-12-01T00:00:00Z", {}), queued = event("queued", "2026-12-02T00:00:00Z", {}), fresh = event("fresh", "2026-12-03T00:00:00Z", {});
    const state = { ...emptyState(), records: [old, queued, care], outbox: [{ id: "m", generation: 1, type: "save", record: queued, files: [] }] } as DeviceState;
    expect(withEventRows(state, [fresh], true).records.map((row) => row.id)).toEqual(["fresh", "queued", "care"]);
    expect(withEventRows(state, [fresh], false).records.map((row) => row.id)).toEqual(["fresh", "queued", "gone", "care"]);
    expect(pendingRecords(withEventRows(state, [fresh], true)).some((row) => row.id === "gone")).toBe(false);
  });
});

describe("moving a whole repeat", () => {
  const edit = (exceptions: unknown[]) => ({ scope: "future", original_start: "2026-11-02T00:00:00.000Z", series: { title: "Class", body: "", child_id: null, occurred_at: "2026-11-02T00:00:00.000Z", data: { timezone: "Pacific/Guam", recurrence: { frequency: "weekly" }, exceptions } } });
  const draft = (at: string, exceptions: unknown[]) => ({ occurred_at: at, data: { timezone: "Pacific/Guam" }, event_edit: edit(exceptions) }) as unknown as EditorDraft;
  it("warns only when it leaves changes to single dates behind", () => {
    const changed = [{ original_start: "2026-11-16T00:00:00.000Z", overrides: { title: "Renamed" } }];
    expect(movesAwayFromDateChanges(draft("2026-11-03T00:00:00.000Z", changed))).toBe(true);
    expect(movesAwayFromDateChanges(draft("2026-11-02T00:00:00.000Z", changed))).toBe(false);
    expect(movesAwayFromDateChanges(draft("2026-11-03T00:00:00.000Z", []))).toBe(false);
  });
});

let rowCount = 0;
const row = ({ title = "Class", kind, updated_at, data = {} }: { title?: string; kind?: BabyRecord["kind"]; updated_at?: string; data?: RecordData }) =>
  ({ ...event(`row-${++rowCount}`, "2026-11-01T00:00:00Z", data, { title, ...(kind ? { kind } : {}), ...(updated_at ? { updated_at } : {}) }) }) as BabyRecord;

describe("a suggestion", () => {
  const blank = () => newEvent("e", "baby", "2026-11-20", "Pacific/Guam");
  const apply = (draft: EditorDraft, title: string) => ({ ...draft, ...quickEvent(draft, title) }) as EditorDraft;
  it("fills an empty name, and takes it back when tapped again", () => {
    const filled = apply(blank(), "Baptism");
    expect(filled).toMatchObject({ title: "Baptism", data: { category: "celebration" } });
    expect(apply(filled, "Baptism")).toMatchObject({ title: "", data: { category: "other" } });
  });
  it("makes a doctor's appointment of what she typed, and keeps her words", () => {
    const typed = { ...blank(), title: "Dr. Cruz" }, visit = apply(typed, doctorVisit);
    expect(visit).toMatchObject({ title: "Dr. Cruz", data: { category: "appointment", all_day: false } });
    expect(selectedSuggestion(visit)).toBe(doctorVisit);
    expect(apply(visit, doctorVisit)).toMatchObject({ title: "Dr. Cruz", data: { category: "other" } });
  });
  it("takes a birthday's yearly repeat away again when she chooses something else", () => {
    const birthday = apply(blank(), "Birthday");
    expect(birthday.data.recurrence?.frequency).toBe("yearly");
    expect(apply(birthday, "Baptism").data.recurrence).toBeNull();
    expect(apply(birthday, "Birthday").data.recurrence).toBeNull();
  });
  it("from a name she's used brings back its kind and that it had a time, not its date", () => {
    const rows = [row({ title: "Dentist", data: { timezone: "Pacific/Guam", all_day: false, category: "appointment" } })];
    const used = usedEventNames(rows)[0], picked = { ...blank(), ...quickEvent(blank(), used.title, [used]) } as EditorDraft;
    expect(picked).toMatchObject({ title: "Dentist", data: { category: "appointment", all_day: false } });
    expect(picked.occurred_at.startsWith("2026-11-19T23")).toBe(true);
  });
});
describe("names she's used", () => {
  it("leave out the ones already suggested, what's blank, and anything past six", () => {
    const rows = ["Baptism", "  ", ...Array.from({ length: 9 }, (_, n) => `Thing ${n}`)].map((title, n) => row({ title, updated_at: `2026-11-${String(20 - n).padStart(2, "0")}T00:00:00.000Z` }));
    expect(usedEventNames(rows).map((item) => item.title)).toEqual(["Thing 0", "Thing 1", "Thing 2", "Thing 3", "Thing 4", "Thing 5"]);
  });
  it("only come from events", () => {
    expect(usedEventNames([row({ title: "Note", kind: "journal" })])).toEqual([]);
  });
});
describe("who's coming", () => {
  it("is names split on commas, trimmed, each once", () => {
    expect(attendeesFrom(" Grandma , grandma, Auntie Rose,, ")).toEqual(["Grandma", "Auntie Rose"]);
    expect(attendeesFrom("")).toEqual([]);
  });
  it("stays inside what the API holds", () => {
    expect(attendeesFrom(Array.from({ length: 40 }, (_, n) => `P${n}`).join(","))).toHaveLength(30);
    expect(attendeesFrom("x".repeat(200))[0]).toHaveLength(120);
  });
});
describe("a reminder", () => {
  it("is worded for the kind of event", () => {
    expect(reminderName(0, false)).toBe("At the time");
    expect(reminderName(0, true)).toBe("That morning");
    expect(reminderName(1440, false)).toBe("1 day before");
    expect(reminderName(1440, true)).toBe("The day before");
    expect(reminderName(45, false)).toBe("45 minutes before");
  });
  it("offers none, the usual ones, and keeps any others it already holds", () => {
    expect(reminderChoices(false, []).map((item) => item.value)).toEqual(["", "0", "60", "1440", "10080"]);
    expect(reminderChoices(true, []).map((item) => item.value)).toEqual(["", "0", "1440", "10080"]);
    expect(reminderChoices(false, [30]).map((item) => item.value)).toContain("30");
    expect(reminderChoices(false, [30, 120]).map((item) => item.label)).toContain("2 reminders");
  });
});
describe("what More details holds", () => {
  const base = () => newEvent("e", "baby", "2026-11-20", "Pacific/Guam");
  it("is nothing on a new event", () => {
    expect(detailsSet(base())).toBe(false);
    expect(detailsLine(base())).toBe("");
  });
  it("is said in a line, so nothing's hidden when it's shut", () => {
    const draft = { ...base(), body: "Bring the car seat", data: { ...base().data, recurrence: { frequency: "yearly" as const, interval: 1 }, location: "Church", attendees: ["Grandma"], reminder_minutes: [1440] } };
    expect(detailsSet(draft)).toBe(true);
    expect(detailsLine(draft, true)).toBe("Every year · Church · With Grandma · The day before · Note");
    expect(detailsLine(draft)).toBe("Every year · Church · With Grandma · Note");
  });
});

describe("what kind of event it is", () => {
  const blank = () => newEvent("e", null, "2026-11-20", guam);
  it("is a core category's name, or her own, or nothing at all", () => {
    expect(eventKindName({ category: "family" })).toBe("Family");
    expect(eventKindName({ category: "appointment" })).toBe("Doctor’s appointment");
    expect(eventKindName({ category: "other", category_label: "Car" })).toBe("Car");
    expect(eventKindName({ category: null, category_label: "Car" })).toBe("Car");
    expect(eventKindName({ category: "other" })).toBe("");
    expect(eventKindName({ category: null })).toBe("");
  });
  it("shows the core one when an older build changed the category under her label", () => {
    expect(eventKindName({ category: "family", category_label: "Car" })).toBe("Family");
  });
  it("her own are offered again: newest first, once each, past and queued alike", () => {
    const rows = [row({ data: { category_label: "Car" }, updated_at: "2026-11-01T00:00:00.000Z" }), row({ data: { category_label: "car " }, updated_at: "2026-10-01T00:00:00.000Z" }),
      row({ data: { category_label: "Work" }, updated_at: "2026-11-02T00:00:00.000Z" }), row({ data: { category: "family" } })];
    expect(herCategories(rows)).toEqual(["Work", "Car"]);
  });
  it("lists the core ones, then hers, with no Other", () => {
    expect(categoryChoices(["Car"], {}).map((item) => item.label)).toEqual(["Doctor’s appointment", "Family", "Celebration", "Big day", "Reminder", "Car"]);
  });
  it("is one choice: a core category or her own, and either can be taken back", () => {
    const family = { ...blank().data, ...chooseCategory(blank().data, "family") };
    expect(family).toMatchObject({ category: "family", category_label: null });
    const car = { ...family, ...chooseCategory(family, "label:Car") };
    expect(car).toMatchObject({ category: "other", category_label: "Car" });
    expect({ ...car, ...chooseCategory(car, "label:Car") }).toMatchObject({ category: "other", category_label: null });
    expect({ ...family, ...chooseCategory(family, "family") }).toMatchObject({ category: "other", category_label: null });
  });
  it("is said in the More details line", () => {
    expect(detailsSet({ body: "", data: { category: "family" } })).toBe(true);
    expect(detailsLine({ body: "", data: { category: "other", category_label: "Car" } })).toBe("Car");
    expect(detailsSet({ body: "", data: { category: "other" } })).toBe(false);
  });
  it("from a name she's used, comes back with her own category", () => {
    const used = usedEventNames([row({ title: "Oil change", data: { category: "other", category_label: "Car" } })])[0];
    expect(({ ...blank(), ...quickEvent(blank(), used.title, [used]) } as EditorDraft).data).toMatchObject({ category: "other", category_label: "Car" });
  });
  it("a suggestion clears a label she'd chosen", () => {
    const labelled = { ...blank(), data: { ...blank().data, category_label: "Car" } };
    expect(quickEvent(labelled, "Baptism").data).toMatchObject({ category: "celebration", category_label: null });
  });
});
describe("her own category on a repeating event", () => {
  const series = () => event("s", "2026-11-02T00:00:00.000Z", { recurrence: { frequency: "weekly" }, category: "other", category_label: "Car" });
  const at = "2026-11-09T00:00:00.000Z";
  it("shows on each occurrence, and a date can have its own", () => {
    const rows = eventOccurrences({ ...series(), data: { ...series().data, exceptions: [{ original_start: at, overrides: { category_label: "Tires" } }] } }, "2026-11-02", "2026-11-09", guam);
    expect(rows.map((item) => item.category_label)).toEqual(["Car", "Tires"]);
  });
  it("one date's editor changes only that date", () => {
    const draft = { ...series(), ...occurrenceDraft(series(), at, "one"), files: [], existing: true } as EditorDraft;
    expect(draft.data.category_label).toBe("Car");
    const written = eventWrite({ ...draft, data: { ...draft.data, category_label: "Tires" } });
    expect(written.data.category_label).toBe("Car");
    expect(written.data.exceptions?.[0].overrides).toEqual({ category_label: "Tires" });
  });
  it("one date's editor adds no change when she leaves it alone", () => {
    const draft = { ...series(), ...occurrenceDraft(series(), at, "one"), files: [], existing: true } as EditorDraft;
    expect(eventWrite(draft).data.exceptions).toEqual([]);
  });
  it("all future keeps it, on both halves", () => {
    const draft = { ...series(), ...occurrenceDraft(series(), at, "future"), files: [], existing: true } as EditorDraft;
    expect(eventWrite(draft).data.category_label).toBe("Car");
    expect(splitEvent(draft, "next")?.data.category_label).toBe("Car");
  });
  it("trims what she typed, and a blank one is none", () => {
    const draft = newEvent("e", null, "2026-11-20", guam);
    expect(eventWrite({ ...draft, title: "x", data: { ...draft.data, category_label: "  Car " } }).data.category_label).toBe("Car");
    expect(eventWrite({ ...draft, title: "x", data: { ...draft.data, category_label: "   " } }).data.category_label).toBeNull();
  });
});

it("clears whose visit an event was once it stops being a visit, and keeps it on one (D3b review)", () => {
  const draft = (category: "appointment" | "reminder", extra: RecordData = {}): EditorDraft => ({ ...newEvent("e", null, "2026-12-10", "Pacific/Guam"), title: "Checkup", data: { ...newEvent("e", null, "2026-12-10", "Pacific/Guam").data, category, for_member: "kami", ...extra } });
  expect(eventWrite(draft("appointment")).data.for_member).toBe("kami");
  expect(eventWrite(draft("reminder")).data.for_member).toBeNull();
  expect(eventWrite({ ...draft("reminder"), data: { ...draft("reminder").data, for_member: undefined } }).data).not.toHaveProperty("for_member", null);
});
