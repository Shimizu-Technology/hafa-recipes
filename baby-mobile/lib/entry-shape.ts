import type { Bootstrap, Child, DeviceState, EditorDraft } from "./models";
import { milestoneInstant } from "./milestones";
import { everyBaby, familySpaces, spaceForNew, stampedDraft } from "./spaces";
import { recordDay } from "./tracker";
import { isTestSlot, testSlot } from "./test-log";

/**
 * The two ways to keep something (Batch D): a Photo (a moment, or a first when First is on) and a Note (a journal entry,
 * a health concern when Worried is on). Both are the journal composer, and both keep `kind: "journal"` while she edits.
 */
export type EntryMode = "photo" | "note";
/** As many photos as the Photo editor takes at once. */
export const photoLimit = 10;
/**
 * Where a new entry's draft is kept. Flipping First never moves it, so no upload is let go (#977). Not `new:photo`: the
 * old Journal photo door keeps its drafts there until D2 retires it. Photos from the birth are kept per baby, so one twin's
 * unfinished draft never opens for the other (#1017); `new:photo-mode:born` is where they were kept before.
 */
export const modeSlot = (mode: EntryMode, born = false, child?: string | null) =>
  mode === "photo" ? (born ? (child ? `new:photo-mode:born:${child}` : "new:photo-mode:born") : "new:photo-mode") : "new:note";
/** The mode a draft was kept in, from its slot alone, so a draft reopened from Journal's list opens as it was written. */
export const slotMode = (slot: string): EntryMode | undefined =>
  slot === "new:photo-mode" || slot === "new:photo-mode:born" || slot.startsWith("new:photo-mode:born:") ? "photo" : slot === "new:note" ? "note" : undefined;
/** A draft kept in a slot shared by every baby, as birth photos were before #1017: it opens only for the baby it's for. */
const keptFor = (drafts: Readonly<Record<string, unknown>>, slot: string, child?: string) =>
  !!drafts[slot] && (!child || (drafts[slot] as { child_id?: string | null }).child_id === child);

/** A baby who's here. A first comes after the birth, and a milestone needs its baby. */
export const isBorn = (child?: Pick<Child, "birth_date"> | null) => !!child?.birth_date;
const babyOf = (bootstrap: Pick<Bootstrap, "children"> | null | undefined, id?: string | null) => (id ? bootstrap?.children.find((child) => child.id === id) : undefined);

/**
 * Who a new entry is About. A photo is the baby's, born or on the way, since a bump photo is the baby's too; it's Me only
 * with no baby at all. A note is about the baby once born, and about her while she's expecting.
 */
export function startingAbout(mode: EntryMode, children: readonly Pick<Child, "id" | "birth_date">[], wanted?: string | null) {
  const baby = children.find((child) => child.id === wanted) ?? children.find(isBorn) ?? children[0];
  return baby && (mode === "photo" || isBorn(baby)) ? baby.id : null;
}

/** First is offered only while About is a born baby. */
export const firstOffered = (bootstrap: Pick<Bootstrap, "children"> | null | undefined, draft: Pick<EditorDraft, "child_id">) => isBorn(babyOf(bootstrap, draft.child_id));

/** First as it stands: on only while she turned it on and About is a born baby. Anything else is a moment. */
export const firstHeld = (bootstrap: Pick<Bootstrap, "children"> | null | undefined, draft: Pick<EditorDraft, "first" | "child_id" | "kind" | "existing">) =>
  !!draft.first && draft.kind === "journal" && !draft.existing && firstOffered(bootstrap, draft);
/**
 * The draft in the shape Save will send it, for choosing which baby it can be for: a first is a milestone, which goes with
 * its baby wherever that baby lives, so a baby who's only hers stays its baby even while the moment would have been shared.
 */
export const savedShape = <T extends Pick<EditorDraft, "first" | "child_id" | "kind" | "existing" | "space_id" | "shared">>(bootstrap: Pick<Bootstrap, "children"> | null | undefined, draft: T): T =>
  firstHeld(bootstrap, draft) ? { ...draft, kind: "milestone", space_id: undefined, shared: undefined } : draft;

