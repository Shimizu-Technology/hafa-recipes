import { describe, expect, it } from "vitest";
import { awayLast, awaySince, awaySummary, awayWindow, awayWords } from "./while-you-slept";
import { optimisticRecord, type BabyRecord, type Bootstrap, type Kind, type RecordData } from "./models";

const family = "f";
const boot = (): Bootstrap => ({ generation: 1, ai_available: false, children: [], profile: { display_name: "", timezone: "UTC", ai_consent: false }, personal_space_id: "p", people: { me: "Leon", them: "Kami" },
  spaces: [{ id: "p", kind: "personal", role: "parent", generation: 1, access_version: 1 }, { id: family, kind: "family", role: "parent", generation: 1, access_version: 1 }] });
const since = "2026-12-20T07:40:00.000Z", until = "2026-12-20T14:00:00.000Z";
let n = 0;
const log = (kind: Kind, at: string, data: RecordData = {}, over: Partial<BabyRecord> = {}): BabyRecord => ({
  ...optimisticRecord({ id: `r${++n}`, kind, title: "", body: "", child_id: "baby", occurred_at: at, data }),
  revision: 1, space_id: family, created_by: "them", created_at: at, ...over,
});

describe("while you were away", () => {
  const night = [
    log("feeding", "2026-12-20T08:10:00.000Z", { method: "breast", side: "left" }),
    log("feeding", "2026-12-20T11:00:00.000Z", { method: "breast", side: "right" }),
    log("diaper", "2026-12-20T08:20:00.000Z", { type: "wet" }),
    log("diaper", "2026-12-20T09:00:00.000Z", { type: "both" }),
    log("diaper", "2026-12-20T11:20:00.000Z", { type: "dirty" }),
    log("sleep", "2026-12-20T09:10:00.000Z", { end_at: "2026-12-20T11:00:00.000Z" }),
    log("medicine", "2026-12-20T12:10:00.000Z", { name: "Vitamin D" } as never, { title: "Vitamin D" }),
  ];
  it("sums up the other parent's feeds, diapers, sleep and medicine, with who and when", () => {
    const [kami, ...rest] = awaySummary(night, "baby", since, until, boot(), "me");
    expect(rest).toEqual([]);
    expect(kami).toMatchObject({ id: "them", name: "Kami" });
    expect(awayWords(kami)).toBe("2 feeds, 3 diapers (2 poos), 1 sleep (1\u00A0h 50\u00A0min), Vitamin D");
    expect(awayLast(kami, new Date(until), "UTC")).toMatch(/^Last at 12:10\sPM$/);
    expect(awaySince(since, new Date(until), "UTC")).toMatch(/^Since 7:40\sAM$/);
  });
  it("says which day the last one was when it wasn't today", () => {
    const at = (last: string) => awayLast({ last } as never, new Date(until), "UTC");
    expect(at("2026-12-19T15:48:00.000Z")).toMatch(/^Last one yesterday 3:48\sPM$/);
    expect(at("2026-12-17T15:48:00.000Z")).toMatch(/^Last one Dec 17, 3:48\sPM$/);
  });
  it("says yesterday in lower case mid-sentence", () => expect(awaySince("2026-12-19T23:40:00.000Z", new Date(until), "UTC")).toMatch(/^Since yesterday 11:40\sPM$/));
  it("leaves out this parent's own entries, and anything still queued on this phone", () => {
    expect(awaySummary([log("feeding", "2026-12-20T08:00:00.000Z", {}, { created_by: "me" })], "baby", since, until, boot(), "me")).toEqual([]);
    expect(awaySummary([log("feeding", "2026-12-20T08:00:00.000Z", {}, { created_by: undefined })], "baby", since, until, boot(), "me")).toEqual([]);
  });
  it("counts what was logged after the last look, by when it reached the family, not when it happened", () => {
    // Logged at 1pm about a feed at 7am: she hasn't seen it yet.
    const late = log("feeding", "2026-12-20T07:00:00.000Z", {}, { created_at: "2026-12-20T13:00:00.000Z" });
    expect(awayWords(awaySummary([late], "baby", since, until, boot(), "me")[0])).toBe("1 feed");
    // Seen at the last look, or logged after this one began: neither belongs here.
    expect(awaySummary([log("feeding", "2026-12-20T07:30:00.000Z"), log("feeding", "2026-12-20T14:05:00.000Z")], "baby", since, until, boot(), "me")).toEqual([]);
  });
  it("shows nothing on the first look, for another baby, for other kinds, or outside a family", () => {
    expect(awaySummary(night, "baby", null, until, boot(), "me")).toEqual([]);
    expect(awaySummary(night, "twin", since, until, boot(), "me")).toEqual([]);
    expect(awaySummary([log("temperature", "2026-12-20T08:00:00.000Z", { value: 99, unit: "f" } as never)], "baby", since, until, boot(), "me")).toEqual([]);
    expect(awaySummary(night.map((row) => ({ ...row, space_id: "p" })), "baby", since, until, boot(), "me")).toEqual([]);
  });
  it("gives each person their own line", () => {
    const people = awaySummary([...night, log("diaper", "2026-12-20T10:00:00.000Z", { type: "wet" }, { created_by: "grandma" })], "baby", since, until,
      { ...boot(), people: { me: "Leon", them: "Kami", grandma: "Lola" } }, "me");
    expect(people.map((person) => [person.name, awayWords(person)])).toEqual([["Kami", "2 feeds, 3 diapers (2 poos), 1 sleep (1\u00A0h 50\u00A0min), Vitamin D"], ["Lola", "1 diaper"]]);
  });
  it("names a medicine once however often it was given, as it was last typed, and a running sleep without a length", () => {
    const rows = [log("medicine", "2026-12-20T08:00:00.000Z", { name: "Vitamin D" } as never), log("medicine", "2026-12-20T09:00:00.000Z", { name: "vitamin d" } as never), log("sleep", "2026-12-20T12:00:00.000Z")];
    expect(awayWords(awaySummary(rows, "baby", since, until, boot(), "me")[0])).toBe("1 sleep, vitamin d");
  });
});

