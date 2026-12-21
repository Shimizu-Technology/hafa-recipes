import { useRef, useState, type ReactNode } from "react";
import { Alert } from "react-native";
import * as Crypto from "expo-crypto";
import { useBaby } from "@/lib/context";
import { dayName, occurrenceAt, withoutDate, withoutFuture } from "../lib/events";
import { kindName, kindWord, messageFor, type BabyRecord, type Bootstrap, type LocalFile } from "../lib/models";
import { inheritedFiles } from "../lib/outbox";
import { dayKey, recordDay } from "../lib/tracker";
import { profileToday } from "../lib/timing";
import { useToast } from "@/components/ui";
import { visitNotes, visitQuestions } from "../lib/visits";
import { undoableDelete } from "../lib/quick-care";
import { attachmentTally, concernLabel, isConcern, knownPhoto, waitingFiles } from "../lib/concerns";
import { isMoment, momentLabel } from "../lib/moments";
import { familySpaces } from "../lib/spaces";
import { goesToRecentlyDeleted, keepsPhotosApart, keptPhotosNote } from "../lib/recently-deleted";
import { ActionSheet, type MenuAction } from "./detail-chrome";
import { deleteWithUndo } from "./record-menu";
import { deletable } from "../lib/row-actions";

export { deletable };

/**
 * What a saved entry's Delete says, naming it: "Delete feed", "Delete diaper", "Delete moment". A log's own label
 * isn't used, since it can be anything she typed.
 */
export function deleteTitle(row: BabyRecord) {
  const name = row.kind === "feeding" ? "feed" : isConcern(row) ? "concern" : isMoment(row) ? "moment" : kindWord(row.kind).toLowerCase();
  return `Delete ${name}`;
}

/** What a log is called in its toast: the name it has on its page. */
export const entryName = (row: BabyRecord) => row.data.label ?? (isConcern(row) ? concernLabel : isMoment(row) ? momentLabel : kindName[row.kind]);

/**
 * What goes with an entry, for its delete's question: "8 photos", "photo", "3 files", or nothing. Saved files count, and
 * ones still on their way from this phone (uploading, or added offline). Photos only when every one is known to be an
 * image, a saved one this phone has read and a waiting one by its own type; otherwise they're files.
 */
export function filesGoing(row: BabyRecord, waiting: readonly Pick<LocalFile, "mime_type">[] = []) {
  const saved = row.data.attachment_ids ?? [], n = saved.length + waiting.length,
    photos = saved.every((id) => knownPhoto(id)) && waiting.every((file) => file.mime_type.startsWith("image/"));
  return n ? `${n > 1 ? `${n} ` : ""}${photos ? "photo" : "file"}${n > 1 ? "s" : ""}` : "";
}

/**
 * The delete's question, naming the photos that go with it, so a moment's photos are never a surprise (Leon, Dec 11,
 * after build 75): "Delete this moment and its 8 photos?". Files not all read as photos are counted as files.
 */
export function deleteQuestion(row: BabyRecord, waiting: readonly Pick<LocalFile, "mime_type">[] = []) {
  const going = filesGoing(row, waiting);
  return going ? `Delete this ${isMoment(row) ? "moment" : "entry"} and its ${going}?` : "Delete this entry?";
}

function deletionFiles(row: BabyRecord, bootstrap: Parameters<typeof photosNote>[1], waiting: readonly Pick<LocalFile, "mime_type">[]) {
  const saved = photosNote(row, bootstrap);
  if (!waiting.length || !keepsPhotosApart(bootstrap, row.kind)) return saved;
  return [saved || (undoableDelete(row) ? "" : "This entry is deleted for good."), "Files that haven’t finished uploading may be lost."].filter(Boolean).join(" ");
}

/**
 * What a log's or visit's delete adds about its saved photos (#1241): photos saved only here go to Recently Deleted.
 * Only the files this phone may see count, so a caregiver reads the same words whatever a parent added.
 */
