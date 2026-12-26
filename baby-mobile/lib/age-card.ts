import type { BabyRecord, Child, EventOccurrence } from "./models";
import { babyAge, careGlance } from "./care-glance";
import { careSummary, friendlyTime } from "./care-format";
import { newestFirst } from "./feed-reducer";
import { measuredOn } from "./growth-chart";
import { bornEarlyLine } from "./timing";
import { keyDate } from "./tracker";
import { appointmentDay, babyVisits, sameCheckup, visitOnCalendar, visitsFrom, visitsVisible, wellVisits, type WellVisit } from "./well-visits";
import type { DisplayUnits } from "./units";

/**
 * Today's age card and the "At this age" page: what's common comes from `agePage` (bundled), and everything about the
 * child from the records on this phone, so both draw offline and with the page. Nothing here counts, totals or judges.
 */

/** "3 weeks", "5 days", "4 months", "2 years": the actual age, from the birth date. "Born today" stays as it is. */
export const ageWords = (child: Pick<Child, "birth_date" | "due_date">, today: Date) => babyAge(child, today).replace(/ old$/, "");
/** "3 weeks" reads as "at 3 weeks"; the first day has no number to read. */
export const atAge = (words: string) => words === "Born today" ? "on the first day" : `at ${words}`;

/** "Juniper · born Dec 4 · 3 weeks from due date", or "born Dec 4, 6 weeks early · due Jan 15" before that day. An unnamed baby starts at "Born". */
export function bornLine(child: Pick<Child, "name" | "birth_date" | "due_date" | "details">, today: Date) {
  const birth = keyDate(child.birth_date!),
    born = `born ${birth.toLocaleDateString(undefined, { month: "short", day: "numeric", ...(birth.getFullYear() === today.getFullYear() ? {} : { year: "numeric" }) })}`,
    name = child.name.trim(), early = bornEarlyLine(child, today),
    // "born" is said once: here its own "born 6 weeks early" follows the date.
    line = early.startsWith("born ") ? `${born}, ${early.slice(5)}` : [born, early].filter(Boolean).join(" · ");
  return name ? `${name} · ${line}` : line[0].toUpperCase() + line.slice(1);
}
/** Where the card and the page link: what's common, and from 6 only checkups and safety. */
export const pageLink = (variant: "baby" | "older" | "school", words: string) =>
  `${variant === "school" ? "Checkups and safety" : "What’s common"} ${atAge(words)}`;

/** The question Ask opens with, never sent by itself. */
export const ageQuestion = (child: Pick<Child, "name" | "birth_date" | "due_date">, today: Date) => {
  const name = child.name.trim();
  return `What’s common ${atAge(ageWords(child, today))}${name ? ` for ${name}` : ""}?`;
};

export interface Checkup {
  title: string;
  /** YYYY-MM-DD: the booked day, or the suggested one. Null when there's no date to give (a yearly checkup after 5). */
  day: string | null;
  booked?: EventOccurrence;
  /** The suggested AAP visit, while one is still ahead and not booked. */
  visit?: WellVisit;
  /** The suggestion is on her calendar already under its own name, so "Add to calendar" isn't offered twice. */
  onCalendar: boolean;
}

/**
 * The next checkup: one she booked that's a well visit (by its name, never its date), else the next AAP age she hasn't
 * been to, else the yearly checkup. A booked checkup wins when it's the suggested one, or comes before it.
 */
export function nextCheckup(records: readonly BabyRecord[], child: Pick<Child, "id" | "birth_date">, todayKey: string, timeZone?: string | null): Checkup {
  const calendar = babyVisits(records as BabyRecord[], child.id, child.birth_date!, todayKey, timeZone),
    // A checkup she has already been to (early, say) isn't suggested again.
    // The schedule's own approval switch, as on Well visits: unapproved, nothing is suggested.
    suggested = !visitsVisible() ? undefined : visitsFrom(child.birth_date!, todayKey).upcoming.find((one) => !calendar.done.some((item) => sameCheckup(item.title, one.visit))),
    // Past the schedule, a booked "6 year checkup" or "Yearly checkup" is the next one.
    years = Number(todayKey.slice(0, 4)) - Number(child.birth_date!.slice(0, 4)),
    yearly = suggested ? [] : [{ title: "Yearly checkup" }, ...[years - 1, years, years + 1].map((age) => ({ title: `${age} year checkup` }))],
    // The first well visit she booked that is the suggested one, or comes before it. A later visit for another age isn't next.
    booked = calendar.booked.find((item) => [...wellVisits.visits, ...yearly].some((visit) => sameCheckup(item.title, visit))
      && (!suggested || sameCheckup(item.title, suggested.visit) || appointmentDay(item, timeZone) <= suggested.day));
  if (booked) return { title: booked.title, day: appointmentDay(booked, timeZone), booked, onCalendar: true };
  if (suggested) return { title: suggested.visit.title, day: suggested.day, visit: suggested.visit,
    onCalendar: visitOnCalendar(records, suggested.visit, child.id) };
  return { title: visitsVisible() ? "Yearly checkup" : "Checkup with the baby’s doctor", day: null, onCalendar: false };
}

