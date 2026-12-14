import { Alert } from "react-native";
import type { BabyRecord, Bootstrap } from "./models";
import { isLaborRecord } from "./labor-media";
import { babiesFor, babyLabel, familySpaces, isCaregiver, spacesLive } from "./spaces";
import { trackerFor } from "./trackers";

/**
 * No child assigned (#1207): older photos and care entries saved on no baby. With one baby the photo screens still show
 * them (`takesUnassigned`); once there's a sibling nobody can tell whose they are, so they wait here until a parent opens
 * each one and chooses. Nothing is ever given a baby from an old gallery, a copy, a move or a re-share.
 */
export type UnassignedFilter = "all" | "photos" | "care";
export const unassignedFilters: readonly { label: string; value: UnassignedFilter }[] = [
  { label: "All", value: "all" }, { label: "Photos", value: "photos" }, { label: "Care", value: "care" },
];
export const unassignedFilter = (value?: string): UnassignedFilter => value === "photos" || value === "care" ? value : "all";

/** Logs about a baby. Contractions, kicks and her own trackers are about the pregnancy, so they never go to a child. */
const careKinds = new Set<BabyRecord["kind"]>(["feeding", "sleep", "diaper", "pumping", "medicine", "temperature", "growth", "milestone", "custom"]);

export interface UnassignedEntries {
  /** Ones this parent can open and give a baby in their own space, newest first. */
  photos: BabyRecord[];
  care: BabyRecord[];
  /** About the pregnancy or the parent's own visits: they stay hers. */
  maternal: number;
  /** Ones this account can't give a baby: in a family they help in, or with no baby in the entry's own space. */
  restricted: number;
}

const held = (bootstrap: Bootstrap, row: BabyRecord) =>
  !spacesLive(bootstrap) || !row.space_id || row.space_id === bootstrap.personal_space_id || bootstrap.spaces!.some((space) => space.id === row.space_id);

/** About the pregnancy: labor, contractions, kicks, her own trackers, and the papers on a visit with no baby (hers). */
const maternal = (row: BabyRecord) =>
  isLaborRecord(row) || row.kind === "contraction" || row.kind === "kick_session"
  || (row.kind === "event" && !!row.data.attachment_ids?.length) || (row.kind === "custom" && trackerFor(row)?.about === "her");

/** Whether this entry belongs here at all: a photo on any entry, or a care log, on no baby. */
const shown = (row: BabyRecord) => !row.child_id && (careKinds.has(row.kind) || maternal(row)
  || (row.kind === "journal" && !!row.data.attachment_ids?.length));

export function unassignedEntries(bootstrap: Bootstrap | null | undefined, records: readonly BabyRecord[]): UnassignedEntries {
  const result: UnassignedEntries = { photos: [], care: [], maternal: 0, restricted: 0 };
  // Nothing to give them to yet, and a caregiver doesn't decide whose they are.
  if (!bootstrap?.children.length || isCaregiver(bootstrap)) return result;
  const caregiving = new Set(familySpaces(bootstrap).filter((space) => space.role === "caregiver").map((space) => space.id));
  // Access lost: the space is gone from bootstrap, so its rows and their links go too, before sync drops them.
  for (const row of records.filter((one) => shown(one) && held(bootstrap, one))) {
    if (maternal(row)) result.maternal += 1;
    else if ((row.space_id && caregiving.has(row.space_id))
      || !babiesFor(bootstrap, { kind: row.kind, existing: true, space_id: row.space_id, child_id: null }, row).length) result.restricted += 1;
    else (row.data.attachment_ids?.length ? result.photos : result.care).push(row);
  }
  const newest = (a: BabyRecord, b: BabyRecord) => Date.parse(b.occurred_at) - Date.parse(a.occurred_at);
  result.photos.sort(newest);
  result.care.sort(newest);
  return result;
}

export const unassignedCount = (entries: UnassignedEntries) => entries.photos.length + entries.care.length;
/** Settings' line for the row that opens it. */
export const unassignedLine = (count: number) => !count ? "Older photos and care on no baby" : count === 1 ? "1 entry to choose a baby for" : `${count} entries to choose a baby for`;

/** Whether this save gives a baby to an entry saved on none, which asks first. Taking a baby off, or changing it, doesn't. */
export const assigning = (saved: Pick<BabyRecord, "child_id"> | undefined, child: string | null | undefined) => !!saved && !saved.child_id && !!child;

/**
 * Asked before an entry on no baby is saved to one. The entry keeps its ID, its place and who can see it; only whose it is
 * changes, and from then on it counts in that baby's totals and summaries. Cancel saves nothing.
 */
export function confirmAssign(bootstrap: Bootstrap, row: Pick<BabyRecord, "space_id">, child: string): Promise<boolean> {
  const baby = bootstrap.children.find((one) => one.id === child), name = baby ? babyLabel(baby, bootstrap) : "this baby",
    family = familySpaces(bootstrap).some((space) => space.id === row.space_id);
  const stays = spacesLive(bootstrap) ? family ? " It stays shared with your family as it is now." : " It stays Just me." : "";
  return new Promise((resolve) => Alert.alert(`Save this to ${name}?`,
    `It will count in ${name}’s history and summaries.${stays} You can change who it’s for later.`, [
      { text: "Cancel", style: "cancel", onPress: () => resolve(false) },
      { text: `Save to ${name}`, onPress: () => resolve(true) },
    ], { cancelable: true, onDismiss: () => resolve(false) }));
}