export function photosNote(row: BabyRecord, bootstrap: Pick<Bootstrap, "recently_deleted" | "spaces"> | null | undefined) {
  if (!keepsPhotosApart(bootstrap, row.kind)) return "";
  const { photos, files, attachments } = attachmentTally(row);
  if (files && !photos && !attachments) return "This entry and its files are deleted for good.";
  return keptPhotosNote(row.kind, bootstrap!.recently_deleted!.days, photos + files + attachments, photos,
    familySpaces(bootstrap).some((space) => space.id === row.space_id));
}

/**
 * What the delete's question says under it. At an API that keeps them, a moment, note, concern, question or milestone
 * moves to Recently Deleted for its days, photos and all, and other entries keep only eligible photos; a log
 * says Undo; anything else can't be undone once it syncs.
 */
export function deleteDetail(row: BabyRecord, bootstrap: Pick<Bootstrap, "recently_deleted" | "spaces"> | null | undefined,
  waiting: readonly Pick<LocalFile, "mime_type">[] = []) {
  if (goesToRecentlyDeleted(bootstrap ?? undefined, [row.kind])) {
    const going = filesGoing(row, waiting), days = bootstrap!.recently_deleted!.days;
    return `${going ? `It and its ${going} move` : "It moves"} to Recently Deleted for ${days} days. You can undo this right after.`;
  }
  const photos = deletionFiles(row, bootstrap, waiting);
  if (photos) return undoableDelete(row) ? `${photos} You can undo this right after.` : photos;
  return undoableDelete(row) ? "You can undo this right after." : "This removes the saved entry from your Baby history. This action cannot be undone after syncing.";
}

/** A long-pressed log that couldn't be deleted: it changed here, went, or her place in the family did, since she tapped. */
export const notDeleted = "That entry couldn’t be deleted. Pull down to refresh, then try again.";

/**
 * How many screens to go back once it's deleted: the editor, and the entry's own page too when that's under it, since
 * what it showed is gone. A date taken off a repeating event goes the same way.
 */
export function screensToLeave(state: { index: number; routes: { name: string; params?: object }[] } | undefined, id: string) {
  const below = state?.routes[state.index - 1];
  return below && ["record/[id]", "event/[id]"].includes(below.name) && (below.params as { id?: string } | undefined)?.id === id ? 2 : 1;
}

/**
 * Delete, at the bottom of an entry's editor, as on iPhone (#1054). It always asks first. A log then goes at once with
 * Undo (`deleteWithUndo`); anything else goes as it did from the old menu. A repeating event asks which dates go.
 * `leave` runs once it's gone. Null for an entry she can't delete, or one that isn't saved yet. `known` is the row a list
 * shows (a long press): one this phone doesn't hold, read from the API, is deleted as it was read, and a delete that queues
 * nothing says so, rather than closing as if it went.
 */
