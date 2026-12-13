import { birthEntries, birthWords } from "./growth-chart";
import { contactWords } from "./contacts";
import type { CareContact } from "./models";
import type { BabyApi } from "./api";
import { basedOn, type CareStats, type StatsDay } from "./care-stats";
import { colorWords, diaperTexture, duration, textureOptions, weightText } from "./care-format";
import { secondsWords } from "./contractions";
import { kindWord, type BabyRecord, type Bootstrap, type Child, type DeviceState, type HospitalDetails, type Kind, type LocalFile } from "./models";
import { hospitalLines, birthInstant } from "./birth";
import { mutationRecordId, pendingRecords } from "./outbox";
import { addDays, clockIn, dayRange, keyDate, recordDay } from "./tracker";
import { moreKinds, trackerFor } from "./trackers";
import { noTitle } from "./journal-title";
import { onceEachShot } from "./well-visits";
import { newbornReferenceLine, newbornReferenceSource, newbornReferenceUrl } from "./medical-wording";
import { holdsPhotos, inAppWords, isConcern, knownVideo, photoCount, waitingFiles } from "./concerns";
import { isMoment } from "./moments";
import { birthSteps, hospitalSummaryLines } from "./hospital-visit";
import { isCaregiver, visibilityWord } from "./spaces";

/** A page holds a month of daily rows and still has room for the rest. */
export const summaryMaxDays = 31;
const careKinds: readonly Kind[] = ["feeding", "sleep", "diaper", "contraction", "kick_session"],
  pageLimit = 100, pagesLimit = 20;

const time = (iso: string) => new Date(iso).getTime();
const newest = (x: BabyRecord, y: BabyRecord) => time(y.occurred_at) - time(x.occurred_at);

/** A past visit ends at its own day; an upcoming one uses the days up to today. Never future totals. */
export function visitSummaryRange(at: string | undefined, today: string, timezone?: string | null, eventZone?: string, allDay = false) {
  const day = at && Number.isFinite(new Date(at).getTime()) ? recordDay(at, allDay ? eventZone ?? timezone : timezone) : today,
    to = day < today ? day : today;
  return { from: addDays(to, -7), to };
}

// A texture alone is a count for the stats, not a note; only words typed for Other count as a note.
const otherTextureNote = (row: BabyRecord) =>
  row.kind === "diaper" && row.data.texture === "other" && diaperTexture(row.data).startsWith("Other: ");

/** Any labor / birth-day journal entry: never listed in Your journal or Health concerns (#1112). */
export const isBirthEntry = (row: Pick<BabyRecord, "kind" | "data">) =>
  row.kind === "journal" && (!!row.data.birth_step || !!row.data.water || !!row.data.check || !!row.data.sent_home);

/** A birth entry kept private (Just me, or personal space inside a family) is never offered on a child summary (#1112). */
export function isPrivateBirthEntry(
  row: Pick<BabyRecord, "kind" | "space_id" | "data">,
  bootstrap?: Pick<Bootstrap, "spaces"> | null,
) {
  if (!isBirthEntry(row)) return false;
  return !!row.data.just_me || visibilityWord(row, bootstrap) === "Just me";
}

/** Videos stay out of summary and report exports (#1112). */
export const isVideoFile = (file: Pick<LocalFile, "mime_type">) => file.mime_type.toLowerCase().startsWith("video/");

/** Strip known video attachments and waiting video files before counting or describing attachments in a summary. */
export function withoutVideos(row: BabyRecord, waiting?: readonly Pick<LocalFile, "mime_type">[]) {
  const ids = row.data.attachment_ids;
  const filteredIds = ids ? ids.filter((id) => !knownVideo(id)) : undefined;
  const cleanRow = filteredIds && filteredIds.length !== ids!.length
    ? { ...row, data: { ...row.data, attachment_ids: filteredIds } }
    : row;
  const cleanWaiting = waiting?.filter((file) => !isVideoFile(file));
  return { row: cleanRow, waiting: cleanWaiting };
}

