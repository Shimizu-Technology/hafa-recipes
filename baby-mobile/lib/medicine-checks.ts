import type { BabyRecord, Bootstrap, DeviceState, MedicineCheck } from "./models";
import { instant, newestFirst } from "./feed-reducer";
import { loggedByName } from "./logged-by";
import { friendlyTimeWithin } from "./care-format";
import { pendingRecords } from "./outbox";
import { addDays, recordDay, zonedInstant } from "./tracker";
import { trackerById } from "./trackers";

/** How far back Today looks for a medicine to show. A daily check shows whatever its last time. */
export const recentMedicineDays = 3;
/** Days of reminders this phone holds ahead, so a few days without opening the app still get them. */
export const reminderDaysAhead = 5;
/** iOS holds 64 scheduled notifications between all of an app's kinds, and routines and offline copies come first. */
const remindersHeld = 15;
const day = 24 * 60 * 60_000;
/**
 * Screens pass a clock that ticks every 30 seconds, and the dose she just logged is newer than its last tick. Only a time
 * further ahead than that is a typo or a future entry, which can't be the last time anything was given. As `dayTotals` does.
 */
const ahead = (iso: string, now: Date) => new Date(iso).getTime() > now.getTime() + 60_000;

const ownMedicine = trackerById("vitamins")?.dataLabel;
/** One medicine however its name was typed: "Vitamin D" and "vitamin d " are the same drops. */
export const medicineKey = (name: string) => name.trim().toLowerCase();
const medicineName = (row: Pick<BabyRecord, "title" | "data">) => (row.data as { name?: string }).name?.trim() || row.title.trim();
const medicineDose = (row: BabyRecord) => (row.data as { dose?: string }).dose?.trim() ?? "";

/** A second dose this close to another is far more likely a double tap or a second parent than a plan, so it asks first. */
export const doseRecheck = 30 * 60_000;
type Dose = Pick<BabyRecord, "kind" | "child_id" | "title" | "data" | "occurred_at"> & { id?: string };
/** iOS types a curly apostrophe and dictation can double a space, so the same drops still match from another phone or Ask. */
const plainName = (name: string) => medicineKey(name).replace(/[‘’ʼ]/g, "'").replace(/\s+/g, " ");
/** What a dose is of: the baby's medicine, or one in a parent's own vitamins and medicine. Nothing for any other log. */
const doseOf = (row: Pick<Dose, "kind" | "title" | "data">) => row.kind === "medicine" ? plainName(medicineName(row))
  : row.kind === "custom" && row.data.label === ownMedicine ? plainName(row.title) : "";
/** The newest dose of the same medicine for the same person within half an hour either side of this one's time, so one logged late is caught too. */
export function doseNear<Row extends Dose>(rows: readonly Row[], dose: Dose): Row | undefined {
  const name = doseOf(dose), at = new Date(dose.occurred_at).getTime();
  return !name ? undefined : rows.filter((row) => row.id !== dose.id && row.kind === dose.kind && (row.child_id ?? null) === (dose.child_id ?? null) && doseOf(row) === name
    && Math.abs(new Date(row.occurred_at).getTime() - at) < doseRecheck).sort((one, two) => instant(two.occurred_at) - instant(one.occurred_at))[0];
}

export interface MedicineLine {
  name: string;
  /** The newest entry, when there is one. Logging again copies its name and dose exactly as she typed them. */
  last?: BabyRecord;
  /** Something was logged on the family's calendar today. */
  today: boolean;
  check?: MedicineCheck;
}

export const checkFor = (checks: readonly MedicineCheck[] | undefined, childId: string, name: string) =>
  (checks ?? []).find((check) => check.child_id === childId && medicineKey(check.name) === medicineKey(name));

/**
 * Each medicine logged for this baby in the last few days, once, with its newest entry, and every medicine she checks daily
 * even when nothing is logged yet. Daily checks first, then the most recently given. It reads what was logged and nothing else.
 */
