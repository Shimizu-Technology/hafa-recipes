import { spitUpCountsLine, spitUpFlags, spitUpLabel } from "./spit-up";
import { displayAdultWeight, type DisplayUnits } from "./units";
import { birthEntries, birthWords } from "./growth-chart";
import { contactWords } from "./contacts";
import type { CareContact } from "./models";
import type { BabyApi } from "./api";
import { basedOn, bottlesUsed, type CareStats, type StatsDay } from "./care-stats";
import { colorWords, diaperTexture, duration, textureOptions, measurementLabels } from "./care-format";
import { secondsWords } from "./contractions";
import { kindWord, type BabyRecord, type Bootstrap, type Child, type DeviceState, type HospitalDetails, type Kind, type LocalFile } from "./models";
import { hospitalLines, birthInstant } from "./birth";
import { mutationRecordId, pendingRecords } from "./outbox";
import { addDays, clockIn, dayRange, keyDate, recordDay } from "./tracker";
import { moreKinds, trackerFor } from "./trackers";
import { noTitle } from "./journal-title";
import { onceEachShot } from "./well-visits";
import { newbornReferenceLine, newbornReferenceSource, newbornReferenceUrl } from "./medical-wording";
import { bottlePhotos, holdsPhotos, inAppWords, isConcern, knownVideo, photoCount, waitingFiles } from "./concerns";
import { isMoment } from "./moments";
import { birthSteps, dilationWords, groupBirthTimeline, hospitalSummaryLines, hospitalVisitSummary, isBirthStep, isCheckStep, type VisitGroup } from "./hospital-visit";
import { familySpaces, isCaregiver, spaceOf, spacesLive } from "./spaces";
import { olderChild } from "./child-home";

/** A page holds a month of daily rows and still has room for the rest. */
export const summaryMaxDays = 31;
const careKinds: readonly Kind[] = ["feeding", "sleep", "diaper", "spit_up", "contraction", "kick_session"],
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
export const isBirthEntry = isBirthStep;

type AccessBootstrap = Pick<Bootstrap, "active" | "personal_space_id" | "spaces"> | null | undefined;

/**
 * A birth entry kept private is never offered on a child summary (#1112, spec L18):
 * - Any `just_me` entry is private.
 * - Unknown or inactive access fails closed (treated as private).
 * - Explicitly personal steps (`personal_space_id` or `kind === "personal"`) stay private even without a family.
 * - When spaces are live, only steps in a parent-role family space are non-private.
 * - When spaces are not live, any step carrying a `space_id` fails closed (unknown space).
 */
export function isPrivateBirthEntry(
  row: Pick<BabyRecord, "kind" | "space_id" | "data">,
  bootstrap?: AccessBootstrap,
) {
  if (!isBirthEntry(row)) return false;
  if (row.data.just_me) return true;
  if (!bootstrap || bootstrap.active === false) return true;
  if (row.space_id && bootstrap.personal_space_id && row.space_id === bootstrap.personal_space_id) return true;
  if (spacesLive(bootstrap)) {
    const space = bootstrap.spaces!.find((one) => one.id === row.space_id);
    return !(space && space.kind === "family" && space.role === "parent");
  }
  if (Array.isArray(bootstrap.spaces)) return true;
  if (row.space_id) return true;
  return false;
}

type ChildBootstrap = (AccessBootstrap & Partial<Pick<Bootstrap, "children">>) | null | undefined;

/**
 * Kept from the family, so never on a born child's page (#1208): Just me, or outside a family baby's own space. With no
 * family there's nobody to keep it from. Unknown or inactive access fails closed.
 */
export function isPrivateEntry(row: Pick<BabyRecord, "space_id" | "data">, childId: string, bootstrap?: ChildBootstrap) {
  if (row.data.just_me) return true;
  if (!bootstrap || bootstrap.active === false) return true;
  if (!spacesLive(bootstrap)) return Array.isArray(bootstrap.spaces) || !!bootstrap.personal_space_id;
  const child = bootstrap.children?.find((one) => one.id === childId);
  if (!child) return true;
  const home = spaceOf(child, bootstrap.personal_space_id);
  if (familySpaces(bootstrap).length && home === bootstrap.personal_space_id) return true;
  return !bootstrap.spaces!.some((space) => space.id === home) || spaceOf(row, bootstrap.personal_space_id) !== home;
}

/** Videos stay out of summary and report exports (#1112). */
export const isVideoFile = (file: Pick<LocalFile, "mime_type">) => file.mime_type.toLowerCase().startsWith("video/");

/**
 * Strip known video attachments and waiting video files before counting or describing attachments in a summary. A
 * bottle's photos are the parents' own (#1242) and never reach the doctor: on the page, its feed has no files at all.
 */
