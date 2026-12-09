import { useEffect, useMemo, useRef, useState } from "react";
import { AccessibilityInfo, Alert, View } from "react-native";
import { router, useLocalSearchParams } from "expo-router";
import { useBaby } from "@/lib/context";
import { friendlyDate } from "@/lib/care-format";
import { messageFor } from "../lib/models";
import { knownNotPhoto, knownPhoto, rememberAttachmentType } from "../lib/concerns";
import { recordDay } from "../lib/tracker";
import { entryRoute, filterItems, isPaper, sourceWords, type GalleryItem, type GallerySource, type GalleryType } from "../lib/gallery";
import { useGallery } from "../lib/use-gallery";
import { canShow, captionFor, chosenFor, detailFor, listWith, roomOnToday, todayFull } from "../lib/today-photos";
import { changeTodayPhotos, useAddPhotos } from "../lib/use-today-photos";
import { canChangeBaby } from "../lib/spaces";
import { ownUploads } from "../lib/family-access";
import { canRemove, removePhotos, undoRemoval } from "../lib/album";
import { holdLonger } from "../lib/quick-care";
import { openAttachment } from "../lib/files";
import { undoGrace, undoShown, undoWindow } from "../lib/running-feed";
import { AlbumTile } from "../components/album-tile";
import { PhotoViewer, ViewerButton } from "../components/photo-viewer";
import { ActionSheet, type MenuAction } from "../components/detail-chrome";
import { SavedThumb } from "@/components/saved-thumb";
import { Button, Copy, FilterChips, Grouped, HeaderAction, Loading, Notice, Row, Screen, tap, useToast } from "@/components/ui";
import TodayPhotos from "./today-photos";

/** Enough to fill a small phone's screen a few times over. More load only when she asks, so no tile below is fetched. */
const pageSize = 24;