export function medicineLines(rows: readonly BabyRecord[], childId: string, checks: readonly MedicineCheck[] | undefined, now = new Date(), timeZone?: string | null): MedicineLine[] {
  const today = recordDay(now.toISOString(), timeZone), lines = new Map<string, MedicineLine>();
  for (const row of rows.filter((one) => one.kind === "medicine" && one.child_id === childId).sort(newestFirst)) {
    const at = new Date(row.occurred_at).getTime(), name = medicineName(row), key = medicineKey(name);
    if (!name || !Number.isFinite(at) || ahead(row.occurred_at, now) || lines.has(key)) continue;
    const check = checkFor(checks, childId, name);
    if (!check && now.getTime() - at > recentMedicineDays * day) continue;
    lines.set(key, { name, last: row, today: recordDay(row.occurred_at, timeZone) === today, check });
  }
  for (const check of checks ?? []) if (check.child_id === childId && !lines.has(medicineKey(check.name))) lines.set(medicineKey(check.name), { name: check.name, today: false, check });
  const given = (line: MedicineLine) => (line.last ? instant(line.last.occurred_at) : Number.NEGATIVE_INFINITY);
  return [...lines.values()].sort((a, b) => Number(!!b.check) - Number(!!a.check) || given(b) - given(a));
}

/** "Last given 7:40 AM by Kami · 1 dropper". The dose is only ever the words she typed. */
export function medicineDetail(line: MedicineLine, bootstrap: Bootstrap | undefined, owner: string, now = new Date(), timeZone?: string | null) {
  if (!line.last) return "Nothing logged yet";
  const who = loggedByName(line.last, bootstrap, owner), dose = medicineDose(line.last);
  return [`Last given ${friendlyTimeWithin(line.last.occurred_at, now, timeZone)}${who ? ` by ${who}` : ""}`, dose].filter(Boolean).join(" · ");
}

/** What a daily check says today. Only what was logged: a blank day is "not logged", never "missed". */
export const checkWords = (line: MedicineLine) => (!line.check ? "" : line.today ? "Logged today" : "Not logged yet today");

/** The same medicine and dose as last time, for one tap. Never a dose the app worked out: only what she entered before. */
export function againData(line: MedicineLine) {
  const dose = line.last ? medicineDose(line.last) : "";
  return { name: line.name, ...(dose ? { dose } : {}) };
}

/** Turns a medicine's daily check on (with its reminder, or none) or off. Nothing logged changes. */
export function withCheck(checks: readonly MedicineCheck[] | undefined, childId: string, name: string, next: { remind_at?: string | null } | null): MedicineCheck[] {
  const others = (checks ?? []).filter((check) => !(check.child_id === childId && medicineKey(check.name) === medicineKey(name)));
  return next ? [...others, { child_id: childId, name: name.trim(), remind_at: next.remind_at ?? null }] : others;
}

export interface MedicineReminder { identity: string; fire_at: string; child_id: string }

/**
 * The reminders this phone should hold for the next few days, at the chosen time on the family's clock, the same calendar
 * Today's "Logged today" reads. Today's is skipped once that medicine has been logged today. Another phone's log only counts
 * once this one has heard about it.
 */
export function medicineReminders(checks: readonly MedicineCheck[] | undefined, rows: readonly BabyRecord[], childIds: readonly string[], now = new Date(), timeZone?: string | null): MedicineReminder[] {
  const today = recordDay(now.toISOString(), timeZone), wanted: MedicineReminder[] = [];
  for (const check of checks ?? []) {
    if (!check.remind_at || !/^([01]\d|2[0-3]):[0-5]\d$/.test(check.remind_at) || !childIds.includes(check.child_id)) continue;
    const givenToday = rows.some((row) => row.kind === "medicine" && row.child_id === check.child_id && medicineKey(medicineName(row)) === medicineKey(check.name) &&
      recordDay(row.occurred_at, timeZone) === today && !ahead(row.occurred_at, now));
    for (let days = 0; days < reminderDaysAhead; days++) {
      const date = addDays(today, days), at = zonedInstant(date, Number(check.remind_at.slice(0, 2)), Number(check.remind_at.slice(3, 5)), timeZone);
      if (at.getTime() <= now.getTime() || (days === 0 && givenToday)) continue;
      wanted.push({ identity: `medicine:${check.child_id}:${medicineKey(check.name)}:${date}`, fire_at: at.toISOString(), child_id: check.child_id });
    }
  }
  return wanted.sort((a, b) => new Date(a.fire_at).getTime() - new Date(b.fire_at).getTime()).slice(0, remindersHeld);
}

/** What this person's phone should hold right now, from everything it knows, including what's still queued. */
export function medicineRemindersFor(state: DeviceState, now = new Date()) {
  const children = !state.bootstrap || state.bootstrap.active === false ? [] : state.bootstrap.children.map((child) => child.id);
  return medicineReminders(state.medicineChecks, pendingRecords(state), children, now, state.bootstrap?.profile.timezone);
}
