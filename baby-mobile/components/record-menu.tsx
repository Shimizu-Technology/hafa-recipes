import { useEffect, useRef, useState } from "react";
import { AccessibilityInfo, Platform, Share, View, useWindowDimensions } from "react-native";
import { Stack, router } from "expo-router";
import * as Crypto from "expo-crypto";
import { useBaby } from "@/lib/context";
import { kindName, messageFor, type BabyRecord } from "@/lib/models";
import { askingAgain, changedElsewhereMessage, heldUntil, replaceRecord } from "@/lib/outbox";
import { friendlyTime } from "../lib/care-format";
import { deleteAnyway, holdLonger, keepChanged, removeCares, takeable, undoDelete } from "../lib/quick-care";
import { undoGrace, undoShown, undoWindow } from "../lib/running-feed";
import { sourceTitle } from "../lib/source-title";
import { CategoryPicker } from "@/components/category-picker";
import { Button, Card, Copy, useToast } from "@/components/ui";
import { CareActions, HeaderIconButton, HeaderPill, headerActions } from "@/components/tab-stack";
import { ActionSheet, MenuButton, type MenuAction } from "./detail-chrome";
import { caregiverCanWrite, familySpaces } from "../lib/spaces";
import { goesToRecentlyDeleted } from "../lib/recently-deleted";

/** A saved post's own link, when it's one that can be shared. */
export function shareableLink(record: BabyRecord) {
  if (record.kind !== "source" || !record.data.url) return null;
  try {
    const url = new URL(record.data.url);
    return ["http:", "https:"].includes(url.protocol) ? url.toString() : null;
  } catch { return null; }
}

/** The More actions heading: a saved post by its own title, so she knows which post she's acting on. */
export function recordMenuTitle(record: BabyRecord, label: string) {
  if (record.kind !== "source") return label;
  const title = sourceTitle(record).trim();
  return title && title !== "Saved source" ? title : "Saved post";
}

/**
 * What an entry offers at the top right, in order. Edit opens the editor, where Delete is (#1054); the rest are behind
 * More actions. Organizing comes first on a saved post, since that's what Saved is for.
 */
export function recordMenuKeys(record: BabyRecord, readOnly = false): ("category" | "edit" | "share")[] {
  // A moment a parent shows a caregiver is theirs to see, not to change (#988).
  if (readOnly) return [];
  return [
    ...(record.kind === "source" && !record.cache_partial ? ["category" as const] : []),
    "edit" as const,
    ...(shareableLink(record) ? ["share" as const] : []),
  ];
}

const deletedWords = (label: string, kept: boolean) => kept ? `${label} moved to Recently Deleted.` : `${label} deleted.`;
/** The deletes whose toast is showing, and what takes that toast away. */
let showing: { ids: string[]; dismiss?: () => void } | undefined;
/**
 * What a deleted log's toast offers, now or after a relaunch: Undo, for as long as the deletes are held. It goes, label and
 * all, as soon as they aren't held here any more (`HeldDeletes`), say because her place in its family went.
 */
function undoToast(b: ReturnType<typeof useBaby>, toast: ReturnType<typeof useToast>, label: string, ids: string[], until: number, kept = false) {
  showing = { ids, dismiss: toast(deletedWords(label, kept), { label: "Undo", until, held: true, onPress: async () => {
    showing = undefined;
    try { await undoDelete(b, ids); toast("Undone."); } catch (e) { toast(messageFor(e)); }
  } }) };
}

/**
 * Delete logs at once, held here while Undo shows: every one, or none if her place in their family changed since she
 * tapped. `deleted` runs before the toast shows, say to leave the deleted entry's page. False when nothing was deleted.
 */
