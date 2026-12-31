import { nextEvent, occurrenceAt } from "./events";
import { withoutFollowedVisit } from "./outbox";
import type { FamilyMember } from "./family";
import type { BabyRecord, BabySpace, Bootstrap, Child, DeviceState, EditorDraft, EventOccurrence, Kind, RecordData, RecordWrite } from "./models";
import { generationOf, herLog } from "./spaces";
import { addDays, recordDay, zonedInstant, zoneParts } from "./tracker";

export type Visit = Pick<BabyRecord, "id" | "child_id"> & Partial<Pick<BabyRecord, "space_id" | "occurred_at" | "data" | "created_by">>;
/** Whoever made a row: an unsynced one is this phone's own, and null is someone who has left. */
export const madeBy = (row: { created_by?: string | null }, owner: string) => (row.created_by === undefined ? owner : row.created_by);
/**
 * The parent a visit is for: the one it names (D0), or, on a visit from before that, whoever booked it. A baby's visit
 * is no parent's. Only that parent may put numbers on it, since they go in her own space.
 */
export const visitMember = (visit: Pick<Visit, "child_id" | "data" | "created_by">, owner: string) =>
  visit.child_id ? undefined : visit.data?.for_member || madeBy(visit, owner);
/** A doctor's appointment, or a series with a date that one date's change made one (a cancelled date isn't one). */
export const anAppointment = (data: Partial<RecordData> | undefined) => data?.category === "appointment" ||
  !!data?.exceptions?.some((item) => !item.cancelled && item.overrides?.category === "appointment");
/**
 * A parent's own visit as a caregiver reads it: a family's appointment for no baby, and not one they booked themselves. It's
 * on their calendar, and only the parents change it (Dec 10). The API says so (`parents_visit`), from who it's for, which a
 * caregiver doesn't read; from an older API, the phone works it out as the API does.
 */
export const parentsVisit = (bootstrap: Pick<Bootstrap, "spaces"> | null | undefined,
  row: Pick<Visit, "child_id" | "data" | "created_by"> & Pick<BabyRecord, "kind"> & { space_id?: string | null; parents_visit?: boolean }, owner: string) =>
  row.kind === "event" && !!bootstrap?.spaces?.some((space) => space.id === row.space_id && space.role === "caregiver") &&
  (typeof row.parents_visit === "boolean" ? row.parents_visit : anAppointment(row.data) && !row.child_id && visitMember(row, owner) !== owner);
/** Who changes a parent's own visit: the family's parents by name, while this phone has every name. */
export function parentsVisitLine(bootstrap: Pick<Bootstrap, "spaces" | "people"> | null | undefined, space?: string | null) {
  const parents = bootstrap?.spaces?.find((one) => one.id === space)?.parents ?? [],
    names = parents.map((id) => bootstrap?.people?.[id]?.trim()).filter((name): name is string => !!name);
  return names.length && names.length === parents.length && names.length <= 2 ? `Only ${names.join(" and ")} can change their own visits.` : "Only parents can change their own visits.";
}
const firstLine = (text: string) => {
  const line = [...text.trim().split("\n")[0].trim()];
  return line.length > 60 ? line.slice(0, 59).join("").trimEnd() + "…" : line.join("");
};
const newest = (a: BabyRecord, b: BabyRecord) => b.occurred_at.localeCompare(a.occurred_at);
export const visitQuestions = (rows: readonly BabyRecord[], id: string) => rows.filter((row) => row.kind === "question" && row.data.event_id === id).sort((a, b) => a.occurred_at.localeCompare(b.occurred_at));
/**
 * A journal entry written on this visit: one on it, or one she kept to herself from it, which only her own phone holds.
 * The family's copy never carries her link, so no one else's list can show it.
 */
export const onVisit = (row: Pick<BabyRecord, "kind" | "data">, id: string) => row.kind === "journal" && (row.data.event_id === id || row.data.own_event_id === id);
export const visitNotes = (rows: readonly BabyRecord[], id: string) => rows.filter((row) => onVisit(row, id) && row.data.provenance === "clinician_instruction").sort(newest);
/** What the baby measured at a visit: Growth entries linked to it, in the order they were taken. */
export const visitMeasurements = (rows: readonly BabyRecord[], id: string) => rows.filter((row) => row.kind === "growth" && row.data.event_id === id).sort((a, b) => a.occurred_at.localeCompare(b.occurred_at));
/** The born baby a visit is for. A visit for no baby is a parent's own, so it never takes a baby's numbers or shots. In the visit's space, as the API asks. */
export const visitBaby = (children: readonly Child[], visit: Visit, today: string) => visit.child_id
  ? children.find((child) => child.id === visit.child_id && !!child.birth_date && child.birth_date <= today && (!visit.space_id || !child.space_id || child.space_id === visit.space_id))
  : undefined;