/** Questions, however old, and in these dates: notes on care logs and journal entries. */
function entriesIn(all: BabyRecord[], childId: string | null, first: string, last: string, timezone?: string | null, eventId?: string, visitId = eventId, visitDay?: string, birthDay?: string | null,
  queue?: Pick<DeviceState, "outbox" | "fileUploads">, bootstrap?: Pick<Bootstrap, "spaces"> | null) {
  all = [...new Map(all.map((row) => [row.id, row])).values()];
  const { from } = dayRange(first, timezone), { to } = dayRange(last, timezone),
    inRange = (row: BabyRecord) => time(row.occurred_at) >= time(from) && time(row.occurred_at) < time(to),
    forBaby = (row: BabyRecord) => !childId ? !row.child_id : row.child_id === childId || !row.child_id,
    isNote = (row: BabyRecord) => trackerFor(row)?.id === "note",
    hasNonVideoPhotos = (row: BabyRecord) => {
      const clean = withoutVideos(row, waitingFiles(queue, row));
      return photoCount(clean.row, clean.waiting) > 0;
    };
  return {
    questions: all.filter((row) => row.kind === "question" && ((eventId ? row.data.event_id === eventId : forBaby(row) || !!visitId && row.data.event_id === visitId) || !!visitDay && !!row.data.just_me && forBaby(row) && recordDay(row.occurred_at, timezone) === visitDay)).sort(newest),
    // A log with no baby isn't this baby's, unlike a general note. A diaper with non-video photos is worth a line too.
    logNotes: all.filter((row) => (careKinds.includes(row.kind) || isNote(row)) && row.child_id === childId && inRange(row) && (!!row.body.trim() || otherTextureNote(row) || (row.kind === "diaper" && hasNonVideoPhotos(row)))).sort(newest),
    // What she noticed about this baby, each a line of text, found the way her journal is: by the visit, or these dates. A
    // worry about herself (no baby) is for her own visit's page, or one opened with no baby, never the baby's.
    concerns: all.filter((row) => isConcern(row) && !isBirthEntry(row) && (visitId && row.data.event_id === visitId || (row.child_id ?? null) === childId && (inRange(row) || !!visitDay && recordDay(row.occurred_at, timezone) === visitDay))).sort(newest),
    // A good moment is the family's keepsake (#988); birth/labor entries stay out of Your journal in every summary mode (#1112).
    journal: all.filter((row) => row.kind === "journal" && !isConcern(row) && !isMoment(row) && !isBirthEntry(row) && (visitId && row.data.event_id === visitId || forBaby(row) && (inRange(row) || !!visitDay && recordDay(row.occurred_at, timezone) === visitDay))).sort(newest),
    // Only this baby's: a log with no baby is hers, or a removed baby's, and neither belongs on this page.
    logs: all.filter((row) => !!childId && row.child_id === childId && moreKinds.includes(row.kind) && !isNote(row) && inRange(row)).sort(newest),
    her: all.filter((row) => !row.child_id && trackerFor(row)?.about === "her" && inRange(row)).sort(newest),
    // The birth's Growth entry, whatever the dates: the page's "At birth" line is what she last said, not what setup first had.
    birth: childId && birthDay ? birthEntries(all, { id: childId, birth_date: birthDay }, timezone) : [],
    // Legacy shared birth-day checks and hospital visits in these dates: parents only, never private entries (#1112).
    hospitalSteps: childId && !isCaregiver(bootstrap)
      ? birthSteps(all, childId).filter((row) => !isPrivateBirthEntry(row, bootstrap) && (inRange(row) || (!!visitDay && recordDay(row.occurred_at, timezone) === visitDay)))
      : [],
  };
}

/** The same, from only what this phone holds and has queued. It needs no network, and may not be everything. */
export const localEntries = (state: DeviceState, childId: string | null, first: string, last: string, timezone?: string | null, eventId?: string, visitId = eventId, visitDay?: string, birthDay?: string | null) =>
  entriesIn(pendingRecords(state), childId, first, last, timezone, eventId, visitId, visitDay, birthDay, state, state.bootstrap);

/** More than a summary can read. Better no full page than one quietly missing a note she'd want the doctor to see. */
export class SummaryTooLong extends Error {}

/** All of it, from the API. Queued changes count, as they do on the Day view. */
export async function summaryEntries(api: Pick<BabyApi, "records">, state: DeviceState, childId: string | null, first: string, last: string, timezone?: string | null, eventId?: string, visitId = eventId, visitDay?: string, birthDay?: string | null) {
  const { from } = dayRange(first, timezone), { to } = dayRange(last, timezone), rows: BabyRecord[] = [];
  const read = async (filters: Parameters<BabyApi["records"]>[0], tooLong: string) => {
    for (let page = 0; page < pagesLimit; page++) {
      const response = await api.records({ ...filters, limit: pageLimit, offset: page * pageLimit || undefined });
      rows.push(...response.items);
      if (!response.has_more) return;
    }
    throw new SummaryTooLong(tooLong);
  };
  // Questions aren't limited by the dates, so fewer days wouldn't help with those.
  await read({ kinds: ["question"], ...(eventId ? { event_id: eventId } : { child_id: childId, include_general: true }) },
    "You have more questions saved than a summary can hold. Remove some you no longer need, then try again.");
  if (visitId && !eventId) await read({ kinds: ["question"], event_id: visitId }, "There are more questions on this visit than a summary can hold.");
  await read({ kinds: [...careKinds, ...moreKinds, "journal"], child_id: childId, include_general: true, occurred_from: from, occurred_to: to },
    "There are more entries in these days than a summary can hold, so some notes would be left out. Choose fewer days.");
  if (visitId) await read({ kinds: ["journal"], event_id: visitId },
    "There are more notes on this visit than a summary can hold. Choose fewer notes on the visit, then try again.");
  if (visitDay) {
    const day = dayRange(visitDay, timezone);
    await read({ kinds: ["journal", "question"], child_id: childId, include_general: true, occurred_from: day.from, occurred_to: day.to },
      "There are more journal entries on the visit day than a summary can hold.");
  }
  if (childId && birthDay && (birthDay < first || birthDay > last)) {
    const day = dayRange(birthDay, timezone);
    await read({ kinds: ["growth"], child_id: childId, occurred_from: day.from, occurred_to: day.to }, "There are more growth entries on the birth day than a summary can hold.");
  }
  const changed = new Set(state.outbox.map(mutationRecordId)),
    queued = pendingRecords(state).filter((row) => changed.has(row.id));
  return entriesIn([...rows.filter((row) => !changed.has(row.id)), ...queued], childId, first, last, timezone, eventId, visitId, visitDay, birthDay, state, state.bootstrap);
}

