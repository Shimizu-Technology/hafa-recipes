import { useEffect, useRef, useState } from "react";
import { AccessibilityInfo, Alert, Platform, Share, View, useWindowDimensions } from "react-native";
import { Stack, router } from "expo-router";
import * as Crypto from "expo-crypto";
import { useBaby } from "@/lib/context";
import { kindName, messageFor, type BabyRecord } from "@/lib/models";
import { askingAgain, changedElsewhereMessage, heldUntil, replaceRecord } from "@/lib/outbox";
import { friendlyTime } from "../lib/care-format";
import { deleteAnyway, holdLonger, keepChanged, removeCares, takeable, undoDelete, undoableDelete } from "../lib/quick-care";
import { undoGrace, undoShown, undoWindow } from "../lib/running-feed";
import { sourceTitle } from "../lib/source-title";
import { CategoryPicker } from "@/components/category-picker";
import { Button, Card, Copy, useToast } from "@/components/ui";
import { CareActions, HeaderIconButton, HeaderPill, headerActions } from "@/components/tab-stack";
import { ActionSheet, type MenuAction } from "./detail-chrome";
import { caregiverCanWrite, familySpaces } from "../lib/spaces";

/** A saved post's own link, when it's one that can be shared. */
export function shareableLink(record: BabyRecord) {
  if (record.kind !== "source" || !record.data.url) return null;
  try {
    const url = new URL(record.data.url);
    return ["http:", "https:"].includes(url.protocol) ? url.toString() : null;
  } catch { return null; }
}

/** The Edit menu's heading: a saved post by its own title, so she knows which post she's acting on. */
export function recordMenuTitle(record: BabyRecord, label: string) {
  if (record.kind !== "source") return label;
  const title = sourceTitle(record).trim();
  return title && title !== "Saved source" ? title : "Saved post";
}

/** What an entry's Edit menu offers, in order. Organizing comes first on a saved post, since that's what Saved is for. */
export function recordMenuKeys(record: BabyRecord, readOnly = false): ("category" | "edit" | "share" | "delete")[] {
  // A moment a parent shows a caregiver is theirs to see, not to change (#988).
  if (readOnly) return [];
  return [
    ...(record.kind === "source" && !record.cache_partial ? ["category" as const] : []),
    "edit" as const,
    ...(shareableLink(record) ? ["share" as const] : []),
    "delete" as const,
  ];
}

/** The deletes whose toast is showing, and what takes that toast away. */
let showing: { ids: string[]; dismiss?: () => void } | undefined;
/**
 * What a deleted log's toast offers, now or after a relaunch: Undo, for as long as the deletes are held. It goes, label and
 * all, as soon as they aren't held here any more (`HeldDeletes`), say because her place in its family went.
 */
function undoToast(b: ReturnType<typeof useBaby>, toast: ReturnType<typeof useToast>, label: string, ids: string[], until: number) {
  showing = { ids, dismiss: toast(`${label} deleted.`, { label: "Undo", until, held: true, onPress: async () => {
    showing = undefined;
    try { await undoDelete(b, ids); toast("Undone."); } catch (e) { toast(messageFor(e)); }
  } }) };
}

/**
 * Delete logs at once, held here while Undo shows: every one, or none if her place in their family changed since she
 * tapped. `deleted` runs before the toast shows, say to leave the deleted entry's page. False when nothing was deleted.
 */
