import schedule from "../content/aap_well_visits.json";
import { canPreview } from "./weekly-content";
import type { BabyRecord, Child, EventOccurrence } from "./models";
import { eventOccurrences, midnight, occurrenceDays } from "./events";
import { addDays, dayKey, keyDate, recordDay } from "./tracker";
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
  rows.find((row) => row.kind === "event" && !row.data.completed_test && row.child_id === childId && row.title === visit.title);

/**
 * This baby's doctor's visits on the calendar, from the birth on: the ones from today on soonest first (`booked`), and the
 * ones before today newest first (`done`, shown as Past visits). From the events this phone keeps, so it needs no signal and no new API.
 */
const hasAppointments = (row: BabyRecord) => row.data.category === "appointment" ||
  row.data.exceptions?.some(change => change.overrides?.category === "appointment");

// A test belongs to the hospital’s calendar day even when viewed from another zone.
export function appointmentDay(item: EventOccurrence, timeZone?: string | null) {
  return occurrenceDays(item, item.completed_test ? item.timezone : timeZone)[0];
}

export function babyVisits(rows: readonly BabyRecord[], childId: string | null, birthDate: string, todayKey: string, timeZone?: string | null) {
  // A repeating visit is worked out over the next 400 days. One that doesn't repeat counts on its own date, however far
  // off, so a 5-year checkup booked today still shows as booked.
  const until = (row: BabyRecord) => {
      const year = addDays(todayKey, 399), own = addDays(recordDay(row.occurred_at, row.data.all_day || row.data.completed_test ? row.data.timezone ?? timeZone : timeZone), 1);
      return row.data.recurrence || own < year ? year : own;
    },
    items = rows.filter((row) => row.kind === "event" && !!childId && row.child_id === childId && hasAppointments(row))
      .flatMap((row) => eventOccurrences(row, birthDate, until(row), row.data.completed_test ? row.data.timezone ?? timeZone : timeZone, true)),
    starts = (item: EventOccurrence) => appointmentDay(item, timeZone),
    // By the day shown, then the clock: an all-day visit saved on Guam starts the afternoon before on the clock in LA.
    bySoonest = (a: EventOccurrence, b: EventOccurrence) => starts(a).localeCompare(starts(b)) || a.occurrence_start.localeCompare(b.occurrence_start);
  return {
    booked: items.filter((item) => !item.completed_test && starts(item) >= todayKey).sort(bySoonest),
    done: items.filter((item) => starts(item) >= birthDate && (item.completed_test || starts(item) < todayKey)).sort((a, b) => b.occurrence_start.localeCompare(a.occurrence_start)),
  };
}
/** Include a moved occurrence even if its local day precedes the start of the series. */
function pastAppointments(rows: readonly BabyRecord[], end: string, timeZone?: string | null, since?: string, birthDate?: string | null) {
  return rows.flatMap(row => {
    if (!hasAppointments(row)) return [];
    const zone = row.data.all_day || row.data.completed_test ? row.data.timezone ?? timeZone : timeZone;
    const first = since ?? [recordDay(row.occurred_at, zone),
      ...(row.data.exceptions ?? []).flatMap(change => change.overrides
        ? [recordDay(change.overrides.start ?? change.original_start,
          (change.overrides.all_day ?? row.data.all_day) ? row.data.timezone ?? timeZone : timeZone)] : [])].sort()[0];
    if (row.data.completed_test) {
      // Completed tests use the recorded birth boundary, even when the viewer’s calendar is a day behind.
      const day = recordDay(row.occurred_at, zone);
      if (birthDate && day >= birthDate) return [];
      return eventOccurrences(row, day, day, zone, true);
    }
    if (first >= end) return [];
    return eventOccurrences(row, first, addDays(end, -1), timeZone, true)
      .filter(item => appointmentDay(item, timeZone) < end);
  }).sort((a, b) => Date.parse(b.occurrence_start) - Date.parse(a.occurrence_start));
}

/** With no birth date, show linked past appointments under a neutral heading. */
export function pregnancyVisits(rows: readonly BabyRecord[], child: Child, todayKey: string, timeZone?: string | null) {
  const end = child.birth_date && child.birth_date < todayKey ? child.birth_date : todayKey;
  return pastAppointments(rows.filter(row => row.kind === "event" && row.child_id === child.id),
    end, timeZone, child.birth_date ? addDays(end, -320) : undefined, child.birth_date);
}

