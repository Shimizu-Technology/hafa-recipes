import type { Fence } from "./api";
import type { Bootstrap, BabySpace, Child, DeviceState, EditorDraft, Kind, RecordData, RecordWrite } from "./models";
import { trackerFor, trackersFor, type Stage } from "./trackers";

/** The API listed this account's spaces, which it only does with the family stack on. */
export const spacesLive = (bootstrap?: Pick<Bootstrap, "spaces"> | null) => !!bootstrap?.spaces?.length;
/**
 * Whether this bootstrap says which spaces she holds: the spaces listed, or an inactive account with its (empty or not)
 * list. Anything else is unknown, and unknown is never loss. Everything that drops data for a lost space asks this first.
 */
export function accessConfirmed(bootstrap: Pick<Bootstrap, "active" | "spaces"> | undefined) {
  return spacesLive(bootstrap) || (bootstrap?.active === false && Array.isArray(bootstrap.spaces));
}
export const familySpaces = (bootstrap?: Pick<Bootstrap, "spaces"> | null): BabySpace[] => (bootstrap?.spaces ?? []).filter((space) => space.kind === "family");
/** Whether to offer Family at all. Someone already in one keeps it, whatever the rehearsal's list says. */
export const familyOpen = (bootstrap?: Pick<Bootstrap, "spaces" | "family_available"> | null) =>
  spacesLive(bootstrap) && (bootstrap?.family_available !== false || !!familySpaces(bootstrap).length);
/**
 * What a screen's data depends on: which families, in what role, and at what generation. The personal space is left out,
 * so the flag turning on doesn't remount an open editor, and so is the access version, which also moves when a file is taken off a record.
 */
export const accessKey = (bootstrap?: Pick<Bootstrap, "spaces"> | null) =>
  familySpaces(bootstrap).map((space) => `${space.id}:${space.role}:${space.generation}`).sort().join("|");

/** Only ever true with the API's push flag on. Everything to do with reminders hangs off this. */
export const remindersOn = (bootstrap?: Pick<Bootstrap, "reminders"> | null) => !!bootstrap?.reminders?.push;

/** What the API answers for something this phone can't see, and how an older build wrote that down. */
export const unavailableMessage = "This item is no longer available. Keep your local copy or discard this change.";
export const goneBabyMessage = "This baby’s profile was removed.";
export const stuckTapMessage = "This tap couldn’t be added to the feed. It’s safe on this phone.";
/** The space a row lives in. An older build saved no space, and everything was personal then. */
export const spaceOf = (row: { space_id?: string }, personal?: string) => row.space_id ?? personal;
/** A space's own generation. No space, or the API not listing any, means the personal one. A space this account isn't in has none. */
export function generationOf(bootstrap: Pick<Bootstrap, "generation" | "spaces" | "personal_space_id"> | undefined, space?: string | null) {
  if (!bootstrap) return undefined;
  if (!space || !bootstrap.spaces?.length || space === bootstrap.personal_space_id) return bootstrap.generation;
  return bootstrap.spaces?.find((known) => known.id === space)?.generation;
}
/** What a queued change is fenced by. A bare number names no space, which is all the API takes with its flag off. */
export const fenceOf = (m: { generation: number; space_id?: string }): Fence => (m.space_id ? { generation: m.generation, space_id: m.space_id } : m.generation);
/** The same for a row the API sent, which says where it lives. */
export const rowFence = (row: { generation?: number; space_id?: string }, generation: number): Fence =>
  row.space_id && row.generation !== undefined ? { generation: row.generation, space_id: row.space_id } : generation;
/** Mirrors the API's list: what a caregiver may read and write in a family. */
const caregiverKinds = new Set<Kind>(["feeding", "sleep", "diaper", "spit_up", "routine", "event", "contraction", "kick_session", "pumping", "medicine", "temperature", "growth", "milestone", "custom"]);
export const caregiverCanWrite = (kind: Kind) => caregiverKinds.has(kind);
/** A log about her, not the baby. It goes with her, not with the family. */
export const herLog = (record: Pick<RecordWrite, "kind" | "data" | "child_id">) => !record.child_id && trackerFor(record)?.about === "her";
/**
 * Where a new entry goes (section 4.4). Care follows its baby. A journal entry, a log about her, and anything chosen as
 * Just me stay personal. Everything else shared goes to the family when there is one. Nothing with the flag off.
 */
