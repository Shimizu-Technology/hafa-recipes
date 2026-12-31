import type { IconName } from "../components/ui";
import { atLeastMonthsOld, olderCareChild } from "./child-home";
import type { BabyRecord, Child, ChildDetails, Kind } from "./models";

export type Stage = "expecting" | "born";
export interface Tracker {
  id: string;
  label: string;
  icon: IconName;
  /** How it's saved: its kind, and for a `custom` entry the label that tells it apart, as a shot's does. */
  kind: Kind;
  dataLabel?: string;
  /** Where it starts switched on, per EXACT_PLAN section 16. Someone can always override that. */
  defaultOn: readonly Stage[];
  /** Where it's offered at all, on or off. */
  offeredIn: readonly Stage[];
  /** A log about her isn't about the baby, so it has no `child_id`. */
  about: "baby" | "her";
  /** Where Add and "Buttons & cards" list it, when that isn't who it's about. Pumping is hers to do, and still logged for the baby. */
  listed?: "her";
  /** What tapping it reaches: its `TrackerPanel`, a panel inside `QuickLog`, or its own screen. */
  opens: "panel" | "quick-log" | "/kicks" | "/contractions" | "/well-visits" | "/milestones";
  /** A line for where it's listed with room to say what it does. */
  detail?: string;
  /**
   * Left out of Add (Batch D): Add's Note is the one place to write, and Custom is switched on in "Buttons & cards". Note leaves
   * "Buttons & cards" too, except while it's on, so its tile can still go. Once on, its tile works on Today and Tracker.
   */
  retired?: "add" | "both";
  /** With the main ones in Add even while it has no button on Today: what she needs in a hurry isn't under Save. */
  urgent?: true;
}

const born: readonly Stage[] = ["born"], expecting: readonly Stage[] = ["expecting"], both: readonly Stage[] = ["expecting", "born"], none: readonly Stage[] = [];

/** Every tracker in the app, the one list that Add and "Buttons & cards" read. Its words are labels, with no reading of anything logged. */
export const trackers: readonly Tracker[] = [
  { id: "breast", label: "Breastfeed", icon: "care:mother-nurse", kind: "feeding", defaultOn: born, offeredIn: both, about: "baby", opens: "quick-log", detail: "Choose left, right or both. A tap saves it." },
  { id: "bottle", label: "Bottle", icon: "care:baby-bottle-outline", kind: "feeding", defaultOn: born, offeredIn: both, about: "baby", opens: "quick-log", detail: "Choose an amount and breast milk or formula. A tap saves it." },
  { id: "diaper", label: "Diaper", icon: "care:human-baby-changing-table", kind: "diaper", defaultOn: born, offeredIn: both, about: "baby", opens: "quick-log", detail: "Choose pee, poo, both or dry. A tap saves it." },
  { id: "sleep", label: "Sleep", icon: "moon-outline", kind: "sleep", defaultOn: born, offeredIn: both, about: "baby", opens: "quick-log", detail: "Starts a sleep" },
  { id: "spit_up", label: "Spit-up", icon: "water-outline", kind: "spit_up", defaultOn: born, offeredIn: born, about: "baby", opens: "panel" },
  { id: "kicks", label: "Kick counter", icon: "footsteps-outline", kind: "kick_session", defaultOn: expecting, offeredIn: both, about: "baby", opens: "/kicks", detail: "A tap for each movement, and your history" },
  { id: "contractions", label: "Contraction timer", icon: "pulse-outline", kind: "contraction", defaultOn: expecting, offeredIn: both, about: "baby", opens: "/contractions", detail: "Start, stop, and this session" },
  { id: "pumping", label: "Pumping", icon: "water-outline", kind: "pumping", defaultOn: none, offeredIn: born, about: "baby", listed: "her", opens: "panel" },
  { id: "medicine", label: "Medicine", icon: "bandage-outline", kind: "medicine", defaultOn: none, offeredIn: born, about: "baby", opens: "panel", urgent: true },
  { id: "temperature", label: "Temperature", icon: "thermometer-outline", kind: "temperature", defaultOn: none, offeredIn: born, about: "baby", opens: "panel", urgent: true },
  // On from the birth, so the hospital's measurements and every checkup's land on one chart (#978). Off stays off.
  { id: "growth", label: "Growth", icon: "trending-up-outline", kind: "growth", defaultOn: born, offeredIn: born, about: "baby", opens: "panel" },
  // Its tile opens the Note editor about this baby. Saved Note logs still edit in their own sheet.
  { id: "note", label: "Note", icon: "create-outline", kind: "custom", dataLabel: "Note", defaultOn: none, offeredIn: born, about: "baby", opens: "panel", retired: "both" },
  { id: "custom", label: "Custom", icon: "star-outline", kind: "custom", defaultOn: none, offeredIn: born, about: "baby", opens: "panel", retired: "add" },
  // Hers, on by default until the birth and in Add after it. Blood pressure still matters then.
  { id: "feeling", label: "How I’m feeling", icon: "happy-outline", kind: "custom", dataLabel: "How I'm feeling", defaultOn: expecting, offeredIn: both, about: "her", opens: "panel" },
  { id: "my_weight", label: "My weight", icon: "scale-outline", kind: "custom", dataLabel: "My weight", defaultOn: expecting, offeredIn: both, about: "her", opens: "panel" },
  { id: "blood_pressure", label: "Blood pressure", icon: "heart-outline", kind: "custom", dataLabel: "Blood pressure", defaultOn: expecting, offeredIn: both, about: "her", opens: "panel" },
  { id: "vitamins", label: "My vitamins & medicine", icon: "nutrition-outline", kind: "custom", dataLabel: "Vitamins and medicine", defaultOn: expecting, offeredIn: both, about: "her", opens: "panel" },
  { id: "shot", label: "Shots", icon: "medkit-outline", kind: "custom", dataLabel: "Shot", defaultOn: none, offeredIn: born, about: "baby", opens: "/well-visits", detail: "Suggested visits, and the shots you record" },
  // On from the birth (#988): CDC's list, her own firsts, and their photos. Off stays off.
  { id: "milestone", label: "Milestones", icon: "ribbon-outline", kind: "milestone", defaultOn: born, offeredIn: born, about: "baby", opens: "/milestones", detail: "CDC’s list, your firsts and photos" },
];

