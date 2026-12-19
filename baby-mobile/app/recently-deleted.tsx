import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { AccessibilityInfo, Alert, Text, View } from "react-native";
import { Image } from "expo-image";
import { useBaby } from "@/lib/context";
import { messageFor, type BabyRecord, type DeviceState, type TrashItem } from "../lib/models";
import { startCalendarRead } from "../lib/record-read";
import { confirmedBirthRestore, isBirthEntry, readAccessKey, readStillFits } from "../lib/changes";
import { ApiError } from "../lib/api";
import { fileToken, peekFileToken, trashPhotoSource } from "../lib/photo-cache";
import { canRecoverApart, daysLeft, needsProfileRefresh, restoreQuestion, restoreSheet, trashCaption, trashNote, trashWhen, type RestoreQuestion } from "../lib/recently-deleted";
import { familySpaces } from "../lib/spaces";
import { tileCell } from "../components/album-tile";
import { ActionSheet } from "../components/detail-chrome";
import { Button, Copy, Icon, Loading, Notice, PressTarget, Screen, fonts, typeScale, useColors, useToast } from "@/components/ui";

// An overlapping calendar snapshot that still contains the event can be
// reconciled by revision. An absent event may have been deleted again.
function calendarLostEvent(calendar: ReturnType<typeof startCalendarRead>, state: DeviceState, row: BabyRecord) {
  return row.kind === "event" && calendar.newerList() &&
    !state.records.some(item => item.id === row.id && item.kind === "event" &&
      item.space_id === row.space_id && item.generation === row.generation);
}

/** How many it reads at a time. Older ones come a page at a time from Show older. */
const PAGE = 60;
function originalOnlyMessage(reason: string) {
  return reason === "full" ? "That entry is full. Remove a file from it first." : "This file can only go back on its original entry.";
}

/**
 * Recently Deleted, as in Photos on the iPhone: what was deleted in the last 30 days, newest first, each with the days it
 * has left. In a family both parents see what either deleted there; a caregiver only their own milestones and photos.
 * Read when it opens and kept in memory only, like the album.
 */
function audience(state: DeviceState) {
  return JSON.stringify([state.bootstrap?.generation, readAccessKey(state.bootstrap),
    state.changes?.access, state.changes?.memberships]);
}

export default function RecentlyDeleted() {
  const b = useBaby();
  // Clear the grid, selected item and cursor together when the reader's grant changes.
  return <DeletedList key={JSON.stringify([b.owner, audience(b.state)])} />;
}