export function spaceForNew(state: Pick<DeviceState, "bootstrap">, record: Pick<RecordWrite, "kind" | "child_id" | "data">) {
  const { bootstrap } = state;
  if (!spacesLive(bootstrap)) return undefined;
  const personal = bootstrap!.personal_space_id!, family = familySpaces(bootstrap)[0];
  if (record.kind === "journal" || record.data.just_me || herLog(record)) return personal;
  if (family?.role === "caregiver" && !caregiverKinds.has(record.kind)) return personal;
  const child = record.child_id ? bootstrap!.children.find((known) => known.id === record.child_id) : undefined;
  return child?.space_id ?? family?.id ?? personal;
}
/** Where a new baby goes: a family's parents add them to the family, and otherwise they're this account's own. */
export function spaceForChild({ bootstrap }: Pick<DeviceState, "bootstrap">) {
  if (!spacesLive(bootstrap)) return undefined;
  const family = familySpaces(bootstrap)[0];
  return family?.role === "parent" ? family.id : bootstrap!.personal_space_id;
}
/** The fence for writing to a space this phone chose. */
export const spaceFence = (bootstrap: Bootstrap, space?: string): Fence =>
  fenceOf({ generation: generationOf(bootstrap, space) ?? bootstrap.generation, space_id: space });
/**
 * Family work on this phone, which an older build mustn't read: it would discard a queued family tap and offer no way
 * back. It refuses a vault of the next version outright, and overwrites nothing.
 */
export function holdsFamilyWork(state: Pick<DeviceState, "bootstrap" | "records" | "outbox" | "heldDrafts">) {
  const personal = state.bootstrap?.personal_space_id, elsewhere = (space?: string) => !!space && space !== personal;
  return !!state.heldDrafts?.length || familySpaces(state.bootstrap).length > 0 || state.records.some((row) => elsewhere(row.space_id)) || state.outbox.some((m) => elsewhere(m.space_id));
}
/** What can be saved to a family if she says so. Care goes with its baby. */
const choosable = new Set<Kind>(["source", "journal", "question", "routine", "event", "collection"]);
/** What a parent writes and chooses for as she writes it: a post, an event, a journal entry or a doctor question (#989). */
const startsWithChoice = new Set<Kind>(["source", "journal", "event", "question"]);
/** Where her new entries start (#989): shared with the family, unless she's set Just me in Settings. An older API says nothing, and that's shared. */
export const startsShared = (bootstrap?: Pick<Bootstrap, "profile"> | null) => bootstrap?.profile?.new_entries_shared !== false;
/**
 * Shared with family, or Just me, as a new entry is written. A new post, event, doctor question or journal entry (a
 * concern and a moment too) starts where her setting says, shared unless she chose Just me. An event, question or journal entry goes with a baby
 * who's only hers, since the API keeps it in its baby's space. A draft from before the family starts private, whatever its
 * kind, since pending work is never published on its own, and she can still choose Shared. Only a parent in a family has
 * anything to choose.
 */
const spaceHeld = (bootstrap: Bootstrap | undefined, space?: string | null, generation?: number) => {
  if (!space || space === bootstrap?.personal_space_id) return true;
  const family = familySpaces(bootstrap).find((one) => one.id === space);
  return !!family && (generation === undefined || family.generation === generation);
};
export function choiceFor(bootstrap: Bootstrap | undefined, draft: Pick<EditorDraft, "kind" | "existing" | "shared" | "space_id"> & { child_id?: string | null; generation?: number; data?: Pick<RecordData, "concern" | "moment"> }) {
  const families = familySpaces(bootstrap);
  const isFamilyDraft = !!draft.space_id && draft.space_id !== bootstrap?.personal_space_id;
  const family = isFamilyDraft
    ? families.find((space) => space.id === draft.space_id && (draft.generation === undefined || space.generation === draft.generation))
    : families[0];
  if (draft.existing || family?.role !== "parent") return null;
  const held = !!draft.space_id,
    personalBaby = (draft.kind === "event" || draft.kind === "journal" || draft.kind === "question") && bootstrap!.children.some((child) => child.id === draft.child_id && child.space_id === bootstrap!.personal_space_id);
  if (held ? !choosable.has(draft.kind) : !startsWithChoice.has(draft.kind)) return null;
  const shared = draft.shared ?? (!held && startsShared(bootstrap) && (draft.kind === "source" || !personalBaby));
  return { shared, space_id: shared ? family.id : bootstrap!.personal_space_id!, just_me: !shared && draft.kind === "source" };
}
/**
 * Where a new draft is going, written down each time it's saved, so erasure and removal can tell whose it is. Its choice
 * moves it, and so does changing to a baby in another space. A late write from an editor opened before a family arrived
 * doesn't know where joining put its draft, so the destination already held wins. Returns null if the draft targets a
 * space or generation the phone no longer holds.
 */