export function withoutVideos(row: BabyRecord, waiting?: readonly Pick<LocalFile, "mime_type">[]) {
  if (bottlePhotos(row)) {
    const { attachment_ids: _album, ...data } = row.data;
    return { row: { ...row, data }, waiting: waiting && [] };
  }
  const ids = row.data.attachment_ids;
  const filteredIds = ids ? ids.filter((id) => !knownVideo(id)) : undefined;
  const cleanRow = filteredIds && filteredIds.length !== ids!.length
    ? { ...row, data: { ...row.data, attachment_ids: filteredIds } }
    : row;
  const cleanWaiting = waiting?.filter((file) => !isVideoFile(file));
  return { row: cleanRow, waiting: cleanWaiting };
}

/** Questions, however old, and in these dates: notes on care logs and journal entries. */
type SummaryLog = BabyRecord & { summaryZone?: string };
function entriesIn(all: BabyRecord[], childId: string | null, first: string, last: string, timezone?: string | null, eventId?: string, visitId = eventId, visitDay?: string, birthDay?: string | null,
  queue?: Pick<DeviceState, "outbox" | "fileUploads">, bootstrap?: ChildBootstrap, checkupZone?: string, checkupChild = childId) {
  all = [...new Map(all.map((row) => [row.id, row])).values()];
  const current = checkupZone && visitId ? all.find(row => row.kind === "event" && row.id === visitId) : undefined;
  if (current && current.child_id !== checkupChild) {
    // A cached event for a different profile cannot supply this page's clinic calendar.
    checkupZone = undefined;
    visitDay = undefined;
  } else if (current) {
    checkupZone = current.data.completed_test ? current.data.timezone : undefined;
    visitDay = recordDay(current.occurred_at, checkupZone ?? timezone);
  }
  const { from } = dayRange(first, timezone), { to } = dayRange(last, timezone),
    // A checkup can be a day ahead of the profile. Its own linked
    // records belong on the selected clinic date even across the date line.
    clinicDay = checkupZone && visitDay ? dayRange(visitDay, checkupZone) : undefined,
    includesCheckup = clinicDay && visitDay && ((first <= visitDay && visitDay <= last) ||
      (time(clinicDay.from) < time(to) && time(clinicDay.to) > time(from))),
    inRange = (row: BabyRecord) => time(row.occurred_at) >= time(from) && time(row.occurred_at) < time(to),
    forBaby = (row: BabyRecord) => !childId ? !row.child_id : row.child_id === childId || !row.child_id,
    isNote = (row: BabyRecord) => trackerFor(row)?.id === "note",
    // A born child's page is theirs alone (#1208): never a sibling's, unassigned, private or maternal entry, even on a
    // matching visit or day. An expecting page, or one with no baby, is hers, and only a sibling's entries stay off it.
    profile = bootstrap?.children?.find((one) => one.id === childId),
    childPage = !!childId && (!!birthDay || (!!profile && (!!profile.birth_date || !profile.due_date))),
    ownEntry = (row: BabyRecord) => childPage ? row.child_id === childId && !isPrivateEntry(row, childId!, bootstrap) : !row.child_id || row.child_id === childId,
    hasNonVideoPhotos = (row: BabyRecord) => {
      const clean = withoutVideos(row, waitingFiles(queue, row));
      return photoCount(clean.row, clean.waiting) > 0;
    };
  const visits = new Map(all.filter(row => row.kind === "event" && row.data.completed_test && row.child_id === childId)
    .map(row => [row.id, row]));
  const logs: SummaryLog[] = [];
  for (const row of all) {
    if (!childId || row.child_id !== childId || row.kind === "spit_up" || !moreKinds.includes(row.kind) || isNote(row)) continue;
    const linked = !row.data.visit_time_edited && (row.kind === "growth" || trackerFor(row)?.id === "shot");
    const visit = linked && typeof row.data.event_id === "string" ? visits.get(row.data.event_id) : undefined;
    const zone = visit?.data.timezone;
    if (visit && zone && visit.space_id === row.space_id && recordDay(row.occurred_at, zone) === recordDay(visit.occurred_at, zone)) {
      const day = recordDay(row.occurred_at, zone);
      if ((first <= day && day <= last) || (includesCheckup && visit.id === visitId)) logs.push({ ...row, summaryZone: zone });
    } else if (!current && !visit && linked && includesCheckup && visitId && row.data.event_id === visitId &&
        recordDay(row.occurred_at, checkupZone) === visitDay) {
      logs.push({ ...row, summaryZone: checkupZone });
    } else if (inRange(row)) logs.push(row);
  }
  return {
    questions: all.filter((row) => row.kind === "question" && ownEntry(row) && ((eventId ? row.data.event_id === eventId : forBaby(row) || !!visitId && row.data.event_id === visitId) || !!visitDay && !!row.data.just_me && forBaby(row) && recordDay(row.occurred_at, checkupZone ?? timezone) === visitDay)).sort(newest),
    // A log with no baby isn't this baby's, unlike a general note. A diaper with non-video photos is worth a line too.
    logNotes: all.filter((row) => !!childId && (careKinds.includes(row.kind) || isNote(row)) && row.child_id === childId && ownEntry(row) && inRange(row) && (!!row.body.trim() || otherTextureNote(row) || (row.kind === "spit_up" && spitUpFlags(row.data)) || ((row.kind === "diaper" || row.kind === "spit_up") && hasNonVideoPhotos(row)))).sort(newest),
    // What she noticed about this baby, each a line of text, found the way her journal is: by the visit, or these dates. A
    // worry about herself (no baby) is for her own visit's page, or one opened with no baby, never the baby's.
    concerns: all.filter((row) => isConcern(row) && !isBirthEntry(row) && ownEntry(row) && (visitId && row.data.event_id === visitId || (row.child_id ?? null) === childId && (inRange(row) || !!visitDay && recordDay(row.occurred_at, checkupZone ?? timezone) === visitDay))).sort(newest),
    // A good moment is the family's keepsake (#988); birth/labor entries stay out of Your journal in every summary mode (#1112).
    journal: all.filter((row) => row.kind === "journal" && !row.data.private_recovery && !isConcern(row) && !isMoment(row) && !isBirthEntry(row) && ownEntry(row) && (visitId && row.data.event_id === visitId || forBaby(row) && (inRange(row) || !!visitDay && recordDay(row.occurred_at, checkupZone ?? timezone) === visitDay))).sort(newest),
    // Only this baby's: a log with no baby is hers, or a removed baby's, and neither belongs on this page.
    logs: logs.filter(ownEntry).sort(newest),
    her: childPage ? [] : all.filter((row) => !row.child_id && trackerFor(row)?.about === "her" && inRange(row)).sort(newest),
    // The birth's Growth entry, whatever the dates: the page's "At birth" line is what she last said, not what setup first had.
    birth: childId && birthDay ? birthEntries(all.filter(ownEntry), { id: childId, birth_date: birthDay }, timezone) : [],
    // Legacy shared birth-day checks and hospital visits in these dates: parents only, never private entries or unknown access (#1112).
    // Labor checks are hers, so they stay off a born child's page (#1208).
    hospitalSteps: childId && !childPage && bootstrap && bootstrap.active !== false && !isCaregiver(bootstrap)
      ? birthSteps(all, childId).filter((row) => !isPrivateBirthEntry(row, bootstrap) && (inRange(row) || (!!visitDay && recordDay(row.occurred_at, checkupZone ?? timezone) === visitDay)))
      : [],
  };
}