/** Whose measurements a visit takes: its baby's, and none before the visit's day, since a checkup's numbers come from the checkup. */
export const measuredBaby = (children: readonly Child[], visit: Visit, visitDay: string, today: string, visitToday = today) =>
  visitDay > visitToday ? undefined : visitBaby(children, visit, today);
/** What a visit's page offers, in the order things happen at one. */
export type VisitPart = "numbers" | "shots" | "said" | "paper";
/**
 * The buttons a visit shows, decided by whom it's for and never by what's saved, so the grid never reflows. A born baby's
 * checkup from its birth day on takes numbers and shots too; any other visit (hers, or a pregnancy's) what they said and
 * papers. A baby's checkup still to come is `ahead`, and says when they open in the grid's place.
 */
export function visitParts(children: readonly Child[], visit: Visit, visitDay: string, today: string, owner?: string): { ahead: boolean; parts: VisitPart[] } {
  const baby = visitBaby(children, visit, today), theirs = !!baby && visitDay >= baby.birth_date!,
    // Her own visit takes her numbers, and only on her phone: nobody writes into another person's own space.
    hers = !!owner && !visit.child_id && visitMember(visit, owner) === owner;
  return { ahead: !!baby && visitDay > today, parts: theirs ? ["numbers", "shots", "said", "paper"] : hers ? ["numbers", "said", "paper"] : ["said", "paper"] };
}
/** Where the visit shown is, by its own day: still to come, today, or over. A repeating visit goes by the date shown. */
export type VisitStage = "before" | "day" | "after";
export const visitStage = (visitDay: string, today: string): VisitStage => visitDay > today ? "before" : visitDay === today ? "day" : "after";
/** A family's active parents, as the form names them, from its members list. */
export const parentsFrom = (members: readonly Pick<FamilyMember, "app_user_id" | "role" | "status" | "display_name">[]) =>
  members.filter((one) => one.role === "parent" && one.status === "active").map((one) => ({ id: one.app_user_id, name: one.display_name.trim() }));
/** Where a family's parents are held: by its generation too, so a family begun again starts with none. */
export const parentsKey = (family: Pick<BabySpace, "id" | "generation">) => `${family.id}:${family.generation}`;
/** The newest read of each family's parents, by key: an older one answering late never replaces a newer one's list. */
const parentReads = new Map<string, number>();
/**
 * Reads a family's parents into the phone's state, for the next "Who is it for?" row. Only for the account and family it
 * was asked for, only while she's still a parent there, and only if no read began after it; anything else leaves what's
 * held as it was.
 */
export async function readParents(b: { api: { lease: () => unknown; assertLease: (lease: never) => void; familyMembers?: (space: string) => Promise<{ items: FamilyMember[] }> };
  commit: (change: (state: DeviceState) => DeviceState) => Promise<void> }, family: Pick<BabySpace, "id" | "generation">) {
  if (!b.api.familyMembers) return;
  const key = parentsKey(family), read = (parentReads.get(key) ?? 0) + 1;
  parentReads.set(key, read);
  const lease = b.api.lease(), { items } = await b.api.familyMembers(family.id);
  await b.commit((state) => {
    b.api.assertLease(lease as never);
    if (parentReads.get(key) !== read) return state;
    const now = state.bootstrap?.spaces?.find((space) => space.id === family.id);
    return now?.role === "parent" && now.generation === family.generation ? { ...state, familyParents: { ...state.familyParents, [key]: parentsFrom(items) } } : state;
  });
}
/**
 * The other parents a visit can be for, by name: the family's parents as held, and whoever it's for now from the names
 * the bootstrap holds, so a visit booked for her shows her chip from the first draw.
 */