export function stampedDraft(state: Pick<DeviceState, "bootstrap">, held: EditorDraft | undefined, draft: EditorDraft): EditorDraft | null {
  const { bootstrap } = state;
  const confirmed = spacesLive(bootstrap) || (bootstrap?.active === false && Array.isArray(bootstrap.spaces));
  if (!confirmed) return draft;
  // What it was saved with stands until she says otherwise: the form on screen may not have heard it.
  const placed = !draft.existing && held?.space_id ? { ...draft, space_id: held.space_id, generation: held.generation, shared: draft.shared ?? held.shared } : draft;
  if (placed.space_id && !spaceHeld(bootstrap, placed.space_id, placed.generation)) return null;
  if (draft.existing || !spacesLive(bootstrap)) return draft;
  const choice = choiceFor(bootstrap, placed),
    space = choice?.space_id ?? (placed.space_id && (!held || placed.child_id === held.child_id) ? placed.space_id : spaceForNew(state, placed)!);
  if (space && !spaceHeld(bootstrap, space, placed.space_id === space ? placed.generation : undefined)) return null;
  return { ...placed, ...(choice ? { shared: choice.shared } : {}), space_id: space, generation: bootstrap!.spaces!.find((one) => one.id === space)?.generation ?? bootstrap!.generation };
}
type ChoosingBaby = Pick<Bootstrap, "children" | "spaces" | "personal_space_id"> & Partial<Bootstrap>;
type ChoosingDraft = Pick<EditorDraft, "kind" | "existing" | "space_id" | "shared" | "child_id"> & { data?: Pick<RecordData, "concern" | "moment"> };
type SavedRow = { space_id?: string; child_id?: string | null };
/**
 * The babies an entry can be for, since the API refuses a baby from another space. A saved entry stays where it is, and
 * the row knows that better than a draft held from before a move. A new one goes where its choice says, and otherwise
 * follows its baby. A personal journal entry is the one thing that can name a baby in any space.
 */
export function babiesFor(bootstrap: ChoosingBaby, draft: ChoosingDraft, saved?: SavedRow) {
  const { children, personal_space_id: personal } = bootstrap;
  if (!spacesLive(bootstrap)) return children;
  if (draft.existing) {
    const space = saved?.space_id ?? draft.space_id ?? personal;
    return draft.kind === "journal" && space === personal ? children : children.filter((child) => child.space_id === space);
  }
  // A new event's babies are its chosen space's, as its form shows: a Just me event drops a family baby rather than be
  // moved to the family with it (#989).
  const choice = choiceFor(bootstrap as Bootstrap, draft);
  if (!choice || (draft.kind === "journal" && !choice.shared)) return children;
  return children.filter((child) => child.space_id === choice.space_id);
}
/**
 * The baby a draft really goes with. One it can't take isn't shown as chosen, so it isn't sent: a saved entry keeps the
 * baby it has, and a new one has none. A baby this phone hasn't heard of is left for the API to answer.
 */
export function fittingChild(bootstrap: ChoosingBaby, draft: ChoosingDraft, saved?: SavedRow) {
  const { child_id: child } = draft;
  if (!child || !bootstrap.children.some((known) => known.id === child) || babiesFor(bootstrap, draft, saved).some((fits) => fits.id === child)) return child;
  return draft.existing ? saved?.child_id ?? null : null;
}
/** A caregiver can still keep a post or their own log, but it isn't shared, and nothing else on the way there would say so. */
export const caregiverKeeps = (state: Pick<DeviceState, "bootstrap">, draft: Pick<EditorDraft, "kind" | "existing" | "child_id" | "data">) =>
  isCaregiver(state.bootstrap) && !draft.existing && spaceForNew(state, draft) === state.bootstrap!.personal_space_id;