export async function deleteWithUndo(b: ReturnType<typeof useBaby>, toast: ReturnType<typeof useToast>, records: readonly BabyRecord[], label: string, deleted?: () => void,
  still?: (state: ReturnType<typeof useBaby>["state"]) => boolean) {
  // The family as it is when she taps. If her place there goes while the screen reader is asked, nothing's deleted, and there's no toast.
  const before = b.state.bootstrap?.spaces,
    reader = await AccessibilityInfo.isScreenReaderEnabled().catch(() => false),
    shown = undoShown(reader), ids = records.map(() => Crypto.randomUUID());
  if (!(await removeCares(b, records, undoWindow(reader), label, ids, before, still))) return false;
  // Undo's time starts once the deletes are written and held for it, however long that took. They're held a grace past
  // Undo, so a slow write eats into the grace, not into Undo, and Undo never outlasts the hold. If the longer hold can't
  // be written, they're still deleted, with the hold they were queued with, so it's still Undo, for as long as that lasts.
  await holdLonger(b, ids, Date.now() + shown + undoGrace).catch(() => undefined);
  // Undo only while every one can still be taken back. One already let go, sent or gone has no Undo to offer, so the
  // toast just says it's deleted: an Undo that can only fail is worse than none.
  const now = Date.now(), outbox = (b.latest ? b.latest() : b.state).outbox, queued = ids.map((id) => outbox.find((m) => m.id === id)),
    held = queued.every((m) => takeable(m, now)) ? Math.min(...queued.map((m) => heldUntil(m!, now))) : 0;
  // At an API that keeps them (Recently Deleted), the toast says where they went.
  const kept = goesToRecentlyDeleted((b.latest ? b.latest() : b.state).bootstrap, records.map((record) => record.kind));
  deleted?.();
  if (held <= now) toast(deletedWords(label, kept));
  else undoToast(b, toast, label, ids, Math.min(now + shown, held), kept);
  return true;
}
/** Undo's own rule (`takeable`): a toast stays only while every delete it would take back still can be. */
const held = (state: ReturnType<typeof useBaby>["state"], id: string) => { const m = state.outbox.find((one) => one.id === id); return m?.type === "delete" && takeable(m); };
type HeldDelete = Extract<ReturnType<typeof useBaby>["state"]["outbox"][number], { type: "delete" }>;

/**
 * After a relaunch, the log deleted just before it still offers Undo, for the rest of its time and the same as before.
 * Now or after a relaunch, a delete's toast goes once that delete isn't held here any more.
 */
export function HeldDeletes() {
  const b = useBaby(), toast = useToast(), offered = useRef(false);
  useEffect(() => {
    // Undo takes them all back or none, so it goes once any of them can't be.
    if (showing && !showing.ids.every((id) => held(b.state, id))) { showing.dismiss?.(); showing = undefined; }
  }, [b.state.outbox]);
  useEffect(() => {
    if (offered.current) return;
    offered.current = true;
    const now = Date.now(), waiting = b.state.outbox.filter((m): m is HeldDelete => m.type === "delete" && !!m.label && takeable(m, now) && heldUntil(m, now) - undoGrace > now),
      last = waiting.at(-1);
    if (!last) return;
    // The whole tap's deletes, so Undo after a relaunch takes back what it took back before one. If any is gone or can't
    // be taken back now, Undo would fail, so there's none.
    const batch = last.batch ? b.state.outbox.filter((m): m is HeldDelete => m.type === "delete" && m.batch === last.batch) : [last];
    if (batch.length !== (last.batch_size ?? 1) || !batch.every((m) => takeable(m, now))) return;
    undoToast(b, toast, last.label!, batch.map((m) => m.id), Math.min(...batch.map((m) => heldUntil(m, now))) - undoGrace,
      goesToRecentlyDeleted(b.state.bootstrap, batch.map((m) => m.record.kind)));
  }, []);
  return null;
}

/**
 * A log she deleted that the other phone changed first. It's back with their change, and asks here, where she deleted
 * it, rather than only in Sync. `recordId` keeps it to that entry's page.
 */
