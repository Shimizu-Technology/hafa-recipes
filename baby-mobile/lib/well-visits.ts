import schedule from "../content/aap_well_visits.json";
import { canPreview } from "./weekly-content";
import type { BabyRecord } from "./models";
import { midnight } from "./events";
import { dayKey, recordDay } from "./tracker";
import { isGoingHome, shotName } from "./birth-sync";
import { shotLabel } from "./trackers";

export { shotLabel };

/** AAP visit ages, agent-reviewed 2026-11-07 for private family use; not clinician-reviewed.
 * Public/paid build gates are in health-release.cjs. No vaccine schedule is copied.
 */
export const wellVisits = schedule;
export type WellVisit = (typeof schedule.visits)[number];

export const visitsVisible = (preview = false, batch: { approved: boolean } = schedule) => batch.approved || (preview && canPreview());

/** A suggested day: the same day of the month, or the month's last day when it's shorter. */
export function visitDay(birthDate: string, visit: Pick<WellVisit, "after_birth">) {
  const [year, month, date] = birthDate.split("-").map(Number), { days = 0, months = 0, end_days } = visit.after_birth as { days?: number; months?: number; end_days?: number };
  if (!months) return dayKey(new Date(year, month - 1, date + (end_days ?? days)));
  const last = new Date(year, month - 1 + months + 1, 0).getDate();
  return dayKey(new Date(year, month - 1 + months, Math.min(date, last)));
}

/** Soonest first from today, and the ones already past apart, with no word about whether they happened. */
export function visitsFrom(birthDate: string, todayKey: string, visits: readonly WellVisit[] = schedule.visits) {
  const dated = visits.map((visit) => ({ visit, day: visitDay(birthDate, visit) }));
  return { upcoming: dated.filter((one) => one.day >= todayKey), past: dated.filter((one) => one.day < todayKey) };
}

/** The event a suggestion becomes: all day on that date, for this child, as an appointment she can move. */
export const visitEvent = (visit: Pick<WellVisit, "title">, childId: string, day: string, timeZone: string) =>
  ({ title: visit.title, child_id: childId, occurred_at: new Date(midnight(day, timeZone)), data: { all_day: true, timezone: timeZone, category: "appointment" as const, attendees: [] } });
/** Whether this visit is on this child's calendar already, so a second tap can't add it twice. */
export const visitOnCalendar = (rows: readonly BabyRecord[], visit: Pick<WellVisit, "title">, childId: string | null) => !!calendarVisit(rows, visit, childId);
/** The appointment this visit already is on this child's calendar, if it is. */
export const calendarVisit = (rows: readonly BabyRecord[], visit: Pick<WellVisit, "title">, childId: string | null) =>
  rows.find((row) => row.kind === "event" && row.child_id === childId && row.title === visit.title);

/** A milestone or a shot only means something for its baby: as "general" it would drop off that baby's lists and look lost. */
export const staysWithBaby = ({ kind, data }: Pick<BabyRecord, "kind" | "data">) => kind === "milestone" || (kind === "custom" && data.label === shotLabel);
/** A milestone, a shot or the going-home weight is kept by its date, and its noon is only how the date is stored. A log has a real time. */
export const datedOnly = (row: Pick<BabyRecord, "kind" | "data"> & Partial<Pick<BabyRecord, "id" | "child_id" | "title">>) =>
  row.kind === "milestone" || (row.kind === "custom" && row.data.label === shotLabel) || isGoingHome(row);
/**
 * Shots she recorded for this child, newest first. A custom entry labelled "Shot" is all a shot is. The same shot on the
 * same day counts once, the newest kept, whichever phones made it: the Birth record's Hep B and one typed on another
 * phone before it synced. Nothing is deleted.
 */
export const recordedShots = (rows: readonly BabyRecord[], childId: string | null, timeZone?: string | null) =>
  onceEachShot(rows.filter((row) => row.kind === "custom" && row.data.label === shotLabel && row.child_id === childId), timeZone);
/** Shots newest first, each name once a day for each baby. */
export function onceEachShot(shots: readonly BabyRecord[], timeZone?: string | null) {
  const seen = new Set<string>();
  return [...shots].sort((a, b) => b.occurred_at.localeCompare(a.occurred_at) || b.created_at.localeCompare(a.created_at))
    .filter((row) => { const key = `${row.child_id}:${shotName(row.title)}@${recordDay(row.occurred_at, timeZone)}`; return !seen.has(key) && !!seen.add(key); });
}
/** Shots given at one visit, oldest first, as she added them. */
/** Shot names already recorded for this baby, newest first and each once, for one-tap chips. Only what the family typed: there's no schedule. */
export function shotNames(rows: readonly BabyRecord[], childId: string, skip: readonly string[] = [], count = 12) {
  const seen = new Set(skip.map(shotName)), names: string[] = [];
  for (const row of recordedShots(rows, childId)) if (row.title.trim() && !seen.has(shotName(row.title))) { seen.add(shotName(row.title)); names.push(row.title.trim()); }
  return names.slice(0, count);
}
export const visitShots = (rows: readonly BabyRecord[], eventId: string) =>
  rows.filter((row) => row.kind === "custom" && row.data.label === shotLabel && row.data.event_id === eventId).sort((a, b) => a.occurred_at.localeCompare(b.occurred_at) || a.created_at.localeCompare(b.created_at));