export function visitPeople(parents: readonly { id: string; name: string }[], owner: string, whose: string | null | undefined, names: Record<string, string> = {}) {
  const people = parents.filter((one) => one.id !== owner).map((one) => ({ id: one.id, name: one.name || names[one.id]?.trim() || "Your partner" }));
  return whose && whose !== owner && !people.some((one) => one.id === whose) ? [{ id: whose, name: names[whose]?.trim() || "A parent" }, ...people] : people;
}
/** A question or note about one baby can't sit on another's visit. General ones fit any, and any fits a family one, as the API has it. */
export const fitsVisit = (row: Pick<BabyRecord, "child_id" | "space_id">, visit: Pick<BabyRecord, "child_id" | "space_id">) =>
  row.space_id === visit.space_id && (!row.child_id || !visit.child_id || row.child_id === visit.child_id);
/**
 * A question belongs to a person. One about a baby fits only that baby's visit. One asked as Me is the asker's, and fits
 * only a visit for them, so Leon's never lands on Kami's visit and hers never on a newborn's checkup.
 */
export function questionFits(row: Pick<BabyRecord, "child_id" | "space_id" | "created_by">, visit: Pick<Visit, "child_id" | "space_id" | "data" | "created_by">, owner: string) {
  if (row.space_id !== visit.space_id) return false;
  if (row.child_id || visit.child_id) return row.child_id === visit.child_id;
  // Someone who has left asked nothing of anyone's visit, even one nobody is named on.
  const asker = madeBy(row, owner);
  return !!asker && asker === visitMember(visit, owner);
}
export const looseQuestions = (rows: readonly BabyRecord[], owner: string, visit?: Pick<Visit, "child_id" | "space_id" | "data" | "created_by">) =>
  rows.filter((row) => row.kind === "question" && !row.data.event_id && (!visit || questionFits(row, visit, owner))).sort(newest);
/** Her weight and blood pressure from this visit: on it in her own space, or kept to her by her own link to the family's. */
export const visitNumbers = (rows: readonly BabyRecord[], id: string) =>
  rows.filter((row) => herLog(row) && (row.data.label === "My weight" || row.data.label === "Blood pressure") && (row.data.event_id === id || row.data.own_event_id === id))
    .sort((a, b) => a.occurred_at.localeCompare(b.occurred_at));
/** How her numbers point at the visit: directly in her own space, and by her own link to a family's, which the API reads only for her. */
export const numbersLink = (visit: Pick<Visit, "id" | "space_id">, personal?: string): RecordData =>
  visit.space_id && visit.space_id !== personal ? { own_event_id: visit.id } : { event_id: visit.id };
/**
 * A record moved to a baby its visit isn't for comes off the visit, and stays in Journal. Null, because the API keeps a link
 * that's only left out. A question whose link or person changed in this draft must fit as a question does (its person's
 * visit only); one left as it was keeps the link it has, such as one a parent added on the other parent's visit page.
 */
export function withFittingVisit<T extends Pick<BabyRecord, "id" | "kind" | "child_id" | "data" | "space_id"> & { created_by?: string | null }>(draft: T, rows: readonly BabyRecord[], owner: string): T {
  const visit = draft.data.event_id ? rows.find((row) => row.id === draft.data.event_id) : undefined;
  if (!visit) return draft;
  const saved = rows.find((row) => row.id === draft.id && row.kind === draft.kind),
    asked = draft.kind === "question" && (!saved || saved.child_id !== draft.child_id || saved.data.event_id !== draft.data.event_id);
  return (asked ? questionFits(draft, visit, owner) : fitsVisit(draft, visit)) ? draft : { ...draft, data: { ...draft.data, event_id: null } };
}
/**
 * A follow-up stays linked to its visit only in the visit's space, as the API asks. Moved to the other space, the link
 * comes off and the reminder stays, still a medical item, as the API keeps it when its visit is deleted. A visit this
 * phone doesn't hold keeps its link; the API decides then.
 */
export function withFollowedVisit<T extends Pick<BabyRecord, "data"> & { space_id?: string }>(draft: T, rows: readonly BabyRecord[]): T {
  const visit = draft.data.from_visit ? rows.find((row) => row.id === draft.data.from_visit) : undefined;
  return !visit || !draft.space_id || visit.space_id === draft.space_id ? draft : withoutFollowedVisit(draft);
}
export const questionWords = (row: Pick<BabyRecord, "title" | "body">) => row.body.trim() || row.title;

/**
 * What's half-typed on an appointment, outlasting its screen, by account. Every box for the same visit reads the same
 * words, so a question begun on Today is there on the visit's page too. It's in memory: `withVisitWords` keeps it on the phone.
 */
