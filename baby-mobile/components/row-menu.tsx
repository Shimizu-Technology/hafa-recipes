import { useRef } from "react";
import { router } from "expo-router";
import { useBaby } from "@/lib/context";
import { messageFor, type BabyRecord } from "@/lib/models";
import { photoCount, waitingFiles } from "../lib/concerns";
import { endSleepWithUndo, smallSpitUp } from "../lib/quick-undo";
import { spitUpRoute } from "../lib/trackers";
import { doctorMark } from "../lib/doctor-line";
import { rowActions, type RowActionId } from "../lib/row-actions";
import { tap, useToast } from "./ui";
import { useDeleteEntry } from "./delete-entry";
import { ItemContextMenu, type ItemAction } from "./item-context-menu";
import { TimelineRow } from "./tracker-day";
import { RecordRow } from "./record-row";

/**
 * A log row's long-press choices, built from `rowActions`, each through the path its own page uses: Tracker's day, the
 * calendar's day, Care logs, Stats' details and Search. A row this phone doesn't hold (a search result read from the
 * API) has no Delete, as on Tracker: Delete reads the phone's own copy.
 */
export function useRowMenu(record: BabyRecord, rows: readonly BabyRecord[], now: Date): ItemAction[] {
  const b = useBaby(), toast = useToast(), busy = useRef(false),
    held = b.records.some((one) => one.id === record.id),
    // The row itself is in the timeline it's read against, so a feed timer only Search read (not held here) still counts
    // as running, while the newer feeds around it still say one was left going.
    timeline = rows.some((one) => one.id === record.id) ? rows : [record, ...rows],
    ids = rowActions(record, { bootstrap: b.state.bootstrap, owner: b.owner, rows: timeline, held, now }),
    // The editor's own Delete: it asks first, then deletes at once with Undo. Null if it can't find or delete the entry.
    deletion = useDeleteEntry(ids.includes("delete") ? record.id : undefined, undefined, () => undefined, undefined, true);
  /** Once at a time, however fast she taps; a failure says why. */
  const once = (work: () => Promise<void>) => () => {
    if (busy.current) return;
    busy.current = true;
    void work().catch((e) => toast(messageFor(e))).finally(() => { busy.current = false; });
  };
  const made: Partial<Record<RowActionId, ItemAction>> = {
    finish_sleep: { id: "finish_sleep", label: "Finish sleep now", systemImage: "stop.circle", icon: "stop-circle-outline", now: true, onPress: once(() => endSleepWithUndo(b, toast, record.id)) },
    edit: { id: "edit", label: "Edit", systemImage: "pencil", icon: "pencil-outline", onPress: () => router.push({ pathname: "/edit", params: { id: record.id, kind: record.kind } }) },
    spit_up_small: { id: "spit_up_small", label: "Small spit-up", systemImage: "plus.circle", icon: "add-circle-outline", now: true, onPress: once(() => smallSpitUp(b, toast, record).then(() => tap("success"))) },
    spit_up_details: { id: "spit_up_details", label: "More details…", systemImage: "square.and.pencil", icon: "create-outline",
      onPress: () => router.push(spitUpRoute(record.child_id ?? undefined, undefined, record.id)) },
    // The editor, with the photo picker opening once it's in (`params.photo`), as the entry's page's Add a photo.
    add_photo: { id: "add_photo", label: photoCount(record, waitingFiles(b.state, record)) ? "Add or remove photos" : "Add a photo", systemImage: "camera", icon: "camera-outline",
      onPress: () => router.push({ pathname: "/edit", params: { id: record.id, kind: record.kind, photo: "1" } }) },
    ...(deletion ? { delete: { id: "delete", label: deletion.title, systemImage: "trash" as const, icon: "trash-outline" as const, destructive: true, onPress: deletion.ask } } : {}),
  };
  const spitUp = ids.filter((id) => id.startsWith("spit_up_")).map((id) => made[id]!);
  return ids.flatMap((id): ItemAction[] => {
    if (id === "spit_up_small" || id === "spit_up_details")
      return id === spitUp[0]?.id ? [{ id: "spit_up", label: "Spit up after this", systemImage: "drop", icon: "water-outline", onPress: () => undefined, actions: spitUp }] : [];
    return made[id] ? [made[id]!] : [];
  });
}

/** A Tracker Day row with its long-press menu. */
export function TrackerLogRow(props: Omit<Parameters<typeof TimelineRow>[0], "wrap" | "mark"> & { rows: readonly BabyRecord[] }) {
  const b = useBaby(), actions = useRowMenu(props.record, props.rows, props.now);
  return <TimelineRow {...props} mark={doctorMark(props.record, b.state.bootstrap, b.records)} wrap={(row, href, title) => <ItemContextMenu href={href} title={title} actions={actions}>{row}</ItemContextMenu>} />;
}

/** A list's log row (Care logs, Stats' details, Search) with the same long-press menu. Anything with none taps as before. */
export function RecordMenuRow({ rows, ...props }: Parameters<typeof RecordRow>[0] & { rows?: readonly BabyRecord[] }) {
  const b = useBaby(), actions = useRowMenu(props.record, rows ?? b.records, props.now ?? new Date());
  return <RecordRow {...props} menu={actions.length ? (row, href, title) => <ItemContextMenu href={href} title={title} actions={actions}>{row}</ItemContextMenu> : undefined} />;
}
