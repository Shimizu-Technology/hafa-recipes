import { hasPoo } from "./care-format";
import { feverCall } from "./fever-call";
import { babyFeverCallTitle, stoolMark } from "./medical-wording";
import type { BabyRecord, Bootstrap, RecordData } from "./models";
import { addDays, dayRange } from "./tracker";

/**
 * Whether a diaper as saved gets Help's stool line: poo logged as white, or as red, since the line starts with blood
 * and AAP says "Seeing red can mean blood". Every other colour says nothing, which isn't "all is well".
 *
 * Family-only. A clinician review is required before any public release (docs/hafa-baby/DELIBERATE-EXCLUSIONS.md).
 */
export const stoolCall = (data: RecordData) => hasPoo(data.type) && (data.color === "white" || data.color === "red");

type Entry = Pick<BabyRecord, "kind" | "data" | "child_id" | "occurred_at">;
/**
 * The doctor line an entry carries, read from the entry as it is now, so both parents see it and it lasts as long as the
 * entry says so. It goes only when the colour, reading or time is corrected (or the birth date, for a fever), or the
 * entry is deleted. Nothing dismisses it, and a later normal diaper or reading doesn't take it away.
 */
export function doctorLine(record: Entry, bootstrap: Pick<Bootstrap, "children" | "profile"> | null | undefined): "fever" | "stool" | null {
  if (record.kind === "diaper") return stoolCall(record.data) ? "stool" : null;
  // A time that can't be read is no time to work out an age from.
  if (record.kind !== "temperature" || !Number.isFinite(Date.parse(record.occurred_at))) return null;
  const child = bootstrap?.children.find((one) => one.id === record.child_id);
  return feverCall(record.data, child?.birth_date, new Date(record.occurred_at), bootstrap?.profile.timezone) ? "fever" : null;
}
/** The same, in the few words a list row has room for. Opening the row has the whole line and its source. */
export function doctorMark(record: Entry, bootstrap: Parameters<typeof doctorLine>[1]) {
  const line = doctorLine(record, bootstrap);
  return line === "fever" ? babyFeverCallTitle : line === "stool" ? stoolMark : undefined;
}
/** Today shows the line for entries from yesterday on, on the family's calendar. After that it's on the entry and its row. */
export const doctorFrom = (today: string, timeZone?: string | null) => dayRange(addDays(today, -1), timeZone).from;
/** The newest entry with each line since then, for every baby (whichever one the page shows) and for no baby. */
export function doctorEntries(rows: readonly BabyRecord[], from: string, bootstrap: Parameters<typeof doctorLine>[1]) {
  const newest = rows.filter((row) => Date.parse(row.occurred_at) >= Date.parse(from)).sort((a, b) => Date.parse(b.occurred_at) - Date.parse(a.occurred_at));
  return [...(bootstrap?.children ?? []).map((child) => child.id), null].flatMap((child_id) => (["fever", "stool"] as const).flatMap((line) => {
    const record = newest.find((row) => (row.child_id ?? null) === child_id && doctorLine(row, bootstrap) === line);
    return record ? [{ line, record }] : [];
  }));
}
