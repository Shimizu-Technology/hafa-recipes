import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { AccessibilityInfo, FlatList, Pressable, Text, View, useWindowDimensions } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Image } from "expo-image";
import { router, useIsFocused, useNavigation } from "expo-router";
import { useBaby } from "@/lib/context";
import { messageFor, type LocalFile } from "../lib/models";
import { entryRoute, type GalleryItem } from "../lib/gallery";
import { useGallery } from "../lib/use-gallery";
import { canShow, captionFor, chosenFor, detailFor, listWith, momentLine, stripItems, uploadingCaption } from "../lib/today-photos";
import { SavedNotKept, changeTodayPhotos, useSettleTodayPhotos, useTodayPhotos } from "../lib/use-today-photos";
import { canChangeBaby } from "../lib/spaces";
import { hiddenOnToday } from "../lib/this-week";
import { openAttachment } from "../lib/files";
import { knownPhoto } from "../lib/concerns";
import { useAppActive, useReducedMotion } from "./motion";
import { PhotoViewer, photoSource, useFileToken, type ViewerPhoto } from "./photo-viewer";
import { ActionSheet, type MenuAction } from "./detail-chrome";
import { SavedThumb } from "./saved-thumb";
import { Copy, Icon, PressTarget, Row, fonts, radii, space, tap, typeScale, useColors, useToast } from "./ui";

/** How long each photo stays in front before gently turning to the next (Leon, Dec 11, after build 77). */
export const turnMs = 8000;
/** Screen reader (VoiceOver / TalkBack), kept current while mounted; null until the system answers. */
function useScreenReader() {
  const [reader, setReader] = useState<boolean | null>(null);
  useEffect(() => {
    let active = true;
    void AccessibilityInfo.isScreenReaderEnabled?.().then((value) => { if (active) setReader(value); }).catch(() => { if (active) setReader(false); });
    const subscription = AccessibilityInfo.addEventListener?.("screenReaderChanged", setReader);
    return () => { active = false; subscription?.remove(); };
  }, []);
  return reader;
}

/** The page's width inside the safe area's sides and its gutters, as Screen lays it out. */
export const pageWidth = (width: number, sides = 0) => Math.min(width - sides, 720) - space.gutter * 2;
/**
 * One photo across the page, 4:3 (Kami, Dec 11), but never more than about a third of the screen's height: whole on an
 * iPhone 390×844 or larger, a little shorter on an SE, and never a card that fills the screen in landscape or on an iPad.
 */
export const photoHeight = (side: number, height: number) => Math.min(Math.round(side * 3 / 4), Math.round(height * 0.34));
/** The dots under the photo, and the line under them with its moment and Photos ›. */
const dotsRow = 14, lineRow = 44;
/** As many dots as fit on an SE however many photos she chose; "3 of 40" on the photo says where she is. */
export const mostDots = 9;
/**
 * The pages the dots stand for, `[from, to)`: every page up to `mostDots`, past that a window that follows her, so the
 * row never outgrows the screen and draws only those. An end dot with more past it is drawn smaller.
 */
export function dotsAround(count: number, index: number, most = mostDots) {
  if (count <= most) return { from: 0, to: count };
  const from = Math.max(0, Math.min(count - most, index - Math.floor(most / 2)));
  return { from, to: from + most };
}
/** The whole room, from the first draw: it follows the screen's size, never what loads. */
export const cardHeight = (side: number, height: number) => photoHeight(side, height) + dotsRow + lineRow;
/** The photo's width and height, and the card's, for this screen as it is now (rotated, or in Split View). */
function useRoom() {
  const { width, height } = useWindowDimensions(), { left, right } = useSafeAreaInsets(), side = pageWidth(width, left + right);
  return { side, tall: photoHeight(side, height), card: cardHeight(side, height) };
}

/** Sheets and modals over Today in the root stack (`app/_layout.tsx`): Today still shows round them. */
export const sheetsOverToday = new Set(["add", "help-sheet", "log/[tracker]", "visit/[part]"]);

