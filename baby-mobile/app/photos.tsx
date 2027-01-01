import { memo, useEffect, useMemo, useRef, useState, type MutableRefObject } from "react";
import { AccessibilityInfo, Alert, View, useWindowDimensions, type ScrollView } from "react-native";
import { router, useLocalSearchParams } from "expo-router";
import { useBaby } from "@/lib/context";
import { friendlyDate } from "@/lib/care-format";
import { messageFor } from "../lib/models";
import { ApiError } from "../lib/api";
import { knownNotPhoto, knownPhoto, knownVideo, playableVideo, knownPlayableVideo } from "../lib/concerns";
import { attachmentInfo } from "../lib/photo-cache";
import { recordDay } from "../lib/tracker";
import { entryRoute, filterItems, isPaper, sourceWords, type GalleryItem, type GallerySource, type GalleryType } from "../lib/gallery";
import { useGallery } from "../lib/use-gallery";
import { canChangeToday, canGoOnToday, canShow, captionFor, chosenFor, detailFor, holding as holdingList, listWith, notShared, pendingShares, pendingStatus, roomOnToday, todayFull, todayRefusal } from "../lib/today-photos";
import { todayChangeSize, SavedNotKept, confirmedToday, changeTodayPhotos, useAddPhotos, useTodayPhotos } from "../lib/use-today-photos";
import { canChangeBaby, isCaregiver } from "../lib/spaces";
import { ownUploads } from "../lib/family-access";
import { canRemove, entriesToDelete, momentDeletion, removePhotos, undoRemoval } from "../lib/album";
import { holdLonger } from "../lib/quick-care";
import { openAttachment } from "../lib/files";
import { undoGrace, undoShown, undoWindow } from "../lib/running-feed";
import { HeaderPill } from "../components/tab-stack";
import { AlbumTile } from "../components/album-tile";
import { SelectDrag } from "../components/select-drag";
import { PhotoViewer, ViewerButton } from "../components/photo-viewer";
import { ActionSheet, type MenuAction } from "../components/detail-chrome";
import { deleteWithUndo } from "../components/record-menu";
import { VideoPlayback, videoPlaybackSupported } from "../components/video-tile";
import { SavedThumb } from "@/components/saved-thumb";
import { Button, Copy, Empty, FilterChips, Grouped, Loading, Notice, Row, Screen, tap, useToast } from "@/components/ui";
import TodayPhotos from "./today-photos";

/** Enough to fill a small phone's screen a few times over. More load only when she asks, so no tile below is fetched. */
const pageSize = 24;

/** One baby's photos and papers as one album. Opened to choose for Today (`today=1`), it's Photos for Today. */
export default function Photos() {
  const { child, today } = useLocalSearchParams<{ child?: string; today?: string }>();
  return today ? <TodayPhotos /> : <Album key={child} childId={child} />;
}

/**
 * Photos & papers (#990) as an album, like Photos on the iPhone (Leon, Dec 9): a square grid, newest first; a photo opens
 * full screen to swipe through, with its own actions; a long press peeks at one with the same actions (Dec 10); Select
 * picks several to show on Today or take off their entries.
 * Every item comes from `useGallery`, so each keeps its own entry's access, and one taken back leaves at once.
 */
