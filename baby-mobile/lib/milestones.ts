import cdc from "../content/cdc_milestones.json";
import { babyAge } from "./care-glance";
import { instant, newestFirst } from "./feed-reducer";
import type { BabyRecord } from "./models";
import { dayKey, keyDate, recordDay, zonedInstant } from "./tracker";

/**
 * CDC's milestones, word for word (read 2026-11-05; re-read the pages before each release, as CDC asks of anyone
 * re-posting). CDC's words may show before clinical review, with its required attribution and non-endorsement line.
 *
 * This is a keepsake list, not an assessment: nothing here counts, scores or compares a child, and nothing may. Checking
 * one off is a parent's record of a moment.
 */
export const milestones = cdc;
export type MilestoneAge = (typeof cdc.ages)[number];
export type Milestone = MilestoneAge["domains"][number]["items"][number];

/**
 * The first list at or after this child's completed months, or the last one once they're past it. `countFrom` is the birth
 * date, or for a baby born early the day they'd have been 40 weeks (`developmentDate`), as AAP counts development. Only the
 * list it opens at moves: the dates she saves, `pastCdcLists`, visits and growth keep to the birth date.
 */
export function openingAge(countFrom: string | null | undefined, today: Date, ages: readonly MilestoneAge[] = cdc.ages) {
  const [year, month, date] = (countFrom ?? "").split("-").map(Number);
  if (!year || !month || !date) return ages[0];
  const months = (today.getFullYear() - year) * 12 + today.getMonth() + 1 - month - (today.getDate() < date ? 1 : 0);
  return ages.find((age) => age.months >= months) ?? ages[ages.length - 1];
}

export function pastCdcLists(birthDate: string | null | undefined, today: Date) {
  if (!birthDate) return false;
  const lastAge = keyDate(birthDate);
  lastAge.setMonth(lastAge.getMonth() + cdc.ages[cdc.ages.length - 1].months);
  return dayKey(today) > dayKey(lastAge);
}

/** Age on the family's saved calendar day, using the same units as the child profile. */
export function ageAtMilestone(birthDate: string | null | undefined, day: string) {
  if (!birthDate || !day || day < birthDate) return "";
  if (day === birthDate) return "at birth";
  const age = babyAge({ birth_date: birthDate, due_date: null }, keyDate(day));
  return age ? `at ${age.replace(/ old$/, "")}` : "";
}

/** A date becomes noon on the family's clock, so it stays on that day wherever the phone is. */
export const milestoneInstant = (day: string, timeZone?: string | null) => zonedInstant(day, 12, 0, timeZone);

/** Two phones can check the same one offline. Her earliest date stands, and the rest come off with it. */
export function checkedMilestones(rows: readonly BabyRecord[], childId: string | null) {
  const found = new Map<string, BabyRecord[]>();
  for (const row of rows) {
    const id = row.data.milestone_id;
    if (row.kind === "milestone" && id && row.child_id === childId) found.set(id, [...(found.get(id) ?? []), row]);
  }
  for (const list of found.values()) list.sort((a, b) => instant(a.occurred_at) - instant(b.occurred_at));
  return found;
}

/** The firsts she named herself for this child ("First bath"): milestones with no CDC line. */
export const customFirsts = (rows: readonly BabyRecord[], childId: string | null) =>
  rows.filter((row) => row.kind === "milestone" && !row.data.milestone_id && row.child_id === childId);

/** Everything checked, and every first she added, newest first: the keepsake list. */
export const keepsakes = (checked: ReadonlyMap<string, BabyRecord[]>, firsts: readonly BabyRecord[] = []) =>
  [...[...checked.values()].map((list) => list[0]), ...firsts].sort(newestFirst);

/** A date she can give: from the birth date to today. */
export function acceptableDay(day: string, birthDate: string | null | undefined, todayKey: string) {
  return day <= todayKey && (!birthDate || day >= birthDate);
}
export const dayOfRecord = (row: Pick<BabyRecord, "occurred_at">, timeZone?: string | null) => recordDay(row.occurred_at, timeZone);