const heldWords = new Map<string, Record<string, string>>(), heldListeners = new Set<() => void>();
let heldAt = 0;
const heldChanged = () => { heldAt++; heldListeners.forEach((listener) => listener()); };
export const heldVersion = () => heldAt;
export const onHeldDrafts = (listener: () => void) => { heldListeners.add(listener); return () => { heldListeners.delete(listener); }; };
export const heldDrafts = (key: string) => heldWords.get(key) ?? {};
export function holdDraft(key: string, target: string, text: string) {
  const next = { ...heldDrafts(key), [target]: text };
  heldWords.set(key, next);
  heldChanged();
  return next;
}

const heldVisibility = new Map<string, Record<string, boolean>>();
export const heldChoices = (key: string) => heldVisibility.get(key) ?? {};
export function holdChoice(key: string, target: string, shared: boolean) {
  const next = { ...heldChoices(key), [target]: shared };
  heldVisibility.set(key, next);
  heldChanged();
  return next;
}

function written(id: string, kind: Kind, text: string, visit: Visit, data: RecordData): RecordWrite {
  return { id, kind, title: firstLine(text), body: text.trim(), child_id: visit.child_id, occurred_at: new Date().toISOString(), data: { ...data, event_id: visit.id } };
}
export const newQuestion = (id: string, text: string, visit: Visit) => written(id, "question", text, visit, {});
/** What the doctor said is hers, in her words, and it's labelled as an instruction she was given. */
export const newVisitNote = (id: string, text: string, visit: Visit) => written(id, "journal", text, visit, { provenance: "clinician_instruction" });

/** The next appointment, which may not be the next event. */
export function nextAppointment(items: readonly EventOccurrence[], now: Date, timeZone?: string | null) {
  return nextEvent(items.filter((item) => item.category === "appointment"), now, timeZone);
}
/**
 * The next appointment `fits` doesn't rule out. One this phone holds has to fit; one it doesn't is read before anything is
 * offered for it. So a later visit that fits isn't hidden behind someone else's sooner one.
 */
export function nextFitting(items: readonly EventOccurrence[], rows: readonly BabyRecord[], now: Date, timeZone: string | null | undefined, fits: (visit: BabyRecord) => boolean) {
  return nextAppointment(items.filter((item) => {
    const event = rows.find((row) => row.id === item.event_id && row.kind === "event");
    return !event || fits({ ...event, child_id: item.child_id });
  }), now, timeZone);
}
/**
 * The upcoming visits a new question can go on (`items` from today on), soonest first, each once: each baby's, and the
 * asker's own, never the other parent's. Only visits this phone holds, so it knows whose each one is and where it lives.
 */
export function questionVisits(items: readonly EventOccurrence[], rows: readonly BabyRecord[], owner: string) {
  const seen = new Set<string>();
  return items.filter((item) => {
    const event = rows.find((row) => row.id === item.event_id && row.kind === "event");
    if (item.completed_test || item.category !== "appointment" || !event || seen.has(item.event_id)) return false;
    seen.add(item.event_id);
    return !!item.child_id || visitMember(event, owner) === owner;
  }).sort((a, b) => a.occurrence_start.localeCompare(b.occurrence_start));
}
/** Where a new question starts: the asker's own next visit, else a baby's next. */
export const questionDefault = (visits: readonly EventOccurrence[]) => visits.find((item) => !item.child_id) ?? visits[0];
/**
 * The follow-ups made from a visit (D0's `from_visit`), as each shows: a first date moved with "Just this one" shows, and
 * opens, where it went. Soonest first. A caregiver's copy never carries the link.
 */
export const visitFollowUps = (rows: readonly BabyRecord[], id: string) =>
  rows.filter((row) => row.kind === "event" && row.data.from_visit === id).map((row) => occurrenceAt(row, row.occurred_at))
    .sort((a, b) => a.occurrence_start.localeCompare(b.occurrence_start));
/** The appointment after this one, for "when's your next". */
export function visitAfter(items: readonly EventOccurrence[], shown: EventOccurrence) {
  return items.find((item) => !item.completed_test && item.category === "appointment" && new Date(item.occurrence_start).getTime() > new Date(shown.occurrence_start).getTime());
}
/** How far ahead Book next starts. She's told the real date in the room, and it's the first thing on the form to change. */
const bookAhead = 14;
/**
 * The next visit, filled in from this one: same name, place, time of day, length and reminders, for the same person.
 * Its note, its repeat and its questions stay behind, because they belong to this visit.
 */