function Album({ childId }: { childId?: string }) {
  const b = useBaby(), toast = useToast(), add = useAddPhotos(), bootstrap = b.state.bootstrap, child = bootstrap?.children.find((one) => one.id === childId),
    timeZone = bootstrap?.profile.timezone, { rows, failed, items, retry } = useGallery(childId),
    [type, setType] = useState<GalleryType>("all"), [chosen, setSource] = useState<GallerySource | "all">("all"), [shown, setShown] = useState(pageSize),
    [known, setKnown] = useState(0), [, setTyped] = useState(0), [picking, setPicking] = useState<string[] | null>(null), [viewing, setViewing] = useState<string | null>(null), [playing, setPlaying] = useState<string | null>(null), [peek, setPeek] = useState<{ id: string; open: boolean }>(),
    removed = useRef(new Set<string>()), confirmed = useRef(new Set<string>()), selectionSession = useRef(0), [retryToday, setRetryToday] = useState<{ session: number; adding: boolean; attempted: Set<string> }>(),
    [removeMenu, setRemoveMenu] = useState(false),
    [notice, setNotice] = useState<{ text: string; at: number }>(), [busy, setBusy] = useState(false), working = useRef(false),
    // What she just did, on screen before its write lands: photos on their way off their entries, and Today's changes.
    [leaving, setLeaving] = useState<readonly string[]>([]), [flips, setFlips] = useState<Readonly<Record<string, { on: boolean; mark: number }>>>({}),
    flipped = useRef(0), open = useRef(viewing), hands = useRef<Hands>(null!),
    // For slide to select: the page, where it's scrolled to while she's choosing, and the footer docked over its bottom.
    scroller = useRef<ScrollView>(null), scrolled = useRef(0), dock = useRef<View>(null), [holding, setHolding] = useState(false);
  // Side by side the two selection buttons would lose the ends of their words.
  const stacked = useWindowDimensions().fontScale >= 1.3;
  open.current = viewing;
  const sources = (Object.keys(sourceWords) as GallerySource[]).filter((one) => items.some((item) => item.source === one)),
    // A place that's gone (its last item deleted or taken back) shows everything again rather than an empty choice.
    source = chosen === "all" || sources.includes(chosen) ? chosen : "all";
  // Sorted once per choice, and again only when a tile turns out to be a file, not as each one loads.
  const showing = useMemo(() => filterItems(items, type, source), [items, type, source, known]);
  const today = useTodayPhotos(childId ?? ""),
    onToday = new Set(childId ? today.chosen : []),
    // With Today shared, a caregiver has none to change: no Show on Today, Remove from Today or Choose for Today.
    todayOk = canChangeToday(bootstrap, child);
  if (childId) for (const file of today.waiting) { onToday.add(file.id); if (file.uploaded_id) onToday.add(file.uploaded_id); }
  for (const [id, one] of Object.entries(flips)) if (one.on) onToday.add(id); else onToday.delete(id);
  const own = ownUploads(b.state, rows), byId = new Map(items.map((item) => [item.id, item])),
    // Papers open on their own page; the viewer swipes through the photos.
    photos = showing.filter((item) => !isPaper(item) && !knownVideo(item.id)),
    // Only those still here count, so one taken back while she's choosing drops out of the count and the actions.
    picked = (picking ?? []).flatMap((id) => byId.get(id) ?? []), showable = picked.filter(canShow),
    showableOnToday = showable.filter((item) => onToday.has(item.id)),
    showableOffToday = showable.filter((item) => !onToday.has(item.id)),
    removable = picked.filter((item) => canRemove(item, bootstrap, own));
  const openRequest = useRef(0), visibleItems = useRef(byId);
  visibleItems.current = byId;
  useEffect(() => () => { openRequest.current++; }, []);
  // A photo taken back or moved to Just me while its menu is open is let go, so if it's shared again the menu doesn't open by itself.
  const gone = !!peek && !byId.has(peek.id);
  useEffect(() => { if (gone) setPeek(undefined); }, [gone]);
  const playingGone = !!playing && !byId.has(playing);
  useEffect(() => { if (playingGone || b.needsSignIn) setPlaying(null); }, [playingGone, b.needsSignIn]);
  useEffect(() => { if (!picking || (!showableOnToday.length && !removable.length)) setRemoveMenu(false); }, [picking, showableOnToday.length, removable.length]);
  useEffect(() => {
    const selected = new Set(picking);
    for (const seen of [confirmed.current, removed.current]) for (const id of seen) if (!selected.has(id)) seen.delete(id);
  }, [picking]);
  if (!child) return <Screen title="Photos & papers" back><Notice>This baby isn’t on this phone.</Notice></Screen>;

  /** One action at a time, however quick the taps. */
  async function run(action: () => Promise<unknown>) {
    if (working.current) return;
    working.current = true;
    setBusy(true);
    try { await action(); } catch (e) { say(messageFor(e)); } finally { working.current = false; setBusy(false); }
  }
  // The viewer covers the page's toasts, so what it needs to say goes on the viewer.
  const say = (message: string) => open.current ? setNotice({ text: message, at: Date.now() }) : void toast(message);
  /**
   * Why a Today change went back: full, as the API found it with another phone's choices (422), or the write failed. Or it
   * didn't go back: the API took it and this phone couldn't save it.
   */
  const unchanged = (e: unknown) => e instanceof SavedNotKept ? e.message : e instanceof ApiError && e.status === 422 ? todayRefusal(e.message) : `Today didn’t change. ${messageFor(e)}`;
  // Multiple requests may commit independently. Keep the selection for a retry.
  // After partial success the remaining request may be small. Keep the
  // original selection in control until every change has a confirmed reply.
  const session = selectionSession.current;
  const retrySelection = picking && retryToday?.session === session ? retryToday : undefined;
  const largeSelection = !!retrySelection || (picking?.length ?? 0) > todayChangeSize;
  const interrupted = "Some changes may already be on Today. Check Photos for Today before trying again.";
  function finishLarge(words: string) {
    setPicking(current => current === picking ? null : current);
    say(words);
  }
  /** Shows a Today change at once; the returned call lets it go once its write has landed or failed. */
  function flip(ids: readonly string[], on: boolean) {
    const mark = ++flipped.current;
    setFlips((now) => ({ ...now, ...Object.fromEntries(ids.map((id) => [id, { on, mark }])) }));
    return () => setFlips((now) => {
      const next = { ...now };
      for (const id of ids) if (next[id]?.mark === mark) delete next[id];
      return next;
    });
  }
  /**
   * On Today, newest first, or nothing at all if they don't all fit. Shown at once when this phone sees room, then decided
   * again in the write's own turn, from her list and what's on its way as this phone holds them then, so nothing she chose
   * is pushed off and none is quietly dropped. If that turn finds no room, or the write fails, they go back and she's told.
   */
  function showOnToday(list: readonly GalleryItem[]) {
    const adding = list.filter((item) => !onToday.has(item.id)), ids = [...new Set(adding.map((item) => item.id))], latest = b.latest(),
      // What her changes still on their way will do to the list this phone holds now: one coming takes room, one going frees it.
      kept = new Set([...chosenFor(latest.bootstrap, child!.id), ...today.chosen, ...today.waiting.flatMap((file) => file.uploaded_id ? [file.id, file.uploaded_id] : [file.id])]),
      pending = Object.entries(flips).reduce((n, [id, one]) => n + (one.on === kept.has(id) ? 0 : one.on ? 1 : -1), 0);
    if (!ids.length && !retrySelection) { setPicking(null); return say("Already on Today."); }
    // Just me, or full, she keeps her choice, to change it.
    if (adding.some((item) => !canGoOnToday(latest.bootstrap, child!.id, item))) return say(notShared);
    if (ids.length > roomOnToday(latest, child!.id) - pending) return say(todayFull);
    const large = largeSelection || ids.length > todayChangeSize;
    if (!large) setPicking(null);
    const attempted = new Set([...(retrySelection?.attempted ?? []), ...ids]);
    const selected = list.map(item => item.id).filter(id => attempted.has(id));
    const settle = flip(ids, true);
    if (!large && !open.current) toast(ids.length > 1 ? `${ids.length} photos on Today.` : "On Today.");
    let answer = "none" as "added" | "none" | "full";
    return changeTodayPhotos(b, (now, state) => {
      const mine = now.filter((one) => one.child === child!.id).map((one) => one.id),
        ordered = new Set(selected.filter(id => !retrySelection || !confirmed.current.has(id) || mine.includes(id))),
        fresh = [...ordered].filter((id) => !mine.includes(id)),
        next = listWith(now, child!.id, [...ordered, ...mine.filter(id => !ordered.has(id))]);
      if (!fresh.length) return null;
      if (fresh.length > roomOnToday({ ...state, bootstrap: holdingList(state.bootstrap!, now) }, child!.id)
        || next.length !== now.length + fresh.length) { answer = "full"; return null; }
      answer = "added";
      return next;
    }, undefined, retrySelection ? child!.id : undefined).then(() => {
      settle();
      if (answer === "full") say(todayFull);
      else if (large) finishLarge("Photos added to Today.");
    }, (e) => {
      settle();
      if (large && picking && session === selectionSession.current) {
        // A mixed selection also contains photos that were already on
        // Today. Their removal by another parent is not an unfinished add.
        const acknowledged = new Set([...onToday, ...confirmedToday(b, e, child!.id)]);
        for (const item of list) if (acknowledged.has(item.id)) confirmed.current.add(item.id);
        setRetryToday({ session, adding: true, attempted });
      }
      say(large ? interrupted : unchanged(e));
    });
  }
  // Removing a tile can also publish the other photos on a pending entry.
  // That can span multiple requests even for a small selection.
  const pendingForChild = b.state.todayPending?.some(one => one.child === child?.id);
  const carefulRemoval = largeSelection || pendingForChild;

  function takeOffToday(list: readonly GalleryItem[], words = "Taken off Today.", exitPicking = true) {
    const ids = [...new Set(list.map((item) => item.id))];
    if (!ids.length) return;
    const drop = new Set(ids.filter(id => !(exitPicking && retrySelection && removed.current.has(id))));
    const large = carefulRemoval || ids.length > todayChangeSize;
    if (exitPicking && !large) setPicking(null);
    const settle = flip(ids, false);
    // In the viewer its button says so; anywhere else she's told, as Show on Today tells her.
    if (!large && !open.current) toast(words);
    const pendingDrop = (state: ReturnType<typeof b.latest>) => {
      const records = new Set<string>(), keep: string[] = [];
      for (const one of state.todayPending ?? []) {
        if (one.child !== child!.id) continue;
        const status = pendingStatus(state, one);
        if (status === "drop") continue;
        if ("landed" in status && status.landed.some((id) => drop.has(id))) {
          records.add(one.record);
          if (pendingShares(state, one)) keep.push(...status.landed.filter((id) => !drop.has(id)));
        } else if ("waiting" in status && status.waiting.length > 0
          && status.waiting.every((file) => drop.has(file.id) || (!!file.uploaded_id && drop.has(file.uploaded_id)))) {
          records.add(one.record);
        }
      }
      return { records, keep };
    };
    return changeTodayPhotos(b, (now, state) => {
      const mine = now.filter((one) => one.child === child!.id).map((one) => one.id).filter((id) => !drop.has(id)),
        { keep } = pendingDrop(state), extra = keep.filter((id) => !mine.includes(id));
      return listWith(now, child!.id, [...extra, ...mine]);
    }, (one, state) => pendingDrop(state).records.has(one.record), retrySelection ? child!.id : undefined)
      .then(() => { settle(); if (large) finishLarge(words); }, (e) => {
      settle();
      if (large && picking && exitPicking && session === selectionSession.current) {
        // Already-off tiles in a mixed selection were never removal targets.
        // Preserve them across refresh unless she deselects and picks again.
        for (const id of picking) if (!drop.has(id)) removed.current.add(id);
        for (const id of confirmedToday(b, e, child!.id, "removed")) removed.current.add(id);
        setRetryToday({ session, adding: false, attempted: new Set() });
      }
      say(large ? interrupted : unchanged(e));
    });
  }
  /** Off Today at once; back on, and she's told, if the write fails. */
  const offToday = (item: GalleryItem) => takeOffToday([item], "Removed from Today.", false);
  /**
   * Asked first; then they're off their entries at once, held on this phone while Undo shows. Removing a photo only ever
   * removes the photo (Leon, Dec 11, after build 75): a parent is offered to delete the moment too only when nothing at
   * all would be left on it, and Remove photo is still the highlighted choice. A whole moment is deleted from its page.
   */
  function remove(list: readonly GalleryItem[]) {
    // Her place in each family as it is when she taps: if it changes while she's asked, nothing is removed.
    const many = list.length > 1, before = b.state.bootstrap?.spaces, empties = momentDeletion(list, b.latest());
    const photosOnly = () => void run(async () => {
      // Off the grid at once; back, and she's told, if they can't be removed. The viewer closes once it's done.
      const gone = list.map((item) => item.id);
      setLeaving((now) => [...now, ...gone]);
      if (!open.current) setPicking(null);
      const reader = await AccessibilityInfo.isScreenReaderEnabled().catch(() => false),
        ids = await removePhotos(b, list, undoWindow(reader), before).finally(() => setLeaving((now) => now.filter((id) => !gone.includes(id))));
      if (!ids) return say(many ? "Those photos couldn’t be removed here. Open their entries to change them." : "This photo couldn’t be removed here. Open its entry to change it.");
      const until = Date.now() + undoShown(reader);
      await holdLonger(b, ids, until + undoGrace);
      setViewing(null);
      setPicking(null);
      // At an API that keeps them, a removed photo is in Recently Deleted for its days, and the toast says so.
      toast((b.latest ? b.latest() : b.state).bootstrap?.recently_deleted ? `${many ? `${list.length} photos` : "Photo"} moved to Recently Deleted.` : many ? `${list.length} photos removed.` : "Photo removed.", { label: "Undo", until, held: true,
        onPress: async () => {
          try { toast(await undoRemoval(b, ids) ? "Undone." : "Too late to undo: it was already sent."); } catch (e) { toast(messageFor(e)); }
        } });
    });
    if (!empties) return Alert.alert(many ? `Remove ${list.length} photos?` : "Remove this photo?", `${many ? "They come" : "It comes"} off ${many ? "their entries" : "its entry"}. The ${many ? "entries stay" : "entry stays"}, with ${many ? "their" : "its"} words.${
      isCaregiver(b.state.bootstrap) ? "" : `\n\nTo delete ${many ? "a" : "the"} whole moment, open it.`}`, [
      { text: "Keep", style: "cancel" },
      { text: "Remove", style: "destructive", onPress: photosOnly },
    ]);
    const several = empties.length > 1;
    /**
     * The empty moments go, held here while Undo shows; as she was told, or not at all. That's asked again in the write
     * that queues the deletes. Their photos leave the grid at once, and come back if not.
     */
    const momentsToo = () => void run(async () => {
      const cannot = () => say(several ? "Those moments couldn’t be deleted here. Open them to change them." : "This moment couldn’t be deleted here. Open it to change it.");
      if (!entriesToDelete(b.latest(), empties)) return cannot();
      const gone = list.map((item) => item.id);
      setLeaving((now) => [...now, ...gone]);
      let done = false;
      try {
        done = await deleteWithUndo(b, toast, empties, several ? `${empties.length} moments` : "Moment", () => { setViewing(null); setPicking(null); },
          (state) => !!entriesToDelete(state, empties));
      } finally {
        setLeaving((now) => now.filter((id) => !gone.includes(id)));
      }
      if (!done) cannot();
    });
    Alert.alert(many ? `Remove ${list.length} photos?` : "Remove this photo?",
      `Nothing else is on ${several ? "their moments" : many ? "their moment" : "its moment"}: no words and no other photos.`, [
      { text: "Keep", style: "cancel" },
      { text: many ? "Remove photos" : "Remove photo", isPreferred: true, onPress: photosOnly },
      { text: several ? "Delete the empty moments too" : "Delete the empty moment too", style: "destructive", onPress: momentsToo },
    ]);
  }
  /** A file's type is read: one that's not a photo moves to Papers, and one that is can now be removed. */
  const typeRead = (id: string) => knownNotPhoto(id) ? setKnown((n) => n + 1) : setTyped((n) => n + 1);
  const openPaper = (item: GalleryItem) => router.push({ pathname: "/photo", params: { id: item.id, record: item.record.id, kind: item.record.kind, source: item.source, child: child.id } });
  const selectable = (item: GalleryItem) => !isPaper(item) && !knownVideo(item.id);
  function openItem(item: GalleryItem) {
    const { id } = item, request = ++openRequest.current;
    const show = (video: boolean) => {
      if (request !== openRequest.current || !visibleItems.current.has(id) || b.keeps?.() === false) return;
      if (video) {
        if (videoPlaybackSupported()) setPlaying(id);
        else toast("Open Håfa Baby on your phone to play this video.");
      } else if (isPaper(item) || knownVideo(id)) openPaper(item);
      else { setNotice(undefined); setViewing(id); }
    };
    if (knownVideo(id) || knownPhoto(id) || knownNotPhoto(id)) {
      show(knownPlayableVideo(id));
      return;
    }
    void attachmentInfo(b, id).then(file => show(playableVideo(file.mime_type)), () => show(false));
  }
  // Not one of `run`'s: Today's writes queue on their own (changeTodayPhotos), so a change shows at once and nothing greys.
  const toggleToday = (item: GalleryItem) => void (onToday.has(item.id) ? offToday(item) : showOnToday([item]));
  const share = (item: GalleryItem) => void run(() => openAttachment(b.api, item.id, b.getToken, b.owner, b.current));
  /**
   * One item's own actions, as the long-press menu and VoiceOver offer them: the viewer's, through the same calls and the
   * same rules. A paper only opens.
   */
  function actionsFor(item: GalleryItem): MenuAction[] {
    if (knownPlayableVideo(item.id)) return [{ title: "Play video", icon: "play", onPress: () => openItem(item) }];
    if (isPaper(item)) return [{ title: "Open", icon: "document-text-outline", onPress: () => openPaper(item) }];
    const on = onToday.has(item.id);
    // While a Share or a Remove is still going they're greyed, and one that gets through anyway says so.
    const guard = (go: () => void) => () => working.current ? toast("Still working on the last one. Try again in a moment.") : go();
    return [
      // It opens nothing over the menu, so it needn't wait for the menu to go.
      ...canShow(item) && todayOk ? [{ title: on ? "Remove from Today" : "Show on Today", icon: on ? "remove-circle-outline" as const : "sunny-outline" as const, now: true, onPress: () => toggleToday(item) }] : [],
      { title: "Share", icon: "share-outline" as const, onPress: () => share(item) },
      ...canRemove(item, bootstrap, own) ? [{ title: "Remove photo", icon: "trash-outline" as const, destructive: true, onPress: () => remove([item]) }] : [],
    ].map((one) => ({ ...one, disabled: busy, onPress: guard(one.onPress) }));
  }
  // The last one stays drawn while the menu fades out, so it doesn't empty as it goes.
  const peeking = peek && byId.get(peek.id);
  const pick = (id: string) => setPicking((now) => now && (now.includes(id) ? now.filter((one) => one !== id) : [...now, id]));
  // What a tile does, read as it's used, so a tile is drawn again only when what it shows changes.
  hands.current = {
    tap: (id) => { const item = byId.get(id); if (!item) return; if (picking) return void (selectable(item) && pick(id)); openItem(item); },
    // Held, as in Photos: a large look and its actions, with a firmer tap than a choice.
    hold: (id) => { tap("hold"); setPeek({ id, open: true }); },
    action: (id, name) => { const item = byId.get(id); if (item) actionsFor(item).find((one) => one.title === name)?.onPress(); },
    known: typeRead,
  };
  const tiles = (leaving.length ? showing.filter((item) => !leaving.includes(item.id)) : showing).slice(0, shown), chosenNow = new Set(picking),
    allOnToday = retrySelection ? !retrySelection.adding : showable.length > 0 && showableOffToday.length === 0,
    someOnToday = showableOnToday.length > 0 && showableOffToday.length > 0,
    todayTitle = allOnToday ? "Take off Today" : someOnToday ? "Show all on Today" : "Show on Today",
    applyToday = () => allOnToday
      ? takeOffToday(retrySelection ? showable : showableOnToday)
      : showOnToday(showable),
    todayPress = () => (allOnToday ? carefulRemoval : largeSelection) ? run(async () => applyToday()) : applyToday(),
    removeActions: MenuAction[] = [
      ...showableOnToday.length ? [{ title: `Take off Today (${showableOnToday.length})`, icon: "remove-circle-outline" as const, now: true, disabled: busy,
        onPress: () => void run(async () => takeOffToday(showableOnToday)) }] : [],
      ...removable.length ? [{ title: `Remove ${removable.length} ${removable.length === 1 ? "photo" : "photos"}`, icon: "trash-outline" as const, destructive: true, disabled: busy,
        onPress: () => working.current ? toast("Still working on the last one. Try again in a moment.") : remove(removable) }] : [],
    ];
  const label = (item: GalleryItem) => `${knownVideo(item.id) ? "Video" : isPaper(item) ? "Paper" : "Photo"} from ${sourceWords[item.source]}, ${friendlyDate(recordDay(item.record.occurred_at, timeZone))}${onToday.has(item.id) ? ", on Today" : ""}`;
  return <Screen title="Photos & papers" subtitle={child.name} back scrollRef={scroller} onScrollY={picking ? (y) => { scrolled.current = y; } : undefined} scrollEnabled={!picking || !holding}
    action={items.length ? <HeaderPill title={picking ? "Done" : "Select"} onPress={() => { selectionSession.current++; confirmed.current.clear(); removed.current.clear(); setRetryToday(undefined); setPicking(picking ? null : []); }} /> : undefined}
    footer={picking && <View ref={dock} style={{ gap: 8 }}>
      <Copy kind="small" tone="muted" align="center" lines={1}>{picked.length ? `${picked.length} selected` : stacked ? "Tap photos to choose" : "Tap or slide across photos to choose them"}</Copy>
      <View style={{ flexDirection: stacked ? "column" : "row", gap: 8 }}>
        {todayOk && <View style={stacked ? undefined : { flex: 1, minWidth: 0 }}>
          <Button secondary lines={1} maxFontSizeMultiplier={1.4} title={todayTitle} disabled={busy || !showable.length} onPress={todayPress} />
        </View>}
        <View style={stacked ? undefined : { flex: 1, minWidth: 0 }}>
          <Button secondary lines={1} maxFontSizeMultiplier={1.4} title={todayOk ? "Remove…" : "Remove"}
            disabled={busy || (todayOk ? !removable.length && !showableOnToday.length : !removable.length)}
            onPress={todayOk ? () => setRemoveMenu(true) : () => remove(removable)} />
        </View>
      </View>
    </View>}>
    {/* Always here, so nothing above the grid arrives once photos load. A moment is a parent's to keep, so only they add. */}
    {(canChangeBaby(bootstrap, child) || todayOk) && <Grouped>
      {canChangeBaby(bootstrap, child) && <Row title="Add photos" detail="Pick a few, add a line if you like, and Save" icon="camera-outline"
        onPress={() => add(child.id, false, toast)} />}
      {todayOk && <Row title="Choose for Today" detail="Tick a few to show under the date" icon="sunny-outline"
        onPress={() => router.push({ pathname: "/photos", params: { child: child.id, today: "1" } })} />}
    </Grouped>}
    <View style={{ gap: 8 }}>
      {/* Capped, so at the largest text the grid still starts on a small phone's first screen. */}
      <FilterChips wrap maxFontSizeMultiplier={1.5} label="Show" value={type} onChange={(value) => { setType(value as GalleryType); setShown(pageSize); }} options={[
        { label: "All", value: "all" }, { label: "Photos", value: "photos" }, { label: "Papers", value: "papers" }]} />
      {sources.length > 1 && <FilterChips maxFontSizeMultiplier={1.5} label="From" value={source} onChange={(value) => { setSource(value as GallerySource | "all"); setShown(pageSize); }}
        options={[{ label: "Everywhere", value: "all" }, ...sources.map((one) => ({ label: sourceWords[one], value: one }))]} />}
    </View>
    {failed && <View style={{ gap: 8 }}>
      <Notice>{items.length ? "Showing what’s on this phone. Older photos and papers need a connection." : "Photos and papers need a connection to load."}</Notice>
      <Button secondary title="Try again" onPress={retry} />
    </View>}
    {!rows && !failed && !items.length ? <Loading label="Looking for photos and papers…" />
      : !showing.length && items.length ? <Copy tone="muted">Nothing here with this choice.</Copy>
      // Couldn't load says so above. Only a finished look can say there are none.
      : !showing.length ? !failed && <Empty tight drawing="photos" title="No photos or papers yet" body="Photos on moments, milestones, diapers, concerns and the journal show here, with visit and hospital papers." />
      // In Select, a finger slid sideways across the grid picks what it passes, as in Photos; Show on Today and Remove check them as a tap's.
      : <SelectDrag testID="album" style={{ flexDirection: "row", flexWrap: "wrap", marginHorizontal: -1 }} on={!!picking} ids={tiles.map((item) => item.id)}
        picked={picking ?? []} choosable={(id) => { const item = byId.get(id); return !!item && selectable(item); }} onPick={setPicking} onHold={setHolding}
        scroller={scroller} offset={scrolled} cover={dock}>
        {tiles.map((item) =>
          <Tile key={item.id} id={item.id} label={label(item)} choosing={!!picking} disabled={!selectable(item)} picked={chosenNow.has(item.id)} onToday={onToday.has(item.id)}
            actions={picking ? "" : actionsFor(item).map((one) => one.title).join("\n")} on={hands} />)}
      </SelectDrag>}
    {showing.length > shown && <Button secondary title="Show more" onPress={() => setShown((n) => n + pageSize)} />}
    {/* Last, as in Photos, and drawn from the bootstrap she opened with, so it never arrives late or moves what's above. */}
    {bootstrap?.recently_deleted && <Grouped>
      <Row title="Recently Deleted" detail={`Kept ${bootstrap.recently_deleted.days} days, then erased`} icon="trash-outline"
        onPress={() => router.push("/recently-deleted")} />
    </Grouped>}
    {playing && !playingGone && <VideoPlayback id={playing} onClose={() => setPlaying(null)} />}
    {!!viewing && <PhotoViewer start={viewing} onClose={() => setViewing(null)} notice={notice}
      photos={photos.map((item) => ({ key: item.id, caption: captionFor(item.record, timeZone), detail: detailFor(item, timeZone), entry: () => router.push(entryRoute(item.record)) }))}
      actions={(photo) => {
        const item = byId.get(photo.key);
        if (!item) return null;
        const on = onToday.has(item.id);
        return <>
          {canShow(item) && todayOk && <ViewerButton icon={on ? "remove-circle-outline" : "sunny-outline"} title={on ? "Remove from Today" : "Show on Today"} busy={busy}
            onPress={() => { setNotice(undefined); toggleToday(item); }} />}
          <ViewerButton icon="share-outline" title="Share" busy={busy} onPress={() => share(item)} />
          <RemoveButton item={item} may={canRemove(item, bootstrap, own)} busy={busy} onPress={() => remove([item])} onKnown={() => setTyped((n) => n + 1)} />
        </>;
      }} />}
    {/* Its picture reads its type as it loads, so Remove can come once it's known to be a photo. */}
    <ActionSheet visible={!!peeking && peek.open} onClose={() => setPeek((now) => now && { ...now, open: false })} title={peeking && captionFor(peeking.record, timeZone)} actions={peeking ? actionsFor(peeking) : []}
      preview={peeking && { label: knownPlayableVideo(peeking.id) ? "Play this video" : isPaper(peeking) ? "Open this paper" : "Open this photo", onPress: () => openItem(peeking),
        content: <SavedThumb key={peeking.id} id={peeking.id} sharp videoPoster onKnown={() => typeRead(peeking.id)} /> }} />
    <ActionSheet visible={removeMenu && !!picking && removeActions.length > 0} onClose={() => setRemoveMenu(false)} actions={removeActions} />
  </Screen>;
}