/** The same, from only what this phone holds and has queued. It needs no network, and may not be everything. */
export const localEntries = (state: DeviceState, childId: string | null, first: string, last: string, timezone?: string | null, eventId?: string, visitId = eventId, visitDay?: string, birthDay?: string | null, checkupZone?: string, checkupChild = childId) =>
  entriesIn(pendingRecords(state), childId, first, last, timezone, eventId, visitId, visitDay, birthDay, state, state.bootstrap, checkupZone, checkupChild);

/** More than a summary can read. Better no full page than one quietly missing a note she'd want the doctor to see. */
export class SummaryTooLong extends Error {}
export class SummaryReadConflict extends Error {}

/** All of it, from the API. Queued changes count, as they do on the Day view. */
export async function summaryEntries(api: Pick<BabyApi, "records"> & Partial<Pick<BabyApi, "record">>, state: DeviceState, childId: string | null, first: string, last: string, timezone?: string | null, eventId?: string, visitId = eventId, visitDay?: string, birthDay?: string | null, checkupZone?: string, checkupChild = childId) {
  const { from } = dayRange(first, timezone), { to } = dayRange(last, timezone), rows: BabyRecord[] = [];
  const read = async (filters: Parameters<BabyApi["records"]>[0], tooLong: string) => {
    const start = rows.length;
    for (let page = 0; page < pagesLimit; page++) {
      const response = await api.records({ ...filters, limit: pageLimit, offset: page * pageLimit || undefined });
      rows.push(...response.items);
      if (response.has_more) continue;
      // Overlapping reads must agree. For example, a co-parent can remove
      // a shot between the date query and the query for the linked visit.
      const latest = new Map(rows.slice(start).map(row => [row.id, row.revision]));
      for (const row of rows.slice(0, start)) {
        if (!filters?.kinds?.includes(row.kind)) continue;
        if (filters.event_id) {
          if (row.data.event_id !== filters.event_id) continue;
        } else {
          if (row.child_id !== filters.child_id && !(filters.include_general && !row.child_id)) continue;
          if (filters.occurred_from && time(row.occurred_at) < time(filters.occurred_from)) continue;
          if (filters.occurred_to && time(row.occurred_at) >= time(filters.occurred_to)) continue;
        }
        if (!latest.has(row.id) || latest.get(row.id) !== row.revision)
          throw new SummaryReadConflict("Records changed. Refresh the summary and try again.");
      }
      return;
    }
    throw new SummaryTooLong(tooLong);
  };
  // Questions aren't limited by the dates, so fewer days wouldn't help with those.
  await read({ kinds: ["question"], ...(eventId ? { event_id: eventId } : { child_id: childId, include_general: true }) },
    "You have more questions saved than a summary can hold. Remove some you no longer need, then try again.");
  if (visitId && !eventId) await read({ kinds: ["question"], event_id: visitId }, "There are more questions on this visit than a summary can hold.");
  await read({ kinds: [...careKinds, ...moreKinds, "journal"], child_id: childId, include_general: true, occurred_from: from, occurred_to: to },
    "There are more entries in these days than a summary can hold, so some notes would be left out. Choose fewer days.");
  // The clinic date can be up to 26 hours away from the profile clock.
  // Only the linked logs and their visit metadata need the wider query.
  if (childId) await read({ kinds: ["event", "custom", "growth"], child_id: childId,
    occurred_from: dayRange(addDays(first, -2), timezone).from, occurred_to: dayRange(addDays(last, 2), timezone).to },
    "There are more visits and measurements than a summary can hold. Choose fewer days.");
  if (visitId) await read({ kinds: checkupZone ? ["journal", "custom", "growth"] : ["journal"], event_id: visitId },
    "There are more notes on this visit than a summary can hold. Choose fewer notes on the visit, then try again.");
  // A corrected checkup can move outside the window read above. Resolve
  // its current day before requesting private notes for that date.
  let visitGone = false;
  if (visitId && checkupZone) {
    const pending = state.outbox.some(change => mutationRecordId(change) === visitId);
    // The linked read can observe a deletion after the wider query. Never
    // use a stale event from that query to certify a checkup for export.
    const broad = rows.find(row => row.kind === "event" && row.id === visitId);
    const visit = pending ? pendingRecords(state).find(row => row.id === visitId)
      : !api.record ? broad : await api.record(visitId).catch(error => {
        if (error?.status === 404 || error?.status === 410) return undefined;
        throw error;
      });
    if (broad && !pending && (!visit || visit.revision !== broad.revision || visit.occurred_at !== broad.occurred_at))
      throw new SummaryReadConflict("This checkup changed. Refresh the summary and try again.");
    if (visit && (visit.id !== visitId || visit.kind !== "event" || !visit.data.completed_test ||
        visit.child_id !== checkupChild))
      throw new SummaryReadConflict("This checkup changed. Reopen it and review the summary.");
    if (visit) {
      rows.push(visit);
      checkupZone = visit.data.timezone;
      visitDay = recordDay(visit.occurred_at, checkupZone ?? timezone);
    } else if (pending || api.record) {
      // A deleted visit leaves the entries themselves on the profile calendar.
      visitGone = true;
      checkupZone = undefined;
      visitDay = undefined;
    }
  }
  if (visitDay) {
    const day = dayRange(visitDay, checkupZone ?? timezone);
    await read({ kinds: ["journal", "question"], child_id: childId, include_general: true, occurred_from: day.from, occurred_to: day.to },
      "There are more journal entries on the visit day than a summary can hold.");
  }
  if (childId && birthDay && (birthDay < first || birthDay > last)) {
    const day = dayRange(birthDay, timezone);
    await read({ kinds: ["growth"], child_id: childId, occurred_from: day.from, occurred_to: day.to }, "There are more growth entries on the birth day than a summary can hold.");
  }
  const changed = new Set(state.outbox.map(mutationRecordId)),
    queued = pendingRecords(state).filter((row) => changed.has(row.id));
  const entries = entriesIn([...rows.filter((row) => !changed.has(row.id)), ...queued], childId, first, last, timezone, eventId, visitId, visitDay, birthDay, state, state.bootstrap, checkupZone, checkupChild);
  return { ...entries, ...(visitGone ? { visitGone } : {}) };
}