export function nextVisitDraft(id: string, row: BabyRecord, shown: EventOccurrence): EditorDraft {
  // The same parent: the one it names, or who booked it before visits named one. A visit made on this phone is its own.
  const member = row.child_id ? undefined : row.data.for_member || row.created_by, zone = row.data.timezone, day = addDays(recordDay(shown.occurrence_start, zone), bookAhead), clock = zoneParts(new Date(shown.occurrence_start), zone!),
    start = zonedInstant(day, shown.all_day ? 0 : clock.hour, shown.all_day ? 0 : clock.minute, zone).getTime(),
    length = !shown.all_day && shown.occurrence_end ? new Date(shown.occurrence_end).getTime() - new Date(shown.occurrence_start).getTime() : 0;
  return { id, kind: "event", title: shown.title, body: "", child_id: row.child_id,
    ...(row.space_id ? { space_id: row.space_id } : {}),
    ...(row.generation !== undefined ? { generation: row.generation } : {}),
    occurred_at: new Date(start).toISOString(), files: [],
    data: { timezone: zone, all_day: shown.all_day, category: "appointment", location: shown.location, attendees: shown.attendees, end: length ? new Date(start + length).toISOString() : null,
      ...(row.data.reminder_minutes !== undefined ? { reminder_minutes: row.data.reminder_minutes } : {}), ...(member ? { for_member: member } : {}) } };
}
/** What this phone keeps of what `belongs` to a read, as just read. Same rule as events: a row gone from a whole list is gone. */
export function withVisitRows(state: DeviceState, belongs: (row: BabyRecord) => boolean, rows: readonly BabyRecord[], complete: boolean): DeviceState {
  const fresh = new Map(rows.map((row) => [row.id, row])), held = state.records.filter(belongs),
    same = rows.every((row) => held.some((known) => known.id === row.id && known.revision === row.revision)) && (!complete || held.length === rows.length);
  if (same) return state;
  const queued = new Set(state.outbox.flatMap((change) => (change.type === "save" || change.type === "delete" ? [change.record.id] : [])));
  return { ...state, records: [...rows, ...state.records.filter((row) => !fresh.has(row.id) && (!belongs(row) || !complete || queued.has(row.id)))]
    .sort((a, b) => b.occurred_at.localeCompare(a.occurred_at)) };
}

/** Captures obey the chosen space. Personal questions cannot keep a family baby link. */
export function visitCapture(state: DeviceState, id: string, kind: "question" | "journal", text: string, visit: Visit, shared: boolean): RecordWrite {
  const boot = state.bootstrap!, event = state.records.find((row) => row.id === visit.id) ?? visit,
    space = event.space_id ?? boot.personal_space_id, family = boot.spaces?.find((one) => one.id === space && one.kind === "family");
  if (family?.role === "caregiver" && (shared || kind === "question")) throw Error("Keep your own note in Journal instead.");
  if (boot.spaces?.length && !event.space_id) throw Error("Open this visit before saving. Your words are still here.");
  if (event.space_id && !boot.spaces?.some((one) => one.id === event.space_id)) throw Error("This visit is no longer available. Your words are still here.");
  const privateFamily = !!family && !shared, result = kind === "question" ? newQuestion(id, text, { ...event, child_id: visit.child_id }) : newVisitNote(id, text, { ...event, child_id: visit.child_id });
  const baby = boot.children?.find((child) => child.id === result.child_id), privateQuestion = privateFamily && kind === "question";
  return privateFamily ? { ...result, kind, ...(privateQuestion ? { child_id: baby && baby.space_id === boot.personal_space_id ? baby.id : null, title: baby ? `Question for ${baby.name}` : result.title } : {}),
    occurred_at: privateVisitAt(visit.occurred_at ?? event.occurred_at ?? result.occurred_at, { ...event.data, ...visit.data }, boot.profile.timezone),
    data: { ...result.data, event_id: null, just_me: true, ...(kind === "journal" ? { own_event_id: visit.id } : {}) } } : result;
}
/** As closing the app does: only what `withVisitWords` kept is left. For tests. */
export const forgetHeldDrafts = () => { heldWords.clear(); heldVisibility.clear(); };