/**
 * Whether Today has been out of sight since it was last in front: a tab switch, or a page pushed over Today or over the
 * tabs, at any point while it was away. A sheet or modal alone never counts. Read from the navigators' own state, which
 * is what focus follows, so no transition's events (which a cancelled swipe or a deep link skips) can leave it wrong.
 */
function useAwayFromToday(focused: boolean) {
  const navigation = useNavigation(), away = useRef(false);
  useEffect(() => {
    if (focused) { away.current = false; return; }
    const check = () => {
      if (navigation.isFocused()) return;
      for (let one: typeof navigation | undefined = navigation; one; one = one.getParent()) {
        const state = one.getState();
        if (state && sheetsOverToday.has(state.routes[state.index]?.name)) return;
      }
      away.current = true;
    };
    check();
    const offs: (() => void)[] = [];
    for (let one: typeof navigation | undefined = navigation; one; one = one.getParent()) offs.push(one.addListener("state", check));
    return () => offs.forEach((off) => off());
  }, [focused, navigation]);
  return away;
}

/**
 * The photos she chose, one big photo at a time under the date on Today (Kami, Dec 11): she swipes sideways through
 * them, a tap opens one full screen, and a long press peeks with its actions as the album does. The room is fixed from
 * the first draw, so nothing under it moves as they load or go. While Today is in front and the app is active, it gently
 * turns to the next every 8 seconds and stops for the rest of the visit once she touches it; off under Reduce Motion or
 * a screen reader (Leon, Dec 11, after build 77). With none chosen, a parent gets one Photos row into her album instead
 * of an empty room (Leon, Dec 11), until she hides it; anyone else gets nothing.
 */
export function TodayPhotoStrip({ childId, expecting = false }: { childId: string; expecting?: boolean }) {
  return useTodayPhotoStrip(childId, expecting).strip;
}

/**
 * The strip, and whether it's her album's row (`albumRow`), decided in the same draw. Today calls it, so its places don't
 * show a second "Photos & papers" row while the strip is that row, and the two always swap together (#909). With no
 * baby there's no strip.
 */
export function useTodayPhotoStrip(baby: string | undefined, expecting = false): { strip: ReactNode; albumRow: boolean } {
  const childId = baby ?? "";
  const b = useBaby(), focused = useIsFocused(), away = useAwayFromToday(focused), { chosen, waiting, pending, unkept } = useTodayPhotos(childId),
    child = b.state.bootstrap?.children.find((one) => one.id === childId),
    // Her own removals still on their way, per baby.
    writes = useRef(new Map<string, number>());
  useSettleTodayPhotos();
  // Photo or row, from what this phone holds (her list and what's on its way), never from her album's read (UI-07). It
  // follows `wants`, but while Today is in front, or behind a sheet, it holds, so a sync, her other phone or a failed upload
  // never swaps it under her. It's decided again when Today comes back to the front from another tab or a page, before
  // that first draw; a sheet's close keeps it. Her own actions swap it at once: a photo she adds for Today, the last one
  // she takes off from the peek, and switching babies. While a removal of hers is on its way the row she chose stays; once
  // it settles, it's decided again only if Today is out of sight, and a failure brings the photo back only if her list
  // still has one. Nothing else holds it, so whatever happens, the next return to Today shows `wants`.
  const wants = chosen.length > 0 || waiting.length > 0,
    [held, setHeld] = useState({ childId, focused, pager: wants, settled: false, failed: false, left: {} as Record<string, boolean> });
  let next = held;
  if (held.childId !== childId) {
    // Each baby she leaves keeps the layout her removals left it in, until they've settled.
    const left = { ...held.left, [held.childId]: held.pager };
    next = { ...held, childId, focused, pager: writes.current.has(childId) && childId in left ? left[childId] : wants, settled: false, failed: false, left };
  } else {
    const busy = writes.current.has(childId), shown = focused || !away.current;
    if (pending && !next.pager) next = { ...next, pager: true };
    else if (next.pager !== wants && ((held.failed && wants) || (!busy && (focused ? !held.focused && away.current : held.settled && !shown)))) next = { ...next, pager: wants };
    if (held.settled || held.failed) next = { ...next, settled: false, failed: false };
    if (held.focused !== focused) next = { ...next, focused };
  }
  if (next !== held) setHeld(next);
  // For this baby only: a write for another she's since left never swaps the one in front.
  const removal = useMemo(() => ({
    start: (forChild: string, last: boolean) => {
      writes.current.set(forChild, (writes.current.get(forChild) ?? 0) + 1);
      if (last) setHeld((now) => now.childId === forChild ? { ...now, pager: false } : now);
    },
    settle: (forChild: string, failed: boolean) => {
      const out = (writes.current.get(forChild) ?? 1) - 1;
      if (out > 0) writes.current.set(forChild, out);
      else writes.current.delete(forChild);
      setHeld((now) => now.childId === forChild ? { ...now, settled: true, failed: now.failed || failed } : now);
    },
  }), []);
  if (!baby) return { strip: null, albumRow: false };
  if (next.pager) return { strip: <Pager childId={childId} chosen={chosen} waiting={waiting} removal={removal} midChange={unkept || writes.current.has(childId)} />, albumRow: false };
  return child && canChangeBaby(b.state.bootstrap, child) && !hiddenOnToday(b.state.hiddenToday, `photos:${childId}`)
    ? { strip: <AlbumRow childId={childId} empty={expecting ? "Add bump photos" : `Add photos of ${child.name.trim() || "your baby"}`} />, albumRow: true }
    : { strip: null, albumRow: false };
}

