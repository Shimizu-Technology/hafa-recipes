import { queuedChain } from "./mutation-chain";
import type { Bootstrap, CareContact, CareContacts, CareContactsChange, CareContactsState, CareLine, Child, DeviceState, Mutation, People, Person } from "./models";
import { accessConfirmed, babyLabel, canChangeBaby, isCaregiver } from "./spaces";
import { todayStage, trackerStage } from "./timing";

type Account = Pick<Bootstrap, "contacts" | "care_contacts" | "children" | "spaces" | "personal_space_id"> | null | undefined;
/** A number to show: its heading, what she wrote about when to call, and whether it gets a call button (it does unless `dial` is false). */
export interface CallLine { key: string; heading: string; contact: CareLine; note?: string; dial?: boolean }
/** A quiet line on Help that opens People to call, at a baby's doctor when it names the baby (`child`). */
export interface ContactPrompt { title: string; child?: string }

/** Only an API that keeps them says it has them. Older ones drop them, so until then nothing here is asked for or shown. */
export const contactsOn = (bootstrap: Pick<Bootstrap, "contacts"> | null | undefined) => !!bootstrap?.contacts;
/** An API that keeps an after-hours number, and takes saves only at /care-contacts. */
export const afterHoursOn = (bootstrap: Pick<Bootstrap, "contacts" | "care_contacts"> | null | undefined) => contactsOn(bootstrap) && !!bootstrap?.care_contacts;
/** These are her family's, read and saved by its parents. */
export const contactsShared = (bootstrap: Pick<Bootstrap, "contacts" | "care_contacts"> | null | undefined) => afterHoursOn(bootstrap) && !!bootstrap?.care_contacts?.shared;
/** An API since #905: it keeps the people to call, and takes the list whole at /care-contacts. */
export const peopleOn = (bootstrap: Pick<Bootstrap, "contacts" | "care_contacts"> | null | undefined) => afterHoursOn(bootstrap) && !!bootstrap?.care_contacts?.people;
/** The people to call, the family's for its parents. Until a list is saved, the API makes one from the doctor and delivery. */
export const savedPeople = (bootstrap: Pick<Bootstrap, "contacts" | "care_contacts"> | null | undefined) => peopleOn(bootstrap) ? bootstrap!.care_contacts!.people : undefined;
/** What this build shows: `care_contacts`' (the family's for its parents) where the API sends them, otherwise her own. */
export const savedContacts = (bootstrap: Pick<Bootstrap, "contacts" | "care_contacts"> | null | undefined) => bootstrap?.care_contacts?.contacts ?? bootstrap?.contacts;

