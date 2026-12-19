import { useMemo, useRef, useState } from "react";
import { View } from "react-native";
import { Image } from "expo-image";
import { router, useLocalSearchParams } from "expo-router";
import { useBaby } from "@/lib/context";
import { friendlyDate } from "@/lib/care-format";
import { messageFor } from "@/lib/models";
import { knownNotPhoto } from "../lib/concerns";
import { recordDay } from "../lib/tracker";
import { sourceWords } from "../lib/gallery";
import { laborAttachmentIds } from "../lib/labor-media";
import { pendingRecords } from "../lib/outbox";
import { useGallery } from "../lib/use-gallery";
import { canChangeToday, canGoOnToday, canShow, chosenPhotos, legacyTodayPhotos, listWith, notShared, pendingGroups, sharedToday, todayLimit, waitingFor } from "../lib/today-photos";
import { confirmedToday, changeTodayPhotos, useAddPhotos, useTodayPhotos } from "../lib/use-today-photos";
import { canChangeBaby } from "../lib/spaces";
import { AlbumTile, Tick, tileCell } from "../components/album-tile";
import { Button, Copy, Loading, Notice, Row, Screen, useColors, useToast } from "@/components/ui";

/**
 * Choose photos for Today: the album (Photos & papers) opened to choose, with what's on Today ticked. Only the photos
 * saved for this baby that she can see (the same list as the album, so a caregiver never sees a parent's own), tapped on or off. Shared with
 * the baby's other parent, so a Just me photo can't be ticked. A parent can add new ones from here: they come back ticked, first, while they upload.
 */
/** As Photos & papers loads them: more only when she asks, so no tile below is fetched. */
const pageSize = 24;

