import { useCallback, useEffect, useRef, useState } from "react";
import { AccessibilityInfo, FlatList, Pressable, Text, View, useWindowDimensions } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Image } from "expo-image";
import { router, useFocusEffect } from "expo-router";
import { useBaby } from "@/lib/context";
import { messageFor, type LocalFile } from "../lib/models";
import { entryRoute, type GalleryItem } from "../lib/gallery";
import { useGallery } from "../lib/use-gallery";
import { canShow, captionFor, chosenFor, detailFor, listWith, momentLine, stripItems, uploadingCaption } from "../lib/today-photos";
import { SavedNotKept, changeTodayPhotos, useSettleTodayPhotos, useTodayPhotos } from "../lib/use-today-photos";
import { canChangeBaby } from "../lib/spaces";
import { hiddenOnToday, withHidden } from "../lib/this-week";
import { openAttachment } from "../lib/files";
import { useReducedMotion } from "./motion";
import { PhotoViewer, photoSource, useFileToken, type ViewerPhoto } from "./photo-viewer";
import { ActionSheet, type MenuAction } from "./detail-chrome";
import { SavedThumb } from "./saved-thumb";
import { Copy, Icon, PressTarget, fonts, radii, space, tap, typeScale, useColors, useToast } from "./ui";

/** The page's width inside the safe area's sides and its gutters, as Screen lays it out. */
export const pageWidth = (width: number, sides = 0) => Math.min(width - sides, 720) - space.gutter * 2;
/**
 * One photo across the page, 4:3 (Kami, Dec 11), but never more than about a third of the screen's height: whole on an
 * iPhone 390×844 or larger, a little shorter on an SE, and never a card that fills the screen in landscape or on an iPad.
 */
export const photoHeight = (side: number, height: number) => Math.min(Math.round(side * 3 / 4), Math.round(height * 0.34));
/** The dots under the photo, and the line under them with its moment and Photos ›. */
const dotsRow = 14, lineRow = 44;
/** The whole room, from the first draw: it follows the screen's size, never what loads. */
export const cardHeight = (side: number, height: number) => photoHeight(side, height) + dotsRow + lineRow;
/** The photo's width and height, and the card's, for this screen as it is now (rotated, or in Split View). */
function useRoom() {
  const { width, height } = useWindowDimensions(), { left, right } = useSafeAreaInsets(), side = pageWidth(width, left + right);
  return { side, tall: photoHeight(side, height), card: cardHeight(side, height) };
}

/**
 * The photos she chose, one big photo at a time under the date on Today (Kami, Dec 11): she swipes sideways through
 * them, a tap opens one full screen, and a long press peeks with its actions as the album does. The room is fixed from
 * the first draw, so nothing under it moves as they load or go. Nothing moves by itself. With none chosen, a parent gets
 * a quiet card in the same room that says what's in her album (Leon, Dec 10), until she hides it; anyone else gets nothing.
 */
export function TodayPhotoStrip({ childId, expecting = false }: { childId: string; expecting?: boolean }) {
  const b = useBaby(), { chosen, waiting } = useTodayPhotos(childId), child = b.state.bootstrap?.children.find((one) => one.id === childId);
  useSettleTodayPhotos();
  if (chosen.length || waiting.length) return <Pager childId={childId} chosen={chosen} waiting={waiting} />;
  return child && canChangeBaby(b.state.bootstrap, child) && !hiddenOnToday(b.state.hiddenToday, `photos:${childId}`)
    ? <AlbumDoor childId={childId} empty={expecting ? "Add bump photos to show here" : `Add photos of ${child.name.trim() || "your baby"} to show here`} /> : null;
}

/** Opens her album for this baby: Photos & papers, where every photo lives. */
export const openAlbum = (childId: string) => router.push({ pathname: "/photos", params: { child: childId } });

/**
 * What the card says with none on Today. Nothing until her photos are read, so it never says "add some" and then counts
 * them; offline, what this phone has without a count, since it may not be all.
 */
export function doorWords({ read, failed, photos, empty }: { read: boolean; failed: boolean; photos: number; empty: string }) {
  if (!read && !failed) return null;
  if (!photos) return failed ? "Your photos need a connection." : empty;
  return failed ? "Choose photos for Today" : `${photos} ${photos === 1 ? "photo" : "photos"} · Choose ${photos === 1 ? "it" : "some"} for Today`;
}

/** "Photos ›" at the end of the line under the photo, so the card reads as a way into her album. */
function PhotosLink({ childId }: { childId: string }) {
  const c = useColors();
  return <PressTarget accessibilityRole="button" accessibilityLabel="Photos" accessibilityHint="Opens your album" hitSlop={4} onPress={() => openAlbum(childId)}
    style={{ minWidth: 44, height: lineRow, paddingLeft: 12, flexDirection: "row", alignItems: "center", gap: 2 }}>
    <Text maxFontSizeMultiplier={1.3} style={{ ...typeScale.subhead, fontFamily: fonts.semibold, color: c.accentText }}>Photos</Text>
    <Icon name="chevron-forward" size={14} color={c.accentText} />
  </PressTarget>;
}

/** How many of her newest photos the card shows, small, above its words. */
const doorThumbs = 3, thumbSide = 52;

