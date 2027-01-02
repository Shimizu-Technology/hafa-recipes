import { hasPoo } from "./care-format";
import { daysOld, feverCall } from "./fever-call";
import { babyFeverCallTitle, blackStoolDay, spitUpCallTitle, stoolLines, stoolMark } from "./medical-wording";
import type { BabyRecord, Bootstrap, RecordData } from "./models";
import { spitUpCall, type SpitUpCall } from "./spit-up";
import { addDays, dayRange } from "./tracker";

/** The colours that get a doctor line, each in its own words (`stoolLines`). */
export type StoolCall = keyof typeof stoolLines;
/**
 * The doctor line a diaper as saved gets, by its colour: white, red (AAP: "Seeing red can mean blood"), or black once the
 * baby is past the first days (`blackStoolDay`), when it's no longer meconium. Black before then is expected, so it says
 * nothing. With no birth date, or one after the diaper, the age isn't known, and silence would be the worse mistake: the
 * line then says which days it's about. Every other colour says nothing, which isn't "all is well".
 *
 * Family-only. A clinician review is required before any public release (docs/hafa-baby/DELIBERATE-EXCLUSIONS.md).
 */
export function stoolCall(data: RecordData, birthDate: string | null | undefined, at: Date, timeZone?: string | null): StoolCall | null {
  if (!hasPoo(data.type)) return null;
  if (data.color === "white" || data.color === "red") return data.color;
  if (data.color !== "black") return null;
  const days = daysOld(birthDate, at, timeZone);
  return days === null || days < 0 ? "blackNoAge" : days >= blackStoolDay ? "black" : null;
}

export type DoctorLine = "fever" | StoolCall | SpitUpCall;
/** Whether a line is a diaper's. The others are a fever's and a spit-up's. */
export const isStoolCall = (line: DoctorLine | null | undefined): line is StoolCall => !!line && line in stoolLines;
type Entry = Pick<BabyRecord, "id" | "kind" | "data" | "child_id" | "occurred_at">;
/**
 * The doctor line an entry carries, read from the entry as it is now, so both parents see it and it lasts as long as the
 * entry says so. It goes only when the colour, reading or time is corrected (or the birth date, for a fever or black poop), or the
 * entry is deleted. Nothing dismisses it, and a later normal diaper or reading doesn't take it away.
 *
 * A spit-up's is the one its alert gives (`spitUpCall`). Three forceful vomits in a day are all marked, from the others in
 * `rows`, so taking one back or correcting it clears the rest.
 */
export function doctorLine(record: Entry, bootstrap: Pick<Bootstrap, "children" | "profile"> | null | undefined, rows: readonly BabyRecord[]): DoctorLine | null {
  if (record.kind === "spit_up") return spitUpCall(record, rows);
  if (record.kind !== "diaper" && record.kind !== "temperature") return null;
  const born = bootstrap?.children.find((one) => one.id === record.child_id)?.birth_date, at = new Date(record.occurred_at), timeZone = bootstrap?.profile.timezone;
  if (record.kind === "diaper") return stoolCall(record.data, born, at, timeZone);
  return feverCall(record.data, born, at, timeZone) ? "fever" : null;
}
/** The same, in the few words a list row has room for. Opening the row has the whole line and its source. */
export function doctorMark(record: Entry, bootstrap: Parameters<typeof doctorLine>[1], rows: readonly BabyRecord[]) {
  const line = doctorLine(record, bootstrap, rows);
  // Its condition stays with it: on its own, "Needs your baby's doctor" would be wrong for a newborn's first days.
  return line === "fever" ? babyFeverCallTitle : line === "blackNoAge" ? stoolLines.blackNoAge : isStoolCall(line) ? stoolMark : line ? spitUpCallTitle : undefined;
}
/** Today shows the line for entries from yesterday on, on the family's calendar. After that it's on the entry and its row. */
export const doctorFrom = (today: string, timeZone?: string | null) => dayRange(addDays(today, -1), timeZone).from;
/** How far back that needs reading: a vomit early yesterday can be the third since the day before. */
export const doctorReadFrom = (from: string) => new Date(Date.parse(from) - 86_400_000).toISOString();
/** The newest entry with each line since then, for every baby (whichever one the page shows) and for no baby. */
export function doctorEntries(rows: readonly BabyRecord[], from: string, bootstrap: Parameters<typeof doctorLine>[1]) {
  const newest = rows.filter((row) => Date.parse(row.occurred_at) >= Date.parse(from)).sort((a, b) => Date.parse(b.occurred_at) - Date.parse(a.occurred_at));
  return [...(bootstrap?.children ?? []).map((child) => child.id), null].flatMap((child_id) => (["fever", "bile", "blood", "vomits", "white", "red", "black", "blackNoAge"] as const).flatMap((line) => {
    const record = newest.find((row) => (row.child_id ?? null) === child_id && doctorLine(row, bootstrap, rows) === line);
    return record ? [{ line, record }] : [];
  }));
}

/** An entry whose line she's opened on this phone, by what it says: corrected to another line, it's new again. */
export const openedKey = (record: Pick<BabyRecord, "id">, line: DoctorLine) => `${record.id}:${line}`;
/** Kept with the newest last, and only as many as Today could ever need. */
export const withOpened = (opened: readonly string[] | undefined, key: string) => [...(opened ?? []).filter((one) => one !== key).slice(-19), key];