/** A baby's name, and whose it is when this account has both kinds, so two called the same can be told apart. */
export function babyLabel(child: { name: string; space_id?: string }, bootstrap?: Pick<Bootstrap, "children" | "personal_space_id"> | null) {
  const personal = bootstrap?.personal_space_id, spaces = (bootstrap?.children ?? []).map((one) => one.space_id);
  if (!personal || !spaces.includes(personal) || !spaces.some((space) => space && space !== personal)) return child.name;
  return `${child.name} · ${child.space_id === personal ? "Just me" : "Family"}`;
}
/** A route's `child` on a page that shows every baby's too (Journal, Lists, Care logs): Everything, chosen there (#1206). */
export const everyBaby = "all";
type Named = Pick<Child, "name" | "space_id" | "birth_date" | "due_date">;
const sameName = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();
/**
 * A baby's name as `babyLabel` says it, with their date when a sibling in the same place has the same name. Two with the
 * same name and date too can't be told apart by what's on their profiles (#1231): Assign refuses them until one is renamed.
 */
export function datedLabel(child: Named, boot: Pick<Bootstrap, "children" | "personal_space_id">) {
  const label = babyLabel(child, boot);
  if (boot.children.filter(one => one.space_id === child.space_id && sameName(one.name, child.name)).length < 2) return label;
  const date = child.birth_date ? `Born ${child.birth_date}` : child.due_date ? `Due ${child.due_date}` : "No date";
  return `${label} · ${date}`;
}
/**
 * The label wherever one baby is chosen or named, so twins or two babies both called Bo are told apart (#1231, #1206). Two
 * still alike by name and date are numbered by their stable ID, so no two chips or VoiceOver labels are the same.
 */
export function assignmentLabel(child: Named & { id?: string }, boot: Pick<Bootstrap, "children" | "personal_space_id">) {
  const label = datedLabel(child, boot),
    alike = boot.children.filter(one => one.space_id === child.space_id && sameName(datedLabel(one, boot), label));
  if (alike.length < 2 || !child.id) return label;
  return `${label} · Profile ${[...alike].sort((x, y) => x.id.localeCompare(y.id)).findIndex(one => one.id === child.id) + 1}`;
}
/**
 * Family or Just me, on a journal entry or doctor question. Only a family's parents have both to tell apart, so nobody else
 * gets a word about it. A row with no space is from before any family, and stayed personal.
 */
export function visibilityWord(row: { kind: Kind; space_id?: string }, bootstrap?: Pick<Bootstrap, "spaces"> | null) {
  const families = familySpaces(bootstrap);
  if ((row.kind !== "journal" && row.kind !== "question") || families[0]?.role !== "parent") return "";
  return families.some((space) => space.id === row.space_id) ? "Family" : "Just me";
}
/**
 * Whether a diaper in this space can take photos from this account. They're for a family's parents (#977): the API gives a
 * caregiver the log without them and refuses a caregiver's upload, so a caregiver is never offered one. Her own space can.
 */
/**
 * The trackers a baby's page offers at this stage. A caregiver logs the baby's or the pregnancy's care, never the
 * pregnant parent's own weight, blood pressure or vitamins, so on a baby in a family she helps in, those aren't offered.
 */
export const offeredTrackers = (bootstrap: Pick<Bootstrap, "spaces"> | null | undefined, child: { space_id?: string } | null | undefined, stage: Stage) =>
  trackersFor(stage).filter((tracker) => tracker.about !== "her" || familySpaces(bootstrap).find((one) => one.id === child?.space_id)?.role !== "caregiver");
export const addsDiaperPhotos = (bootstrap: Pick<Bootstrap, "spaces"> | null | undefined, space?: string | null) =>
  familySpaces(bootstrap).find((one) => one.id === space)?.role !== "caregiver";
/** Helping in a family, not running it. The API refuses them the rest: this is so she's never offered what it'd refuse. */
export const isCaregiver = (bootstrap?: Pick<Bootstrap, "spaces"> | null) => familySpaces(bootstrap)[0]?.role === "caregiver";
export const canAddBaby = (bootstrap?: Pick<Bootstrap, "spaces"> | null) => !isCaregiver(bootstrap);
/** Changing a profile takes a parent of the space that baby lives in: with spaces listed, one this phone holds as a parent. */
export const canChangeBaby = (bootstrap: Pick<Bootstrap, "spaces"> | null | undefined, child: { space_id?: string }) =>
  !child.space_id || !spacesLive(bootstrap) || ((space) => !!space && (space.kind === "personal" || space.role === "parent"))(bootstrap?.spaces?.find((one) => one.id === child.space_id));
