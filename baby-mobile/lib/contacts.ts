import type { Bootstrap, CareContact, CareContacts, CareContactsChange, CareLine, Child, DeviceState } from "./models";
import { babyLabel, isCaregiver } from "./spaces";
import { todayStage, trackerStage } from "./timing";

type Account = Pick<Bootstrap, "contacts" | "care_contacts" | "children" | "spaces" | "personal_space_id"> | null | undefined;
export interface CallLine { key: string; heading: string; contact: CareLine }
export interface ContactPrompt { title: string; child?: string; open?: "doctor" | "delivery" }

/** Only an API that keeps them says it has them. Older ones drop them, so until then nothing here is asked for or shown. */
export const contactsOn = (bootstrap: Pick<Bootstrap, "contacts"> | null | undefined) => !!bootstrap?.contacts;
/** An API that keeps an after-hours number, and takes saves only at /care-contacts. */
export const afterHoursOn = (bootstrap: Pick<Bootstrap, "contacts" | "care_contacts"> | null | undefined) => contactsOn(bootstrap) && !!bootstrap?.care_contacts;
/** These are her family's, read and saved by its parents. */
export const contactsShared = (bootstrap: Pick<Bootstrap, "contacts" | "care_contacts"> | null | undefined) => afterHoursOn(bootstrap) && !!bootstrap?.care_contacts?.shared;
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
export interface ContactDestination { kind: "family" | "personal"; space_id: string | null; epoch: string | null; revision: number | null; seed?: string }
/** The one place that says where a save from this phone goes now. Null while the API doesn't keep contacts. */
export function contactDestination(bootstrap: Pick<Bootstrap, "contacts" | "care_contacts"> | null | undefined): ContactDestination | null {
  if (!contactsOn(bootstrap)) return null;
  const care = bootstrap!.care_contacts;
  if (!care) return { kind: "personal", space_id: null, epoch: null, revision: null };
  return { kind: care.space_id ? "family" : "personal", space_id: care.space_id ?? null, epoch: care.epoch ?? null, revision: care.revision, ...(care.seed ? { seed: care.seed } : {}) };
}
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
  if (!now || now.kind !== typedFor.kind || now.space_id !== typedFor.space_id) return { via: "stranded" };
  if (typedFor.revision === null) return now.revision === null ? { via: "older" } : { via: "stale", now };
  return now.revision === null ? { via: "stranded" } : { via: "care", to: typedFor };
}
/** How the older save names the record a draft was typed for (`X-Baby-Contacts-Destination`): a family's id, or `personal`. */
export const destinationHeader = (typedFor: ContactDestination) => typedFor.kind === "family" && typedFor.space_id ? typedFor.space_id : "personal";
/** Only into the account generation that typed it, so a late write can't bring it back after her data was cleared. */
export function withContactDraft(state: DeviceState, draft: ContactDraft | null, generation: number): DeviceState {
  if (state.bootstrap?.generation !== generation) return state;
  const { contactDraft: _, ...rest } = state;
  return draft && Object.keys(draft.edits).length ? { ...rest, contactDraft: draft } : rest;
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
  const groups = new Map<string, { names: string[]; contact: CareContact }>();
  for (const child of bootstrap?.children ?? []) {
    const doctor = child.details?.doctor;
    if (!dialable(doctor)) continue;
    const key = digitsIn(doctor.phone!), found = groups.get(key);
    if (found) found.names.push(babyLabel(child, bootstrap));
    else groups.set(key, { names: [babyLabel(child, bootstrap)], contact: doctor });
  }
  return [...groups.entries()].map(([key, { names, contact }]) => ({ key: `baby:${key}`, heading: `${names.join(" and ")}’s doctor`, contact }));
}
/** Her and her family's numbers on Help, under the ones everyone gets. */
export function callLines(bootstrap: Account, today: Date): CallLine[] {
  if (!contactsOn(bootstrap)) return [];
  const mine = savedContacts(bootstrap);
  return [
    ...(dialable(mine?.doctor) ? [{ key: "doctor", heading: herDoctorHeading(bootstrap), contact: mine.doctor }] : []),
    ...babyDoctors(bootstrap),
    ...(dialable(mine?.delivery) && deliveryMatters(bootstrap, today) ? [{ key: "delivery", heading: "Where you plan to deliver", contact: mine.delivery }] : []),
  ];
}
/** The contraction timer's one number. */
export const deliveryLine = (bootstrap: Account): CallLine | null => {
  const delivery = savedContacts(bootstrap)?.delivery;
  return dialable(delivery) ? { key: "delivery", heading: "Where you plan to deliver", contact: delivery } : null;
};
/**
 * The one thing worth adding next, as a single quiet line. Whoever's expecting starts with her own doctor, and once a baby's
 * here, theirs. Nothing to a caregiver about a baby they can't change.
 */
export function nextContactPrompt(bootstrap: Account, today: Date, canChange: (child: Child) => boolean): ContactPrompt | null {
  if (!contactsOn(bootstrap) || isCaregiver(bootstrap)) return null;
  const mine = savedContacts(bootstrap)!, babies = bootstrap!.children.filter(canChange),
    baby = babies.find((child) => trackerStage(child, today) === "born" && !child.details?.doctor?.phone),
    doctor = !mine.doctor?.phone ? { title: herDoctorHeading(bootstrap) === "Your doctor" ? "Add your doctor’s number" : "Add the pregnancy doctor’s number", open: "doctor" as const } : null,
    delivery = deliveryMatters(bootstrap, today) && !mine.delivery?.phone ? { title: "Add where you plan to deliver", open: "delivery" as const } : null,
    babyPrompt = baby ? { title: `Add ${babyLabel(baby, bootstrap)}’s doctor`, child: baby.id } : null;
  return expecting(bootstrap, today) || !babies.length ? doctor ?? delivery ?? babyPrompt : babyPrompt ?? doctor;
}
/** Who a summary's page is for: the baby's doctor once they're here, and before that hers. A caregiver has only the baby's. */
export function summaryDoctor(child: Pick<Child, "birth_date" | "details"> | null, bootstrap: Account, today = new Date()): CareContact | null {
  if (!contactsOn(bootstrap)) return null;
  const doctor = todayStage({ birth_date: child?.birth_date, due_date: null }, today) === "baby" || isCaregiver(bootstrap) ? child?.details?.doctor : savedContacts(bootstrap)?.doctor;
  return doctor?.name || doctor?.phone ? doctor : null;
}
export const contactWords = ({ name, phone }: CareContact) => [name, phone].filter(Boolean).join(" · ");