/** Why the First row is a line instead of a switch, or why Save can't send a first. Empty when First can be on. */
export function noFirstReason(bootstrap: Pick<Bootstrap, "children"> | null | undefined, draft: Pick<EditorDraft, "child_id">) {
  if (firstOffered(bootstrap, draft)) return "";
  const about = babyOf(bootstrap, draft.child_id), born = bootstrap?.children.find(isBorn);
  if (about) return `Firsts start once ${about.name.trim() || "your baby"} is here`;
  return born ? `Firsts are ${born.name.trim() || "your baby"}’s. Choose them above.` : "Firsts start once your baby is here";
}

/** What Save says beside itself before sending a first. A milestone needs a name, and none is ever made up. */
export function firstProblem(bootstrap: Pick<Bootstrap, "children"> | null | undefined, draft: Pick<EditorDraft, "first" | "child_id" | "title">) {
  if (!draft.first) return "";
  return noFirstReason(bootstrap, draft) || (draft.title.trim() ? "" : "What was the first?");
}

/**
 * The kind and data Save sends. With First on, a new Photo is a first she names: a milestone with no CDC line, its words
 * as the name, kept by its day as every first is, holding its photos and the caregiver choice. Anything else goes as it
 * is. A saved entry never changes kind, since the API never does (`RecordPatch` has no `kind`).
 */
export function settleKind(draft: EditorDraft, timeZone?: string | null): EditorDraft {
  const { first, ...rest } = draft;
  // A milestone always has its baby: with none, it stays the moment it was.
  if (!first || draft.kind !== "journal" || draft.existing || !draft.child_id) return rest;
  const { attachment_ids, caregivers } = draft.data;
  return { ...rest, kind: "milestone", title: draft.title.trim(), body: "", shared: undefined,
    occurred_at: milestoneInstant(recordDay(draft.occurred_at, timeZone), timeZone).toISOString(),
    data: { ...(attachment_ids ? { attachment_ids } : {}), ...(caregivers !== undefined ? { caregivers } : {}) } };
}

/**
 * Where Save puts it. The held draft fences it first, as every save is, so one for a family she's left or a generation the
 * phone no longer holds stops here. Only a kind that changed is placed afresh: with no held draft and no space, it goes
 * where its kind goes (a first with its baby), not where the moment would have gone. Returns null when it can't be saved.
 */
export function placedAtSave(state: Pick<DeviceState, "bootstrap">, held: EditorDraft | undefined, draft: EditorDraft, timeZone?: string | null) {
  const fenced = stampedDraft(state, held, draft);
  if (!fenced) return null;
  const settled = settleKind(fenced, timeZone);
  if (settled.kind === draft.kind) return settled;
  return stampedDraft(state, undefined, { ...settleKind(draft, timeZone), space_id: undefined, generation: undefined });
}

/** Who sees a first, said in the sharing row's place while First is on: care follows the baby. */
export function firstsWhere(state: Pick<DeviceState, "bootstrap">, draft: Pick<EditorDraft, "child_id">) {
  const name = babyOf(state.bootstrap, draft.child_id)?.name.trim() || "your baby",
    family = familySpaces(state.bootstrap)[0]?.id, space = spaceForNew(state, { kind: "milestone", child_id: draft.child_id, data: {} });
  return family && space === family ? `Shared with family, like all of ${name}’s firsts` : `Just me, like all of ${name}’s firsts`;
}

/** Where a diaper begun from a quick log's Add photo & details is kept: one per baby. */
export const diaperDetailsSlot = (child: string) => `new:diaper-details:${child}`;
/** What a route to `/edit` says, as far as choosing its draft goes. */
export interface EditRoute { kind?: string; id?: string; draft?: string; details?: string; from?: string; scope?: string; at?: string; child?: string; startFor?: string; concern?: string; moment?: string; photo?: string; born?: string; mode?: EntryMode; category?: string; done?: string; milestoneForm?: string; feed?: string }
/** Where a route kept its new draft before D2. Those slots still hold what she left in them. */
export const oldSlot = (route: EditRoute) =>
  "new:" + (route.concern ? `concern:${route.child ?? ""}` : route.moment ? (route.born ? "moment:born" : route.photo ? "moment:photos" : "moment") : route.photo ? "photo" : route.kind ?? "journal");