function DeletedList() {
  const b = useBaby(), toast = useToast(), [loaded, setItems] = useState<TrashItem[]>(), [failed, setFailed] = useState(false),
    [attempt, setAttempt] = useState(0), [chosen, setChosen] = useState<TrashItem>(), [busy, setBusy] = useState(false),
    [next, setNext] = useState<string | null>(null), [older, setOlder] = useState<"idle" | "busy" | "failed">("idle"),
    shown = useRef(0), read = useRef(0),

    // Where a photo would go, asked before it goes back (#1239). `again` when a confirmed place changed meanwhile.
    [asked, setAsked] = useState<{ item: TrashItem; question: RestoreQuestion; again: boolean; rechecked?: boolean; refusal?: string }>(),
    bootstrap = b.state.bootstrap, days = bootstrap?.recently_deleted?.days ?? 30,
    parent = familySpaces(bootstrap).some((space) => space.role === "parent"),
    caregiver = familySpaces(bootstrap).some((space) => space.role === "caregiver");
  function refresh() {
    // Retire the old cursor immediately, including any append already in flight.
    read.current += 1;
    setOlder("busy");
    setAttempt(read.current);
  }
  useEffect(() => {
    let active = true;
    const want = shown.current;
    setFailed(false);
    // Read again as far as she'd scrolled, so a restore never takes the older items she'd opened away.
    (async () => {
      const found: TrashItem[] = [], seen = new Set<string>();
      let before: string | null = null;
      do {
        const answer = await b.api.trash({ limit: PAGE, ...(before ? { before } : {}) });
        if (!active) return;
        for (const item of answer.items) if (!seen.has(item.id)) {
          seen.add(item.id);
          found.push(item);
        }
        before = answer.next ?? null;
      } while (before && found.length < want);
      return { found, before };
    })().then(result => {
      if (!active || !result || attempt !== read.current) return;
      const { found, before } = result;
      shown.current = found.length;
      setItems(found);
      setNext(before);
      setOlder("idle");
    }).catch(() => { if (active) setFailed(true); });
    return () => { active = false; };
  }, [attempt]);
  async function showOlder() {
    if (!next || older === "busy" || attempt !== read.current) return;
    const reading = read.current;
    setOlder("busy");
    try {
      const answer = await b.api.trash({ limit: PAGE, before: next });
      // A restore read the list again meanwhile: that read wins.
      if (reading !== read.current) return;
      setItems((now) => {
        const all = [...(now ?? []), ...answer.items.filter((one) => !now?.some((seen) => seen.id === one.id))];
        shown.current = all.length;
        return all;
      });
      setNext(answer.next ?? null);
      setOlder("idle");
    } catch {
      if (reading === read.current) setOlder("failed");
    }
  }
  // A refresh started before a deletion can finish after it. Trash IDs identify
  // one deletion, so a later deletion of the same entry gets a different ID.
  const [removed, setRemoved] = useState<ReadonlySet<string>>(() => new Set());
  const drop = (item: TrashItem) => setRemoved(previous => new Set(previous).add(item.id));
  const items = removed.size ? loaded?.filter(item => !removed.has(item.id)) : loaded;
  /** Its own space's fence, as this phone holds it now: a restore or Delete now goes only there, and nowhere it's left. */
  const fence = (item: TrashItem) => {
    const current = b.latest ? b.latest() : b.state;
    if (audience(current) !== audience(b.state)) return null;
    const space = current.bootstrap?.spaces?.find((one) => one.id === item.space_id);
    return space ? { generation: space.generation, space_id: item.space_id } : null;
  };
  function removeUnavailable(item: TrashItem, code?: string) {
    if (code !== "erased" && code !== "already_back") return false;
    drop(item);
    if (code === "already_back") void b.sync();
    return true;
  }
  // Closing must retire both pending steps immediately, before React commits
  // the dismissal. Profile changes alone do not replace the open question.
  const preview = useRef<{ started: boolean } | null>(null);
  useLayoutEffect(() => {
    if (asked) preview.current = { started: false };
    return () => { preview.current = null; };
  }, [asked]);
  function closeQuestion() {
    preview.current = null;
    setAsked(undefined);
  }
  const stale = !!asked && !asked.refusal && needsProfileRefresh(asked.question, bootstrap?.children ?? []);
  useEffect(() => {
    const opening = preview.current;
    if (!asked || !stale || !opening || opening.started) return;
    let active = true;
    // A second correction may put the refreshed profiles ahead of the prompt.
    // Request at most one new comparison per opening. Never replay a restore.
    async function update(current: NonNullable<typeof asked>) {
      await b.refresh();
      if (!active || !opening || preview.current !== opening || current.rechecked || !needsProfileRefresh(current.question, b.latest().bootstrap?.children ?? [])) return;
      const fenced = fence(current.item);
      if (!fenced) return;
      // Profile sync may toggle stale while this is in flight. Only closing or
      // replacing the question should discard its answer.
      opening.started = true;
      try {
        await b.api.restoreTrash(current.item, fenced, { to: "preview" });
      } catch (error) {
        if (!(error instanceof ApiError) || preview.current !== opening) return;
        if (removeUnavailable(current.item, error.code)) {
          closeQuestion();
          toast(messageFor(error));
          return;
        }
        // A bare 409 can mean membership changed during the read. Leave the
        // comparison available for profile sync, without replaying the request.
        const question = restoreQuestion(error.code, error.detail);
        if (question && (question.code === "confirm_destination" || canRecoverApart(current.item, question))) {
          setAsked(open => open === current ? { ...current, question, again: true, rechecked: true } : open);
        } else if (error.code || [401, 403, 404, 410].includes(error.status)) {
          const refusal = question?.code === "restricted_only"
            ? originalOnlyMessage(question.reason) : messageFor(error);
          setAsked(open => open === current ? { ...current, refusal } : open);
        }
      }
    }
    void update(asked).catch(() => undefined);
    return () => { active = false; };
  }, [asked, stale]);
  async function act(item: TrashItem, go: (fenced: NonNullable<ReturnType<typeof fence>>) => Promise<unknown>, done: string, reread: boolean,
    confirming = false) {
    if (busy) return;
    const fenced = fence(item);
    if (!fenced) {
      toast("You’re no longer in the space this was deleted from.");
      refresh();
      return;
    }
    setBusy(true);
    try {
      await go(fenced);
      drop(item);
      toast(done);
      // A restore can take others with it (a photo goes back with its moment), so the list is read again.
      if (reread) refresh();
      void b.sync();
    } catch (error) {
      const code = error instanceof ApiError ? error.code : undefined,
        question = error instanceof ApiError ? restoreQuestion(code, error.detail) : null;
      // Nothing changed: the photo stays here with its own days left until she chooses.
      if (question?.code === "restricted_only" && !canRecoverApart(item, question))
        return toast(originalOnlyMessage(question.reason));
      if (question) return setAsked({ item, question, again: confirming && question.code === "confirm_destination" });
      removeUnavailable(item, code);
      toast(messageFor(error));
    } finally {
      setBusy(false);
    }
  }
  const restore = (item: TrashItem, choice: Parameters<typeof b.api.restoreTrash>[2] = {}) => void act(item, async fenced => {
    const start = b.latest(), lease = b.api.lease(), calendar = startCalendarRead(b.api);
    const { record } = await b.api.restoreTrash(item, fenced, choice);
    if (record.id !== item.record_id || record.space_id !== fenced.space_id || record.generation !== fenced.generation || !isBirthEntry(record)) return;
    // The server already restored it. Sync still runs if local storage is unavailable.
    try {
      let interrupted = false;
      await b.commit(state => {
        b.api.assertLease(lease);
        // Restoring a paper can return its calendar event. A later list
        // may already have observed that event being deleted again.
        interrupted = start.laborArrivalVersion !== state.laborArrivalVersion ||
          !readStillFits(state, start.bootstrap ?? {}, readAccessKey(start.bootstrap), start.changes?.access) ||
          calendarLostEvent(calendar, state, record);
        if (interrupted) return state;
        return confirmedBirthRestore(start, state, record);
      });
      // Access may have changed since restore began, or a delayed removal
      // may describe a new delete. Confirm once under the current grant.
      if (!interrupted) return;
      b.api.assertLease(lease);
      const before = b.latest(), confirmation = startCalendarRead(b.api);
      if (!before.bootstrap?.spaces?.some(space => space.id === record.space_id && space.generation === record.generation && space.role === "parent")) return;
      // The restore succeeded. Let the screen acknowledge it and start
      // sync immediately, even if this optional confirmation stalls.
      void b.api.record(record.id).then(live => {
        if (live.id !== record.id || live.space_id !== record.space_id || live.generation !== record.generation ||
            live.revision < record.revision || live.kind !== record.kind) return;
        return b.commit(state => {
          b.api.assertLease(lease);
          if (calendarLostEvent(confirmation, state, live)) return state;
          return confirmedBirthRestore(before, state, live);
        });
      }).catch(() => undefined);
    } catch {
      // Leave the marker for ordered sync if confirmation failed.
    }
  }, choice.to === "restricted" ? (item.files.length > 1 ? "Recovered as private photos." : "Recovered as a private photo.") : "Restored.", true, !!choice.confirm);
  // Deleting a separate photo can also change a milestone’s thumbnail.
  const deleteNow = (item: TrashItem) => Alert.alert("Delete now?", "This can’t be undone.", [
    { text: "Cancel", style: "cancel" },
    { text: "Delete now", style: "destructive", onPress: () => void act(item, (fenced) => b.api.deleteTrash(item, fenced), "Deleted.", item.kind === "file") },
  ]);
  // The sheet closes on a choice; a further question opens it again with the new place.
  const answer = (item: TrashItem, choice: Parameters<typeof restore>[1]) => { closeQuestion(); restore(item, choice); };
  const sheet = asked?.refusal ? { title: "Can’t restore this item", message: asked.refusal, confirm: null, apart: "" }
    : asked && restoreSheet(asked.question, bootstrap?.children ?? [],
    familySpaces(bootstrap).some((space) => space.id === asked.item.space_id), asked.again, asked.item.kind === "entry");
  const previousMessage = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (sheet?.message && previousMessage.current && sheet.message !== previousMessage.current)
      AccessibilityInfo.announceForAccessibility(sheet.message);
    previousMessage.current = sheet?.message;
  }, [sheet?.message]);
  const who = parent ? " Both parents see what’s deleted from your family." : caregiver ? " You see only what you deleted." : "";
  return <Screen title="Recently Deleted" back>
    <Copy tone="muted">{`Moments, notes and photos deleted in the last ${days} days stay here, then they’re erased.${who}`}</Copy>
    {failed ? <View style={{ gap: 8 }}>
      <Notice>Recently Deleted needs a connection to load.</Notice>
      <Button secondary title="Try again" onPress={refresh} />
    </View>
      : !items ? <Loading label="Looking for what was deleted…" />
      : !items.length && !next ? <Copy tone="muted">{`Nothing deleted in the last ${days} days.`}</Copy>
      : <View style={{ gap: 12 }}>
        <View testID="recently-deleted" style={{ flexDirection: "row", flexWrap: "wrap", marginHorizontal: -1 }}>
          {items.map((item) => <DeletedTile key={item.id} item={item} timeZone={bootstrap?.profile.timezone} onPress={() => setChosen(item)} />)}
        </View>
        {/* Stays where it is while it loads and if it fails, so a second tap lands on the same button. */}
        {next ? <Button secondary lines={1} icon={older === "failed" ? "refresh" : "chevron-down"} busy={older === "busy"}
          title={older === "failed" ? "Try again" : "Show older"}
          accessibilityLabel={older === "failed" ? "Try again to show older deleted items" : "Show older deleted items"} onPress={() => void showOlder()} /> : null}
        {older === "failed" ? <Notice>Older items need a connection to load.</Notice> : null}
      </View>}
    <ActionSheet visible={!!chosen} onClose={() => setChosen(undefined)} title={chosen && trashCaption(chosen, bootstrap?.profile.timezone)}
      message={chosen && trashNote(chosen, Date.now(), bootstrap?.profile.timezone)}
      actions={chosen ? [
        // Its entry is gone for good (#1241): the photos come back only as a private entry, never as the diaper or visit.
        ...(chosen.entry.original_only ? [] : [chosen.kind === "file" && chosen.entry.deleted && canRecoverApart(chosen, { code: "restricted_only", reason: "deleted" })
          ? { title: chosen.files.length === 1 ? "Recover as a private photo" : "Recover as private photos", icon: "lock-closed-outline" as const,
            detail: familySpaces(bootstrap).some((space) => space.id === chosen.space_id) ? "Seen only by parents, with no child assigned." : "Seen only by you, with no child assigned.",
            disabled: busy, onPress: () => restore(chosen, { to: "restricted" }) }
          : { title: chosen.kind === "file" ? "Restore photo" : "Restore", icon: "arrow-undo-outline" as const, disabled: busy, onPress: () => restore(chosen) }]),
        { title: "Delete now", icon: "trash-outline", destructive: true, disabled: busy, onPress: () => deleteNow(chosen) },
      ] : []} />
    <ActionSheet visible={!!asked} onClose={closeQuestion} title={sheet?.title} message={sheet?.message}
      cancelTitle="Keep in Recently Deleted"
      actions={asked && !asked.refusal && sheet ? [
        ...(sheet.confirm && asked.question.code === "confirm_destination" ? [{ title: sheet.confirm, icon: "arrow-undo-outline" as const,
          disabled: busy, onPress: () => answer(asked.item, { confirm: (asked.question as { confirm: string }).confirm }) }] : []),
        ...(canRecoverApart(asked.item, asked.question) ? [
          { title: "Recover as a private photo", detail: sheet.apart, icon: "lock-closed-outline" as const, disabled: busy,
          onPress: () => answer(asked.item, { to: "restricted" }) }] : []),
      ] : []} />
  </Screen>;
}