/** Five seconds before the server answered, where each look ends. */
const end = (iso: string) => new Date(new Date(iso).getTime() - 5_000).toISOString();
describe("each look's window, on the server's clock", () => {
  it("runs from the saved mark to five seconds before the server answered, the earliest of the reads", () => {
    expect(awayWindow(since, ["2026-12-20T14:00:07.000Z", "2026-12-20T14:00:05.000Z"])).toEqual({ since, until: "2026-12-20T14:00:00.000Z" });
  });
  it("has no window when any read lacks server_now (an older API) or sends one that can't be read", () => {
    expect(awayWindow(since, [null, "2026-12-20T14:00:05.000Z"])).toBeNull();
    expect(awayWindow(since, ["garbled", "2026-12-20T14:00:05.000Z"])).toBeNull();
    expect(awayWindow(since, [undefined])).toBeNull();
    expect(awayWindow(since, [])).toBeNull();
  });
  it("reads server_now with an offset and microseconds", () => {
    expect(awayWindow(since, ["2026-12-20T14:00:05.123456+00:00"])).toEqual({ since, until: "2026-12-20T14:00:00.123Z" });
  });
  it("has no start on the first look", () => expect(awayWindow(undefined, [until])).toEqual({ since: null, until: end(until) }));
  it("an entry logged a second or two before the server answered is in the next look, not this one, and only once", () => {
    const answered = "2026-12-20T14:00:00.000Z", near = log("feeding", "2026-12-20T13:59:58.500Z");
    const first = awayWindow(since, [answered])!, second = awayWindow(first.until, ["2026-12-20T14:10:00.000Z"])!;
    expect(awaySummary([near], "baby", first.since, first.until, boot(), "me")).toEqual([]);
    expect(awayWords(awaySummary([near], "baby", second.since, second.until, boot(), "me")[0])).toBe("1 feed");
    expect(second.since).toBe(first.until);
  });
  it("never ends before the mark: an answer inside the margin keeps the mark where it is", () => {
    const mark = "2026-12-20T13:59:58.000Z";
    expect(awayWindow(mark, ["2026-12-20T14:00:00.000Z"])).toEqual({ since: mark, until: mark });
  });
  it("pulls a mark stuck in the future back to this look's end, so it recovers on the next look", () => {
    const first = awayWindow("2027-06-01T00:00:00.000Z", [until])!;
    expect(first).toEqual({ since: end(until), until: end(until) });
    expect(awaySummary([log("feeding", "2026-12-20T13:00:00.000Z")], "baby", first.since, first.until, boot(), "me")).toEqual([]);
    const next = awayWindow(first.until, ["2026-12-20T15:00:00.000Z"])!;
    expect(awayWords(awaySummary([log("feeding", "2026-12-20T14:30:00.000Z")], "baby", next.since, next.until, boot(), "me")[0])).toBe("1 feed");
  });
  it("compares at the API's microseconds, not as text or milliseconds", () => {
    const edge = log("feeding", "2026-12-20T09:00:00Z", {}, { created_at: "2026-12-20T09:00:00.000001Z" });
    expect(awaySummary([edge], "baby", "2026-12-20T09:00:00Z", until, boot(), "me")).toHaveLength(1);
    expect(awaySummary([edge], "baby", "2026-12-20T09:00:00.000001Z", until, boot(), "me")).toEqual([]);
  });
  it("two looks in a row share no entry and miss none", () => {
    // The one at noon was logged as the server answered the first look, so it's in the second.
    const rows = ["08:00", "10:00", "12:00", "14:00", "15:30"].map((clock) => log("feeding", `2026-12-20T${clock}:00.000Z`));
    const first = awayWindow(since, ["2026-12-20T12:00:00.000Z"])!, second = awayWindow(first.until, ["2026-12-20T16:00:00.000Z"])!;
    const feeds = (window: { since: string | null; until: string }) => awaySummary(rows, "baby", window.since, window.until, boot(), "me")[0]?.feeds ?? 0;
    expect([feeds(first), feeds(second)]).toEqual([2, 3]);
  });
});