/** One baby's photos and papers as one album. Opened to choose for Today (`today=1`), it's Photos for Today. */
export default function Photos() {
  const { child, today } = useLocalSearchParams<{ child?: string; today?: string }>();
  return today ? <TodayPhotos /> : <Album childId={child} />;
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
    [known, setKnown] = useState(0), [, setTyped] = useState(0), [picking, setPicking] = useState<string[] | null>(null), [viewing, setViewing] = useState<string | null>(null), [peek, setPeek] = useState<{ id: string; open: boolean }>(),
    [notice, setNotice] = useState<{ text: string; at: number }>(), [busy, setBusy] = useState(false), working = useRef(false);
  const sources = (Object.keys(sourceWords) as GallerySource[]).filter((one) => items.some((item) => item.source === one)),
    // A place that's gone (its last item deleted or taken back) shows everything again rather than an empty choice.
    source = chosen === "all" || sources.includes(chosen) ? chosen : "all";
  // Sorted once per choice, and again only when a tile turns out to be a file, not as each one loads.
  const showing = useMemo(() => filterItems(items, type, source), [items, type, source, known]);
  const own = ownUploads(b.state, rows), byId = new Map(items.map((item) => [item.id, item])), onToday = new Set(childId ? chosenFor(bootstrap, childId) : []),
    // Papers open on their own page; the viewer swipes through the photos.
    photos = showing.filter((item) => !isPaper(item)),
    // Only those still here count, so one taken back while she's choosing drops out of the count and the actions.
    picked = (picking ?? []).flatMap((id) => byId.get(id) ?? []), showable = picked.filter(canShow), removable = picked.filter((item) => canRemove(item, bootstrap, own));
  // A photo taken back or moved to Just me while its menu is open is let go, so if it's shared again the menu doesn't open by itself.
  const gone = !!peek && !byId.has(peek.id);
  useEffect(() => { if (gone) setPeek(undefined); }, [gone]);
  if (!child) return <Screen title="Photos & papers" back><Notice>This baby isn’t on this phone.</Notice></Screen>;

  /** One action at a time, however quick the taps. */
  async function run(action: () => Promise<unknown>) {
    if (working.current) return;
    working.current = true;
    setBusy(true);
    try { await action(); } catch (e) { say(messageFor(e)); } finally { working.current = false; setBusy(false); }
  }
  // The viewer covers the page's toasts, so what it needs to say goes on the viewer.
  const say = (message: string) => viewing ? setNotice({ text: message, at: Date.now() }) : void toast(message);
  /**
   * On Today, newest first, or nothing at all if they don't all fit. Decided in the write's own turn, from her list and
   * what's on its way as this phone holds them then, so nothing she chose is pushed off and none is quietly dropped.
   */
  async function showOnToday(list: readonly GalleryItem[]) {
    let answer = "none" as "added" | "none" | "full", added = 0;
    await changeTodayPhotos(b, (now, state) => {
      const mine = now.filter((one) => one.child === child!.id).map((one) => one.id), ids = [...new Set(list.map((item) => item.id))].filter((id) => !mine.includes(id)),
        next = listWith(now, child!.id, [...ids, ...mine]);
      if (!ids.length) return null;
      if (ids.length > roomOnToday({ ...state, bootstrap: { ...state.bootstrap!, profile: { ...state.bootstrap!.profile, today_photos: now } } })
        || next.length !== now.length + ids.length) { answer = "full"; return null; }
      answer = "added"; added = ids.length;
      return next;
    });
    if (answer === "full") return say(todayFull);
    if (answer === "none") say("Already on Today.");
    else if (!viewing) toast(added > 1 ? `${added} photos on Today.` : "On Today.");
    setPicking(null);
  }
  const offToday = (item: GalleryItem) => changeTodayPhotos(b, (now) =>
    listWith(now, child!.id, now.filter((one) => one.child === child!.id && one.id !== item.id).map((one) => one.id)));
  /** Asked first; then they're off their entries at once, held on this phone while Undo shows. */
  function remove(list: readonly GalleryItem[]) {
    // Her place in each family as it is when she taps: if it changes while she's asked, nothing is removed.
    const many = list.length > 1, before = b.state.bootstrap?.spaces;
    Alert.alert(many ? `Remove ${list.length} photos?` : "Remove this photo?", `${many ? "They come" : "It comes"} off ${many ? "their entries" : "its entry"}. The ${many ? "entries stay" : "entry stays"}, with ${many ? "their" : "its"} words.`, [
      { text: "Keep", style: "cancel" },
      { text: "Remove", style: "destructive", onPress: () => void run(async () => {
        const reader = await AccessibilityInfo.isScreenReaderEnabled().catch(() => false), ids = await removePhotos(b, list, undoWindow(reader), before);
        if (!ids) return say(many ? "Those photos couldn’t be removed here. Open their entries to change them." : "This photo couldn’t be removed here. Open its entry to change it.");
        const until = Date.now() + undoShown(reader);
        await holdLonger(b, ids, until + undoGrace);
        setViewing(null);
        setPicking(null);
        toast(many ? `${list.length} photos removed.` : "Photo removed.", { label: "Undo", until, held: true,
          onPress: async () => {
            try { toast(await undoRemoval(b, ids) ? "Undone." : "Too late to undo: it was already sent."); } catch (e) { toast(messageFor(e)); }
          } });
      }) },
    ]);
  }
  /** A file's type is read: one that's not a photo moves to Papers, and one that is can now be removed. */
  const typeRead = (id: string) => knownNotPhoto(id) ? setKnown((n) => n + 1) : setTyped((n) => n + 1);
  const openPaper = (item: GalleryItem) => router.push({ pathname: "/photo", params: { id: item.id, record: item.record.id, kind: item.record.kind, source: item.source, child: child.id } });
  const toggleToday = (item: GalleryItem) => void run(async () => {
    if (!onToday.has(item.id)) return showOnToday([item]);
    await offToday(item);
    // In the viewer its button says so; anywhere else she's told, as Show on Today tells her.
    if (!viewing) toast("Removed from Today.");
  });
  const share = (item: GalleryItem) => void run(() => openAttachment(b.api, item.id, b.getToken, b.owner, b.current));
  /**
   * One item's own actions, as the long-press menu and VoiceOver offer them: the viewer's, through the same calls and the
   * same rules. A paper only opens.
   */
  function actionsFor(item: GalleryItem): MenuAction[] {
    if (isPaper(item)) return [{ title: "Open", icon: "document-text-outline", onPress: () => openPaper(item) }];
    const on = onToday.has(item.id);
    // While a Share or a Today change is still going they're greyed, and one that gets through anyway says so.
    const guard = (go: () => void) => () => working.current ? toast("Still working on the last one. Try again in a moment.") : go();
    return [
      ...canShow(item) ? [{ title: on ? "Remove from Today" : "Show on Today", icon: on ? "remove-circle-outline" as const : "sunny-outline" as const, onPress: () => toggleToday(item) }] : [],
      { title: "Share", icon: "share-outline" as const, onPress: () => share(item) },
      ...canRemove(item, bootstrap, own) ? [{ title: "Remove photo", icon: "trash-outline" as const, destructive: true, onPress: () => remove([item]) }] : [],
    ].map((one) => ({ ...one, disabled: busy, onPress: guard(one.onPress) }));
  }
  // The last one stays drawn while the menu fades out, so it doesn't empty as it goes.
  const peeking = peek && byId.get(peek.id);
  const pick = (id: string) => setPicking((now) => now && (now.includes(id) ? now.filter((one) => one !== id) : [...now, id]));
  const label = (item: GalleryItem) => `${isPaper(item) ? "Paper" : "Photo"} from ${sourceWords[item.source]}, ${friendlyDate(recordDay(item.record.occurred_at, timeZone))}${onToday.has(item.id) ? ", on Today" : ""}`;
  return <Screen title="Photos & papers" subtitle={child.name} back
    action={items.length ? <HeaderAction title={picking ? "Done" : "Select"} onPress={() => setPicking(picking ? null : [])} /> : undefined}
    footer={picking && <View style={{ gap: 8 }}>
      <Copy kind="small" tone="muted" align="center">{picked.length ? `${picked.length} selected` : "Tap photos to choose them"}</Copy>
      <View style={{ flexDirection: "row", gap: 8 }}>
        <View style={{ flex: 1 }}><Button secondary title="Show on Today" disabled={busy || !showable.length} onPress={() => void run(() => showOnToday(showable))} /></View>
        <View style={{ flex: 1 }}><Button secondary title="Remove" disabled={busy || !removable.length} onPress={() => remove(removable)} /></View>
      </View>
    </View>}>
    {/* Always here, so nothing above the grid arrives once photos load. A moment is a parent's to keep, so only they add. */}
    <Grouped>
      {canChangeBaby(bootstrap, child) && <Row title="Add photos" detail="Pick a few, add a line if you like, and Save" icon="camera-outline"
        onPress={() => add(child.id, false, toast)} />}
      <Row title="Choose for Today" detail="Tick a few to show under the date" icon="sunny-outline"
        onPress={() => router.push({ pathname: "/photos", params: { child: child.id, today: "1" } })} />
    </Grouped>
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
      : !showing.length ? <Copy tone="muted">{items.length ? "Nothing here with this choice." : "No photos or papers yet. Photos on moments, milestones, diapers, concerns and the journal show here, with visit and hospital papers."}</Copy>
      : <View testID="album" style={{ flexDirection: "row", flexWrap: "wrap", marginHorizontal: -1 }}>
        {showing.slice(0, shown).map((item) => {
          const paper = isPaper(item), on = !!picking?.includes(item.id), actions = picking ? [] : actionsFor(item);
          // While choosing, a paper stays where it is, dimmed: Today and Remove are for photos.
          return <AlbumTile key={item.id} id={item.id} accessibilityRole={picking ? "checkbox" : "button"} accessibilityLabel={label(item)}
            accessibilityState={picking ? { checked: on, disabled: paper } : undefined} picked={picking && !paper ? on : undefined} dim={!!picking && paper}
            onToday={onToday.has(item.id)} onKnown={() => typeRead(item.id)}
            onPress={() => picking ? !paper && pick(item.id) : paper ? openPaper(item) : (setNotice(undefined), setViewing(item.id))}
            // Held, as in Photos: a large look and its actions. VoiceOver has the same actions on the tile.
            onLongPress={picking ? undefined : () => { tap(); setPeek({ id: item.id, open: true }); }}
            accessibilityActions={actions.length ? actions.map((one) => ({ name: one.title, label: one.title })) : undefined}
            onAccessibilityAction={(e) => actions.find((one) => one.title === e.nativeEvent.actionName)?.onPress()} />;
        })}
      </View>}
    {showing.length > shown && <Button secondary title="Show more" onPress={() => setShown((n) => n + pageSize)} />}
    {!!viewing && <PhotoViewer start={viewing} onClose={() => setViewing(null)} notice={notice}
      photos={photos.map((item) => ({ key: item.id, caption: captionFor(item.record, timeZone), detail: detailFor(item, timeZone), entry: () => router.push(entryRoute(item.record)) }))}
      actions={(photo) => {
        const item = byId.get(photo.key);
        if (!item) return null;
        const on = onToday.has(item.id);
        return <>
          {canShow(item) && <ViewerButton icon={on ? "remove-circle-outline" : "sunny-outline"} title={on ? "Remove from Today" : "Show on Today"} busy={busy}
            onPress={() => { setNotice(undefined); toggleToday(item); }} />}
          <ViewerButton icon="share-outline" title="Share" busy={busy} onPress={() => share(item)} />
          <RemoveButton item={item} may={canRemove(item, bootstrap, own)} busy={busy} onPress={() => remove([item])} onKnown={() => setTyped((n) => n + 1)} />
        </>;
      }} />}
    {/* Its picture reads its type as it loads, so Remove can come once it's known to be a photo. */}
    <ActionSheet visible={!!peeking && peek.open} onClose={() => setPeek((now) => now && { ...now, open: false })} title={peeking && captionFor(peeking.record, timeZone)} actions={peeking ? actionsFor(peeking) : []}
      preview={peeking && { label: `Open ${isPaper(peeking) ? "this paper" : "this photo"}`, onPress: () => isPaper(peeking) ? openPaper(peeking) : (setNotice(undefined), setViewing(peeking.id)),
        content: <SavedThumb key={peeking.id} id={peeking.id} onKnown={() => typeRead(peeking.id)} /> }} />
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
    void b.api.attachment(item.id).then((one) => { rememberAttachmentType(item.id, one.mime_type); if (active) onKnown(); }).catch(() => undefined);
    return () => { active = false; };
  }, [item.id]);
  return may ? <ViewerButton icon="trash-outline" title="Remove photo" busy={busy} onPress={onPress} /> : null;
}
