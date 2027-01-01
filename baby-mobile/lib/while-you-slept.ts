import type { BabyRecord, Bootstrap, Kind } from "./models";
import { duration, friendlyTimeWithin } from "./care-format";
import { instant, newestFirst } from "./feed-reducer";
import { loggedByName } from "./logged-by";
import { recordDay } from "./tracker";

/** What the parent who was away asks about first. Everything else stays in Care logs and Tracker. */
export const awayKinds: readonly Kind[] = ["feeding", "diaper", "sleep", "medicine"];

export interface AwayPerson {
  /** Who logged it, by app user id. Two people can share a name. */
  id: string;
  name: string;
  feeds: number;
  diapers: number;
  poos: number;
  sleeps: number;
  /** Ended sleeps only. One still running has no length yet. */
  sleptMinutes: number;
  medicines: string[];
  /** When the newest of these happened. */
  last: string;
}

const readable = (iso: string | null | undefined): iso is string => !!iso && Number.isFinite(new Date(iso).getTime());

/**
 * How far before the server's answer a look ends. `created_at` is when an entry's transaction began, so an entry still
 * being saved when the server answered may carry an earlier time than `server_now` without being in the answer. Ending a
 * little early puts that entry in the next look instead of losing it.
 */
export const awayMargin = 5_000;

/**
 * One look's window, all on the server's clock: from the mark the last look saved to a little before the server answered
 * this one. `served` is each read's `server_now`; the earliest is the one every read has covered. If any read has none (an
 * older API) or one that can't be read, there's no window: no card, and the mark stays. The caller shows
 * (since, until] and saves exactly `until`, so one look's end is the next one's start and nothing shows twice. `until`
 * never falls below the mark. A mark ahead of the server's answer itself (a server clock that went back, or a mark from
 * an older build) starts again from this look's end, so it can never stick in the future.
 */
export function awayWindow(saved: string | null | undefined, served: readonly (string | null | undefined)[]) {
  if (!served.length || !served.every(readable)) return null;
  const times = served as readonly string[];
  const answered = times.reduce((first, one) => (instant(one) < instant(first) ? one : first)),
    // Milliseconds are enough: a microsecond cut off only ends the look earlier, which is the safe side.
    end = new Date(new Date(answered).getTime() - awayMargin).toISOString();
  if (!readable(saved)) return { since: null, until: end };
  if (instant(saved) > instant(answered)) return { since: end, until: end };
  return { since: saved, until: instant(saved) > instant(end) ? saved : end };
}

/**
 * What someone else in the family logged for this baby after `since` and up to `until`, both from `awayWindow`, by who logged
 * it. Their own entries, and anything still queued on this phone, are theirs and left out. Only the server's times are
 * compared. It only reads: nothing is hidden or changed anywhere.
 */
export function awaySummary(rows: readonly BabyRecord[], childId: string, since: string | null | undefined, until: string, bootstrap: Bootstrap | undefined, owner: string): AwayPerson[] {
  if (!readable(since) || !readable(until)) return [];
  const from = instant(since), to = instant(until), people = new Map<string, AwayPerson>(), counted = new Set<string>();
  for (const row of [...rows].sort(newestFirst)) {
    if (counted.has(row.id) || !readable(row.created_at)) continue;
    const logged = instant(row.created_at);
    if (!awayKinds.includes(row.kind) || row.child_id !== childId || !row.created_by || row.created_by === owner || !(logged > from && logged <= to)) continue;
    const name = loggedByName(row, bootstrap, owner);
    if (!name || name === "you") continue;
    counted.add(row.id);
    // Newest first, so the first of theirs is when they last logged something.
    const person = people.get(row.created_by) ?? { id: row.created_by, name, feeds: 0, diapers: 0, poos: 0, sleeps: 0, sleptMinutes: 0, medicines: [], last: row.occurred_at };
    if (row.kind === "feeding") person.feeds++;
    if (row.kind === "diaper") { person.diapers++; if (row.data.type === "dirty" || row.data.type === "both") person.poos++; }
    if (row.kind === "sleep") {
      person.sleeps++;
      const minutes = row.data.end_at ? (new Date(row.data.end_at).getTime() - new Date(row.occurred_at).getTime()) / 60_000 : 0;
      if (Number.isFinite(minutes) && minutes > 0) person.sleptMinutes += minutes;
    }
    if (row.kind === "medicine") {
      const medicine = ((row.data as { name?: string }).name ?? row.title).trim();
      if (medicine && !person.medicines.some((one) => one.toLowerCase() === medicine.toLowerCase())) person.medicines.push(medicine);
    }
    people.set(row.created_by, person);
  }
  return [...people.values()];
}

const count = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
/** "2 feeds, 3 diapers (1 poo), 1 sleep (1 h 50 min), Vitamin D". Short enough to read half awake. */
export function awayWords(person: AwayPerson) {
  return [
    person.feeds ? count(person.feeds, "feed") : "",
    person.diapers ? `${count(person.diapers, "diaper")}${person.poos ? ` (${count(person.poos, "poo")})` : ""}` : "",
    person.sleeps ? `${count(person.sleeps, "sleep")}${person.sleptMinutes ? ` (${duration(person.sleptMinutes)})` : ""}` : "",
    ...person.medicines,
  ].filter(Boolean).join(", ");
}

/** "Last at 5:10 AM", on the family's clock, or "Last one yesterday 3:48 PM". */
export const awayLast = (person: AwayPerson, now = new Date(), timeZone?: string | null) =>
  `${recordDay(person.last, timeZone) === recordDay(now.toISOString(), timeZone) ? "Last at" : "Last one"} ${friendlyTimeWithin(person.last, now, timeZone)}`;
export const awaySince = (since: string, now = new Date(), timeZone?: string | null) => `Since ${friendlyTimeWithin(since, now, timeZone)}`;