const escape = (text: string) => text.replace(/[&<>"']/g, (mark) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[mark]!);
const shortDay = (key: string) => keyDate(key).toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric" });
const longDay = (key: string) => keyDate(key).toLocaleDateString(undefined, { month: "long", day: "numeric", year: "numeric" });
const plural = (count: number, one: string, many = `${one}s`) => `${count} ${count === 1 ? one : many}`;
const bottle = (oz: number, ml: number) => [oz && `${oz} oz`, ml && `${ml} mL`].filter(Boolean).join(", ");

const logged = (day: StatsDay) => day.feeding.count + day.diapers.count + day.sleep.total_minutes + day.contractions.count + day.kicks.sessions > 0;
/** A blank cell means nothing logged there, never a zero, and a column nobody has isn't drawn. */
const shownIf = (value: number, text: string | number = value) => (value ? String(text) : "");
const columns: { title: string; cell: (day: StatsDay) => string }[] = [
  { title: "Feeds", cell: (day) => shownIf(day.feeding.count) },
  { title: "L / R / both", cell: (day) => shownIf(day.feeding.left + day.feeding.right + day.feeding.both, `${day.feeding.left} / ${day.feeding.right} / ${day.feeding.both}`) },
  { title: "Breast min", cell: (day) => shownIf(day.feeding.breast_minutes, Math.round(day.feeding.breast_minutes)) },
  { title: "Bottle", cell: (day) => bottle(day.feeding.bottle_oz, day.feeding.bottle_ml) },
  { title: "Pee", cell: (day) => shownIf(day.diapers.pee) },
  { title: "Poo", cell: (day) => shownIf(day.diapers.poo) },
  { title: "Dry", cell: (day) => shownIf(day.diapers.dry) },
  { title: "Sleep", cell: (day) => shownIf(day.sleep.total_minutes, duration(day.sleep.total_minutes)) },
  { title: "Longest", cell: (day) => shownIf(day.sleep.longest_minutes, duration(day.sleep.longest_minutes)) },
  { title: "Contractions", cell: (day) => shownIf(day.contractions.count) },
  { title: "Avg length", cell: (day) => (day.contractions.average_seconds === null ? "" : secondsWords(day.contractions.average_seconds)) },
  { title: "Kick sessions", cell: (day) => shownIf(day.kicks.sessions) },
  { title: "Movements", cell: (day) => shownIf(day.kicks.movements) },
];
function dayTable(days: StatsDay[]) {
  const rows = days.filter(logged), shown = columns.filter((column) => rows.some((day) => column.cell(day)));
  if (!rows.length) return `<p>Nothing logged in these days.</p>`;
  return `<table><thead><tr><th class="day">Day</th>${shown.map((column) => `<th>${column.title}</th>`).join("")}</tr></thead><tbody>${rows.map((day) =>
    `<tr><td class="day">${shortDay(day.date)}${day.partial ? " (so far)" : ""}</td>${shown.map((column) => `<td>${escape(column.cell(day))}</td>`).join("")}</tr>`).join("")}</tbody></table>${
    rows.length < days.length ? `<p class="small">Days with nothing logged are left out: ${plural(days.length - rows.length, "day")} of ${days.length}.</p>` : ""}`;
}

const colorOptions = Object.entries(colorWords).map(([value, label]) => ({ value, label }));

/** Only the API's fixed buckets are counted. The words a parent typed for Other stay in notes. */
export function checkupTotals(stats: CareStats) {
  const buckets = (field: "color_counts" | "texture_counts", options: readonly { value: string; label: string }[]) =>
    options.flatMap(({ value, label }) => {
      const count = stats.days.reduce((sum, day) => {
        const counts: Partial<Record<string, number>> | undefined = day.diapers[field];
        return sum + (counts?.[value] ?? 0);
      }, 0);
      return count > 0 ? [`${label} ${count}`] : [];
    }).join(", ");
  const gap = stats.feeding.longest_gap_minutes;
  return [
    { label: "Longest gap between feeds", value: gap == null ? "" : duration(gap) },
    { label: "Poo colors", value: buckets("color_counts", colorOptions) },
    { label: "Poo textures", value: buckets("texture_counts", textureOptions) },
  ].filter(({ value }) => value);
}

function totals(stats: CareStats) {
  const { feeding, diapers, sleep, contractions, kicks } = stats, lines: string[] = [];
  if (feeding.count) lines.push([`<b>Feeding:</b> ${plural(feeding.count, "feed")}`,
    feeding.average_per_day !== null && `${feeding.average_per_day} a day (${basedOn(feeding.days_logged, feeding.days_total)})`,
    feeding.average_gap_minutes !== null && `${duration(feeding.average_gap_minutes)} apart on average, start to start`,
    feeding.left + feeding.right + feeding.both > 0 && `left ${feeding.left}, right ${feeding.right}, both ${feeding.both}`,
    feeding.bottle_count > 0 && `${plural(feeding.bottle_count, "bottle")}${bottle(feeding.bottle_oz, feeding.bottle_ml) ? `: ${bottle(feeding.bottle_oz, feeding.bottle_ml)}` : ""}`,
    feeding.timed_breast_feeds > 0 && `${duration(feeding.breast_minutes)} of breastfeeding over ${plural(feeding.timed_breast_feeds, "timed feed")}`].filter(Boolean).join("; "));
  if (diapers.count) lines.push([`<b>Diapers:</b> ${plural(diapers.count, "diaper")} (${diapers.pee} pee, ${diapers.poo} poo, ${diapers.dry} dry)`,
    diapers.average_per_day !== null && `${diapers.average_per_day} a day (${basedOn(diapers.days_logged, diapers.days_total)})`].filter(Boolean).join("; "));
  if (sleep.total_minutes) lines.push([`<b>Sleep:</b> ${duration(sleep.total_minutes)} in all`,
    sleep.average_minutes_per_day !== null && `${duration(sleep.average_minutes_per_day)} a day (${basedOn(sleep.days_logged, sleep.days_total)})`,
    `longest stretch ${duration(sleep.longest_minutes)}`].filter(Boolean).join("; "));
  if (contractions.count) lines.push(`<b>Contractions:</b> ${contractions.count}${contractions.average_seconds === null ? "" : `; about ${secondsWords(contractions.average_seconds)} long on average`}`);
  if (kicks.sessions) lines.push(`<b>Kick counts:</b> ${plural(kicks.sessions, "session")}, ${plural(kicks.movements, "movement")}`);
  for (const { label, value } of checkupTotals(stats)) lines.push(`<b>${label}:</b> ${escape(value)}`);
  return lines.map((line) => `<p>${line}</p>`).join("");
}

export interface HospitalSummaryLine {
  id: string;
  text: string;
  kind: "latest_check" | "visit";
}

export interface SummaryPreviewSection {
  title: string;
  lines: string[];
}

export interface SummaryPreview {
  heading: string;
  meta: string[];
  sections: SummaryPreviewSection[];
  footer: string;
}

export interface SummaryPage {
  /** None means a page of only her questions and notes, which needs no network. */
  stats: CareStats | null;
  visitTitle?: string;
  children?: Pick<Child, "id" | "name">[];
  child: Pick<Child, "name" | "birth_date" | "due_date" | "details"> & { id?: string } | null;
  /** The full page: its Growth section starts with the measurements at birth. */
  atBirth?: boolean;
  /** The birth's Growth entry, read for the birth day, which says those measurements before the details do. */
  birth?: BabyRecord[];
  timezone: string;
  prepared: Date;
  questions: BabyRecord[];
  /** Journal entries the writer picked, then notes on care logs. A page short of room loses from the end. Nothing private gets here without a tick. */
  notes: BabyRecord[];
  /** Health concerns: text and a date. A photo is only ever "Photos in the app"; no image goes on the page. */
  concerns?: BabyRecord[];
  /** This baby's medicine, temperature, growth, pumping, shots and her own custom logs. */
  logs?: BabyRecord[];
  /** Files still waiting to upload, by entry, so a diaper or concern photo taken offline is named too. */
  waiting?: Readonly<Record<string, readonly Pick<LocalFile, "mime_type">[]>>;
  /** What she keeps about herself, as she typed it. After the birth the page is the baby's, so only if she's chosen to add it. */
  her?: BabyRecord[];
  /** Explicitly selected legacy shared hospital lines. When provided, only these appear (never unselected ones). */
  hospitalLines?: readonly HospitalSummaryLine[];
  /** Legacy caller support: non-private birth-day checks and hospital visit steps, used only when `hospitalLines` is omitted. */
  hospitalSteps?: BabyRecord[];
  /** True when built from local phone cache only (offline or failed fetch). */
  partial?: boolean;
}

/** How much a page gives up, in turn, to stay one page: long notes first, then how many it lists. */
const levels = [{ notes: 14, questions: 12, letters: 400 }, { notes: 8, questions: 8, letters: 160 }, { notes: 4, questions: 6, letters: 100 }, { notes: 3, questions: 4, letters: 70 }, { notes: 2, questions: 3, letters: 50 }];
export const lastSummaryLevel = levels.length - 1;

function clipped(text: string, letters: number) {
  const body = text.trim();
  return body.length > letters ? `${body.slice(0, letters).trimEnd()}…` : body;
}
/** A question or note typed straight on a visit takes its first line as its title, so the words needn't be said twice. */
export const repeatsTitle = ({ title, body }: Pick<BabyRecord, "title" | "body">) => {
  const start = title.trim().replace(/…$/, "");
  // An entry with no title of its own: the kind's name says nothing a summary needs.
  if (start === noTitle) return !!body.trim();
  return !!start && body.trim().startsWith(start);
};
/** What a row on the screen says: the words once, or a title and what's under it. */
export const summaryWords = (row: Pick<BabyRecord, "title" | "body">) => {
  const body = row.body.trim().slice(0, 160);
  return repeatsTitle(row) ? { title: body, detail: "" } : { title: row.title, detail: body };
};
function noteLine(row: BabyRecord, timezone: string, letters: number, prepared: Date, waiting?: readonly Pick<LocalFile, "mime_type">[]) {
  const body = clipped(row.body, letters),
    title = row.kind === "journal" || row.kind === "question" ? (repeatsTitle(row) ? "" : row.title.trim()) : row.data.label ?? kindWord(row.kind),
    when = time(row.occurred_at) > prepared.getTime() ? `For ${shortDay(recordDay(row.occurred_at, timezone))}` : `${shortDay(recordDay(row.occurred_at, timezone))}, ${clockIn(new Date(row.occurred_at), timezone)}`,
    colour = row.kind === "diaper" && row.data.color ? ` (colour: ${escape(row.data.color)})` : "",
    texture = row.kind === "diaper" ? diaperTexture(row.data) : "",
    from = row.data.provenance === "clinician_instruction" ? " <i>Clinician instruction, labelled by the parent.</i>" : "",
    photos = photosLine(row, from ? "." : body, waiting);
  return `<li><b>${escape(when)}${title ? `, ${escape(title)}` : ""}${colour}${texture ? ` · ${escape(texture)}` : ""}.</b>${body ? ` ${escape(body)}` : ""}${from}${photos}</li>`;
}
/**
 * Where a diaper's or concern's photos are, after the words before it: a sentence of its own, so a note that ends
 * without a full stop gets one first. Other entries say nothing about their files, as on the screen.
 */
function photosLine(row: BabyRecord, before: string, waiting?: readonly Pick<LocalFile, "mime_type">[]) {
  if (!holdsPhotos(row)) return "";
  const clean = withoutVideos(row, waiting);
  if (!photoCount(clean.row, clean.waiting)) return "";
  return `${before && !/[.!?…]$/.test(before.trim()) ? "." : ""} ${inAppWords(clean.row, clean.waiting)}`;
}
/** A concern on the doctor's page. The app says it in her words (`concernLabel`); a doctor reads a health concern. */
const concernWord = "Health concern";
/** What a concern goes by: what she noticed, or else its kind. */
export const concernTitle = (row: Pick<BabyRecord, "title" | "body">) => {
  const title = summaryWords(row).title.trim();
  return title && title !== noTitle ? title : concernWord;
};
/** A concern as a dated line of text. Its photos stay in the app. */
function concernLine(row: BabyRecord, timezone: string, letters: number, waiting?: readonly Pick<LocalFile, "mime_type">[]) {
  const title = repeatsTitle(row) || row.title.trim() === noTitle ? "" : row.title.trim(), body = clipped(row.body, letters),
    from = row.data.provenance === "clinician_instruction" ? " <i>Clinician instruction, labelled by the parent.</i>" : "";
  return `<li><b>${escape(loggedAt(row, timezone))}, ${escape(title || concernWord)}.</b>${body ? ` ${escape(body)}` : ""}${from}${photosLine(row, from ? "." : body, waiting)}</li>`;
}
/** The question, then her notes on it. A title that ends in its own punctuation needs no colon. */
function questionLine(row: BabyRecord, letters: number, children: SummaryPage["children"]) {
  const title = repeatsTitle(row) ? "" : row.title.trim(), body = clipped(row.body, letters);
  const who = children ? row.child_id ? `For ${children.find((child) => child.id === row.child_id)?.name ?? "baby"}: ` : row.data.just_me ? "" : "General: " : "";
  return who + (title && body ? `${title}${/[?!.:]$/.test(title) ? " " : ": "}${body}` : title || body);
}
function listSection<T>(title: string, rows: T[], limit: number, line: (row: T) => string) {
  if (!rows.length) return "";
  const left = rows.length - limit;
  return `<h2>${title}</h2><ul>${rows.slice(0, limit).map(line).join("")}</ul>${left > 0 ? `<p class="small">${plural(left, "more entry", "more entries")} not on this page.</p>` : ""}`;
}

const loggedAt = (row: BabyRecord, timezone: string) => `${shortDay(recordDay(row.occurred_at, timezone))}, ${clockIn(new Date(row.occurred_at), timezone)}`;
/** A logged line: when, what, and any note on it, in full words and every one escaped. */
const logLine = (row: BabyRecord, timezone: string, letters: number, what: string) => {
  const note = clipped(row.body, letters);
  return `<li><b>${escape(loggedAt(row, timezone))}.</b> ${escape(what)}${note ? `. ${escape(note)}` : ""}</li>`;
};
type LogData = Record<string, any>;
const measures = (d: LogData) => [typeof d.weight === "number" && weightText(d.weight, d.weight_unit), typeof d.length === "number" && `${d.length} ${d.length_unit}`, typeof d.head === "number" && `head ${d.head} ${d.head_unit}`].filter(Boolean).join(", ");
/** One line a day for pumping. An amount in oz and one in mL stay apart, as they do for bottles. */
function pumpingDays(rows: BabyRecord[], timezone: string) {
  const days = new Map<string, { sessions: number; oz: number; ml: number }>();
  for (const row of rows) {
    const key = recordDay(row.occurred_at, timezone), day = days.get(key) ?? { sessions: 0, oz: 0, ml: 0 }, d = row.data as LogData;
    day.sessions++;
    if (typeof d.amount === "number") { if (d.unit === "oz") day.oz += d.amount; else day.ml += d.amount; }
    days.set(key, day);
  }
  return [...days].map(([key, day]) => ({ key, ...day }));
}
function logSections(logs: BabyRecord[], timezone: string, limit: { notes: number; letters: number }, birth: string[] = []) {
  const of = (kind: BabyRecord["kind"]) => logs.filter((row) => row.kind === kind),
    custom = of("custom"), recorded = custom.filter((row) => trackerFor(row)?.id === "shot"), others = custom.filter((row) => !recorded.includes(row)),
    // The Birth record's Hep B and one typed on another phone are one shot.
    shots = onceEachShot(recorded, timezone);
  return [
    listSection("Medicine", of("medicine"), limit.notes, (row) => { const d = row.data as LogData; return logLine(row, timezone, limit.letters, [d.name, d.dose].filter(Boolean).join(", ")); }),
    listSection("Temperature", of("temperature"), limit.notes, (row) => { const d = row.data as LogData; return logLine(row, timezone, limit.letters, [`${d.value} °${d.unit === "c" ? "C" : "F"}`, d.method].filter(Boolean).join(", ")); }),
    // First, and past the limit: it's the one a doctor has nowhere else, and only ever one line.
    listSection("Growth", [...(birth.length ? [birth] : []), ...of("growth")], limit.notes + (birth.length ? 1 : 0), (row) => "kind" in row
      ? logLine(row, timezone, limit.letters, measures(row.data as LogData)) : `<li><b>At birth.</b> ${escape(row.join(", "))}</li>`),
    listSection("Pumping", pumpingDays(of("pumping"), timezone), limit.notes, (day) => `<li><b>${escape(shortDay(day.key))}.</b> ${escape([plural(day.sessions, "session"), day.oz && `${Math.round(day.oz * 10) / 10} oz`, day.ml && `${Math.round(day.ml)} mL`].filter(Boolean).join(", "))}</li>`),
    // A name and a date: its noon is only how the date is stored.
    listSection("Shots", shots, limit.notes, (row) => `<li><b>${escape(row.title)}</b> ${escape(longDay(recordDay(row.occurred_at, timezone)))}</li>`),
    listSection("Other logs", others, limit.notes, (row) => { const d = row.data as LogData; return logLine(row, timezone, limit.letters, [d.label, row.title !== d.label && row.title, typeof d.value === "number" && `${d.value}${d.unit ? ` ${d.unit}` : ""}`].filter((part) => part !== false && part !== undefined && part !== "").join(": ")); }),
  ].join("");
}
/** What she copied from the hospital papers, as text: the papers themselves never go on the page. */
function birthSection(hospital: HospitalDetails | null | undefined, logs: BabyRecord[], letters: number) {
  const unit = logs.some((row) => row.kind === "growth" && (row.data as LogData).weight_unit === "kg") ? "kg" : "lb";
  return listSection("Birth", hospitalLines(hospital, unit), 12, (line) => `<li>${escape(clipped(line, letters))}</li>`);
}
/** Legacy shared hospital lines eligible for opt-in on a child summary (dilation and outcomes only; no private entries or maternal weight). */
export function selectableHospitalLines(
  steps: readonly BabyRecord[],
  child: SummaryPage["child"],
  timezone: string,
  bootstrap?: Pick<Bootstrap, "spaces"> | null,
): HospitalSummaryLine[] {
  if (isCaregiver(bootstrap)) return [];
  const shared = steps.filter((row) => !isPrivateBirthEntry(row, bootstrap));
  if (!shared.length) return [];
  const born = child?.birth_date && child.details?.birth_time ? birthInstant(child.birth_date, child.details.birth_time, timezone) : null;
  const { latestCheck, visits } = hospitalSummaryLines(shared, timezone, undefined, { mode: "doctor_summary", born });
  return [
    ...(latestCheck ? [{ id: "latest", text: latestCheck, kind: "latest_check" as const }] : []),
    ...visits.map((text, index) => ({ id: `visit-${index}`, text, kind: "visit" as const })),
  ];
}

/** Latest check and hospital visit history for the doctor summary. Shows dilation and outcomes only (no maternal weight). */
function hospitalSection(
  selectedLines: readonly HospitalSummaryLine[] | undefined,
  steps: BabyRecord[],
  child: SummaryPage["child"],
  timezone: string,
  letters: number,
) {
  const chosen = selectedLines ?? selectableHospitalLines(steps, child, timezone);
  if (!chosen.length) return "";
  const lines = chosen.map((line) =>
    line.kind === "latest_check"
      ? `<li><b>${escape(clipped(line.text, letters))}</b></li>`
      : `<li>${escape(clipped(line.text, letters))}</li>`,
  );
  return `<h2>Hospital visits &amp; checks</h2><ul>${lines.join("")}</ul>`;
}
/** Whether a full page will open its Growth section with the birth measurement, for the same line. */
export const atBirthWords = (child: Pick<Child, "birth_date" | "details"> | null | undefined, logs: BabyRecord[], timezone?: string | null, birth: readonly BabyRecord[] = []) =>
  [child && birthWords(child, logs, timezone, birth).length && "measurements at birth", child?.birth_date && hospitalLines(child.details?.hospital).length && "birth record"].filter(Boolean).join(" · ");
/** What else a full page will carry, in a line for the screen. */
export function logCounts(logs: BabyRecord[]) {
  const shot = (row: BabyRecord) => trackerFor(row)?.id === "shot", many = (rows: BabyRecord[], one: string, more = `${one}s`) => (rows.length ? `${rows.length} ${rows.length === 1 ? one : more}` : "");
  return [many(logs.filter((row) => row.kind === "medicine"), "medicine", "medicines"), many(logs.filter((row) => row.kind === "temperature"), "temperature"),
    many(logs.filter((row) => row.kind === "growth"), "growth entry", "growth entries"), many(logs.filter((row) => row.kind === "pumping"), "pumping session"),
    many(logs.filter(shot), "shot"), many(logs.filter((row) => row.kind === "custom" && !shot(row)), "other log")].filter(Boolean).join(" · ");
}
/** Hers, exactly as she typed them. Nothing here says whether a number is high or low. */
const herLine = (row: BabyRecord, timezone: string, letters: number) => {
  const d = row.data as LogData;
  return logLine(row, timezone, letters, `${d.label}: ${typeof d.value === "number" ? `${d.value}${d.unit ? ` ${d.unit}` : ""}` : row.title}`);
};

/** CDC's figures are for newborns, so the line is only on a page that ends before the baby is 4 weeks old. */
const newbornDays = 28;
/**
 * CDC's newborn figures, in one line under a baby's totals (#881): the figures and where they're from, and nothing that
 * sets this baby beside them. Only while the baby is under 28 days old on the summary's last day, which is already a day
 * on the family's clock; day 0 is the birth date. The address is printed, since the page has no links. Family-only; a
 * clinician review is required before any public release.
 */
export function newbornReferenceShown(child: Pick<Child, "birth_date"> | null | undefined, stats: CareStats | null) {
  const birth = child?.birth_date, end = stats?.days[stats.days.length - 1]?.date;
  if (!birth || !end || !/^\d{4}-\d{2}-\d{2}$/.test(birth)) return false;
  // Rounded, since a day across a daylight-saving change isn't 24 hours.
  const days = Math.round((keyDate(end).getTime() - keyDate(birth).getTime()) / 86_400_000);
  return days >= 0 && days < newbornDays;
}
const newbornReference = () => `<p class="small">${escape(newbornReferenceLine)} Source: ${escape(newbornReferenceSource)}, ${escape(newbornReferenceUrl.replace(/^https:\/\//, ""))}.</p>`;

const partialCoverageLine = "Built from this phone only while offline. Earlier synced entries may be missing.";
const summaryFooterLine = "Kept by the family in Håfa Baby. Personal records selected by the account owner. This is not a medical assessment.";

/** One page, in black on white so it survives a photocopier. No colour, no images, no links out, and every word escaped. */
export function summaryHtml({ stats, child, timezone, prepared, visitTitle, children, questions, notes, concerns = [], logs = [], her = [], atBirth, birth = [], waiting = {}, hospitalLines: selectedHospitalLines, hospitalSteps = [], partial = false }: SummaryPage, level = 0) {
  const safeNotes = notes.filter((row) => !isBirthEntry(row));
  const safeConcerns = concerns.filter((row) => !isBirthEntry(row));
  const limit = levels[Math.min(level, lastSummaryLevel)], first = stats?.days[0]?.date, last = stats?.days[stats.days.length - 1]?.date,
    // A month of rows takes the space notes would, so its table gets tighter before any note is cut short.
    tight = !!stats && stats.days.filter(logged).length > 14, what = stats ? "care summary" : "questions and notes",
    named = new Set([...questions.map((row) => row.child_id), child?.id ?? children?.find((one) => one.name === child?.name)?.id].filter(Boolean)), labelChildren = named.size > 1 ? children : undefined;
  return `<!doctype html><html><head><meta charset="utf-8"><style>
body{margin:0;font:10pt/1.32 Helvetica,Arial,sans-serif;color:#000;background:#fff}
h1{font-size:15pt;margin:0}h2{font-size:10.5pt;margin:10pt 0 3pt;padding-bottom:2pt;border-bottom:1pt solid #000}
p{margin:0 0 2.5pt}.small{font-size:8.5pt}.head{margin-bottom:6pt}
table{width:100%;border-collapse:collapse;font-size:${tight ? "7.5pt;line-height:1.15" : "8.5pt"};font-variant-numeric:tabular-nums}
th{text-align:right;font-weight:bold;border-bottom:1pt solid #000;padding:${tight ? ".5pt" : "1pt"} 3pt;vertical-align:bottom}
td{text-align:right;border-bottom:.5pt solid #777;padding:${tight ? ".5pt" : "1pt"} 3pt;white-space:nowrap}
.day{text-align:left;padding-left:0}ul{margin:0;padding-left:12pt}li{margin:0 0 2.5pt}
.foot{margin-top:9pt;font-size:8pt;border-top:.5pt solid #000;padding-top:3pt}
</style></head><body>
<div class="head"><h1>${child?.name ? `${escape(child.name)}: ${what}` : `${what[0].toUpperCase()}${what.slice(1)}`}</h1>
<p>${[child?.birth_date && `Born ${longDay(child.birth_date)}`, !child?.birth_date && child?.due_date && `Due ${longDay(child.due_date)}`].filter(Boolean).map((text) => escape(text as string)).join("")}</p>
<p>${visitTitle ? `For ${escape(visitTitle)}. ` : ""}${first ? `${escape(longDay(first))} to ${escape(longDay(last!))}. ` : ""}Prepared ${escape(prepared.toLocaleDateString(undefined, { timeZone: timezone, month: "long", day: "numeric", year: "numeric" }))}. Times are ${escape(timezone)}.</p></div>
${stats ? `<h2>Totals</h2>${totals(stats) || "<p>Nothing logged in these days.</p>"}${newbornReferenceShown(child, stats) ? newbornReference() : ""}
<h2>Day by day</h2>${dayTable(stats.days)}` : `<p class="small">Care totals aren’t on this page.</p>`}
${partial ? `<p class="small">${escape(partialCoverageLine)}</p>` : ""}
${atBirth && child?.birth_date ? birthSection(child.details?.hospital, logs, limit.letters) : ""}
${hospitalSection(selectedHospitalLines, hospitalSteps, child, timezone, limit.letters)}
${logSections(logs, timezone, limit, atBirth && child ? birthWords(child, logs, timezone, birth) : [])}
${listSection(child?.birth_date ? "Mom" : "Her own logs", her, limit.notes, (row) => herLine(row, timezone, limit.letters))}
${listSection("Questions for the doctor", questions, limit.questions, (row) => `<li>${escape(questionLine(row, limit.letters, labelChildren))}</li>`)}
${listSection("Health concerns", safeConcerns, limit.notes, (row) => concernLine(row, timezone, limit.letters, waiting[row.id]))}
${listSection("Notes", safeNotes, limit.notes, (row) => noteLine(row, timezone, limit.letters, prepared, waiting[row.id]))}
<p class="foot">${summaryFooterLine}</p>
</body></html>`;
}

const stripHtml = (fragment: string) =>
  fragment
    .replace(/<[^>]+>/g, "")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'");

function plainListSection<T>(title: string, rows: T[], limit: number, line: (row: T) => string): SummaryPreviewSection | null {
  if (!rows.length) return null;
  const left = rows.length - limit;
  const lines = rows.slice(0, limit).map((row) => stripHtml(line(row)));
  if (left > 0) lines.push(`${plural(left, "more entry", "more entries")} not on this page.`);
  return { title, lines };
}

/** Exact plain-text preview matching `summaryHtml(page, level)` and `withDoctor(..., doctor)`, shown before system share (#1112). */
export function summaryPreview(page: SummaryPage, doctor: CareContact | null = null, level = 0): SummaryPreview {
  const { stats, child, timezone, prepared, visitTitle, children, questions, notes, concerns = [], logs = [], her = [], atBirth, birth = [], waiting = {}, hospitalLines: selectedHospitalLines, hospitalSteps = [], partial = false } = page;
  const safeNotes = notes.filter((row) => !isBirthEntry(row));
  const safeConcerns = concerns.filter((row) => !isBirthEntry(row));
  const limit = levels[Math.min(level, lastSummaryLevel)], first = stats?.days[0]?.date, last = stats?.days[stats.days.length - 1]?.date,
    what = stats ? "care summary" : "questions and notes",
    named = new Set([...questions.map((row) => row.child_id), child?.id ?? children?.find((one) => one.name === child?.name)?.id].filter(Boolean)),
    labelChildren = named.size > 1 ? children : undefined;

  const heading = child?.name ? `${child.name}: ${what}` : `${what[0].toUpperCase()}${what.slice(1)}`;
  const meta: string[] = [];
  if (doctor) meta.push(`For ${contactWords(doctor)}`);
  const bornOrDue = [child?.birth_date && `Born ${longDay(child.birth_date)}`, !child?.birth_date && child?.due_date && `Due ${longDay(child.due_date)}`].filter(Boolean).join("");
  if (bornOrDue) meta.push(bornOrDue);
  meta.push(`${visitTitle ? `For ${visitTitle}. ` : ""}${first ? `${longDay(first)} to ${longDay(last!)}. ` : ""}Prepared ${prepared.toLocaleDateString(undefined, { timeZone: timezone, month: "long", day: "numeric", year: "numeric" })}. Times are ${timezone}.`);
  if (!stats) meta.push("Care totals aren’t on this page.");
  if (partial) meta.push(partialCoverageLine);

  const sections: SummaryPreviewSection[] = [];
  if (stats) {
    const totalLines = totals(stats).match(/<p>[\s\S]*?<\/p>/g)?.map(stripHtml) ?? ["Nothing logged in these days."];
    if (newbornReferenceShown(child, stats)) totalLines.push(stripHtml(newbornReference()));
    sections.push({ title: "Totals", lines: totalLines });

    const loggedDays = stats.days.filter(logged), shown = columns.filter((column) => loggedDays.some((day) => column.cell(day)));
    const dayLines = loggedDays.length
      ? [
          ...loggedDays.map((day) => {
            const cells = shown.map((column) => {
              const cell = column.cell(day);
              return cell ? `${column.title}: ${cell}` : "";
            }).filter(Boolean).join(" · ");
            return `${shortDay(day.date)}${day.partial ? " (so far)" : ""}${cells ? ` — ${cells}` : ""}`;
          }),
          ...(loggedDays.length < stats.days.length ? [`Days with nothing logged are left out: ${plural(stats.days.length - loggedDays.length, "day")} of ${stats.days.length}.`] : []),
        ]
      : ["Nothing logged in these days."];
    sections.push({ title: "Day by day", lines: dayLines });
  }

  if (atBirth && child?.birth_date) {
    const unit = logs.some((row) => row.kind === "growth" && (row.data as LogData).weight_unit === "kg") ? "kg" : "lb";
    const birthSec = plainListSection("Birth", hospitalLines(child.details?.hospital, unit), 12, (line) => clipped(line, limit.letters));
    if (birthSec) sections.push(birthSec);
  }

  const chosenHospital = selectedHospitalLines ?? selectableHospitalLines(hospitalSteps, child, timezone);
  if (chosenHospital.length) {
    sections.push({ title: "Hospital visits & checks", lines: chosenHospital.map((line) => clipped(line.text, limit.letters)) });
  }

  const of = (kind: BabyRecord["kind"]) => logs.filter((row) => row.kind === kind),
    custom = of("custom"), recorded = custom.filter((row) => trackerFor(row)?.id === "shot"), others = custom.filter((row) => !recorded.includes(row)),
    shots = onceEachShot(recorded, timezone),
    atBirthMeasurements = atBirth && child ? birthWords(child, logs, timezone, birth) : [];
  for (const sec of [
    plainListSection("Medicine", of("medicine"), limit.notes, (row) => { const d = row.data as LogData; return logLine(row, timezone, limit.letters, [d.name, d.dose].filter(Boolean).join(", ")); }),
    plainListSection("Temperature", of("temperature"), limit.notes, (row) => { const d = row.data as LogData; return logLine(row, timezone, limit.letters, [`${d.value} °${d.unit === "c" ? "C" : "F"}`, d.method].filter(Boolean).join(", ")); }),
    plainListSection("Growth", [...(atBirthMeasurements.length ? [atBirthMeasurements] : []), ...of("growth")], limit.notes + (atBirthMeasurements.length ? 1 : 0), (row) => "kind" in row
      ? logLine(row, timezone, limit.letters, measures(row.data as LogData)) : `At birth. ${row.join(", ")}`),
    plainListSection("Pumping", pumpingDays(of("pumping"), timezone), limit.notes, (day) => `${shortDay(day.key)}. ${[plural(day.sessions, "session"), day.oz && `${Math.round(day.oz * 10) / 10} oz`, day.ml && `${Math.round(day.ml)} mL`].filter(Boolean).join(", ")}`),
    plainListSection("Shots", shots, limit.notes, (row) => `${row.title} ${longDay(recordDay(row.occurred_at, timezone))}`),
    plainListSection("Other logs", others, limit.notes, (row) => { const d = row.data as LogData; return logLine(row, timezone, limit.letters, [d.label, row.title !== d.label && row.title, typeof d.value === "number" && `${d.value}${d.unit ? ` ${d.unit}` : ""}`].filter((part) => part !== false && part !== undefined && part !== "").join(": ")); }),
    plainListSection(child?.birth_date ? "Mom" : "Her own logs", her, limit.notes, (row) => herLine(row, timezone, limit.letters)),
    plainListSection("Questions for the doctor", questions, limit.questions, (row) => questionLine(row, limit.letters, labelChildren)),
    plainListSection("Health concerns", safeConcerns, limit.notes, (row) => concernLine(row, timezone, limit.letters, waiting[row.id])),
    plainListSection("Notes", safeNotes, limit.notes, (row) => noteLine(row, timezone, limit.letters, prepared, waiting[row.id])),
  ]) {
    if (sec) sections.push(sec);
  }

  return { heading, meta, sections, footer: summaryFooterLine };
}

/** A file name with the dates and no name of a person, since it can end up anywhere. */
export const summaryFileName = (first: string, last: string, what = "care-summary") => `${what}-${first}-to-${last}.pdf`;
/** The doctor she chose to name, under the page's heading. It's only on the page if she asked. */
export const withDoctor = (html: string, doctor: CareContact | null) =>
  doctor ? html.replace("</h1>", () => `</h1><p>For ${escape(contactWords(doctor))}</p>`) : html;