export async function deleteWithUndo(b: ReturnType<typeof useBaby>, toast: ReturnType<typeof useToast>, records: readonly BabyRecord[], label: string, deleted?: () => void) {
  // The family as it is when she taps. If her place there goes while the screen reader is asked, nothing's deleted, and there's no toast.
  const before = b.state.bootstrap?.spaces,
    reader = await AccessibilityInfo.isScreenReaderEnabled().catch(() => false),
    shown = undoShown(reader), ids = records.map(() => Crypto.randomUUID());
  if (!(await removeCares(b, records, undoWindow(reader), label, ids, before))) return false;
  // Undo's time starts once the deletes are written and held for it, however long that took. They're held a grace past
  // Undo, so a slow write eats into the grace, not into Undo, and Undo never outlasts the hold. If the longer hold can't
  // be written, they're still deleted, with the hold they were queued with, so it's still Undo, for as long as that lasts.
  await holdLonger(b, ids, Date.now() + shown + undoGrace).catch(() => undefined);
  // Undo only while every one can still be taken back. One already let go, sent or gone has no Undo to offer, so the
  // toast just says it's deleted: an Undo that can only fail is worse than none.
  const now = Date.now(), outbox = (b.latest ? b.latest() : b.state).outbox, queued = ids.map((id) => outbox.find((m) => m.id === id)),
    held = queued.every((m) => takeable(m, now)) ? Math.min(...queued.map((m) => heldUntil(m!, now))) : 0;
  deleted?.();
  if (held <= now) toast(`${label} deleted.`);
  else undoToast(b, toast, label, ids, Math.min(now + shown, held));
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
    undoToast(b, toast, last.label!, batch.map((m) => m.id), Math.min(...batch.map((m) => heldUntil(m, now))) - undoGrace);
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
 * It opens the page's choices, Edit and Delete among them. At large text it folds to a pencil, as Help folds to its circle.
 */
export function EditButton({ onPress }: { onPress: () => void }) {
  const { fontScale } = useWindowDimensions();
  return fontScale >= 1.5 ? <HeaderIconButton icon="pencil-outline" label="Edit" onPress={onPress} /> : <HeaderPill title="Edit" onPress={onPress} />;
}

/**
 * An entry's actions, behind Edit at the top right instead of a pile at the bottom of the page:
 * organize, edit, share and delete. A log is deleted at once with Undo; anything else still asks first.
 */
export function RecordMenu({ record, title, onError }: { record: BabyRecord; title: string; onError: (message: string) => void }) {
  const b = useBaby(), toast = useToast(), [open, setOpen] = useState(false), [organizing, setOrganizing] = useState(false);
  async function removeLog() {
    try { await deleteWithUndo(b, toast, [record], title, () => router.back()); } catch (e) { onError(messageFor(e)); }
  }
  function remove() {
    if (undoableDelete(record)) return void removeLog();
    Alert.alert(
      "Delete this entry?",
      "This removes the saved entry from your Baby history. This action cannot be undone after syncing.",
      [
        { text: "Keep entry", style: "cancel" },
        {
          text: "Delete entry",
          style: "destructive",
          onPress: () => {
            void b.queue({ id: Crypto.randomUUID(), generation: b.state.bootstrap!.generation, type: "delete", record })
              .then(() => { toast("Entry removed."); router.back(); })
              .catch((e) => onError(messageFor(e)));
          },
        },
      ]
    );
  }
  async function categorized(category: BabyRecord, added: string[]) {
    setOrganizing(false);
    try {
      await b.commit((s) => ({ ...s, records: replaceRecord(s.records, category) }));
      toast(added.length ? `Added to ${category.title}.` : `Already in ${category.title}.`);
    } catch (failure) { onError(messageFor(failure)); }
  }
  const link = shareableLink(record),
    keys = recordMenuKeys(record, familySpaces(b.state.bootstrap).some((space) => space.id === record.space_id && space.role === "caregiver") && !caregiverCanWrite(record.kind));
  const all: Record<ReturnType<typeof recordMenuKeys>[number], MenuAction> = {
    category: { title: "Add to a category", icon: "folder-outline", onPress: () => setOrganizing(true) },
    edit: { title: "Edit", icon: "pencil-outline", onPress: () => router.push({ pathname: "/edit", params: { id: record.id, kind: record.kind } }) },
    share: { title: "Share link", icon: "share-outline", onPress: () => {
      void Share.share(Platform.OS === "ios" ? { url: link! } : { message: link! }).catch(() => onError("Could not open sharing. Try again."));
    } },
    delete: { title: "Delete", icon: "trash-outline", destructive: true, onPress: remove },
  };
  return <>
    <Stack.Screen options={headerActions(<CareActions action={keys.length ? <EditButton onPress={() => setOpen(true)} /> : undefined} />)} />
    <ActionSheet visible={open} title={recordMenuTitle(record, title)} actions={keys.map((key) => all[key])} onClose={() => setOpen(false)} />
    {organizing && <CategoryPicker sourceIds={[record.id]} onClose={() => setOrganizing(false)} onSaved={(category, added) => void categorized(category, added)} />}
  </>;
}