/**
 * The photo's room with nothing on Today: her album's count and a few of its newest photos, or a way to add the first
 * ones. One tap opens the album, never the composer, so it can't look as though her photos have gone. Hide (with Undo)
 * for someone who'd rather not. The picture row and the words each keep their height from the first draw.
 */
function AlbumDoor({ childId, empty }: { childId: string; empty: string }) {
  const b = useBaby(), c = useColors(), toast = useToast(), { fontScale } = useWindowDimensions(), { tall, card } = useRoom(), hidden = `photos:${childId}` as const,
    { rows, failed, items } = useGallery(childId), [, setKnown] = useState(0), photos = items.filter(canShow),
    words = doorWords({ read: !!rows, failed, photos: photos.length, empty }),
    set = (hide: boolean) => b.commit((s) => ({ ...s, hiddenToday: withHidden(s.hiddenToday, hidden, hide) }));
  const hide = () => void set(true).then(() => toast("Hidden. Photos & papers can still add them, and Buttons & cards brings this back.", { label: "Undo", onPress: () => void set(false) }));
  return <View testID="today-photos" style={{ height: card }}>
    <View style={{ height: tall, borderRadius: radii.card, overflow: "hidden", backgroundColor: c.soft }}>
      <PressTarget accessibilityRole="button" accessibilityLabel={words ?? "Your photos"} accessibilityHint="Opens your album" onPress={() => openAlbum(childId)}
        style={{ ...absoluteFill, alignItems: "center", justifyContent: "center", gap: 10, paddingHorizontal: 56 }}>
        <View style={{ height: thumbSide, flexDirection: "row", alignItems: "center", gap: 6 }}>
          {words && (photos.length && !failed ? photos.slice(0, doorThumbs).map((item) => <View key={item.id}
            style={{ width: thumbSide, height: thumbSide, borderRadius: 8, overflow: "hidden", backgroundColor: c.surface }}><SavedThumb id={item.id}
              // A file on a journal entry or a milestone can turn out to be a PDF: then it's neither counted nor shown.
              onKnown={() => setKnown((n) => n + 1)} /></View>)
            : <Icon name="camera-outline" size={24} color={c.muted} />)}
        </View>
        <View style={{ minHeight: typeScale.footnote.lineHeight * Math.min(fontScale, 1.3) * 2, justifyContent: "center" }}>
          {!!words && <Copy kind="small" tone="muted" align="center" lines={2} limit={1.3}>{words}</Copy>}
        </View>
      </PressTarget>
      {/* In a corner of the same room, so it never moves anything. */}
      <PressTarget accessibilityRole="button" accessibilityLabel="Hide the photo space on Today" hitSlop={8} onPress={hide}
        style={{ position: "absolute", top: 0, right: 0, minWidth: 44, minHeight: 44, paddingHorizontal: 12, alignItems: "flex-end", justifyContent: "center" }}>
        <Text maxFontSizeMultiplier={1.3} style={{ ...typeScale.subhead, fontFamily: fonts.semibold, color: c.accentText }}>Hide</Text>
      </PressTarget>
    </View>
    <View style={{ height: dotsRow + lineRow, flexDirection: "row", alignItems: "flex-end", justifyContent: "flex-end" }}><PhotosLink childId={childId} /></View>
  </View>;
}


/** One photo on Today: a saved one, or one still on this phone on its way, with the line under it. */
type Shown = ViewerPhoto & { item?: GalleryItem; line: string };

function Pager({ childId, chosen, waiting }: { childId: string; chosen: string[]; waiting: LocalFile[] }) {
  const b = useBaby(), c = useColors(), toast = useToast(), { fontScale } = useWindowDimensions(), { side, tall, card } = useRoom(), reduced = useReducedMotion(),
    { rows, failed, items } = useGallery(childId), [broken, setBroken] = useState<string[]>([]), [focused, setFocused] = useState(true),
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
  useFocusEffect(useCallback(() => { setFocused(true); return () => setFocused(false); }, []));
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
   * A second tap while it goes does nothing.
   */
  const offToday = (item: GalleryItem) => {
    if (removing.current.has(item.id)) return;
    removing.current.add(item.id);
    setLeaving((now) => [...now, item.id]);
    toast("Removed from Today.");
    let gone = false;
    return changeTodayPhotos(b, (now) => listWith(now, childId, now.filter((one) => one.child === childId && one.id !== item.id).map((one) => one.id)))
      .catch((e) => { gone = e instanceof SavedNotKept; toast(gone ? e.message : `Today didn’t change. ${messageFor(e)}`); })
      .finally(() => { removing.current.delete(item.id); if (!gone) setLeaving((now) => now.filter((id) => id !== item.id)); });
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
        // A swipe isn't a long press: the peek waits until it has settled.
        onScrollBeginDrag={() => { dragging.current = true; }}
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
            onPress={() => setViewing(one.key)} delayLongPress={350}
            onLongPress={one.item ? () => { if (dragging.current) return; tap("hold"); setPeek({ id: one.key, open: true }); } : undefined}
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
      {count > 1 && showing.map((one, page) => <View key={one.key} style={{ width: 6, height: 6, borderRadius: 3, backgroundColor: page === index ? c.accentText : c.border }} />)}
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