export function DeleteQuestions({ recordId }: { recordId?: string }) {
  const b = useBaby(), toast = useToast(), { fontScale } = useWindowDimensions(), timeZone = b.state.bootstrap?.profile.timezone,
    // Side by side until the words need the width; then one above the other, each the full width.
    half = { flexGrow: 1, flexBasis: fontScale >= 1.3 ? "100%" as const : 0 },
    asking = b.state.outbox.filter((m) => askingAgain(m) && m.type === "delete" && (!recordId || m.record.id === recordId));
  return <>{asking.map((m) => {
    if (m.type !== "delete") return null;
    const row = b.state.records.find((r) => r.id === m.record.id) ?? m.record, name = m.label ?? kindName[row.kind],
      answer = (action: () => Promise<unknown>) => void action().catch((e) => toast(messageFor(e)));
    return <Card key={m.id} style={{ gap: 10, padding: 16 }}>
      <Copy numeric>{recordId ? changedElsewhereMessage : `${name} at ${friendlyTime(row.occurred_at, undefined, timeZone)} changed on the other phone. Still delete?`}</Copy>
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
        <View style={half}><Button variant="destructive" title="Delete" accessibilityLabel={`Still delete ${name}`} onPress={() => answer(() => deleteAnyway(b, m.id))} /></View>
        <View style={half}><Button secondary title="Keep" accessibilityLabel={`Keep ${name} with the other phone's change`} onPress={() => answer(() => keepChanged(b, m.id))} /></View>
      </View>
    </Card>;
  })}</>;
}

/**
 * Edit, the word in a pill at the top right, instead of a "⋯" that's easy to miss half asleep or the first time (#909).
 * It opens the editor, as on iPhone (#1054). At large text it folds to a pencil, so Help keeps its word beside it on an SE.
 */
export function EditButton({ onPress }: { onPress: () => void }) {
  const { fontScale } = useWindowDimensions();
  return fontScale >= 1.5 ? <HeaderIconButton icon="pencil-outline" label="Edit" onPress={onPress} /> : <HeaderPill title="Edit" onPress={onPress} />;
}

/**
 * Edit at the top right, which opens the editor, where Delete is. A saved post's organizing and sharing are behind
 * More actions beside it. A caregiver who can't change the entry sees neither.
 */
export function RecordMenu({ record, title, onError }: { record: BabyRecord; title: string; onError: (message: string) => void }) {
  const b = useBaby(), toast = useToast(), [open, setOpen] = useState(false), [organizing, setOrganizing] = useState(false);
  async function categorized(category: BabyRecord, added: string[]) {
    setOrganizing(false);
    try {
      await b.commit((s) => ({ ...s, records: replaceRecord(s.records, category) }));
      toast(added.length ? `Added to ${category.title}.` : `Already in ${category.title}.`);
    } catch (failure) { onError(messageFor(failure)); }
  }
  const link = shareableLink(record),
    keys = recordMenuKeys(record, familySpaces(b.state.bootstrap).some((space) => space.id === record.space_id && space.role === "caregiver") && !caregiverCanWrite(record.kind));
  const more: Record<Exclude<ReturnType<typeof recordMenuKeys>[number], "edit">, MenuAction> = {
    category: { title: "Add to a category", icon: "folder-outline", onPress: () => setOrganizing(true) },
    share: { title: "Share link", icon: "share-outline", onPress: () => {
      void Share.share(Platform.OS === "ios" ? { url: link! } : { message: link! }).catch(() => onError("Could not open sharing. Try again."));
    } },
  };
  const actions = keys.flatMap((key) => (key === "edit" ? [] : [more[key]]));
  return <>
    <Stack.Screen options={headerActions(<CareActions action={keys.length ? <>
      {actions.length > 0 && <MenuButton label="More actions" onPress={() => setOpen(true)} />}
      <EditButton onPress={() => router.push({ pathname: "/edit", params: { id: record.id, kind: record.kind } })} />
    </> : undefined} />)} />
    <ActionSheet visible={open} title={recordMenuTitle(record, title)} actions={actions} onClose={() => setOpen(false)} />
    {organizing && <CategoryPicker sourceIds={[record.id]} onClose={() => setOrganizing(false)} onSaved={(category, added) => void categorized(category, added)} />}
  </>;
}
