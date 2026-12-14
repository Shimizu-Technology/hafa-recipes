import type { BabyRecord, Bootstrap, Child, RecordData, RecordWrite } from "./models";
import { babyLabel, canChangeBaby, familySpaces, generationOf, spacesLive } from "./spaces";

/**
 * The First week list is an ordinary checklist routine for one baby, started only when a parent chooses it. Nothing in it
 * is scheduled, reminded or medical: it's the paperwork and plans around coming home. Its items' ids are `week:<key>`,
 * kept as they are by the API, so a line she changes is still that line on every phone.
 */
export const firstWeekTitle = "First week";
export const starterWeek: [key: string, label: string][] = [
  ["appointment", "Confirm the first baby checkup date and time with the clinic"],
  ["calendar", "Add the confirmed visit to Calendar"],
  ["papers", "Keep the discharge papers in one place"],
  ["questions", "Write down questions for the first visit"],
  ["screening", "Ask how newborn screening results will reach you"],
  ["visitors", "Agree on a visitor plan"],
];
export type WeekItem = NonNullable<RecordData["items"]>[number];
export const weekItemId = (key: string) => `week:${key}`;
export const starterItems = (): WeekItem[] => starterWeek.map(([key, label]) => ({ id: weekItemId(key), label, done: false }));

export const isFirstWeek = (record: BabyRecord) => record.kind === "routine" && record.data.routine_type === "checklist" &&
  ((record.data.items ?? []).some((item) => item.id.startsWith("week:")) || record.title === firstWeekTitle);
/** This baby's list, newest by creation day and time, independent of pending edits. Records include what's still queued on this phone, so offline it's found too. */
export const findFirstWeek = (records: BabyRecord[], childId: string) =>
  records.filter((record) => record.child_id === childId && isFirstWeek(record)).sort((a, b) => Date.parse(b.occurred_at) - Date.parse(a.occurred_at) || b.id.localeCompare(a.id))[0];

/** Babies a list can be started for: ones this account parents. A caregiver ticks a list a parent started. */
export const startableBabies = (bootstrap: Bootstrap | null | undefined) =>
  (bootstrap?.children ?? []).filter((child) => canChangeBaby(bootstrap, child));

/** Where a list for this baby goes, read from what the phone holds now. Null if the baby or the parent's place is gone. */
export function weekTarget(bootstrap: Bootstrap | null | undefined, childId: string, seen?: { space_id?: string; generation?: number }) {
  const child = bootstrap?.children.find((one) => one.id === childId);
  if (!bootstrap || !child || !canChangeBaby(bootstrap, child)) return null;
  const space = spacesLive(bootstrap) ? child.space_id ?? bootstrap.personal_space_id : undefined,
    generation = generationOf(bootstrap, space) ?? bootstrap.generation;
  // What the sheet showed her has to be where it still goes, or she agreed to another audience.
  if (seen && (seen.space_id !== space || seen.generation !== generation)) return null;
  return { child, space_id: space, generation };
}

/** Who sees it, said before she saves: a family's caregivers see and change routines too. */
export function audienceLine(bootstrap: Bootstrap | null | undefined, child: Pick<Child, "space_id">) {
  const family = familySpaces(bootstrap).find((space) => space.id === child.space_id);
  return family
    ? "Shared with your family. Parents and caregivers can see it, tick items off and edit it."
    : "Only you can see it. If you invite family later, this baby’s lists can be shared with them.";
}
export const forLine = (child: Child, bootstrap: Bootstrap | null | undefined) => `For ${babyLabel(child, bootstrap)}`;

/** The lines she kept, trimmed, with empty ones left out. */
export const keptItems = (items: WeekItem[]) =>
  items.map((item) => ({ ...item, label: item.label.trim().slice(0, 500) })).filter((item) => item.label);

export function weekRecord(target: NonNullable<ReturnType<typeof weekTarget>>, items: WeekItem[], id: string, now: Date): RecordWrite {
  return { id, kind: "routine", title: firstWeekTitle, body: "", child_id: target.child.id, occurred_at: now.toISOString(),
    ...(target.space_id ? { space_id: target.space_id, generation: target.generation } : {}),
    data: { routine_type: "checklist", items: keptItems(items), enabled: false, repeat: "none" } };
}

export function doneLine(record: BabyRecord) {
  const items = record.data.items ?? [], done = items.filter((item) => item.done).length;
  if (!items.length) return "Nothing on the list yet";
  return done === items.length ? `All ${items.length} done` : `${done} of ${items.length} done`;
}