/**
 * Remove photo in the viewer: only once this phone has read the file as an image. One whose tile never loaded (further
 * down the album) is looked up here, and until then there's no Remove.
 */
function RemoveButton({ item, may, busy, onPress, onKnown }: { item: GalleryItem; may: boolean; busy: boolean; onPress: () => void; onKnown: () => void }) {
  const b = useBaby();
  useEffect(() => {
    if (knownPhoto(item.id) || knownNotPhoto(item.id)) return;
    let active = true;
    void attachmentInfo(b, item.id).then(() => { if (active) onKnown(); }).catch(() => undefined);
    return () => { active = false; };
  }, [item.id]);
  return may ? <ViewerButton icon="trash-outline" title="Remove photo" busy={busy} onPress={onPress} /> : null;
}

interface Hands { tap: (id: string) => void; hold: (id: string) => void; action: (id: string, name: string) => void; known: (id: string) => void }
/**
 * One tile of the album, drawn again only when what it shows changes, so a tick, a sun or a photo leaving redraws that
 * tile alone. While choosing, a paper stays where it is, dimmed: Today and Remove are for photos. VoiceOver has the same
 * actions as the long press (`actions`, one per line).
 */
const Tile = memo(function Tile({ id, label, choosing, disabled, picked, onToday, actions, on }: { id: string; label: string; choosing: boolean; disabled: boolean;
  picked: boolean; onToday: boolean; actions: string; on: MutableRefObject<Hands> }) {
  const names = actions ? actions.split("\n") : [];
  return <AlbumTile id={id} videoPoster accessibilityRole={choosing ? "checkbox" : "button"} accessibilityLabel={label}
    accessibilityState={choosing ? { checked: picked, disabled } : undefined} picked={choosing && !disabled ? picked : undefined} dim={choosing && disabled}
    onToday={onToday} onKnown={() => on.current.known(id)} onPress={() => on.current.tap(id)}
    // Sooner than a press's usual half second, as Photos' own peek comes.
    delayLongPress={350} onLongPress={choosing ? undefined : () => on.current.hold(id)}
    accessibilityActions={names.length ? names.map((name) => ({ name, label: name })) : undefined}
    onAccessibilityAction={(e) => on.current.action(id, e.nativeEvent.actionName)} />;
});
