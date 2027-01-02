import { describe, expect, it } from "vitest";
import { doctorEntries, doctorLine, doctorFrom, doctorMark, doctorReadFrom, openedKey, stoolCall, withOpened } from "./doctor-line";
import { blackStoolDay, spitUpCallTitle, stoolLine, stoolLines, stoolMark } from "./medical-wording";
import type { BabyRecord } from "./models";

const zone = "Pacific/Guam", bootstrap = { children: [{ id: "juniper", name: "Juniper", revision: 1, birth_date: "2026-10-01" }], profile: { timezone: zone } } as never;
const row = (id: string, kind: "diaper" | "temperature" | "feeding" | "spit_up", occurred_at: string, data: object, child_id: string | null = "juniper") => ({ id, kind, occurred_at, data, child_id, title: "", body: "" }) as unknown as BabyRecord;
const white = { type: "dirty", color: "white" }, hot = { value: 100.4, unit: "f" };

describe("which entries carry the doctor line", () => {
  const born = "2026-10-01", call = (data: object, at = "2026-11-01T02:00:00Z", birthDate: string | null = born) => stoolCall(data as never, birthDate, new Date(at), zone);
  it("has a line for white, red and late black poo, each its own, and says nothing about any other", () => {
    expect((["white", "red", "black"] as const).map((color) => call({ type: "both", color }))).toEqual(["white", "red", "black"]);
    for (const color of ["green", "yellow", "brown", null, undefined] as const) expect(call({ type: "dirty", color })).toBeNull();
    // A colour left on a diaper since changed to pee is no poo.
    expect(call({ type: "wet", color: "white" })).toBeNull();
    // White and red don't wait for an age.
    expect(call({ type: "dirty", color: "white" }, "2026-10-01T02:00:00Z")).toBe("white");
    expect(call({ type: "dirty", color: "red" }, "2026-11-01T02:00:00Z", null)).toBe("red");
  });
  it("keeps quiet about black poo in the first days, on the family's calendar, and speaks from day 5", () => {
    const black = { type: "dirty", color: "black" };
    // October 6 in Guam, five days after the birth date, begins at 14:00 UTC on the 5th.
    for (const at of ["2026-10-01T02:00:00Z", "2026-10-04T02:00:00Z", "2026-10-05T13:59:59Z"]) expect(call(black, at), at).toBeNull();
    for (const at of ["2026-10-05T14:00:00Z", "2026-11-12T02:00:00Z"]) expect(call(black, at), at).toBe("black");
    // With no age to go by (no birth date, or one after the diaper), it speaks, and says which days it means.
    for (const none of [null, "", "not a date"]) expect(call(black, "2026-11-12T02:00:00Z", none)).toBe("blackNoAge");
    expect(call(black, "2026-09-30T02:00:00Z")).toBe("blackNoAge");
    expect(stoolLines.blackNoAge).toContain(`after the first ${blackStoolDay} days`);
  });
  it("marks a late black poo's row, by its own time and not today's", () => {
    const black = (at: string) => doctorMark(row("d", "diaper", at, { type: "dirty", color: "black" }), bootstrap, []);
    expect([black("2026-10-03T02:00:00Z"), black("2026-11-12T02:00:00Z")]).toEqual([undefined, stoolMark]);
    // With no baby on it there's no age, so the row keeps the condition too, and Today shows it.
    const loose = row("d", "diaper", "2026-11-12T02:00:00Z", { type: "dirty", color: "black" }, null);
    expect(doctorMark(loose, bootstrap, [])).toBe(stoolLines.blackNoAge);
    expect(doctorEntries([loose], doctorFrom("2026-11-12", zone), bootstrap).map(({ line }) => line)).toEqual(["blackNoAge"]);
  });
  it("remembers what she opened by what it says, and only the last few", () => {
    expect(openedKey({ id: "d" }, "white")).not.toBe(openedKey({ id: "d" }, "red"));
    expect(withOpened(["a", "b"], "a")).toEqual(["b", "a"]);
    expect(withOpened(Array.from({ length: 30 }, (_, n) => `${n}`), "new")).toHaveLength(20);
  });
  it("has the fever line by the reading's own rule, for the baby it belongs to", () => {
    const at = "2026-11-01T02:00:00Z";
    expect(doctorLine(row("t", "temperature", at, hot), bootstrap, [])).toBe("fever");
    expect(doctorLine(row("t", "temperature", at, { value: 100.3, unit: "f" }), bootstrap, [])).toBeNull();
    expect(doctorLine(row("t", "temperature", "2027-01-01T02:00:00Z", hot), bootstrap, [])).toBeNull();
    expect(doctorLine(row("t", "temperature", at, hot, null), bootstrap, [])).toBeNull();
    expect(doctorLine(row("t", "temperature", "not a time", hot), bootstrap, [])).toBeNull();
    expect(doctorLine(row("f", "feeding", at, white), bootstrap, [])).toBeNull();
  });
  it("marks a row in the line's own words", () => {
    expect(stoolLine.toLowerCase()).toContain(stoolMark.toLowerCase());
    expect(doctorMark(row("d", "diaper", "2026-11-01T02:00:00Z", white), bootstrap, [])).toBe(stoolMark);
    expect(doctorMark(row("d", "diaper", "2026-11-01T02:00:00Z", { type: "dirty" }), bootstrap, [])).toBeUndefined();
  });
});