const escape = (text: string) => text.replace(/[&<>"']/g, (mark) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[mark]!);
const shortDay = (key: string) => keyDate(key).toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric" });
const longDay = (key: string) => keyDate(key).toLocaleDateString(undefined, { month: "long", day: "numeric", year: "numeric" });
const plural = (count: number, one: string, many = `${one}s`) => `${count} ${count === 1 ? one : many}`;
/** Oz and mL stay apart, as she logged them, so no total is a conversion. */
const bottle = (oz: number, ml: number) => [oz && `${oz} oz`, ml && `${ml} mL`].filter(Boolean).join(", ");

const logged = (day: StatsDay) => day.feeding.count + day.diapers.count + day.sleep.total_minutes + day.contractions.count + day.kicks.sessions + (day.spit_ups?.count ?? 0) > 0;
/** A blank cell means nothing logged there, never a zero, and a column nobody has isn't drawn. */
const shownIf = (value: number, text: string | number = value) => (value ? String(text) : "");
const columns: { title: string; cell: (day: StatsDay) => string }[] = [
  { title: "Feeds", cell: (day) => shownIf(day.feeding.count) },
  { title: "Spit-ups", cell: day => day.spit_ups?.count ? spitUpCountsLine(day.spit_ups) : "" },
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

/** The app's own Totals line for bottles, with the page's numbers: "Bottles: 2 · 7 oz". */
export function bottlesLine({ feeding }: CareStats) {
  return feeding.bottle_count > 0 ? [`Bottles: ${bottlesUsed(feeding)}`, bottle(feeding.bottle_oz, feeding.bottle_ml)].filter(Boolean).join(" · ") : "";
}

function totals(stats: CareStats) {
  const { feeding, diapers, sleep, contractions, kicks } = stats, lines: string[] = [];
  if (feeding.count) lines.push([`<b>Feeding:</b> ${plural(feeding.count, "feed")}`,
    feeding.average_per_day !== null && `${feeding.average_per_day} a day (${basedOn(feeding.days_logged, feeding.days_total)})`,
    feeding.average_gap_minutes !== null && `${duration(feeding.average_gap_minutes)} apart on average, start to start`,
    feeding.left + feeding.right + feeding.both > 0 && `left ${feeding.left}, right ${feeding.right}, both ${feeding.both}`,
    feeding.bottle_count > 0 && `${plural(bottlesUsed(feeding), "bottle")}${bottle(feeding.bottle_oz, feeding.bottle_ml) ? `: ${bottle(feeding.bottle_oz, feeding.bottle_ml)}` : ""}`,
    feeding.timed_breast_feeds > 0 && `${duration(feeding.breast_minutes)} of breastfeeding over ${plural(feeding.timed_breast_feeds, "timed feed")}`].filter(Boolean).join("; "));
  if (stats.spit_ups?.count) lines.push(`<b>Spit-up &amp; vomiting:</b> ${escape(spitUpCountsLine(stats.spit_ups))}`);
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
  /** No totals for questions and notes or a clinic day ahead of the profile. */
  stats: CareStats | null;
  units?: DisplayUnits;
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
  /** True when built from local phone cache only (offline or failed fetch). */
  partial?: boolean;
}

/**
 * How much a page gives up, in turn, to stay one page: its big print first, with every word still on it, then long notes,
 * then how many it lists. An ordinary week with medicines and pumping takes the smaller print.
 */
const levels = [{ notes: 14, questions: 12, letters: 400 }, { notes: 14, questions: 12, letters: 400 }, { notes: 8, questions: 8, letters: 160 }, { notes: 4, questions: 6, letters: 100 }, { notes: 3, questions: 4, letters: 70 }, { notes: 2, questions: 3, letters: 50 }];
export const lastSummaryLevel = levels.length - 1;
/** The level whose page is the same words in smaller print. Past it, notes are shortened or left out. */
const compactLevel = 1;
export const summaryShortened = (level: number) => level > compactLevel;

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
    title = row.kind === "journal" || row.kind === "question" ? (repeatsTitle(row) ? "" : row.title.trim()) : row.kind === "spit_up" ? spitUpLabel(row.data) : row.data.label ?? kindWord(row.kind),
    when = time(row.occurred_at) > prepared.getTime() ? `For ${shortDay(recordDay(row.occurred_at, timezone))}` : `${shortDay(recordDay(row.occurred_at, timezone))}, ${clockIn(new Date(row.occurred_at), timezone)}`,
    colour = row.kind === "diaper" && row.data.color ? ` (color: ${escape(row.data.color)})` : "",
    texture = row.kind === "diaper" ? diaperTexture(row.data) : row.kind === "spit_up" ? spitUpFlags(row.data) : "",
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
interface BuiltSection {
  title: string;
  html: string;
  preview: SummaryPreviewSection;
}

function listSectionData<T>(title: string, rows: readonly T[], limit: number, itemHtml: (row: T) => string): BuiltSection | null {
  if (!rows.length) return null;
  const left = rows.length - limit;
  const items = rows.slice(0, limit).map(itemHtml);
  const overflow = left > 0 ? `${plural(left, "more entry", "more entries")} not on this page.` : "";
  return {
    title,
    html: `<h2>${escape(title)}</h2><ul>${items.join("")}</ul>${overflow ? `<p class="small">${overflow}</p>` : ""}`,
    preview: {
      title,
      lines: [...items.map(stripHtml), ...(overflow ? [overflow] : [])],
    },
  };
}

const loggedAt = (row: BabyRecord, timezone: string) => `${shortDay(recordDay(row.occurred_at, timezone))}, ${clockIn(new Date(row.occurred_at), timezone)}`;
/** A logged line: when, what, and any note on it, in full words and every one escaped. */
const logLine = (row: BabyRecord, timezone: string, letters: number, what: string, profileZone = timezone) => {
  const note = clipped(row.body, letters);
  return `<li><b>${escape(loggedAt(row, timezone))}${timezone !== profileZone ? " " + escape(timezone) : ""}.</b> ${escape(what)}${note ? `. ${escape(note)}` : ""}</li>`;
};
type LogData = Record<string, any>;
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
function logSectionsData(logs: BabyRecord[], timezone: string, limit: { notes: number; letters: number }, child: SummaryPage["child"], birth: string[], units?: DisplayUnits): BuiltSection[] {
  const of = (kind: BabyRecord["kind"]) => logs.filter((row) => row.kind === kind),
    custom = of("custom"), recorded = custom.filter((row) => trackerFor(row)?.id === "shot"), others = custom.filter((row) => !recorded.includes(row)),
    // The Birth record's Hep B and one typed on another phone are one shot.
    zoneFor = (row: SummaryLog) => row.summaryZone ?? timezone,
    shots = onceEachShot(recorded, timezone, zoneFor);
  return [
    listSectionData("Medicine", of("medicine"), limit.notes, (row) => { const d = row.data as LogData; return logLine(row, timezone, limit.letters, [d.name, d.dose].filter(Boolean).join(", ")); }),
    listSectionData("Temperature", of("temperature"), limit.notes, (row) => { const d = row.data as LogData; return logLine(row, timezone, limit.letters, [`${d.value} °${d.unit === "c" ? "C" : "F"}`, d.method].filter(Boolean).join(", ")); }),
    // First, and past the limit: it's the one a doctor has nowhere else, and only ever one line.
    listSectionData("Growth", [...(birth.length ? [birth] : []), ...of("growth")], limit.notes + (birth.length ? 1 : 0), (row) => {
      if (!("kind" in row)) return `<li><b>At birth.</b> ${escape(row.join(", "))}</li>`;
      const zone = zoneFor(row), standing = !!child && olderChild(child, keyDate(recordDay(row.occurred_at, zone)));
      return logLine(row, zone, limit.letters, measurementLabels(row.data as LogData, units, standing), timezone);
    }),
    listSectionData("Pumping", pumpingDays(of("pumping"), timezone), limit.notes, (day) => `<li><b>${escape(shortDay(day.key))}.</b> ${escape([plural(day.sessions, "session"), day.oz && `${Math.round(day.oz * 10) / 10} oz`, day.ml && `${Math.round(day.ml)} mL`].filter(Boolean).join(", "))}</li>`),
    // A name and a date: its noon is only how the date is stored.
    listSectionData("Shots", shots, limit.notes, (row) => `<li><b>${escape(row.title)}</b> ${escape(longDay(recordDay(row.occurred_at, zoneFor(row))))}</li>`),
    listSectionData("Other logs", others, limit.notes, (row) => { const d = row.data as LogData; return logLine(row, timezone, limit.letters, [d.label, row.title !== d.label && row.title, typeof d.value === "number" && `${d.value}${d.unit ? ` ${d.unit}` : ""}`].filter((part) => part !== false && part !== undefined && part !== "").join(": ")); }),
  ].filter((sec): sec is BuiltSection => !!sec);
}
/** What she copied from the hospital papers, as text: the papers themselves never go on the page. */
function birthSectionData(hospital: HospitalDetails | null | undefined, logs: BabyRecord[], letters: number, units?: DisplayUnits): BuiltSection | null {
  const unit = logs.some((row) => row.kind === "growth" && (row.data as LogData).weight_unit === "kg") ? "kg" : "lb";
  return listSectionData("Birth", hospitalLines(hospital, unit, units), 12, (line) => `<li>${escape(clipped(line, letters))}</li>`);
}
/** Legacy shared hospital lines eligible for opt-in on a child summary (dilation and outcomes only; no private entries or maternal weight). */
export function selectableHospitalLines(
  steps: readonly BabyRecord[],
  child: SummaryPage["child"],
  timezone: string,
  bootstrap?: AccessBootstrap,
): HospitalSummaryLine[] {
  if (!bootstrap || bootstrap.active === false || isCaregiver(bootstrap)) return [];
  const shared = steps.filter((row) => !isPrivateBirthEntry(row, bootstrap));
  if (!shared.length) return [];
  const born = child?.birth_date && child.details?.birth_time ? birthInstant(child.birth_date, child.details.birth_time, timezone) : null;
  const baseDay = recordDay(shared[0].occurred_at, timezone);
  const { latestCheck } = hospitalSummaryLines(shared, timezone, undefined, { mode: "doctor_summary", born, baseDay });
  const latestDil = shared.filter((row) => isCheckStep(row) && !!dilationWords(row.data.check)).at(-1);
  const visitLines = groupBirthTimeline(shared, born)
    .filter((item): item is VisitGroup => item.kind === "visit")
    .flatMap((visit) => {
      const text = hospitalVisitSummary(visit, timezone, undefined, { mode: "doctor_summary", born, baseDay });
      if (!text) return [];
      const sourceIds = visit.steps.map((step) => step.id);
      return [{ id: JSON.stringify(["visit", sourceIds, text]), text, kind: "visit" as const }];
    });
  return [
    ...(latestCheck && latestDil ? [{ id: JSON.stringify(["latest", latestDil.id, latestCheck]), text: latestCheck, kind: "latest_check" as const }] : []),
    ...visitLines,
  ];
}

/** Latest check and hospital visit history for the doctor summary. Shows dilation and outcomes only (no maternal weight). */
function hospitalSectionData(
  selectedLines: readonly HospitalSummaryLine[] | undefined,
  letters: number,
): BuiltSection | null {
  const chosen = selectedLines ?? [];
  return listSectionData("Hospital visits & checks", chosen, chosen.length, (line) =>
    line.kind === "latest_check"
      ? `<li><b>${escape(clipped(line.text, letters))}</b></li>`
      : `<li>${escape(clipped(line.text, letters))}</li>`,
  );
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
export const ownReading = (row: BabyRecord, units?: DisplayUnits) => {
  const d = row.data as LogData;
  if (typeof d.value !== "number") return row.title;
  return d.label === "My weight" ? displayAdultWeight(d.value, d.unit, units) : `${d.value}${d.unit ? ` ${d.unit}` : ""}`;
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

const partialCoverageLine = "Built from this phone only. Earlier synced entries may be missing while offline or still loading.";
const summaryFooterLine = "Kept by the family in Håfa Baby. Personal records selected by the account owner. This is not a medical assessment.";

const stripHtml = (fragment: string) =>
  fragment
    .replace(/<[^>]+>/g, "")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'");

/** Single source of truth for both HTML and plain-text preview at every truncation level (#1112). */
function buildSummaryDocument(page: SummaryPage, level = 0) {
  const { stats, child, timezone, prepared, visitTitle, children, atBirth, units, birth = [], waiting = {}, partial = false } = page,
    // A born child's page is theirs alone (#1208), whatever a screen passes: no sibling's or unassigned rows, nothing of hers.
    childPage = !!child?.id && (!!child.birth_date || !child.due_date), own = (row: BabyRecord) => !childPage || row.child_id === child!.id,
    questions = page.questions.filter(own), notes = page.notes.filter(own), concerns = (page.concerns ?? []).filter(own),
    logs = (page.logs ?? []).filter(own), her = childPage ? [] : page.her ?? [], selectedHospitalLines = childPage ? undefined : page.hospitalLines;
  const safeNotes = notes.filter((row) => !isBirthEntry(row));
  const flaggedSpitUp = (row: BabyRecord) => row.kind === "spit_up" && !!spitUpFlags(row.data);
  const safeConcerns = concerns.filter((row) => !isBirthEntry(row));
  const limit = levels[Math.min(level, lastSummaryLevel)], first = stats?.days[0]?.date, last = stats?.days[stats.days.length - 1]?.date,
    // A month of rows takes the space notes would, so its table gets tighter before any note is cut short.
    tight = !!stats && stats.days.filter(logged).length > 14, what = stats ? "care summary" : logs.length ? "checkup records" : "questions and notes",
    named = new Set([...questions.map((row) => row.child_id), child?.id ?? children?.find((one) => one.name === child?.name)?.id].filter(Boolean)),
    labelChildren = named.size > 1 ? children : undefined;

  const heading = child?.name ? `${child.name}: ${what}` : `${what[0].toUpperCase()}${what.slice(1)}`;
  const bornOrDue = [child?.birth_date && `Born ${longDay(child.birth_date)}`, !child?.birth_date && child?.due_date && `Due ${longDay(child.due_date)}`].filter(Boolean).join("");
  const preparedLine = `${visitTitle ? `For ${visitTitle}. ` : ""}${first ? `${longDay(first)} to ${longDay(last!)}. ` : ""}Prepared ${prepared.toLocaleDateString(undefined, { timeZone: timezone, month: "long", day: "numeric", year: "numeric" })}. Times are ${timezone}${logs.some((row: SummaryLog) => row.summaryZone && row.summaryZone !== timezone) ? " unless marked" : ""}.`;

  const sections: BuiltSection[] = [];
  if (stats) {
    const totalsMarkup = totals(stats) || "<p>Nothing logged in these days.</p>";
    const refMarkup = newbornReferenceShown(child, stats) ? newbornReference() : "";
    const totalLines = (totalsMarkup.match(/<p>[\s\S]*?<\/p>/g) ?? [totalsMarkup]).map(stripHtml);
    if (refMarkup) totalLines.push(stripHtml(refMarkup));
    sections.push({
      title: "Totals",
      html: `<h2>Totals</h2>${totalsMarkup}${refMarkup}`,
      preview: { title: "Totals", lines: totalLines },
    });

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
    sections.push({
      title: "Day by day",
      html: `<h2>Day by day</h2>${dayTable(stats.days)}`,
      preview: { title: "Day by day", lines: dayLines },
    });
  }

  const optionalSections: (BuiltSection | null)[] = [
    atBirth && child?.birth_date ? birthSectionData(child.details?.hospital, logs, limit.letters, units) : null,
    hospitalSectionData(selectedHospitalLines, limit.letters),
    ...logSectionsData(logs, timezone, limit, child, atBirth && child ? birthWords(child, logs, timezone, birth, units) : [], units),
    listSectionData(child?.birth_date ? "Mom" : "Her own logs", her, limit.notes, (row) => logLine(row, timezone, limit.letters, `${row.data.label}: ${ownReading(row, units)}`)),
    listSectionData("Questions for the doctor", questions, limit.questions, (row) => `<li>${escape(questionLine(row, limit.letters, labelChildren))}</li>`),
    listSectionData("Health concerns", safeConcerns, limit.notes, (row) => concernLine(row, timezone, limit.letters, waiting[row.id])),
    listSectionData("Spit-up flags", safeNotes.filter(flaggedSpitUp), limit.notes, (row) => noteLine(row, timezone, limit.letters, prepared, waiting[row.id])),
    listSectionData("Notes", safeNotes.filter(row => !flaggedSpitUp(row)), limit.notes, (row) => noteLine(row, timezone, limit.letters, prepared, waiting[row.id])),
  ];
  for (const sec of optionalSections) if (sec) sections.push(sec);

  return { heading, bornOrDue, preparedLine, tight, hasStats: !!stats, partial, sections };
}

/** One page, in black on white so it survives a photocopier. No colour, no images, no links out, and every word escaped. */
export function summaryHtml(page: SummaryPage, level = 0) {
  const doc = buildSummaryDocument(page, level), compact = level >= compactLevel, tight = doc.tight || compact;
  return `<!doctype html><html><head><meta charset="utf-8"><style>
body{margin:0;font:${compact ? "8.5pt/1.25" : "10pt/1.32"} Helvetica,Arial,sans-serif;color:#000;background:#fff}
h1{font-size:${compact ? 12 : 15}pt;margin:0}h2{font-size:${compact ? 9 : 10.5}pt;margin:${compact ? "6pt 0 2pt" : "10pt 0 3pt"};padding-bottom:${compact ? 1 : 2}pt;border-bottom:1pt solid #000}
p{margin:0 0 ${compact ? 1.5 : 2.5}pt}.small{font-size:${compact ? 7.5 : 8.5}pt}.head{margin-bottom:${compact ? 3 : 6}pt}
table{width:100%;border-collapse:collapse;font-size:${tight ? "7.5pt;line-height:1.15" : "8.5pt"};font-variant-numeric:tabular-nums}
th{text-align:right;font-weight:bold;border-bottom:1pt solid #000;padding:${tight ? ".5pt" : "1pt"} 3pt;vertical-align:bottom}
td{text-align:right;border-bottom:.5pt solid #777;padding:${tight ? ".5pt" : "1pt"} 3pt;white-space:nowrap}
.day{text-align:left;padding-left:0}ul{margin:0;padding-left:12pt}li{margin:0 0 ${compact ? 1.5 : 2.5}pt}
.foot{margin-top:${compact ? 6 : 9}pt;font-size:${compact ? 7.5 : 8}pt;border-top:.5pt solid #000;padding-top:${compact ? 2 : 3}pt}
</style></head><body>
<div class="head"><h1>${escape(doc.heading)}</h1>
<p>${escape(doc.bornOrDue)}</p>
<p>${escape(doc.preparedLine)}</p></div>
${doc.hasStats ? "" : `<p class="small">Care totals aren’t on this page.</p>`}
${doc.partial ? `<p class="small">${escape(partialCoverageLine)}</p>` : ""}
${doc.sections.map((section) => section.html).join("\n")}
<p class="foot">${summaryFooterLine}</p>
</body></html>`;
}

/** Exact plain-text preview matching `summaryHtml(page, level)` and `withDoctor(..., doctor)`, shown before system share (#1112). */
export function summaryPreview(page: SummaryPage, doctor: CareContact | null = null, level = 0): SummaryPreview {
  const doc = buildSummaryDocument(page, level);
  const meta: string[] = [];
  if (doctor) meta.push(`For ${contactWords(doctor)}`);
  if (doc.bornOrDue) meta.push(doc.bornOrDue);
  meta.push(doc.preparedLine);
  if (!doc.hasStats) meta.push("Care totals aren’t on this page.");
  if (doc.partial) meta.push(partialCoverageLine);
  return {
    heading: doc.heading,
    meta,
    sections: doc.sections.map((section) => section.preview),
    footer: summaryFooterLine,
  };
}

/** A file name with the dates and no name of a person, since it can end up anywhere. */
export const summaryFileName = (first: string, last: string, what = "care-summary") => `${what}-${first}-to-${last}.pdf`;
/** The doctor she chose to name, under the page's heading. It's only on the page if she asked. */
export const withDoctor = (html: string, doctor: CareContact | null) =>
  doctor ? html.replace("</h1>", () => `</h1><p>For ${escape(contactWords(doctor))}</p>`) : html;