/** Opens her album for this baby: Photos & papers, where every photo lives. */
export const openAlbum = (childId: string) => router.push({ pathname: "/photos", params: { child: childId } });

/**
 * What the row says with none on Today: how many photos her album has, once they're read and each is known to be a photo.
 * Until then, and offline, where this phone's copy may not be all of them, it says what the row is for without a count.
 */
export function doorWords({ read, failed, photos, empty }: { read: boolean; failed: boolean; photos: number; empty: string }) {
  if (!read || failed) return "Choose photos for Today";
  return photos ? `${photos} ${photos === 1 ? "photo" : "photos"} · Choose ${photos === 1 ? "it" : "some"} for Today` : empty;
}

/**
 * "Photos ›" at the end of the line under the photo, so the card reads as a way into her album. The word is short so the
 * photo's line keeps its room on an SE; VoiceOver says the album's one name, Photos & papers (#909).
 */
function PhotosLink({ childId }: { childId: string }) {
  const c = useColors();
  return <PressTarget accessibilityRole="button" accessibilityLabel="Photos & papers" accessibilityHint="Opens your album" hitSlop={4} onPress={() => openAlbum(childId)}
    style={{ minWidth: 44, height: lineRow, paddingLeft: 12, flexDirection: "row", alignItems: "center", gap: 2 }}>
    <Text maxFontSizeMultiplier={1.3} style={{ ...typeScale.subhead, fontFamily: fonts.semibold, color: c.accentText }}>Photos</Text>
    <Icon name="chevron-forward" size={14} color={c.accentText} />
  </PressTarget>;
}

/**
 * Nothing on Today: one row like the contraction timer's, and one tap opens her album, never the composer, so it can't
 * look as though her photos have gone. Its one line is there from the first draw and only its words change once her
 * photos are read, so nothing under it moves. Large text keeps room for all of them, never cut off. Buttons & cards hides it. It counts her photos only once this phone knows
 * each file is one (the album reads their types), so a PDF on a journal entry is never counted as one. Today asks for
 * nothing to learn them: until the album has, the row says what it's for without a count.
 */
function AlbumRow({ childId, empty }: { childId: string; empty: string }) {
  const { rows, failed, items } = useGallery(childId), { fontScale } = useWindowDimensions(), photos = items.filter(canShow),
    unknown = photos.some((item) => !knownPhoto(item.id)),
    words = doorWords({ read: !!rows && !unknown, failed, photos: photos.length, empty });
  return <Row title="Photos & papers" detail={words} {...(fontScale >= 1.3 ? { reservedDetailLines: 3 } : { detailLines: 1 })} numericDetail icon="image-outline" hint="Opens your album" onPress={() => openAlbum(childId)} />;
}