describe("what Today shows", () => {
  // November 10 in Guam runs from 14:00 UTC on the 9th.
  const from = doctorFrom("2026-11-10", zone), shown = (rows: BabyRecord[]) => doctorEntries(rows, from, bootstrap).map(({ line, record }) => [line, record.id]);
  it("keeps today's and yesterday's on the family's calendar, and no older one", () => {
    expect(from).toBe("2026-11-08T14:00:00.000Z");
    expect(shown([row("d", "diaper", "2026-11-08T14:00:00Z", white)])).toEqual([["white", "d"]]);
    expect(shown([row("d", "diaper", "2026-11-08T13:59:00Z", white)])).toEqual([]);
    // Logged just after midnight, before this phone's day has turned over.
    expect(shown([row("d", "diaper", "2026-11-10T14:00:10Z", white)])).toEqual([["white", "d"]]);
  });
  it("isn't taken away by a later normal diaper or reading, and names the newest of each kind and colour", () => {
    expect(shown([
      row("old", "diaper", "2026-11-09T01:00:00Z", white), row("new", "diaper", "2026-11-09T05:00:00Z", { type: "both", color: "red" }), row("fine", "diaper", "2026-11-09T09:00:00Z", { type: "dirty", color: "yellow" }),
      row("hot", "temperature", "2026-11-09T06:00:00Z", hot), row("cool", "temperature", "2026-11-09T08:00:00Z", { value: 98.6, unit: "f" }),
    ])).toEqual([["fever", "hot"], ["white", "old"], ["red", "new"]]);
  });
  it("goes once the colour is corrected, and has one with no baby on it", () => {
    expect(shown([row("d", "diaper", "2026-11-09T05:00:00Z", { type: "dirty", color: "yellow" }), row("s", "diaper", "2026-11-09T05:00:00Z", white, "gone")])).toEqual([]);
    expect(shown([row("n", "diaper", "2026-11-09T05:00:00Z", white, null)])).toEqual([["white", "n"]]);
  });
  it("keeps a spit-up with blood, green or yellow until it's corrected or deleted, whoever logged it", () => {
    const bloody = row("s", "spit_up", "2026-11-09T05:00:00Z", { type: "spit_up", size: "most", blood: true }), plain = row("p", "spit_up", "2026-11-09T09:00:00Z", { type: "spit_up", size: "small" });
    expect(shown([bloody, plain])).toEqual([["blood", "s"]]);
    expect([doctorMark(bloody, bootstrap, []), doctorMark(plain, bootstrap, [])]).toEqual([spitUpCallTitle, undefined]);
    expect(shown([{ ...bloody, data: { ...bloody.data, blood: false } }, plain])).toEqual([]);
    expect(shown([plain])).toEqual([]);
    expect(shown([row("g", "spit_up", "2026-11-09T05:00:00Z", { type: "spit_up", size: "small", bile: true, blood: true })])).toEqual([["bile", "g"]]);
    expect(shown([row("n", "spit_up", "2026-11-09T05:00:00Z", { type: "spit_up", size: "small", blood: true }, null)])).toEqual([["blood", "n"]]);
  });
  it("counts three forceful vomits in a day from before Today's own two days, and lets go of all three when one goes", () => {
    const vomit = (id: string, at: string) => row(id, "spit_up", at, { type: "vomit", size: "half" });
    const three = [vomit("a", "2026-11-08T05:00:00Z"), vomit("b", "2026-11-08T12:00:00Z"), vomit("c", "2026-11-08T20:00:00Z")];
    expect(Date.parse(doctorReadFrom(from))).toBeLessThanOrEqual(Date.parse(three[0]!.occurred_at));
    expect(shown(three)).toEqual([["vomits", "c"]]);
    expect(three.map((one) => doctorMark(one, bootstrap, three))).toEqual([spitUpCallTitle, spitUpCallTitle, spitUpCallTitle]);
    const two = three.slice(1);
    expect([shown(two), two.map((one) => doctorMark(one, bootstrap, two))]).toEqual([[], [undefined, undefined]]);
  });
});