/** Where a visit's half-typed question or note is kept on this phone. The box it was typed in is its way back, so Journal doesn't list it. */
const visitWords = "visit-words:";
export const visitWordsSlot = (kind: "question" | "journal", target: string) => `${visitWords}${kind}:${target}`;
export const isVisitWords = (slot: string) => slot.startsWith(visitWords);
/** Without the kept words: they were saved, or she cleared the box. */
export function withoutVisitWords(state: DeviceState, slot: string): DeviceState {
  if (!state.drafts[slot]) return state;
  const { [slot]: _, ...drafts } = state.drafts;
  return { ...state, drafts };
}
/**
 * Her half-typed words as an ordinary unsent draft in the space they'd be saved to, so closing the app keeps them and
 * leaving a family, losing access or signing out treats them as any other draft. Never sent: only the box's button saves.
 */
export function withVisitWords(state: DeviceState, slot: string, id: string, kind: "question" | "journal", text: string, visit: Visit, shared: boolean): DeviceState {
  if (!text.trim() || !state.bootstrap) return withoutVisitWords(state, slot);
  const record = visitCapture(state, id, kind, text, visit, shared),
    space = record.data.just_me ? state.bootstrap.personal_space_id : (state.records.find((row) => row.id === visit.id)?.space_id ?? visit.space_id);
  return { ...state, drafts: { ...state.drafts, [slot]: { ...record, body: text, files: [], shared,
    ...(space ? { space_id: space, generation: generationOf(state.bootstrap, space) ?? state.bootstrap.generation } : {}) } } };
}

/**
 * Where a journal entry from a visit ends up once its space is settled: on the visit when it's in the visit's space, and
 * kept by her own link when it's in her personal space, so her phone still shows it there. A family copy never carries
 * her link, even when the visit is gone or this phone doesn't hold it: the API refuses one there.
 */
export function withVisitLink<T extends Pick<BabyRecord, "kind" | "child_id" | "data"> & { space_id?: string }>(record: T, rows: readonly BabyRecord[], personal?: string,
  /** The link it had before anything cleared one that crossed spaces. */ given?: unknown): T {
  if (record.kind !== "journal" || !record.space_id) return record;
  const { own_event_id: own, ...rest } = record.data, mine = record.space_id === personal, link = given ?? record.data.event_id ?? own,
    visit = link ? rows.find((row) => row.id === link && row.kind === "event") : undefined;
  if (!visit) return mine || !("own_event_id" in record.data) ? record : { ...record, data: rest };
  const fits = !record.child_id || !visit.child_id || record.child_id === visit.child_id, on = fits && record.space_id === visit.space_id;
  if (!mine) return { ...record, data: { ...rest, event_id: on ? link : null } };
  return { ...record, data: { ...rest, event_id: on ? link : null, ...(!on && fits ? { own_event_id: link } : own ? { own_event_id: null } : {}) } };
}

/** All-day dates belong to the event zone; completed tests also group private notes by the clinic day. */
export function privateVisitAt(at: string, data: RecordData | undefined, profileZone: string) {
  return data?.all_day && data.timezone ? zonedInstant(recordDay(at, data.timezone), 12, 0, checkupZone(data, profileZone)).toISOString() : at;
}

/** All-day visits and completed tests keep their recorded calendar day. */
export const checkupZone = (data: RecordData | undefined, profileZone: string) =>
  data?.completed_test && data.timezone ? data.timezone : profileZone;
export const visitDayOf = (at: string, data: RecordData | undefined, profileZone: string) => recordDay(at, data?.all_day && data.timezone ? data.timezone : checkupZone(data, profileZone));
/** When a visit's measurements were taken: at the visit, or an all-day visit's midday as a private note is dated, and never ahead of now. */
export function measuredAt(at: string, data: RecordData | undefined, profileZone: string, now = new Date()) {
  const when = new Date(privateVisitAt(at, data, profileZone));
  return when.getTime() > now.getTime() ? now : when;
}

/** The API stores event_id only: a repeat's questions belong to its series, never a guessed occurrence. */
export const visitIsSeries = (visit: { id: string; data?: RecordData; repeats?: boolean }, rows: readonly BabyRecord[]) =>
  !!(visit.repeats || visit.data?.recurrence || rows.find((row) => row.id === visit.id)?.data.recurrence);
/** Route context is only an immediate return hint, not stored note-to-occurrence linkage. */
export function visitReturn(eventId: string, fromVisit?: string, at?: string) {
  return fromVisit === eventId && at && Number.isFinite(new Date(at).getTime()) ? { id: eventId, at } : { id: eventId };
}