/**
 * Which draft a route opens, and in which mode (D2). Add's old Moment, Journal photo and Health concern tiles, Today's
 * Keep a moment and Milestones' Add a first are retired, but their routes still come from links and older pages: a new
 * one is a Photo (a first, from Add a first) or a Note (a worry, from a concern). A draft already kept in the old slot
 * opens there as it was, so nothing she started is stranded. A plain journal route still opens the journal composer.
 */
export function doorFor(route: EditRoute, drafts: Readonly<Record<string, unknown>>): { slot: string; mode?: EntryMode; first?: true; concern?: true; test?: true; details?: true; milestoneForm?: true } {
  if (route.draft) return isTestSlot(route.draft) ? { slot: route.draft, test: true } : { slot: route.draft, mode: route.mode ?? slotMode(route.draft) };
  if (route.from) return { slot: "book:" + route.from };
  if (route.scope) return { slot: `event:${route.id}:${route.scope}:${route.at}` };
  if (route.kind === "spit_up" && route.child && !route.id) return { slot: `new:spit-up:${route.child}${route.feed ? `:${route.feed}` : ""}` };
  if (route.id) return { slot: "record:" + route.id };
  // The text form resumes only this child's draft, apart from Add a first's Photo and older milestone drafts.
  if (route.kind === "milestone" && route.milestoneForm === "1" && route.child) return { slot: `new:milestone:${route.child}`, milestoneForm: true };
  if (route.mode) return { slot: route.born && keptFor(drafts, "new:photo-mode:born", route.child) ? "new:photo-mode:born" : modeSlot(route.mode, !!route.born, route.child), mode: route.mode };
  // A diaper with its photo and details, from a quick log, keeps one draft per baby apart from Edit's own, so it never
  // takes over another draft or moves to another baby.
  if (route.kind === "diaper" && route.details && route.child) return { slot: diaperDetailsSlot(route.child), details: true };
  // Add → Test keeps one per baby, apart from a visit's and a booking's, so a half-logged test stays that baby's.
  if (route.kind === "event" && route.category === "appointment" && route.done && route.child) return { slot: testSlot(route.child), test: true };
  // Add → Visit keeps its own draft, so a half-made calendar entry never opens as a visit.
  if (route.kind === "event" && route.category === "appointment")
    return { slot: route.startFor && route.startFor !== everyBaby ? `new:visit:${route.startFor}` : "new:visit" };
  const kind = route.kind ?? "journal", old = oldSlot(route),
    retired = kind === "milestone" || (kind === "journal" && !!(route.concern || route.moment || route.photo));
  if (!retired || (old === "new:moment:born" ? keptFor(drafts, old, route.child) : drafts[old])) return { slot: old };
  const mode: EntryMode = route.concern ? "note" : "photo", born = mode === "photo" && !!route.born;
  if (born && keptFor(drafts, "new:photo-mode:born", route.child)) return { slot: "new:photo-mode:born", mode };
  return { slot: modeSlot(mode, born, route.child), mode, ...(kind === "milestone" ? { first: true as const } : {}), ...(route.concern ? { concern: true as const } : {}) };
}

/**
 * A route to write something new from a page that shows one baby (#1206). A new entry starts for that baby (`startFor`); a
 * draft already kept where it opens stays with whoever it's for, since only `child` moves a draft, and this never sets it.
 * Null is Everything, chosen on the page: a new entry starts for no baby, not the one Today shows. Undefined says nothing.
 */
export function writeFor<T extends EditRoute>(route: T, child?: string | null): T {
  return child ? { ...route, startFor: child } : child === null ? { ...route, startFor: everyBaby } : route;
}