/* What a number copied from a website or a contact card brings with it. The API cleans it the same way (schemas.py). */
const invisible = /[\u00ad\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff]/g, dashes = /[\u2010-\u2015\u2212\ufe58\ufe63\uff0d]/g, control = /[\p{Cc}\u2028\u2029]/u;
const plainPhone = (typed: string) => typed.trim().normalize("NFKC").replace(invisible, "").replace(dashes, "-");
const withoutExtension = (phone: string) => phone.replace(/\s*(?:x|ext|#|,).*$/i, "");
const digitsIn = (phone: string) => phone.replace(/\D/g, "");
/** Any layout is fine, since Guam and US numbers both occur, with or without the area code. It only has to be dialable. */
export function phoneProblem(phone: string) {
  const typed = phone.trim();
  if (!typed) return "";
  const number = plainPhone(typed), digits = digitsIn(withoutExtension(number)).length;
  return !control.test(typed) && /^\+?[0-9 ().\-/]+?(?:\s*(?:x|ext\.?|extension|#|,+)\s*[0-9]{1,6})?$/i.test(number) && digits >= 7 && digits <= 15 ? "" : "That number doesn’t look right. Try just the digits, like 671-555-0100.";
}
/** What stops one contact saving. A pasted name can bring a line break with it, which the API refuses. */
export const contactProblem = (name: string, phone: string, afterHours = "") =>
  phoneProblem(phone) || (phoneProblem(afterHours) && "That after-hours number doesn’t look right. Try just the digits, like 671-555-0100.")
  || (control.test(name.trim()) ? "That name has a line break or hidden character in it. Try typing it again." : "");
/** Digits and a leading plus, so what she typed can only ever dial a number. */
export function dialUrl(phone: string | null | undefined) {
  const main = withoutExtension(plainPhone(phone ?? "")), digits = digitsIn(main);
  return digits ? `tel:${main.startsWith("+") ? "+" : ""}${digits}` : null;
}
/** What the button says is what she typed, and nothing more. With an after-hours number beside it, this one says it's the office. */
export function callLabel({ name, phone }: CareContact, office = false) {
  const who = name?.trim();
  return office ? `Call ${who ? `${who}, office` : "the office"}\n${phone}` : who ? `Call ${who}\n${phone}` : `Call ${phone}`;
}
export const afterHoursLabel = (phone: string) => `Call after hours or emergency\n${phone}`;
/** What goes to an older API from two boxes: null if both are empty, which clears it. */
export function contactFrom(name: string, phone: string): CareContact | null {
  const n = name.trim(), p = plainPhone(phone);
  return n || p ? { ...(n ? { name: n } : {}), ...(p ? { phone: p } : {}) } : null;
}
/**
 * A baby's doctor from its three boxes: null if all are empty, which clears it. The API keeps an after-hours number a save
 * leaves out, so one she's emptied is sent as null to clear it (`had`); otherwise it's left out, as older builds send it.
 */
export function doctorFrom(name: string, phone: string, afterHours: string, had = false): CareLine | null {
  const late = plainPhone(afterHours), office = contactFrom(name, phone);
  return late ? { ...office, after_hours_phone: late } : office && had ? { ...office, after_hours_phone: null } : office;
}
/** Only the boxes she's typed in. Everything else shows and sends whatever this phone has heard most recently. */
export type ContactEdits = Partial<Record<keyof CareContacts, { name?: string; phone?: string; after_hours_phone?: string }>>;
export const shownContact = (saved: CareLine | null | undefined, edited: ContactEdits[keyof CareContacts]) =>
  ({ name: edited?.name ?? saved?.name ?? "", phone: edited?.phone ?? saved?.phone ?? "", after_hours_phone: edited?.after_hours_phone ?? saved?.after_hours_phone ?? "" });
/** For an older API: the contacts she touched, each with `saved`'s value in the box she didn't. An untouched contact isn't sent, so it can't undo another phone's. */
export function contactChanges(saved: CareContacts | undefined, edits: ContactEdits): CareContacts {
  return Object.fromEntries((Object.keys(edits) as (keyof CareContacts)[]).map((key) => {
    const { name, phone } = shownContact(saved?.[key], edits[key]);
    return [key, contactFrom(name, phone)];
  }));
}
const fields = ["name", "phone", "after_hours_phone"] as const;
/** For /care-contacts: only the boxes now different from what's saved, null where she emptied one. Nothing else is sent. */
export function contactPatch(saved: CareContacts | undefined, edits: ContactEdits): Pick<CareContactsChange, "doctor" | "delivery"> {
  return Object.fromEntries((Object.keys(edits) as (keyof CareContacts)[]).flatMap((key) => {
    const changed = Object.fromEntries(fields.flatMap((field) => {
      const typed = edits[key]?.[field];
      if (typed === undefined) return [];
      const value = field === "name" ? typed.trim() : plainPhone(typed);
      return value === (saved?.[key]?.[field] ?? "") ? [] : [[field, value || null]];
    }));
    return Object.keys(changed).length ? [[key, changed]] : [];
  }));
}
/** Whether what's saved under a contact she touched has moved on from `base`, so an older save, which sends the whole contact, would undo it. */
export const movedUnder = (base: CareContacts | undefined, now: CareContacts | undefined, edits: ContactEdits) =>
  (Object.keys(edits) as (keyof CareContacts)[]).some((key) => fields.some((field) => (base?.[key]?.[field] ?? "") !== (now?.[key]?.[field] ?? "")));
/** What she typed after `snapshot` was taken: each box whose text differs from it now. */
export function typedSince(snapshot: ContactEdits, latest: ContactEdits): ContactEdits {
  return Object.fromEntries((Object.keys(latest) as (keyof CareContacts)[]).flatMap((key) => {
    const newer = Object.fromEntries(fields.flatMap((field) => {
      const typed = latest[key]?.[field];
      return typed !== undefined && typed !== snapshot[key]?.[field] ? [[field, typed]] : [];
    }));
    return Object.keys(newer).length ? [[key, newer]] : [];
  }));
}
/** `base` with everything she typed since `snapshot` laid over it, so a write that took a while can't drop it. */
export function withTypedSince(base: ContactEdits, snapshot: ContactEdits, latest: ContactEdits): ContactEdits {
  const newer = typedSince(snapshot, latest);
  return Object.fromEntries([...new Set([...Object.keys(base), ...Object.keys(newer)] as (keyof CareContacts)[])].map((key) => [key, { ...base[key], ...newer[key] }]));
}
/**
 * Where a save goes: the family's record or her own, by /care-contacts with the epoch and revision this phone read (and
 * before a first save, the seed it was shown), or, at an API without /care-contacts, her own the older way (`revision` null).
 */
/** A family's also names its space's `generation` (`space_generation`): a family erased and begun again under the same id is another family. */
export interface ContactDestination { kind: "family" | "personal"; space_id: string | null; epoch: string | null; revision: number | null; seed?: string; space_generation?: number }
type Holding = Pick<Bootstrap, "contacts" | "care_contacts"> & Partial<Pick<Bootstrap, "spaces" | "active">>;
const spaceGeneration = (bootstrap: Partial<Pick<Bootstrap, "spaces">> | null | undefined, space: string | null | undefined) =>
  bootstrap?.spaces?.find((one) => one.id === space)?.generation;
/** The one place that says where a save from this phone goes now. Null while the API doesn't keep contacts. */
export function contactDestination(bootstrap: Holding | null | undefined): ContactDestination | null {
  if (!contactsOn(bootstrap)) return null;
  const care = bootstrap!.care_contacts;
  if (!care) return { kind: "personal", space_id: null, epoch: null, revision: null };
  const generation = care.space_id ? spaceGeneration(bootstrap, care.space_id) : undefined;
  return { kind: care.space_id ? "family" : "personal", space_id: care.space_id ?? null, epoch: care.epoch ?? null, revision: care.revision,
    ...(care.seed ? { seed: care.seed } : {}), ...(generation !== undefined ? { space_generation: generation } : {}) };
}
/** Whether two destinations are the same record: same kind and space, and for a family the same generation where both know it. */
const sameRecord = (a: ContactDestination, b: ContactDestination) => a.kind === b.kind && a.space_id === b.space_id
  && (a.space_generation === undefined || b.space_generation === undefined || a.space_generation === b.space_generation);
/**
 * What she typed, kept on this phone until it's saved, with where it was typed for (`to`) and the saved numbers she typed
 * over there (`base`), both fixed by the first box she typed in. It's only ever saved there, and only ever built from
 * `base` and what she typed, so a refresh can't put another record's numbers into it. One kept before `base` was
 * recorded isn't sent until it has one.
 */
export interface ContactDraft { generation: number; to?: ContactDestination; base?: CareContacts; edits: ContactEdits }
/** Where a draft was typed for. One kept before `to` was recorded has its record and revision, or none if typed for the older way. */
export function draftDestination(draft: ContactDraft & { space_id?: string | null; revision?: number; seed?: string }): ContactDestination {
  if (draft.to) return draft.to;
  if (draft.revision === undefined) return { kind: "personal", space_id: null, epoch: null, revision: null };
  return { kind: draft.space_id ? "family" : "personal", space_id: draft.space_id ?? null, epoch: null, revision: draft.revision, ...(draft.seed ? { seed: draft.seed } : {}) };
}
/**
 * How Save sends a draft, from where it was typed for and where a save goes now, for every save path:
 * - `care`: to that record by /care-contacts, against the epoch and revision it was typed on (a 409 if those moved on).
 * - `older`: her own, the older way, which is how it was typed.
 * - `stale`: her own record, typed for the older way, now at /care-contacts. Nothing's sent; it moves onto `now` to look at.
 * - `stranded`: that record isn't where a save goes now (a family gone, a different one, or one that appeared since), or
 *   it was typed for /care-contacts and the API has rolled back. Nothing's sent and the draft waits.
 */
export type ContactRoute = { via: "care"; to: ContactDestination } | { via: "older" } | { via: "stale"; now: ContactDestination } | { via: "stranded" };
export function contactRoute(typedFor: ContactDestination, now: ContactDestination | null): ContactRoute {
  if (!now || !sameRecord(now, typedFor)) return { via: "stranded" };
  if (typedFor.revision === null) return now.revision === null ? { via: "older" } : { via: "stale", now };
  return now.revision === null ? { via: "stranded" } : { via: "care", to: typedFor };
}
/** How the older save names the record a draft was typed for (`X-Baby-Contacts-Destination`): a family's id, or `personal`. */
export const destinationHeader = (typedFor: ContactDestination) => typedFor.kind === "family" && typedFor.space_id ? typedFor.space_id : "personal";
/**
 * A family's contacts are only ever on this phone while she's one of its active parents, as this phone's bootstrap
 * says right now, the way the API decides it (`active_parent` in contacts.py): her Baby membership active (`active`),
 * and her place a parent's in that family, active (bootstrap lists only active places in active spaces). Anything naming
 * a family she isn't (she left, was removed, is a caregiver there, erased on an older build) is neither kept nor
 * written, and nor is anything from another `generation` of it, where one's known. Her own record (`space_id` null) always is.
 */
export const mayHold = (bootstrap: Partial<Pick<Bootstrap, "spaces" | "active">> | null | undefined, space: string | null | undefined, generation?: number) =>
  !space || (bootstrap?.active === true && !!bootstrap.spaces?.some((one) => one.id === space && one.kind === "family" && one.role === "parent"
    && (generation === undefined || one.generation === generation)));
/** Where the row a change carries lives. An End carries the whole sleep it was made from. */
const rowSpace = (record: object) => ("space_id" in record ? record.space_id as string | undefined : undefined);
/**
 * A queued change on a log that carries a copy of it: a delete or "Still delete?", a sleep's End, a one-tap new log
 * (`held_create`: it goes at once, and Undo can take it back until its request begins), or an edit to a log that's gone (`gone`). Or a contraction's new end: it can't go to a family
 * she's no longer in, and is never kept as Not sent to resend on a base that's since moved.
 */
const pendingOn = (m: Mutation): m is Extract<Mutation, { type: "delete" | "save" | "session_action" }> =>
  m.type === "delete" || (m.type === "save" && (!!m.sleep_end || !!m.gone || !!m.held_create)) || (m.type === "session_action" && m.action.action === "set_end");
/** The row a pending change is on, and the copy of it that it carries, if any. */
const pendingRow = (m: Extract<Mutation, { type: "delete" | "save" | "session_action" }>) => (m.type === "session_action" ? { id: m.record_id } : m.record);
/**
 * A family's pending deletes, "Still delete?" questions, sleep Ends, one-tap new logs and edits to gone logs, wherever they were first scoped: none of them
 * outlasts her place in that family, and an End's copy of the sleep (the other parent's note included) goes with it,
 * rather than waiting as Not sent. Her own space's are never touched.
 */
export function purgeFamilyPending(state: DeviceState, space: string): DeviceState {
  if (space === state.bootstrap?.personal_space_id || !state.outbox?.length) return state;
  const theirs = (id: string) => state.records?.find((row) => row.id === id)?.space_id === space,
    removed = new Set<string>();
  for (const m of state.outbox) {
    if (!pendingOn(m) || !(m.space_id === space || rowSpace(pendingRow(m)) === space || theirs(pendingRow(m).id))) continue;
    // What's queued after a gone log or a held new one was built on it, so it goes too.
    if (m.type === "save" && (m.gone || m.held_create)) queuedChain(state.outbox, m).forEach((row) => removed.add(row.id));
    else removed.add(m.id);
  }
  const outbox = state.outbox.filter((m) => !removed.has(m.id));
  return outbox.length === state.outbox.length ? state : { ...state, outbox };
}
/** Only into the account generation that typed it, so a late write can't bring it back after her data was cleared, and only for a record she may hold (`mayHold`). */
export function withContactDraft(state: DeviceState, draft: ContactDraft | null, generation: number): DeviceState {
  if (state.bootstrap?.generation !== generation) return state;
  const { contactDraft: _, ...rest } = state;
  const to = draft && draftDestination(draft);
  return draft && to && Object.keys(draft.edits).length && mayHold(state.bootstrap, to.space_id, to.space_generation) ? { ...rest, contactDraft: draft } : rest;
}
/**
 * A save's or a 409's answer, onto this phone. It's dropped unless it's for the record this phone holds now, at the same
 * epoch and at least the revision it holds, so a late answer never puts back an older list: a new epoch or another
 * record only comes in with a fresher bootstrap. And dropped if it's a family's she isn't an active parent of by then,
 * or, for the answer to a save, of the `generation` that save was for.
 */
export function withCareContacts(state: DeviceState, care: CareContactsState, generation?: number): DeviceState {
  const held = state.bootstrap?.care_contacts;
  if (!state.bootstrap || !mayHold(state.bootstrap, care.space_id, generation)) return state;
  if (held && (held.space_id !== care.space_id || (held.epoch ?? null) !== (care.epoch ?? null) || care.revision < held.revision)) return state;
  return { ...state, bootstrap: { ...state.bootstrap, care_contacts: { ...care, space_generation: generation ?? care.space_generation } } };
}
/** Everything of a family's contacts this phone holds: what bootstrap read of its record, and any draft for it. Its pending deletes and Ends go too (`purgeFamilyPending`). */
export function purgeFamilyContacts(state: DeviceState, space: string): DeviceState {
  const { peopleDraft, contactDraft, doctorDrafts, ...rest } = purgeFamilyPending(state, space), { care_contacts: care, ...bootstrap } = state.bootstrap ?? {} as Bootstrap;
  const keptDoctors = doctorDrafts && Object.fromEntries(
    Object.entries(doctorDrafts).filter(([id, draft]) => draft.space_id !== space && state.bootstrap?.children?.find((one) => one.id === id)?.space_id !== space),
  );
  return { ...rest,
    ...(state.bootstrap ? { bootstrap: care?.space_id === space ? bootstrap as Bootstrap : state.bootstrap } : {}),
    ...(peopleDraft && peopleDraft.to.space_id !== space ? { peopleDraft } : {}),
    ...(contactDraft && draftDestination(contactDraft).space_id !== space ? { contactDraft } : {}),
    ...(keptDoctors && Object.keys(keptDoctors).length ? { doctorDrafts: keptDoctors } : {}) };
}
/**
 * Each family this phone holds contacts for that she's no longer an active parent of, by its bootstrap now, purged. So
 * are pending deletes and Ends (`purgeFamilyPending`) for any family bootstrap no longer lists her in, once the API lists spaces at all.
 */
export function purgeEndedFamilies(state: DeviceState): DeviceState {
  if (!accessConfirmed(state.bootstrap)) {
    if (!state.doctorDrafts || !state.bootstrap) return state;
    const kept = Object.fromEntries(Object.entries(state.doctorDrafts).filter(([, draft]) => draft.generation === state.bootstrap!.generation));
    if (Object.keys(kept).length === Object.keys(state.doctorDrafts).length) return state;
    const { doctorDrafts: _, ...rest } = state;
    return Object.keys(kept).length ? { ...rest, doctorDrafts: kept } : rest;
  }
  const listed = (space: string) => space === state.bootstrap?.personal_space_id
      || (state.bootstrap?.active === true && !!state.bootstrap.spaces?.some((one) => one.id === space)),
    ended = new Set((state.outbox ?? []).flatMap((m) => (pendingOn(m) ? [m.space_id, rowSpace(pendingRow(m))] : []))
      .filter((space): space is string => !!space && !listed(space))),
    swept = [...ended].reduce(purgeFamilyPending, state);
  return purgeUnheldContacts(swept);
}

export function purgeUnheldContacts(next: DeviceState): DeviceState {
  const care = next.bootstrap?.care_contacts;
  if (next.bootstrap && !mayHold(next.bootstrap, care?.space_id, care?.space_generation)) {
    const { care_contacts: _, ...bootstrap } = next.bootstrap;
    next = { ...next, bootstrap };
  }
  const { peopleDraft, contactDraft, doctorDrafts, ...rest } = next, to = contactDraft && draftDestination(contactDraft);
  const keptDoctors = doctorDrafts && Object.fromEntries(
    Object.entries(doctorDrafts).filter(([id, draft]) => doctorDraftKept(id, draft, next.bootstrap, true)),
  );
  return { ...rest,
    ...(peopleDraft && mayHold(next.bootstrap, peopleDraft.to.space_id, peopleDraft.to.space_generation) ? { peopleDraft } : {}),
    ...(contactDraft && to && mayHold(next.bootstrap, to.space_id, to.space_generation) ? { contactDraft } : {}),
    ...(keptDoctors && Object.keys(keptDoctors).length ? { doctorDrafts: keptDoctors } : {}) };
}

/** People she added. The entries standing for the doctor's and delivery's numbers (`role`) don't count. */
export const MAX_PEOPLE = 8;
const added = (people: People) => people.entries.filter((one) => !one.role).length;
/**
 * What stops one person saving, said about them by name. With no number, a call button just doesn't show. Someone new,
 * or whose name or number she changed, needs one of them; one an older build emptied can still have a note or call
 * preference changed (`was`).
 */
export function personProblem({ name, phone, note }: Person, was?: Person) {
  const who = name?.trim() || "Someone", typed = phone?.trim() ?? "",
    kept = !!was && (name?.trim() || null) === (was.name?.trim() || null) && (typed ? plainPhone(typed) : null) === (was.phone ? plainPhone(was.phone) || null : null);
  if (!name?.trim() && !typed && !kept) return "Each person needs a name or a number. Remove any you don’t need.";
  if (typed && phoneProblem(typed)) return `${who}: ${phoneProblem(typed)}`;
  return control.test(name?.trim() ?? "") || control.test(note?.trim() ?? "") ? `${who}: that has a line break or hidden character in it. Try typing it again.` : "";
}
/** What stops this save, looking only at the people she changed or added since `base`, so nobody else's entry can block it. */
export function peopleProblem(people: People, base: People) {
  if (added(people) > MAX_PEOPLE) return `Up to ${MAX_PEOPLE} people fit here. Remove one to save.`;
  const before = new Map(base.entries.map((one) => [one.id, one]));
  return people.entries.filter((one) => !samePerson(one, before.get(one.id))).map((one) => personProblem(one, before.get(one.id))).find(Boolean) ?? "";
}
/** One person as it's sent: cleaned up like any number, blanks as nothing. The role is the API's, so it isn't sent. */
const personToSend = ({ id, name, phone, note, call, delivery }: Person): Person => {
  const who = name?.trim() || null, number = phone ? plainPhone(phone) || null : null;
  // Someone with neither (an older build emptied them) has no call button to offer.
  return { id, name: who, phone: number, note: note?.trim() || null, call: call && !!(who || number), ...(delivery !== undefined ? { delivery } : {}) };
};
export const peopleToSend = (people: People): People =>
  ({ entries: people.entries.map(personToSend), call_sheet: people.call_sheet.filter((id) => people.entries.some((one) => one.id === id)) });
const isLegacyDelivery = (one: Pick<Person, "role">) => one.role === "delivery" || one.role === "delivery_after_hours";
/** What's sent, except an explicit unmark on someone who was never the delivery place reads as no mark, so mark-then-unmark is no change. */
const comparable = (one: Person) => {
  const { delivery, ...sent } = personToSend(one);
  return delivery === false && !isLegacyDelivery(one) ? sent : { ...sent, ...(delivery !== undefined ? { delivery } : {}) };
};
const shape = (people: People) => ({ entries: people.entries.map(comparable), call_sheet: peopleToSend(people).call_sheet });
export const samePeople = (a: People, b: People) => JSON.stringify(shape(a)) === JSON.stringify(shape(b));
const samePerson = (a?: Person, b?: Person) => JSON.stringify(a && comparable(a)) === JSON.stringify(b && comparable(b));

/* Her edits, each a whole new list. */
export const newPerson = (id: string): Person => ({ id, name: "", phone: "", note: "", call: true });
export const canAddPerson = (people: People) => added(people) < MAX_PEOPLE;
export const addPerson = (people: People, id: string): People => canAddPerson(people) ? { ...people, entries: [...people.entries, newPerson(id)] } : people;
export const changePerson = (people: People, id: string, change: Partial<Person>): People =>
  ({ ...people, entries: people.entries.map((one) => one.id === id ? { ...one, ...change } : one) });
export const removePerson = (people: People, id: string): People =>
  ({ entries: people.entries.filter((one) => one.id !== id), call_sheet: people.call_sheet.filter((one) => one !== id) });
function swapped<T>(list: T[], index: number, by: -1 | 1) {
  const to = index + by;
  if (index < 0 || to < 0 || to >= list.length) return list;
  const next = [...list];
  [next[index], next[to]] = [next[to], next[index]];
  return next;
}
export const movePerson = (people: People, id: string, by: -1 | 1): People => ({ ...people, entries: swapped(people.entries, people.entries.findIndex((one) => one.id === id), by) });
export const moveOnSheet = (people: People, id: string, by: -1 | 1): People => ({ ...people, call_sheet: swapped(people.call_sheet, people.call_sheet.indexOf(id), by) });
export const toggleOnSheet = (people: People, id: string): People =>
  ({ ...people, call_sheet: people.call_sheet.includes(id) ? people.call_sheet.filter((one) => one !== id) : [...people.call_sheet, id] });

/** Which entry is marked as "Where we'll deliver": an explicit mark wins, otherwise the migrated legacy delivery entry unless unmarked. */
export function deliveryId(people: People): string | null {
  const marked = people.entries.find((one) => one.delivery === true);
  if (marked) return marked.id;
  const legacy = people.entries.find((one) => one.role === "delivery" && one.delivery !== false)
    ?? people.entries.find((one) => one.role === "delivery_after_hours" && one.delivery !== false);
  return legacy?.id ?? null;
}
/** Set or clear which entry is marked as "Where we'll deliver" (only one at a time), sending explicit `delivery: false` when clearing so the server distinguishes an explicit clear from an older build omitting the key. */
export function setDeliveryPlace(people: People, id: string | null): People {
  return {
    ...people,
    entries: people.entries.map((one) => {
      const { delivery, ...rest } = one;
      if (id !== null && one.id === id) return { ...rest, delivery: true };
      return delivery !== undefined || isLegacyDelivery(one) ? { ...rest, delivery: false } : rest;
    }),
  };
}
export const toggleDeliveryPlace = (people: People, id: string): People =>
  setDeliveryPlace(people, deliveryId(people) === id ? null : id);

const personFields = ["name", "phone", "note", "call"] as const;
/** Someone she edited, over their newer entry: only the fields she changed are hers, so the other phone's other edits stay. */
function editedOver(base: Person, mine: Person, theirs: Person): Person {
  const was = personToSend(base), have = personToSend(mine);
  return { ...theirs, ...Object.fromEntries(personFields.filter((field) => have[field] !== was[field]).map((field) => [field, mine[field]])) };
}
/**
 * Her changes over someone else's newer list (`theirs`), both made from `base`: someone she added is hers, someone she
 * edited has her changed fields over their newest, someone she removed is gone unless they've changed them since,
 * someone they removed stays gone unless she changed their name or number, and anyone else is as they are now, so
 * nobody's typing is lost and no number goes back to an older one. The order is hers if she changed it, otherwise
 * theirs; the call sheet is theirs with her additions and removals made on it, and her order among those she kept on
 * it if she moved them.
 */
export function mergedPeople(base: People, mine: People, theirs: People): People {
  const index = (people: People) => new Map(people.entries.map((one) => [one.id, one])), was = index(base), have = index(mine), now = index(theirs),
    pick = (id: string) => {
      const b = was.get(id), m = have.get(id), t = now.get(id);
      if (samePerson(m, b)) return t;
      if (!m) return samePerson(t, b) ? undefined : t;
      if (!b) return m;
      // Removed on the other phone: back only if she changed who it is or their number, not just a note.
      if (!t) return ["name", "phone"].some((field) => personToSend(m)[field as "name"] !== personToSend(b)[field as "name"]) ? m : undefined;
      return editedOver(b, m, t);
    },
    order = (people: People, kept: Map<string, Person>) => JSON.stringify(people.entries.map((one) => one.id).filter((id) => kept.has(id))),
    ids = order(mine, was) !== order(base, have) ? [...have.keys(), ...now.keys()] : [...now.keys(), ...have.keys()],
    entries = [...new Set(ids)].map(pick).filter((one): one is Person => !!one),
    // Her adds and removals since `base`, made on their call sheet, which keeps its order for everyone else.
    added = mine.call_sheet.filter((id) => !base.call_sheet.includes(id)), dropped = new Set(base.call_sheet.filter((id) => !mine.call_sheet.includes(id))),
    sheet = [...new Set([...theirs.call_sheet.filter((id) => !dropped.has(id)), ...added])].filter((id) => entries.some((one) => one.id === id)),
    // And if she reordered those already on it, they take her order, in the places they hold on the merged sheet.
    kept = mine.call_sheet.filter((id) => base.call_sheet.includes(id)),
    moved = JSON.stringify(kept) !== JSON.stringify(base.call_sheet.filter((id) => mine.call_sheet.includes(id))),
    hers = kept.filter((id) => sheet.includes(id)), places = new Set(hers),
    merged: People = { entries, call_sheet: moved ? sheet.map((id) => places.has(id) ? hers.shift()! : id) : sheet },
    baseDelivery = deliveryId(base), mineDelivery = deliveryId(mine), theirsDelivery = deliveryId(theirs),
    mineChangedDelivery = mineDelivery !== baseDelivery && (mineDelivery !== null || have.has(baseDelivery!));
  if (mineChangedDelivery) {
    if (mineDelivery === null) {
      // Clear only if the other phone didn't move the marker to another entry.
      if (theirsDelivery === baseDelivery || theirsDelivery === null) return setDeliveryPlace(merged, null);
    } else if (entries.some((one) => one.id === mineDelivery)) {
      return setDeliveryPlace(merged, mineDelivery);
    } else if (theirsDelivery === baseDelivery) {
      // The one she picked was removed on the other phone: her unmark of the old one still stands.
      return setDeliveryPlace(merged, null);
    }
  }
  return merged.entries.filter((one) => one.delivery === true).length > 1 ? setDeliveryPlace(merged, theirsDelivery) : merged;
}
/**
 * The list as she's changing it, kept on this phone until it's saved, with the record it's for (`to`) and the list it
 * started from (`base`), both fixed by her first change. It's only ever saved to that record, by `contactRoute`.
 */
export interface PeopleDraft { generation: number; to: ContactDestination; base: People; people: People }
export const peopleDestination = (bootstrap: Pick<Bootstrap, "contacts" | "care_contacts"> | null | undefined) => peopleOn(bootstrap) ? contactDestination(bootstrap) : null;
/**
 * A draft is only ever shown on the record it was started for: once that isn't where she saves (she left the family, or
 * a different one), what it holds is someone else's, so it's neither shown nor saved, and the next change starts again.
 */
export const draftHere = (draft: PeopleDraft | null | undefined, bootstrap: (Holding & Pick<Bootstrap, "generation">) | null | undefined): draft is PeopleDraft => {
  const now = contactDestination(bootstrap);
  return !!draft && draft.generation === bootstrap?.generation && !!now && sameRecord(now, draft.to) && mayHold(bootstrap, draft.to.space_id, draft.to.space_generation);
};
/**
 * Only into the account generation that started it, only while it differs from where it started, and only while she may
 * hold it (`mayHold`, with its family generation). One for a family she's still a parent of waits even while it isn't
 * where she saves (a 069 revert gives her own record back), unshown and unsent (`draftHere`).
 */
export function withPeopleDraft(state: DeviceState, draft: PeopleDraft | null, generation: number): DeviceState {
  if (state.bootstrap?.generation !== generation) return state;
  const { peopleDraft: _, ...rest } = state;
  const allowed = !accessConfirmed(state.bootstrap) || mayHold(state.bootstrap, draft?.to.space_id, draft?.to.space_generation);
  return draft && draft.generation === generation && allowed && !samePeople(draft.base, draft.people)
    ? { ...rest, peopleDraft: draft } : rest;
}

export type DoctorField = "name" | "phone" | "after_hours_phone";
/**
 * Her edit of one baby's doctor: only the boxes she typed in, each with the saved value she typed over. A box she didn't
 * touch always shows, and sends, the newest saved value, so a name-only edit can't send an older number back.
 */
export type DoctorEdit = Partial<Record<DoctorField, { value: string; over: string }>>;
/**
 * Unfinished edits to one baby's doctor, kept on this phone per baby until saved or discarded.
 * Stamped with account generation (`generation`) and the baby's space (`space_id` null for personal, or the family id
 * and `space_generation`), so it's only ever shown for that baby in that space and purged on family loss (`mayHold`).
 */
export interface DoctorDraft {
  generation: number;
  space_id: string | null;
  space_generation?: number;
  edits: DoctorEdit;
}
export const hasDoctorEdit = (edit: DoctorEdit | undefined) => !!edit && (edit.name !== undefined || edit.phone !== undefined || edit.after_hours_phone !== undefined);
/** Where a baby's doctor draft belongs: null for personal, or the family space id and generation. */
export function doctorDestination(
  child: Pick<Child, "space_id" | "generation">,
  bootstrap: Partial<Pick<Bootstrap, "spaces" | "personal_space_id">> | null | undefined,
): { space_id: string | null; space_generation?: number } {
  const space = child.space_id;
  if (!space || space === bootstrap?.personal_space_id || bootstrap?.spaces?.some((one) => one.id === space && one.kind === "personal")) {
    return { space_id: null };
  }
  const generation = child.generation ?? spaceGeneration(bootstrap, space);
  return { space_id: space, ...(generation !== undefined ? { space_generation: generation } : {}) };
}
/** Whether a persisted doctor draft still belongs to this baby in this space and generation. */
export function doctorDraftHere(
  draft: DoctorDraft | null | undefined,
  child: Pick<Child, "space_id" | "generation"> | null | undefined,
  bootstrap: Partial<Pick<Bootstrap, "spaces" | "active" | "personal_space_id" | "generation">> | null | undefined,
): draft is DoctorDraft {
  if (!draft || !child || !hasDoctorEdit(draft.edits)) return false;
  if (bootstrap?.generation !== undefined && draft.generation !== bootstrap.generation) return false;
  if (!canChangeBaby(bootstrap, child) || !mayHold(bootstrap, draft.space_id, draft.space_generation)) return false;
  const now = doctorDestination(child, bootstrap);
  return draft.space_id === now.space_id
    && (draft.space_generation === undefined || now.space_generation === undefined || draft.space_generation === now.space_generation);
}
function doctorDraftKept(
  id: string,
  draft: DoctorDraft | undefined,
  bootstrap: Partial<Pick<Bootstrap, "spaces" | "active" | "personal_space_id" | "generation" | "children">> | null | undefined,
  strict = false,
): boolean {
  if (!draft || !hasDoctorEdit(draft.edits)) return false;
  if (bootstrap?.generation !== undefined && draft.generation !== bootstrap.generation) return false;
  if (!strict && !accessConfirmed(bootstrap ?? undefined)) return true;
  if (!mayHold(bootstrap, draft.space_id, draft.space_generation)) return false;
  if (bootstrap && Array.isArray(bootstrap.children)) {
    const child = bootstrap.children.find((one) => one.id === id);
    return !!child && doctorDraftHere(draft, child, bootstrap);
  }
  return true;
}
/** Persist per-baby doctor drafts only for the account generation that started them, purging on confirmed loss only. */
export function withDoctorDrafts(state: DeviceState, drafts: Record<string, DoctorDraft> | null | undefined, generation: number): DeviceState {
  if (state.bootstrap?.generation !== generation) return state;
  const { doctorDrafts: _, ...rest } = state;
  if (accessConfirmed(state.bootstrap) && state.bootstrap.active === false) return rest;
  const kept = Object.fromEntries(
    Object.entries(drafts ?? {}).filter(([id, draft]) => draft.generation === generation && doctorDraftKept(id, draft, state.bootstrap, false)),
  );
  return Object.keys(kept).length ? { ...rest, doctorDrafts: kept } : rest;
}

/** Anyone not known to be born, since a profile with no dates yet may well be a pregnancy. */
const expecting = (bootstrap: Account, today: Date) => (bootstrap?.children ?? []).some((child) => todayStage(child, today) !== "baby");
const dialable = (contact: CareLine | null | undefined): contact is CareLine => !!(contact?.phone || contact?.after_hours_phone);

/** Where she plans to deliver only matters until the baby's here. Saved, it stays editable in Your details. */
export const deliveryMatters = (bootstrap: Account, today: Date) => !isCaregiver(bootstrap) && (!bootstrap?.children.length || expecting(bootstrap, today));
/** Her own doctor means nothing to the app for someone who's only helping with a baby. */
export const herDoctorMatters = (bootstrap: Account) => !isCaregiver(bootstrap);
/** "Your doctor" on her own. A family's is on her partner's phone too, where "your" would be the wrong person. */
export const herDoctorHeading = (bootstrap: Account) => contactsShared(bootstrap) ? "Pregnancy doctor" : "Your doctor";

/** A baby's doctor, once however many babies share them. */
function babyDoctors(bootstrap: Account) {
  const groups = new Map<string, { names: string[]; contact: CareLine }>();
  for (const child of bootstrap?.children ?? []) {
    const doctor = child.details?.doctor;
    if (!dialable(doctor)) continue;
    // Both numbers: a doctor may have only an after-hours one, and two babies sharing an office line may have different after-hours ones.
    const key = `${numberKey(doctor.phone) ?? ""}:${numberKey(doctor.after_hours_phone) ?? ""}`, found = groups.get(key);
    if (found) found.names.push(babyLabel(child, bootstrap));
    else groups.set(key, { names: [babyLabel(child, bootstrap)], contact: doctor });
  }
  return [...groups.entries()].map(([key, { names, contact }]) => ({ key: `baby:${key}`, heading: `${names.join(" and ")}’s doctor`, names, contact }));
}
const personLine = (person: Person): CallLine =>
  ({ key: `person:${person.id}`, heading: person.name?.trim() ?? "", contact: { name: person.name, phone: person.phone }, ...(person.note ? { note: person.note } : {}), dial: person.call });
/** One number however it's typed: "+1 (671) …" and "671-…" are the same, and an extension makes another. */
function numberKey(phone: string | null | undefined) {
  const url = dialUrl(phone), extension = url && /(?:x|ext\.?|extension|#|,+)\s*([0-9]+)$/i.exec(plainPhone(phone!))?.[1];
  return url && `${url.replace(/^tel:\+?(?:1(?=\d{10}$))?/, "")}${extension ? `x${extension}` : ""}`;
}
const nameWords = (name: string | null | undefined) => (name ?? "").toLowerCase().replace(/[’']s\b/g, "").match(/[\p{L}\p{N}]+/gu) ?? [];
const says = (words: string[], name: string) => { const wanted = nameWords(name); return !!wanted.length && wanted.every((word) => words.includes(word)); };
/**
 * A baby's doctor who's also someone to call is listed once, in that person's place and with their words, saying whose
 * doctor it is and with the after-hours number. It takes the same office number and the same name: a clinic's line or
 * someone else there stays its own entry. Any other doctor follows, so no number or name on Help is ever lost.
 */
function withBabyDoctors(people: CallLine[], doctors: ReturnType<typeof babyDoctors>): CallLine[] {
  const lines = [...people], taken = new Set<number>();
  const rest = doctors.filter(({ heading, names, contact }) => {
    const office = numberKey(contact.phone), doctor = contact.name?.trim(),
      named = (line: CallLine) => names.every((name) => says(nameWords(line.heading), name)),
      at = lines.findIndex((line, index) => !taken.has(index) && line.dial !== false && !!office && numberKey(line.contact.phone) === office
        && (!line.heading || !doctor || named(line) || says(nameWords(line.heading), doctor) || says(nameWords(doctor), line.heading)));
    if (at < 0) return true;
    taken.add(at);
    const line = lines[at]!, late = numberKey(contact.after_hours_phone),
      listed = people.some((one) => one.dial !== false && !!late && numberKey(one.contact.phone) === late);
    lines[at] = {
      ...line,
      heading: !line.heading ? heading : named(line) ? line.heading : `${line.heading}, ${heading}`,
      // The button has the doctor's own name, whatever she called the entry.
      contact: { ...line.contact, ...(doctor ? { name: doctor } : {}), ...(late && !listed ? { after_hours_phone: contact.after_hours_phone } : {}) },
    };
    return false;
  });
  return [...lines, ...rest.map(({ key, heading, contact }) => ({ key, heading, contact }))];
}
/** Her and her family's numbers on Help, under the ones everyone gets: the people to call in their order, then the babies' doctors. */
export function callLines(bootstrap: Account, today: Date): CallLine[] {
  if (!contactsOn(bootstrap)) return [];
  const people = savedPeople(bootstrap);
  if (people) return withBabyDoctors(people.entries.map(personLine), babyDoctors(bootstrap));
  const mine = savedContacts(bootstrap);
  return [
    ...(dialable(mine?.doctor) ? [{ key: "doctor", heading: herDoctorHeading(bootstrap), contact: mine.doctor }] : []),
    ...babyDoctors(bootstrap).map(({ key, heading, contact }) => ({ key, heading, contact })),
    ...(dialable(mine?.delivery) && deliveryMatters(bootstrap, today) ? [{ key: "delivery", heading: "Where you plan to deliver", contact: mine.delivery }] : []),
  ];
}
/** The contraction timer's one number before #905's API. */
export const deliveryLine = (bootstrap: Account): CallLine | null => {
  const delivery = savedContacts(bootstrap)?.delivery;
  return dialable(delivery) ? { key: "delivery", heading: "Where you plan to deliver", contact: delivery } : null;
};
/** Who the contraction call sheet shows: the people she chose, in her order, or before #905's API where she plans to deliver. */
export function callSheetLines(bootstrap: Account, today: Date): CallLine[] {
  const people = savedPeople(bootstrap);
  if (!people) return callLines(bootstrap, today).filter((line) => line.key === "delivery");
  return people.call_sheet.flatMap((id) => people.entries.filter((one) => one.id === id).map(personLine));
}
/** She can change the people to call: an API that keeps them, and someone they mean something to (not only a caregiver). */
export const peopleEditable = (bootstrap: Account) => {
  const people = savedPeople(bootstrap);
  return !!people && (herDoctorMatters(bootstrap) || people.entries.length > 0);
};
/** A baby's doctor with a number to call, kept on the baby (`details.doctor`), where the fever line and caregivers read it. */
export const babyDoctorSaved = (child: Pick<Child, "details">) => !!dialUrl(child.details?.doctor?.phone);
/** A baby's doctor Help can call: the office or the after-hours number. A name alone still asks for one (#909 Q7). */
export const babyDoctorListed = (child: Pick<Child, "details">) =>
  !!(dialUrl(child.details?.doctor?.phone) || dialUrl(child.details?.doctor?.after_hours_phone));
/** Where she plans to deliver is on the list, by name: the marked entry (or the migrated legacy entry). A number isn't needed, since it may have no call button. */
export const deliveryListed = (bootstrap: Pick<Bootstrap, "contacts" | "care_contacts"> | null | undefined) => {
  const people = savedPeople(bootstrap), id = people && deliveryId(people);
  return !!id && !!people!.entries.find((one) => one.id === id)?.name?.trim();
};
/** The timer's one pinned button: the first person on the call sheet, when they have a number to dial and a call button. */
export function pinnedCall(sheet: CallLine[]): CallLine | null {
  const first = sheet[0];
  return first && first.dial !== false && dialUrl(first.contact.phone) ? first : null;
}
/**
 * The one thing worth adding next, as a single quiet line, opening People to call: the list while it's empty, and once a
 * baby's here, their doctor (their card at the top) until one is saved. Nothing to a caregiver, and
 * nothing before the API keeps a list, since People to call is the only place to add either.
 */
export function nextContactPrompt(bootstrap: Account, today: Date, canChange: (child: Child) => boolean): ContactPrompt | null {
  if (!peopleEditable(bootstrap) || isCaregiver(bootstrap)) return null;
  const people = savedPeople(bootstrap)!,
    baby = bootstrap!.children.filter(canChange).find((child) => trackerStage(child, today) === "born" && !babyDoctorListed(child));
  if (baby) return { title: `Add ${babyLabel(baby, bootstrap)}’s doctor`, child: baby.id };
  return people.entries.length ? null : { title: "Add people to call" };
}
/** One button on the fever line: what it says, and the number it dials. */
export interface FeverDial { label: string; phone: string }
/**
 * The numbers the fever line calls: the doctor of the baby the reading belongs to, and never the parent's own or the
 * people to call. Their after-hours or emergency number comes first when there's one, then the office, each said (#893);
 * an API that doesn't keep the after-hours number yet has only the office's. The reading already qualified on the
 * family's calendar (`feverCall`), so nothing here asks the phone's clock whether the baby is born. Help has every
 * number when the baby has none saved.
 */
export function feverCallNumber(child: Pick<Child, "name" | "space_id" | "details"> | null | undefined, bootstrap: Parameters<typeof babyLabel>[1]): { heading: string; dials: FeverDial[] } | null {
  // Built from this baby's own contact, not Help's list, which merges babies who share a number under one name.
  const doctor = child?.details?.doctor, late = dialUrl(doctor?.after_hours_phone) ? doctor!.after_hours_phone! : null,
    office = dialUrl(doctor?.phone) ? doctor!.phone! : null,
    dials = [...(late ? [{ label: afterHoursLabel(late), phone: late }] : []), ...(office ? [{ label: callLabel(doctor!, !!late), phone: office }] : [])];
  return child && dials.length ? { heading: `${babyLabel(child, bootstrap)}’s doctor`, dials } : null;
}
/** Who a summary's page is for: the baby's doctor once they're here, and before that hers. A caregiver has only the baby's. */
export function summaryDoctor(child: Pick<Child, "birth_date" | "details"> | null, bootstrap: Account, today = new Date()): CareContact | null {
  if (!contactsOn(bootstrap)) return null;
  const doctor = todayStage({ birth_date: child?.birth_date, due_date: null }, today) === "baby" || isCaregiver(bootstrap) ? child?.details?.doctor : savedContacts(bootstrap)?.doctor;
  return doctor?.name || doctor?.phone ? doctor : null;
}
export const contactWords = ({ name, phone }: CareContact) => [name, phone].filter(Boolean).join(" · ");