/** Its first photo, or its words when it has none or the photo can't be drawn, with its days left on a strip that's always there. */
function DeletedTile({ item, timeZone, onPress }: { item: TrashItem; timeZone?: string; onPress: () => void }) {
  const b = useBaby(), c = useColors(), photo = item.files.find((file) => file.mime_type.startsWith("image/")),
    [token, setToken] = useState<string | null>(() => peekFileToken(b)), [broken, setBroken] = useState(false),
    // The strip shows its days left, shrunk to fit; VoiceOver and the sheet read the deletion date too.
    left = daysLeft(item.purge_after, Date.now()), when = trashWhen(item, Date.now(), timeZone);
  useEffect(() => {
    let active = true;
    setBroken(false);
    // No token means no picture: its words instead.
    if (photo) void fileToken(b).then((value) => { if (active) { setToken(value); setBroken(!value); } })
      .catch(() => { if (active) setBroken(true); });
    return () => { active = false; };
  }, [photo?.id, b.api]);
  const words = item.entry.title || item.entry.body || (item.files.length ? "File" : "Entry");
  return <View style={tileCell}>
    <PressTarget accessibilityRole="button" accessibilityLabel={`${trashCaption(item, timeZone)}, ${when}`} onPress={onPress}
      style={{ flex: 1, overflow: "hidden", backgroundColor: c.surface }}>
      {photo && !broken ? token && <Image cachePolicy="memory" contentFit="cover" style={{ flex: 1 }}
        source={trashPhotoSource(b, item.id, photo.id, token)} onError={() => setBroken(true)} />
        : <View style={{ flex: 1, padding: 8, gap: 4 }}>
          <Icon name={item.files.length ? "document-outline" : "document-text-outline"} color={c.muted} />
          <Copy kind="small" lines={3}>{words}</Copy>
        </View>}
      <View style={{ position: "absolute", left: 0, right: 0, bottom: 0, paddingHorizontal: 6, paddingVertical: 3, backgroundColor: "rgba(0,0,0,0.45)" }}>
        {/* One line that shrinks to fit at the largest text, so "30 days left" never ends in "l…". */}
        <Text numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.6} maxFontSizeMultiplier={1.5} style={{ ...typeScale.footnote, fontFamily: fonts.semibold, color: "#fff" }}>{left}</Text>
      </View>
    </PressTarget>
  </View>;
}