export default function TodayPhotos() {
  const b = useBaby(), c = useColors(), toast = useToast(), { child: childId } = useLocalSearchParams<{ child?: string }>(),
    bootstrap = b.state.bootstrap, child = bootstrap?.children.find((one) => one.id === childId),
    { rows, failed, items, retry } = useGallery(childId), add = useAddPhotos(), { chosen: onToday, waiting, deferred } = useTodayPhotos(childId ?? ""),
    [picked, setPicked] = useState(() => onToday), [known, setKnown] = useState(0), [had, setHad] = useState(onToday),
    // Every photo this page has shown ticked. Only what she ticked or unticked against it is sent, so a change the other
    // parent made while it was open isn't undone.
    [ever, setEver] = useState(onToday),
    removed = useRef(new Set<string>()), confirmed = useRef(new Set<string>()), attempted = useRef(new Set<string>()), attemptedOff = useRef(new Set<string>()), retrySave = useRef(false),
    [retryCount, setRetryCount] = useState(0),
    [busy, setBusy] = useState(false), working = useRef(false), [broken, setBroken] = useState<string[]>([]), [shown, setShown] = useState(pageSize);
  const photos = useMemo(() => items.filter(item => canShow(item) && (!deferred.has(item.id) || onToday.includes(item.id))), [items, known, deferred, onToday]),
    // Once the whole list is read, a choice that's gone (deleted, or no longer hers to see) isn't counted or kept.
    settled = !!rows && !failed, ids = new Set(photos.map((item) => item.id)),
    hidden = laborAttachmentIds(pendingRecords(b.state), b.state.outbox),
    keep = (list: string[]) => list.filter((id) => !hidden.has(id) && (!settled || ids.has(id))), kept = keep(picked),
    // Each baby has its own limit when Today is shared, as many as the API keeps. Before that, what the other babies
    // hold, counting theirs on the way, is what this one can't have.
    room = sharedToday(bootstrap) ? todayLimit(bootstrap)
      : legacyTodayPhotos - chosenPhotos(bootstrap).filter((one) => one.child !== childId && !hidden.has(one.id)).length - (waitingFor(b.state).length - waiting.length),
    full = kept.length + waiting.length >= room;
  // New ones she added from here land in her list while this is open: they join what's ticked, and nothing she changed is undone.
  // In the render that sees them land, not an effect after it, so a Save tapped in between sends what it shows (#1030).
  if (had.join() !== onToday.join()) {
    // Only as many as there's room for, so none she'd ticked is pushed off; one that's gone takes no room. Only those it
    // ticks count as shown: one left off for want of room was never hers to untick, so her Save leaves it on Today.
    const joined = keep(onToday.filter((id) => !had.includes(id) && !picked.includes(id) && !attempted.current.has(id) && !attemptedOff.current.has(id))).slice(0, Math.max(0, room - keep(picked).length - waiting.length));
    setHad(onToday);
    // A committed tail of an interrupted save was already ticked here.
    // Remember it as removable without reselecting anything she unticked.
    const committed = onToday.filter(id => picked.includes(id));
    setEver(now => [...new Set([...now, ...joined, ...committed])]);
    if (joined.length) {
      setPicked((now) => [...joined.filter((id) => !now.includes(id)), ...now]);
    }
  }
  // Counted from the list as it is at the tap, so two quick taps can't pass the limit. One whose file won't open isn't offered.
  const toggle = (id: string) => {
    const item = photos.find((one) => one.id === id);
    // Said before anything is ticked, so it's clear why this one won't go on.
    if (!picked.includes(id) && item && !canGoOnToday(bootstrap, childId ?? "", item)) return toast(notShared);
    if (!picked.includes(id) && !broken.includes(id) && keep(picked).length + waiting.length < room) {
      // An explicit re-selection is a new request, even after a removal.
      removed.current.delete(id);
      if (confirmed.current.delete(id)) attemptedOff.current.add(id);
    }
    setPicked((now) => now.includes(id) ? now.filter((one) => one !== id)
      : broken.includes(id) || keep(now).length + waiting.length >= room ? now : [...now, id]);
  };
  async function save() {
    if (working.current || !childId) return;
    working.current = true;
    setBusy(true);
    try {
      // New ones that had landed were on this page to untick, so what she saves decides them, not a settle after it.
      // The other babies' choices are as this phone holds them when it's sent; this one's are what she ticked.
      // Decided from what this page showed: one that lands while the save is out wasn't hers to untick, so it stays waiting.
      const shown = b.state, landed = pendingGroups(shown).ready.flatMap(({ one, now }) => {
        return one.child === childId && now !== "drop" && "landed" in now ? [{ record: one.record, ids: now.landed }] : [];
      }), decided = new Set(landed.map((one) => one.record)), arrived = new Set(landed.flatMap((one) => one.ids)),
        off = new Set([...ever, ...attempted.current].filter((id) => !kept.includes(id) && !removed.current.has(id))), shared = sharedToday(shown.bootstrap);
      await changeTodayPhotos(b, (list) => {
        // Before shared Today the list is hers alone: it's what she ticked, in her order.
        if (!shared) return listWith(list, childId, kept);
        // Shared: what she ticked, and new ones that landed here still ticked, go first; what she unticked comes off.
        const mine = list.filter((one) => one.child === childId).map((one) => one.id),
          on = kept.filter(id => confirmed.current.has(id) ? mine.includes(id)
            : !ever.includes(id) || arrived.has(id) || attemptedOff.current.has(id) || (attempted.current.has(id) && mine.includes(id)));
        for (const id of off) attemptedOff.current.add(id);
        for (const id of on) attempted.current.add(id);
        // A landed photo may already anchor a partially saved pick. Keep
        // its shared position so a new manual choice still goes first.
        const existing = new Set(mine);
        const prefix = new Set(on.filter(id => !arrived.has(id) || !existing.has(id)));
        return listWith(list, childId, [...prefix, ...mine.filter(id => !off.has(id) && !prefix.has(id))]);
      }, (one) => decided.has(one.record), retrySave.current ? childId : undefined);
      router.back();
    } catch (e) {
      for (const id of confirmedToday(b, e, childId)) if (attempted.current.has(id)) confirmed.current.add(id);
      for (const id of confirmedToday(b, e, childId, "removed")) {
        confirmed.current.delete(id);
        removed.current.add(id);
      }
      retrySave.current = true;
      toast(messageFor(e));
    } finally {
      working.current = false;
      setBusy(false);
    }
  }
  if (!child) return <Screen title="Photos for Today" back><Notice>This baby isn’t on this phone.</Notice></Screen>;
  if (!canChangeToday(bootstrap, child)) return <Screen title="Photos for Today" back><Notice>Only a parent chooses Today’s photos.</Notice></Screen>;
  return <Screen title="Photos for Today" subtitle={child.name} back
    footerBelow
    footer={<Button title="Save" busy={busy} onPress={() => void save()} />}>
    <Copy kind="small" tone="muted">The photos you choose take turns under the date on Today.</Copy>
    {/* Always here for a parent, above the count, so nothing it brings back moves it. */}
    {canChangeBaby(bootstrap, child) && <Row title="Add photos" detail="New ones come back ticked" icon="camera-outline" onPress={() => add(child.id, true, toast)} />}
    {/* One line whose number changes, so nothing under it moves as she taps. */}
    <Copy numeric fit kind="small">{`${kept.length + waiting.length}${Number.isFinite(room) ? ` of ${room}` : ""} chosen`}</Copy>
    {failed && <View style={{ gap: 8 }}>
      <Notice>{photos.length ? "Showing what’s on this phone. Older photos need a connection." : "Photos need a connection to load."}</Notice>
      {retry && <Button secondary title="Try again" onPress={() => { setBroken([]); setRetryCount((n) => n + 1); retry(); }} />}
    </View>}
    {!rows && !failed && !photos.length && !waiting.length ? <Loading label="Looking for photos…" />
      : !photos.length && !waiting.length ? <Copy tone="muted">{failed ? "" : "No photos yet. Photos on moments, milestones and the journal can show here."}</Copy>
      : <View style={{ flexDirection: "row", flexWrap: "wrap", marginHorizontal: -1 }}>
        {/* Still uploading: ticked, and settled once they land, when each becomes the tile it'll stay. */}
        {waiting.slice(0, shown).map((file) => <View key={file.id} accessible accessibilityRole="checkbox" accessibilityState={{ checked: true, disabled: true }}
          accessibilityLabel="New photo, uploading. It’s on Today." style={tileCell}>
          <View style={{ flex: 1, overflow: "hidden", backgroundColor: c.surface }}>
            <Image accessibilityIgnoresInvertColors cachePolicy="none" contentFit="cover" source={{ uri: file.uri }} style={{ flex: 1 }} />
            <Tick on />
          </View>
        </View>)}
        {photos.slice(0, shown).map((item) => {
          const on = kept.includes(item.id), off = broken.includes(item.id);
          // A tile that won't open stays where it is, without a mark, so nothing around it moves. The mark is over the photo,
          // so a tap changes only its own mark.
          return <AlbumTile key={`${retryCount}:${item.id}`} id={item.id} accessibilityRole="checkbox" accessibilityState={{ checked: on, disabled: !on && (full || off) }}
            accessibilityLabel={`${off ? "Photo that won’t open" : "Photo"} from ${sourceWords[item.source]}, ${friendlyDate(recordDay(item.record.occurred_at, bootstrap?.profile.timezone))}`}
            onPress={() => toggle(item.id)} picked={off ? undefined : on}
            onKnown={() => { if (knownNotPhoto(item.id)) setKnown((n) => n + 1); }} onError={() => setBroken((now) => now.includes(item.id) ? now : [...now, item.id])} />;
        })}
      </View>}
    {Math.max(photos.length, waiting.length) > shown && <Button secondary title="Show more" onPress={() => setShown((n) => n + pageSize)} />}
  </Screen>;
}