/** Things to keep rather than track, for Add, after its Photo and Note. */
export const keepItems: readonly { kind: Kind; label: string; detail: string }[] = [
  { kind: "source", label: "Video or link", detail: "Video, link, screenshot, or document" },
  { kind: "event", label: "Calendar", detail: "A birthday, a class, anything else with a date" },
  { kind: "question", label: "Doctor question", detail: "Bring your questions to the next visit" },
  { kind: "routine", label: "List", detail: "A checklist or a routine you review first" },
];

const unique = (kinds: Kind[]) => [...new Set(kinds)];
/** Every kind a tracker saves. */
export const trackedKinds: readonly Kind[] = unique(trackers.map((tracker) => tracker.kind));
/** The kinds with a `TrackerPanel`, for reading what's been logged. */
export const moreKinds: readonly Kind[] = unique(trackers.filter((tracker) => tracker.opens === "panel").map((tracker) => tracker.kind));

export const trackerById = (id: string) => trackers.find((tracker) => tracker.id === id);
/** Whether Add offers it. */
export const inAdd = (tracker: Tracker) => !tracker.retired;
/** Whether "Buttons & cards", or another day on Tracker, lists it: a retired Note only while it's on. */
export const listedWhileOn = (tracker: Tracker, on: boolean) => tracker.retired !== "both" || on;
/** Which group Add and "Buttons & cards" put it in: "For [baby]" or "For you". */
export const listedFor = (tracker: Tracker) => tracker.listed ?? tracker.about;
export const trackersFor = (stage: Stage) => trackers.filter((tracker) => tracker.offeredIn.includes(stage));
/** The ones with a `TrackerPanel` of their own, for a stage. */
export const panelTrackers = (stage: Stage) => trackersFor(stage).filter((tracker) => tracker.opens === "panel");
export const shotLabel = "Shot";
/** It belongs to the baby's other stage, the way a kick counter does after the birth. Add leaves it out unless it's on. Hers stay either way. */
export const otherStage = (tracker: Tracker, stage: Stage) => tracker.about === "baby" && tracker.defaultOn.length > 0 && !tracker.defaultOn.includes(stage);
/**
 * Where a switch is kept in `details.tracking`. One changed before the birth has its own key, so it ends with that stage:
 * the API can't take a key back out, and a kick counter flipped off and on mustn't still be on after the birth.
 */