export function useDeleteEntry(id: string | undefined, at: string | undefined, leave: () => void, guard?: {
  /** The page's own in-flight guard, so a save and a delete never run together. */
  run: (work: () => Promise<void>) => Promise<void>;
  /** Something is already on its way: Delete doesn't ask. */
  busy: () => boolean;
}, known?: BabyRecord): { title: string; ask: () => void; sheet: ReactNode } | null {
  const b = useBaby(), toast = useToast(), [asking, setAsking] = useState(false), going = useRef(false),
    held = id ? b.records.find((one) => one.id === id) : undefined,
    row = held ?? (known && known.id === id && known.kind !== "event" ? known : undefined);
  if (!row || !deletable(b.state.bootstrap, row, b.owner)) return null;
  const stored = row, waiting = waitingFiles(b.state, stored);
  /** Once, however fast she taps, and never with a save; a failure says why in a toast and she stays where she is. */
  async function remove(change: () => Promise<unknown>, message?: string) {
    if (going.current || guard?.busy()) return;
    going.current = true;
    const work = async () => {
      try {
        await change();
        if (message) { toast(message); leave(); }
      } catch (e) { toast(messageFor(e)); }
    };
    try { await (guard ? guard.run(work) : work()); } finally { going.current = false; }
  }
  if (stored.kind !== "event") {
    // What Recently Deleted keeps goes with Undo too, as a log does, and its toast says where it went.
    const bootstrap = (b.latest ? b.latest() : b.state).bootstrap,
      log = undoableDelete(stored) || goesToRecentlyDeleted(bootstrap ?? undefined, [stored.kind]), name = entryName(stored);
    return { title: deleteTitle(stored), sheet: null, ask: () => void (!guard?.busy() && Alert.alert(deleteQuestion(stored, waiting),
      deleteDetail(stored, bootstrap, waiting), [
        { text: "Keep entry", style: "cancel" },
        { text: "Delete entry", style: "destructive", onPress: () => log
          ? remove(async () => {
            if (!(await deleteWithUndo(b, toast, [stored], name, leave, undefined, !held)) && known) throw Error(notDeleted);
          })
          : remove(() => b.queue({ id: Crypto.randomUUID(), generation: b.state.bootstrap!.generation, type: "delete", record: stored }), "Entry removed.") },
      ])) };
  }
  const timezone = b.state.bootstrap!.profile.timezone, today = dayKey(profileToday(new Date(), timezone)),
    shown = occurrenceAt(stored, at), original = shown.original_start,
    date = dayName(recordDay(shown.occurrence_start, shown.all_day ? shown.timezone : timezone), today),
    // Mid-sentence, "Today" reads as "today": "Removes today only."
    inSentence = /^(Today|Tomorrow|Yesterday)\b/.test(date) ? date[0].toLowerCase() + date.slice(1) : date,
    birthRecord = stored.data.birth_record === true, appointment = shown.category === "appointment";
  // Papers still on their way go along, so ending or skipping a date never drops or retires one (#987).
  const save = (record: BabyRecord) => b.queue({ id: Crypto.randomUUID(), generation: b.state.bootstrap!.generation, type: "save", record, files: inheritedFiles(b.state, record.id) }),
    deleteAll = () => b.queue({ id: Crypto.randomUUID(), generation: b.state.bootstrap!.generation, type: "delete", record: stored });
  const kept = deletionFiles(stored, (b.latest ? b.latest() : b.state).bootstrap, waiting), also = kept ? ` ${kept}` : "";
  const fromStart = Date.parse(original) <= Date.parse(stored.occurred_at);
  const scopes: MenuAction[] = [
    { title: "Just this one", icon: "calendar-number-outline", detail: `Removes ${inSentence} only. The other dates stay as they are.`,
      onPress: () => void remove(() => save(withoutDate(stored, original)), `Removed ${inSentence}.`) },
    { title: "All future", icon: "calendar-outline", detail: fromStart ? `Removes every date.${also}` : `Removes ${inSentence} and every date after it. Earlier dates stay as they are.`, destructive: true,
      onPress: () => { const ended = withoutFuture(stored, original); void remove(() => ended ? save(ended) : deleteAll(), ended ? `Removed ${inSentence} and later dates.` : "Event removed."); } },
  ];
  // The birth record never repeats, and deleting it always says its papers go with it (#986). A visit names what's on it.
  const goesWith = filesGoing(stored, waiting);
  const ask = () => guard?.busy() ? undefined : stored.data.recurrence && !birthRecord ? setAsking(true) : Alert.alert(goesWith ? `Delete this event and its ${goesWith}?` : "Delete this event?", (birthRecord ? "This removes the birth record and its hospital papers. What’s written on your baby’s profile stays." : appointment || visitQuestions(b.records, stored.id).length + visitNotes(b.records, stored.id).length > 0 ? "This removes it from your calendar. Its questions and notes stay in your Journal." : "This removes it from your calendar.") + also, [
    { text: "Keep it", style: "cancel" },
    { text: "Delete event", style: "destructive", onPress: () => remove(deleteAll, "Event removed.") },
  ]);
  return { title: "Delete event", ask,
    sheet: <ActionSheet visible={asking} title="This event repeats. What should go?" actions={scopes} cancelTitle="Keep as it is" onClose={() => setAsking(false)} /> };
}
