import schedule from "../content/aap_well_visits.json";
import { canPreview } from "./weekly-content";
import type { BabyRecord, Child, EventOccurrence } from "./models";
import { eventOccurrences, midnight, occurrenceDays } from "./events";
import { addDays, dayKey, keyDate, recordDay } from "./tracker";
import { isGoingHome, shotName } from "./birth-sync";
import { shotLabel } from "./trackers";
import { visitHasWeeks } from "./prenatal";
import { visitMember } from "./visits";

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

/**
 * This baby's doctor's visits on the calendar, from the birth on: the ones from today on soonest first (`booked`), and the
 * ones before today newest first (`done`, shown as Past visits). From the events this phone keeps, so it needs no signal and no new API.
 */
export function babyVisits(rows: readonly BabyRecord[], childId: string | null, birthDate: string, todayKey: string, timeZone?: string | null) {
  // A repeating visit is worked out over the next 400 days. One that doesn't repeat counts on its own date, however far
  // off, so a 5-year checkup booked today still shows as booked.
  const until = (row: BabyRecord) => {
      const year = addDays(todayKey, 399), own = addDays(recordDay(row.occurred_at, row.data.all_day ? row.data.timezone ?? timeZone : timeZone), 1);
      return row.data.recurrence || own < year ? year : own;
    },
    items = rows.filter((row) => row.kind === "event" && !!childId && row.child_id === childId)
      .flatMap((row) => eventOccurrences(row, birthDate, until(row), timeZone)).filter((item) => item.category === "appointment"),
    starts = (item: EventOccurrence) => occurrenceDays(item, timeZone)[0];
  return {
    booked: items.filter((item) => starts(item) >= todayKey).sort((a, b) => a.occurrence_start.localeCompare(b.occurrence_start)),
    done: items.filter((item) => starts(item) >= birthDate && starts(item) < todayKey).sort((a, b) => b.occurrence_start.localeCompare(a.occurrence_start)),
  };
}
/**
 * The pregnancy's doctor's visits, newest first: the ones before the birth, or before today while she's still expecting,
 * so they don't drop off Past visits once the baby is here. The baby's own, and her own visits for no baby saved with this
 * pregnancy's due date, never the other parent's once the family has said who's expecting.
 */
export function pregnancyVisits(rows: readonly BabyRecord[], child: Child, todayKey: string, owner: string,
  timeZone?: string | null, children: Child[] = [child], personalSpaceId?: string) {
  const end = child.birth_date && child.birth_date < todayKey ? child.birth_date : todayKey,
    starts = (item: EventOccurrence) => occurrenceDays(item, timeZone)[0];
  function ours(row: BabyRecord) {
    if (row.child_id) return row.child_id === child.id;
    const snapshot = row.data.due_date_snapshot;
    if (!snapshot || !child.due_date || !visitHasWeeks(row, visitMember(row, owner), child)) return false;
    // A personal note can borrow a family due date. A family appointment stays in its own space.
    const space = row.space_id ?? personalSpaceId;
    const candidates = space === personalSpaceId ? children : children.filter(one => one.space_id === space);
    const exact = candidates.filter(one => one.due_date === snapshot);
    const local = exact.filter(one => one.space_id === space);
    if (exact.length) return (local.length ? local : exact).some(one => one.id === child.id);
    // A corrected date may belong to a family pregnancy even for a personal appointment.
    // Never prefer a later sibling just because that is the current pregnancy.
    const date = Date.parse(snapshot);
    const distance = (one: Child) => one.due_date ? Math.abs(Date.parse(one.due_date) - date) : Infinity;
    const nearest = Math.min(...candidates.map(distance));
    if (nearest > 320 * 86400000) return false;
    const matches = candidates.filter(one => distance(one) === nearest);
    return matches.some(one => one.id === child.id) && matches.every(one =>
      one.space_id === child.space_id && one.birth_date === child.birth_date && one.due_date === child.due_date);
  }
  // A pregnancy is never this long, so a repeating visit is worked out over these days only.
  return rows.filter((row) => row.kind === "event" && ours(row))
    .flatMap((row) => eventOccurrences(row, addDays(end, -320), addDays(end, -1), timeZone))
    .filter((item) => item.category === "appointment" && starts(item) < end)
    .sort((a, b) => b.occurrence_start.localeCompare(a.occurrence_start));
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
/** The visit on the calendar a suggested age already is: the next one booked, else the latest one past. */
export const bookedVisit = (visits: ReturnType<typeof babyVisits>, visit: Pick<WellVisit, "title">) =>
  visits.booked.find((item) => sameCheckup(item.title, visit)) ?? visits.done.find((item) => sameCheckup(item.title, visit));
/** "Booked · Jan 18", or "Done · Jan 18" once the day has passed, with the year only when it isn't this one. */
export function bookedWords(item: EventOccurrence, todayKey: string, timeZone?: string | null) {
  const key = occurrenceDays(item, timeZone)[0];
  return `${key < todayKey ? "Done" : "Booked"} · ${keyDate(key).toLocaleDateString(undefined, { month: "short", day: "numeric", ...(key.slice(0, 4) === todayKey.slice(0, 4) ? {} : { year: "numeric" }) })}`;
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