export const trackingKey = (id: string, stage: Stage) => (stage === "expecting" ? `expecting_${id}` : id);
/** The tracker a key is about. Other keys in there remember something else, as a suggestion's do. */
export const trackerForKey = (key: string) => trackerById(key.replace(/^expecting_/, ""));
/** A switch wins over age, feeding type, and the stage's defaults. */
export function trackerOn(tracker: Tracker, stage: Stage, details?: ChildDetails | null, older = false) {
  const chosen = details?.tracking?.[trackingKey(tracker.id, stage)];
  if (typeof chosen === "boolean") return chosen;
  if (stage === "born" && older && tracker.opens === "quick-log") return false;
  if (stage === "born" && details?.feeding && tracker.id === "breast") return details.feeding !== "bottle";
  if (stage === "born" && details?.feeding && tracker.id === "bottle") return details.feeding !== "nursing";
  return tracker.defaultOn.includes(stage);
}

export function trackerOnForChild(tracker: Tracker, stage: Stage, child: Child | undefined, today: Date) {
  if (tracker.id === "spit_up" && (!child?.birth_date || atLeastMonthsOld(child, today, 12)))
    return !!child?.birth_date && stage === "born" && child.details?.tracking?.spit_up === true;
  return trackerOn(tracker, stage, child?.details, !!child && olderCareChild(child, today));
}

export const spitUpRoute = (child?: string, day?: string, feed?: string) =>
  ({ pathname: "/edit" as const, params: { kind: "spit_up" as const, child, day, feed } });

const spoken: Record<string, string> = { kicks: "kicks", contractions: "contractions", feeling: "how you’re feeling", my_weight: "your weight", vitamins: "vitamins and medicine" };
/** "kicks, contractions, how you’re feeling and more", for a blank day: what she has a button for, in words. */
export function loggableWords(list: readonly Tracker[]) {
  const names = list.map((tracker) => spoken[tracker.id] ?? tracker.label.toLowerCase());
  if (names.length > 3) return `${names.slice(0, 3).join(", ")} and more`;
  return names.length > 1 ? `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}` : names[0] ?? "";
}

/**
 * Where a tile goes. A form opens in its own sheet over the page (`/log/[tracker]`), for `child` and on `day` when they're
 * given, so the page under it never moves. Note opens the Note editor about `child`, dated now, as Add's Note does. A feed, diaper or sleep opens on Add, and anything else on its own screen.
 */
export const trackerRoute = (tracker: Tracker, { child, day }: { child?: string; day?: string } = {}) =>
  tracker.id === "note" ? { pathname: "/edit" as const, params: { kind: "journal", mode: "note", ...(child ? { child } : {}) } }
  : tracker.id === "spit_up" ? spitUpRoute(child, day)
  : tracker.opens === "panel" ? { pathname: "/log/[tracker]" as const, params: { tracker: tracker.id, ...(child ? { child } : {}), ...(day ? { day } : {}) } }
  : tracker.opens === "quick-log" ? { pathname: "/add" as const, params: { open: tracker.id } } : tracker.opens;

/** Which tracker a saved entry came from. A label nobody listed is one she made up. */
export function trackerFor({ kind, data }: Pick<BabyRecord, "kind" | "data">) {
  if (kind === "feeding") return trackerById(data.method === "bottle" ? "bottle" : "breast");
  if (kind !== "custom") return trackers.find((tracker) => tracker.kind === kind);
  return trackers.find((tracker) => tracker.kind === "custom" && tracker.dataLabel === data.label) ?? trackerById("custom");
}

/**
 * Whose a row is, when that isn't the baby on screen. A log about her has no baby. Nor does one whose baby was removed,
 * since removing a profile keeps its logs: older general feeds, sleep and diapers were never on a baby, so they say nothing.
 */
export function whoseLog(record: Pick<BabyRecord, "kind" | "data" | "child_id">) {
  const tracker = trackerFor(record);
  if (!tracker || record.child_id) return "";
  return tracker.about === "her" ? "For you" : tracker.opens === "quick-log" ? "" : "From a removed profile";
}