/** One photo on Today: a saved one, or one still on this phone on its way, with the line under it. */
type Shown = ViewerPhoto & { item?: GalleryItem; line: string };

/** Her removals from the peek, per baby: `start` brings the row with her last one, and `settle` lets the strip decide again. */
type Removal = { start: (forChild: string, last: boolean) => void; settle: (forChild: string, failed: boolean) => void };

function Pager({ childId, chosen, waiting, removal, midChange }: { childId: string; chosen: string[]; waiting: LocalFile[]; removal: Removal; midChange: boolean }) {
  const b = useBaby(), c = useColors(), toast = useToast(), { fontScale } = useWindowDimensions(), { side, tall, card } = useRoom(),
    reduced = useReducedMotion(), appActive = useAppActive(), reader = useScreenReader(), focused = useIsFocused(),
    { rows, failed, items } = useGallery(childId), [broken, setBroken] = useState<string[]>([]),
    [touched, setTouched] = useState(false),
    [key, setKey] = useState<string | null>(null), [at, setAt] = useState(0), [viewing, setViewing] = useState<string | null>(null),
    [peek, setPeek] = useState<{ id: string; open: boolean }>(), { token, refresh } = useFileToken(focused), timeZone = b.state.bootstrap?.profile.timezone,
    // Taken off Today from the peek: gone at once, and back if the write fails.
    [leaving, setLeaving] = useState<string[]>([]), removing = useRef(new Set<string>()),
    // A Share on its way, so a second (VoiceOver's, say) waits for it, as the album's do.
    [sharing, setSharing] = useState(false), shareOut = useRef(false),
    // Those already on their way when she last saw the card, so one she's just added is the one she's shown.
    seen = useRef(waiting.map((file) => file.id)), dragging = useRef(false),
    list = useRef<FlatList<Shown>>(null),
    // Those on their way come first, as they'll be once they land, so a new one is what she sees on coming back.
    uploading = uploadingCaption(waiting),
    showing: Shown[] = [...waiting.map((file) => ({ key: file.id, file, caption: uploading, line: uploading })),
      ...stripItems(items, chosen).map((item) => ({ key: item.id, item, caption: captionFor(item.record, timeZone), line: momentLine(item.record),
        detail: detailFor(item, timeZone), entry: () => router.push(entryRoute(item.record)) }))].filter((one) => !broken.includes(one.key) && !leaving.includes(one.key)),
    count = showing.length,
    arrived = waiting.find((file) => !seen.current.includes(file.id))?.id,
    // She stays on the photo she was on when another comes or goes; if hers went, the next takes its place. One she's
    // just added comes into view.
    found = showing.findIndex((one) => one.key === (arrived ?? key)), index = found >= 0 ? found : Math.min(at, Math.max(0, count - 1)), current = showing[index];
  // Leaving Today, backgrounding the app or switching babies starts a fresh visit so auto-turn can run again.
  useEffect(() => { if (!focused || !appActive) setTouched(false); }, [focused, appActive]);
  useEffect(() => { setTouched(false); }, [childId]);
  // Where she is follows the page shown, by its photo and by its place, so a photo that goes later counts from here.
  useEffect(() => { if (current && current.key !== key) setKey(current.key); if (index !== at) setAt(index); }, [current?.key, index]);
  useEffect(() => { seen.current = waiting.map((file) => file.id); }, [waiting.map((file) => file.id).join()]);
  // One the API took off but this phone couldn't save stays off here until this phone has caught up.
  useEffect(() => setLeaving((now) => now.some((id) => !removing.current.has(id) && !chosen.includes(id)) ? now.filter((id) => removing.current.has(id) || chosen.includes(id)) : now), [chosen.join()]);
  // One that failed (offline, say) is tried again when Today comes back to the front, the phone is back online or a new
  // token comes (#1021). The room is fixed, so one that comes back only joins the others.
  useEffect(() => { if (focused && b.online) setBroken((now) => now.length ? [] : now); }, [focused, b.online, token]);
  const byId = new Map(showing.flatMap((one) => one.item ? [[one.key, one.item] as const] : [])), peeking = peek && byId.get(peek.id),
    // A photo taken back or moved to Just me while its menu is open is let go, as in the album.
    gone = !!peek && !peeking;
  useEffect(() => { if (gone) setPeek(undefined); }, [gone]);
  /** She's on another photo now. A fresh token comes with it, so a photo shown later still opens. */
  const turnTo = (page: number) => {
    const one = showing[Math.max(0, Math.min(count - 1, page))];
    if (!one || one.key === current?.key) return;
    setKey(one.key);
    setAt(showing.indexOf(one));
    void refresh();
  };
  const settled = (x: number) => turnTo(Math.round(x / side));
  // VoiceOver's Next and Previous turn the page for her, without the slide under Reduce Motion, and say where she is.
  const step = (by: number) => {
    const page = index + by;
    if (page < 0 || page >= count) return;
    list.current?.scrollToOffset({ offset: page * side, animated: reduced === false });
    turnTo(page);
    AccessibilityInfo.announceForAccessibility(label(showing[page], page));
  };
  const breaks = (id: string) => () => setBroken((now) => now.includes(id) ? now : [...now, id]);
  /**
   * Off Today at once, and she's told, as the album's Remove from Today is. If the write fails it comes back, and she's
   * told Today didn't change. If the API took it but this phone couldn't save it, it stays off, and she's told that.
   * A second tap while it goes does nothing. With her last one off (counting any already off but not yet caught up), the
   * Photos row takes its place in the same moment. Any that fails brings the photo back, even after the row has come.
   */
  const offToday = (item: GalleryItem) => {
    if (removing.current.has(item.id)) return;
    removing.current.add(item.id);
    const last = !waiting.length && chosen.every((id) => removing.current.has(id) || leaving.includes(id));
    setLeaving((now) => [...now, item.id]);
    removal.start(childId, last);
    toast("Removed from Today.");
    let gone = false, failed = false;
    return changeTodayPhotos(b, (now) => listWith(now, childId, now.filter((one) => one.child === childId && one.id !== item.id).map((one) => one.id)))
      .catch((e) => { gone = e instanceof SavedNotKept; failed = !gone; toast(gone ? e.message : `Today didn’t change. ${messageFor(e)}`); })
      .finally(() => { removing.current.delete(item.id); if (!gone) setLeaving((now) => now.filter((id) => id !== item.id)); removal.settle(childId, failed); });
  };
  /** Shares one photo, one at a time however quick the taps; it's free again once the share has settled, either way. */
  const share = (item: GalleryItem) => {
    shareOut.current = true;
    setSharing(true);
    void openAttachment(b.api, item.id, b.getToken, b.owner, b.current).catch((e) => toast(messageFor(e)))
      .finally(() => { shareOut.current = false; setSharing(false); });
  };
  /** The long press's actions, as the album's peek has them for a photo on Today. VoiceOver offers the same. */
  const actionsFor = (item: GalleryItem): MenuAction[] => [
    ...chosenFor(b.state.bootstrap, childId).includes(item.id) ? [{ title: "Remove from Today", icon: "remove-circle-outline" as const, now: true, onPress: () => void offToday(item) }] : [],
    // Greyed while one is going, and one that gets through anyway says so, as in the album.
    { title: "Share", icon: "share-outline" as const, disabled: sharing,
      onPress: () => shareOut.current ? toast("Still working on the last one. Try again in a moment.") : share(item) },
    { title: "Open entry", icon: "document-text-outline" as const, onPress: () => router.push(entryRoute(item.record)) },
  ];
  const stopAuto = () => setTouched(true);
  // Gentle auto-turn: every 8s while Today is focused and active, unless she touched it or anything else asks it to stay still.
  const canTurn = focused && appActive && !touched && reduced === false && reader === false
    && count > 1 && !viewing && !peek?.open && !waiting.length && !leaving.length && !midChange;
  const advance = useRef<() => void>(() => undefined);
  advance.current = () => {
    if (count < 2) return;
    const next = (index + 1) % count;
    // Back to the first from far along, it jumps rather than slide past every page between.
    list.current?.scrollToOffset({ offset: next * side, animated: next > 0 || count <= mostDots });
    turnTo(next);
  };
  useEffect(() => {
    if (!canTurn) return;
    const timer = setTimeout(() => advance.current(), turnMs);
    return () => clearTimeout(timer);
  }, [canTurn, index, current?.key, count, side, childId]);
  // Drawn afresh (turned, or a photo came or went) mid-swipe, the list never ends that drag, so a long press works again.
  const pagerKey = `${side}:${showing.map((one) => one.key).join()}`;
  useEffect(() => { dragging.current = false; }, [pagerKey]);
  function label(one: Shown, page: number) { return `${one.caption}${count > 1 ? `, photo ${page + 1} of ${count}` : ""}`; }
  return <View testID="today-photos" style={{ height: card }}>
    <View style={{ height: tall, borderRadius: radii.card, overflow: "hidden", backgroundColor: c.soft }}>
      {/* Drawn again when the list or the page's width changes, so it opens on the photo she was on. Only it and its neighbours are drawn. */}
      {count ? <FlatList ref={list} key={pagerKey} testID="today-pager" data={showing} horizontal pagingEnabled
        scrollEnabled={count > 1} showsHorizontalScrollIndicator={false} initialScrollIndex={index} getItemLayout={(_, i) => ({ length: side, offset: side * i, index: i })}
        keyExtractor={(one) => one.key} windowSize={3} initialNumToRender={1} maxToRenderPerBatch={2} extraData={`${index}:${token}:${count}`}
        // Any touch or swipe stops auto-turn for this visit; a swipe isn't a long press, so the peek waits until it settles.
        onTouchStart={stopAuto}
        onScrollBeginDrag={() => { stopAuto(); dragging.current = true; }}
        // Let go without a flick, Android settles there with no momentum to say so.
        onScrollEndDrag={(e) => { if (!e.nativeEvent.velocity?.x) { dragging.current = false; settled(e.nativeEvent.contentOffset.x); } }}
        onMomentumScrollBegin={() => { dragging.current = true; }}
        onMomentumScrollEnd={(e) => { dragging.current = false; settled(e.nativeEvent.contentOffset.x); }}
        renderItem={({ item: one, index: page }) => {
          // A small picture first, from memory once the album or Today has drawn it; the whole photo over it on the page
          // she's on and the next one, so a swipe finds it sharp.
          const small = photoSource(b, one, token, "thumb"), whole = !one.file && (page === index || page === index + 1) ? photoSource(b, one, token) : null,
            more = one.item ? actionsFor(one.item) : [];
          // Not PressTarget: a page that shrank under her finger would show its edges as she swipes.
          return <Pressable accessibilityRole="button" accessibilityLabel={label(one, page)} accessibilityHint="Opens it full screen"
            accessibilityElementsHidden={page !== index} importantForAccessibility={page !== index ? "no-hide-descendants" : "auto"}
            accessibilityActions={[{ name: "activate" }, { name: "open", label: "Open photo" },
              ...page < count - 1 ? [{ name: "next", label: "Next photo" }] : [], ...page > 0 ? [{ name: "previous", label: "Previous photo" }] : [],
              ...more.map((action) => ({ name: action.title, label: action.title }))]}
            onAccessibilityAction={(e) => {
              const name = e.nativeEvent.actionName, action = more.find((one) => one.title === name);
              if (name === "next" || name === "previous") step(name === "next" ? 1 : -1);
              else if (action) action.onPress();
              else setViewing(one.key);
            }}
            onPressIn={stopAuto}
            onPress={() => { stopAuto(); setViewing(one.key); }}
            // VoiceOver's double-tap opens it directly (its "activate" action doesn't route a double-tap), never by
            // touching its centre, which the quick-log dock could cover.
            onAccessibilityTap={() => { stopAuto(); setViewing(one.key); }} delayLongPress={350}
            onLongPress={one.item ? () => { if (dragging.current) return; stopAuto(); tap("hold"); setPeek({ id: one.key, open: true }); } : undefined}
            style={({ pressed }) => ({ width: side, height: tall, backgroundColor: c.soft, opacity: pressed ? 0.88 : 1 })}>
            {small && <Image accessibilityIgnoresInvertColors cachePolicy={one.file ? "none" : "memory"} contentFit="cover" source={small} style={{ flex: 1 }}
              onError={breaks(one.key)} />}
            {whole && <Image accessibilityIgnoresInvertColors cachePolicy="memory" contentFit="cover" source={whole} style={absoluteFill} />}
          </Pressable>;
        }} />
        // Every one she chose is gone (deleted, or no longer hers to see): the same room, with her album to choose again.
        // Before her photos are read, the room holds its place, empty.
        : (!!rows || failed) ? <PressTarget accessibilityRole="button" onPress={() => openAlbum(childId)}
          style={{ ...absoluteFill, alignItems: "center", justifyContent: "center", padding: 12 }}>
          <Copy kind="small" tone="muted" align="center" lines={2} limit={1.3}>{failed ? "Your photos need a connection." : "Choose photos for Today"}</Copy>
        </PressTarget>
        : <View accessible accessibilityLabel="Your photos, loading" style={absoluteFill} />}
      {count > 1 && <View accessibilityElementsHidden importantForAccessibility="no-hide-descendants" pointerEvents="none"
        style={{ position: "absolute", top: 10, right: 10, paddingHorizontal: 8, paddingVertical: 3, borderRadius: 11, backgroundColor: "rgba(0,0,0,0.6)" }}>
        <Text maxFontSizeMultiplier={1.3} style={{ ...typeScale.footnote, fontFamily: fonts.semibold, color: "#fff", fontVariant: ["tabular-nums"] }}>{`${index + 1} of ${count}`}</Text>
      </View>}
    </View>
    <View accessibilityElementsHidden importantForAccessibility="no-hide-descendants" style={{ height: dotsRow, flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 6 }}>
      {count > 1 && (() => {
        const { from, to } = dotsAround(count, index);
        return showing.slice(from, to).map((one, at) => {
          const page = from + at, small = (page === from && from > 0) || (page === to - 1 && to < count), size = small ? 4 : 6;
          return <View key={one.key} style={{ width: size, height: size, borderRadius: size / 2, backgroundColor: page === index ? c.accentText : c.border }} />;
        });
      })()}
    </View>
    <View style={{ height: lineRow, flexDirection: "row", alignItems: "center" }}>
      {/* Measured again when the text size changes. When it only repeats the photo's own label, VoiceOver doesn't read it twice. */}
      <Text key={`line:${fontScale}`} numberOfLines={1} maxFontSizeMultiplier={1.3} style={{ flex: 1, ...typeScale.subhead, color: c.muted }}
        {...current?.line === current?.caption ? { accessibilityElementsHidden: true, importantForAccessibility: "no" as const } : {}}>{current?.line ?? ""}</Text>
      <PhotosLink childId={childId} />
    </View>
    {!!viewing && <PhotoViewer start={viewing} onClose={() => setViewing(null)} photos={showing} />}
    {/* Its picture reads its type as it loads, as the album's peek does. */}
    <ActionSheet visible={!!peeking && peek.open} onClose={() => setPeek((now) => now && { ...now, open: false })} title={peeking ? captionFor(peeking.record, timeZone) : undefined}
      actions={peeking ? actionsFor(peeking) : []}
      preview={peeking ? { label: "Open this photo", onPress: () => setViewing(peeking.id), content: <SavedThumb key={peeking.id} id={peeking.id} sharp /> } : undefined} />
  </View>;
}

const absoluteFill = { position: "absolute", top: 0, right: 0, bottom: 0, left: 0 } as const;