/** "Jan 6", with the year when it isn’t this year's. */
export const shortDay = (key: string, todayKey: string) => keyDate(key).toLocaleDateString(undefined,
  { month: "short", day: "numeric", ...(key.slice(0, 4) === todayKey.slice(0, 4) ? {} : { year: "numeric" }) });
/** "Booked · Jan 8", "Around Jan 4 · suggested by AAP", or nothing to add for a yearly checkup. */
export function checkupWhen(checkup: Checkup, todayKey: string) {
  if (!checkup.day) return "";
  if (checkup.booked) return `Booked · ${shortDay(checkup.day, todayKey)}`;
  return checkup.visit?.id === "3-5-days" ? "3 to 5 days after birth · suggested by AAP" : `Around ${shortDay(checkup.day, todayKey)} · suggested by AAP`;
}

export interface Latest {
  key: "feed" | "diaper" | "sleep" | "weight";
  title: string;
  detail: string;
  /** The log it came from; a weight from the birth details has none, and opens Growth. */
  record?: BabyRecord;
}

/**
 * "Right now": each latest fact once, with its time, and nothing that adds up. Only what's on this phone for this child,
 * which for a caregiver is only what they can already read. An older child (`care` false) has no feeds, diapers or sleep here.
 */
export function latestFacts(rows: readonly BabyRecord[], child: Pick<Child, "id" | "birth_date" | "details">, now: Date,
  { timeZone, units, todayKey, care = true, visitInfo }: { timeZone?: string | null; units?: DisplayUnits; todayKey: string; care?: boolean;
    /** The visit lookup Growth uses, so a weight from a completed visit keeps that visit's own day. */
    visitInfo?: Parameters<typeof measuredOn>[6] }): Latest[] {
  // The clock ticks once a minute, and what she just tapped is newer than its last tick.
  const mine = rows.filter((row) => row.child_id === child.id && Date.parse(row.occurred_at) <= now.getTime() + 60_000),
    glance = careGlance(mine, child.id, now, timeZone),
    diaper = [...mine].sort(newestFirst).find((row) => row.kind === "diaper"),
    sleep = glance.openSleep ?? glance.lastSleep,
    summary = (row: BabyRecord) => careSummary(row.kind, row.data, row.occurred_at, now, timeZone, units),
    // Already taken, by the clock: a clinic a day ahead of here can date it tomorrow.
    weight = measuredOn(mine, child, null, "weight", timeZone, todayKey, visitInfo, units)
      .filter((point) => point.day >= child.birth_date! && (!!point.record || point.day <= todayKey)).at(-1),
    facts: Latest[] = [];
  if (care && glance.lastFeed) facts.push({ key: "feed", title: `Last feed ${friendlyTime(glance.lastFeed.occurred_at, now, timeZone)}`, detail: summary(glance.lastFeed), record: glance.lastFeed });
  if (care && diaper) facts.push({ key: "diaper", title: `Last diaper ${friendlyTime(diaper.occurred_at, now, timeZone)}`, detail: summary(diaper), record: diaper });
  if (care && sleep) facts.push({ key: "sleep", record: sleep, detail: "",
    title: glance.openSleep ? `Asleep since ${friendlyTime(sleep.occurred_at, now, timeZone)}` : `Awake since ${friendlyTime(sleep.data.end_at!, now, timeZone)}` });
  if (weight) facts.push({ key: "weight", title: `Latest weight ${weight.text}`, detail: weight.atBirth ? "At birth" : shortDay(weight.day, todayKey), record: weight.record ?? undefined });
  return facts;
}