/** Deleting a profile clears child_id. A due date may never have been recorded.
 * Keep these appointments in their own calendar section without guessing a child. */
export function unlinkedVisits(rows: readonly BabyRecord[], child: Child | { space_id: string | undefined }, todayKey: string,
  timeZone?: string | null, personalSpaceId?: string) {
  const space = child.space_id ?? personalSpaceId;
  return pastAppointments(rows.filter(row => row.kind === "event" && !row.child_id &&
    (row.space_id ?? personalSpaceId) === space), todayKey, timeZone);
}
/** Lower case, words only, with "2.5", "2,5" and "2 1/2" written as "2½", so "2.5 year" is never read as "5 year". */
const plain = (title: string) => title.toLocaleLowerCase().replace(/(\d)(?:[.,]5|\s*1\/2)(?!\d)/g, "$1½").replace(/[^\p{L}\p{N}½]+/gu, " ").trim();
/** Words for a visit about something wrong, or a quick look at one thing, which is never the checkup at that age. */
const notCheckup = /\b(sick|ill|illness|fever|ear|ears|cold|cough|flu|rash|injury|injured|hurt|vomiting|infection|urgent|emergency|weight check|bilirubin|jaundice|follow ?up|recheck|re check)\b/;
/** "2 month", "first week": a title's age, if it names one. */
const ageIn = (title: string) => {
  const words = plain(title), found = words.match(/(\d+½?|½)\s*(day|week|month|year)s?\b/);
  return found ? `${found[1]} ${found[2]}` : /\b(first week|newborn)\b/.test(words) ? "first week" : null;
};
/**
 * Whether a calendar visit is this suggested age's checkup: the same name, or the same age and a checkup's words ("2 month
 * checkup", "4 month well baby"). Never by its date, so a sick visit near the 2-month mark is never called the 2-month checkup.
 */
export function sameCheckup(title: string, visit: Pick<WellVisit, "title">) {
  const words = plain(title);
  if (words === plain(visit.title)) return true;
  if (notCheckup.test(words)) return false;
  const age = ageIn(title);
  return !!age && age === ageIn(visit.title) && /\b(well (visit|child|baby|check)|check ?up)\b/.test(words);
}
/** An explicit completion takes precedence on the age card. Bookings stay on the calendar. */
export const bookedVisit = (visits: ReturnType<typeof babyVisits>, visit: Pick<WellVisit, "title">) =>
  visits.done.find(item => item.completed_test && sameCheckup(item.title, visit)) ??
  visits.booked.find((item) => sameCheckup(item.title, visit)) ?? visits.done.find((item) => sameCheckup(item.title, visit));
/** "Booked · Jan 18", or "Done · Jan 18" once the day has passed, with the year only when it isn't this one. */
export function bookedWords(item: EventOccurrence, todayKey: string, timeZone?: string | null) {
  const key = appointmentDay(item, timeZone);
  return `${item.completed_test || key < todayKey ? "Done" : "Booked"} · ${keyDate(key).toLocaleDateString(undefined, { month: "short", day: "numeric", ...(key.slice(0, 4) === todayKey.slice(0, 4) ? {} : { year: "numeric" }) })}`;
}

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
export const recordedShots = (rows: readonly BabyRecord[], childId: string | null, timeZone?: string | null, zoneFor?: (row: BabyRecord) => string) =>
  onceEachShot(rows.filter((row) => row.kind === "custom" && row.data.label === shotLabel && row.child_id === childId), timeZone, zoneFor);
/** Shots newest first, each name once a day for each baby. */
export function onceEachShot(shots: readonly BabyRecord[], timeZone?: string | null, zoneFor?: (row: BabyRecord) => string) {
  const seen = new Set<string>();
  return [...shots].sort((a, b) => b.occurred_at.localeCompare(a.occurred_at) || b.created_at.localeCompare(a.created_at))
    .filter((row) => { const key = `${row.child_id}:${shotName(row.title)}@${recordDay(row.occurred_at, zoneFor?.(row) ?? timeZone)}`; return !seen.has(key) && !!seen.add(key); });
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
