import type { BabyRecord, Bootstrap, Kind } from "./models";
import { duration, friendlyTime } from "./care-format";
import { newestFirst } from "./feed-reducer";
import { loggedByName } from "./logged-by";

/** What the parent who was away asks about first. Everything else stays in Care history and Tracker. */
export const awayKinds: readonly Kind[] = ["feeding", "diaper", "sleep", "medicine"];

export interface AwayPerson {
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

/**
 * What someone else in the family logged for this baby after `since` (when this person last saw Today) and up to `until`
 * (when this look began), by who logged it. Their own entries, and anything still queued on this phone, are theirs and left out.
 * It only reads: nothing is hidden or changed anywhere.
 */
export function awaySummary(rows: readonly BabyRecord[], childId: string, since: string | null | undefined, until: string, bootstrap: Bootstrap | undefined, owner: string): AwayPerson[] {
  if (!since) return [];
  const from = new Date(since).getTime(), to = new Date(until).getTime(), people = new Map<string, AwayPerson>();
  if (!Number.isFinite(from) || !Number.isFinite(to)) return [];
  for (const row of [...rows].sort(newestFirst)) {
    const logged = new Date(row.created_at).getTime();
    if (!awayKinds.includes(row.kind) || row.child_id !== childId || !row.created_by || row.created_by === owner || !(logged > from && logged <= to)) continue;
    const name = loggedByName(row, bootstrap, owner);
    if (!name || name === "you") continue;
    const person = people.get(row.created_by) ?? { name, feeds: 0, diapers: 0, poos: 0, sleeps: 0, sleptMinutes: 0, medicines: [], last: row.occurred_at };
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
    if (row.occurred_at > person.last) person.last = row.occurred_at;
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

/** "Last at 5:10 AM", on the family's clock. */
export const awayLast = (person: AwayPerson, now = new Date(), timeZone?: string | null) => `Last at ${friendlyTime(person.last, now, timeZone)}`;
export const awaySince = (since: string, now = new Date(), timeZone?: string | null) => `Since ${friendlyTime(since, now, timeZone).replace(/^Yesterday/, "yesterday")}`;
