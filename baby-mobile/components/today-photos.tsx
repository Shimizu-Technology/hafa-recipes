import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Animated, PanResponder, Platform, Text, View, useWindowDimensions } from "react-native";
import { Image } from "expo-image";
import { router, useFocusEffect } from "expo-router";
import { useBaby } from "@/lib/context";
import type { LocalFile } from "../lib/models";
import type { GalleryItem } from "../lib/gallery";
import { useGallery } from "../lib/use-gallery";
import { canShow, captionFor, depthOf, stripItems, uploadingCaption } from "../lib/today-photos";
import { useSettleTodayPhotos, useTodayPhotos } from "../lib/use-today-photos";
import { canChangeBaby } from "../lib/spaces";
import { hiddenOnToday, withHidden } from "../lib/this-week";
import { useAppActive, useReducedMotion } from "./motion";
import { photoSource, useFileToken, type ViewerPhoto } from "./photo-viewer";
import { SavedThumb } from "./saved-thumb";
import { Copy, Icon, PressTarget, easeOut, fonts, radii, typeScale, useColors, useToast } from "./ui";

/** How long each photo stays on top before the next takes its place. */
export const turnMs = 6000;
/** How long the hand-off takes, and the one that went to the back takes to settle in. */
const handOffMs = 700, settleMs = 300;
/** A whole square photo, smaller at the largest text sizes so the tiles below still start on a small phone's first screen. */
export const photoSide = (fontScale: number) => fontScale >= 1.5 ? 116 : 156;
/** The frame round the photo, and the thicker strip under it that holds the caption. */
const frame = 8, captionStrip = 32;
const card = (fontScale: number) => ({ width: photoSide(fontScale) + frame * 2, height: photoSide(fontScale) + frame + captionStrip });
/** The whole room, from the first draw: a card, with space for the ones behind it to lean. */
export const stackHeight = (fontScale: number) => card(fontScale).height + 24;
/** Where each card sits by how far back it is: the top one nearly straight, the two behind it leaning out either side. */
const poses = [{ x: 0, y: 0, turn: -2, scale: 1 }, { x: 18, y: -3, turn: 5, scale: 0.96 }, { x: -18, y: -5, turn: -7, scale: 0.92 }];
const native = Platform.OS !== "web";

/**
 * The photos she chose, as a small stack of Polaroids under the date on Today (Leon, Dec 9). The room is fixed from the
 * first draw, so nothing under it moves as they load, turn or go. The top card hands off to the next every few seconds
 * while Today is in front; under Reduce Motion they never move by themselves, and she swipes through them. The whole room
 * is the door to her album (Leon, Dec 10): with none chosen, a parent gets a quiet card in the same room that says what's
 * there, until she hides it; anyone else gets nothing.
 */
export function TodayPhotoStrip({ childId, expecting = false }: { childId: string; expecting?: boolean }) {
  const b = useBaby(), { chosen, waiting } = useTodayPhotos(childId), child = b.state.bootstrap?.children.find((one) => one.id === childId);
  useSettleTodayPhotos();
  if (chosen.length || waiting.length) return <Stack childId={childId} chosen={chosen} waiting={waiting} />;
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

/** "Photos ›" in the room's corner, so the card reads as a way in. Over the room, so it never moves anything. */
function PhotosLink({ childId }: { childId: string }) {
  const c = useColors();
  return <PressTarget accessibilityRole="button" accessibilityLabel="Photos" accessibilityHint="Opens your album" hitSlop={4} onPress={() => openAlbum(childId)}
    style={{ position: "absolute", right: 0, bottom: 0, minWidth: 44, minHeight: 44, paddingHorizontal: 12, flexDirection: "row", alignItems: "center", gap: 2 }}>
    <Text maxFontSizeMultiplier={1.3} style={{ ...typeScale.subhead, fontFamily: fonts.semibold, color: c.accentText }}>Photos</Text>
    <Icon name="chevron-forward" size={14} color={c.accentText} />
  </PressTarget>;
}

/** How many of her newest photos the card shows, small, above its words. */
const doorThumbs = 3, thumbSide = 52;

/**
 * The stack's room with nothing on Today: her album's count and a few of its newest photos, or a way to add the first
 * ones. One tap opens the album, never the composer, so it can't look as though her photos have gone. Hide (with Undo)
 * for someone who'd rather not. The picture row and the words each keep their height from the first draw.
 */
function AlbumDoor({ childId, empty }: { childId: string; empty: string }) {
  const b = useBaby(), c = useColors(), toast = useToast(), { fontScale } = useWindowDimensions(), hidden = `photos:${childId}` as const,
    { rows, failed, items } = useGallery(childId), [, setKnown] = useState(0), photos = items.filter(canShow),
    words = doorWords({ read: !!rows, failed, photos: photos.length, empty }),
    set = (hide: boolean) => b.commit((s) => ({ ...s, hiddenToday: withHidden(s.hiddenToday, hidden, hide) }));
  const hide = () => void set(true).then(() => toast("Hidden. Photos & papers can still add them, and Buttons & cards brings this back.", { label: "Undo", onPress: () => void set(false) }));
  return <View testID="today-photos" style={{ height: stackHeight(fontScale), borderRadius: radii.tile, overflow: "hidden", backgroundColor: c.soft }}>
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
    {/* In corners of the same room, so they never move anything. */}
    <PressTarget accessibilityRole="button" accessibilityLabel="Hide the photo space on Today" hitSlop={8} onPress={hide}
      style={{ position: "absolute", top: 0, right: 0, minWidth: 44, minHeight: 44, paddingHorizontal: 12, alignItems: "flex-end", justifyContent: "center" }}>
      <Text maxFontSizeMultiplier={1.3} style={{ ...typeScale.subhead, fontFamily: fonts.semibold, color: c.accentText }}>Hide</Text>
    </PressTarget>
    <PhotosLink childId={childId} />
  </View>;
}

/** One photo in the stack: a saved one, or one still on this phone on its way. */
type Shown = ViewerPhoto & { item?: GalleryItem };

function Stack({ childId, chosen, waiting }: { childId: string; chosen: string[]; waiting: LocalFile[] }) {
  const b = useBaby(), c = useColors(), { fontScale } = useWindowDimensions(), reduced = useReducedMotion(), awake = useAppActive(),
    { rows, failed, items } = useGallery(childId), [broken, setBroken] = useState<string[]>([]), [focused, setFocused] = useState(true),
    [turn, setTurn] = useState(0), [left, setLeft] = useState<string | null>(null),
    { token, refresh } = useFileToken(focused), timeZone = b.state.bootstrap?.profile.timezone,
    // A fresh value for each turn, so the cards' new places and a hand-off not yet begun reach the screen in the same frame.
    // Resetting one value instead left the native copy at its end on iOS, so the new top card stayed hidden.
    handOff = useMemo(() => new Animated.Value(0), [turn]), settle = useMemo(() => new Animated.Value(left ? 0 : 1), [turn]),
    size = card(fontScale), height = stackHeight(fontScale),
    // Those on their way come first, as they'll be once they land, so a new one is what she sees on coming back.
    uploading = uploadingCaption(waiting),
    showing: Shown[] = [...waiting.map((file) => ({ key: file.id, file, caption: uploading })),
      ...stripItems(items, chosen).map((item) => ({ key: item.id, item, caption: captionFor(item.record, timeZone) }))].filter((one) => !broken.includes(one.key)),
    count = showing.length, top = count ? showing[depthOf(turn, 0, count)] : undefined;
  useFocusEffect(useCallback(() => { setFocused(true); return () => setFocused(false); }, []));
  // One that failed (offline, say) is tried again when Today comes back to the front, the phone is back online or a new
  // token comes (#1021). The room is fixed, so one that comes back only joins the stack.
  useEffect(() => { if (focused && b.online) setBroken((now) => now.length ? [] : now); }, [focused, b.online, token]);
  // The one that just went to the back settles in behind the others.
  useEffect(() => { if (left) Animated.timing(settle, { toValue: 1, duration: settleMs, easing: easeOut, useNativeDriver: native }).start(); }, [settle]);
  const step = (by: number) => { setLeft(null); setTurn((n) => n + by); };
  // The top card slides away and the next comes forward. A fresh token comes with each turn, so a photo shown later still opens.
  const advance = () => {
    if (count < 2) return;
    const leaving = top?.key ?? null;
    void refresh();
    Animated.timing(handOff, { toValue: 1, duration: handOffMs, easing: easeOut, useNativeDriver: native }).start(({ finished }) => {
      if (finished) { setLeft(leaving); setTurn((n) => n + 1); }
    });
  };
  // Only while Today is in front and the app is open; never under Reduce Motion.
  const moving = reduced === false && focused && awake && count > 1;
  useTurnTimer(moving, advance, [turn, count]);
  // Sideways swipes go through them by hand: at once under Reduce Motion, with the same hand-off otherwise.
  const swiped = useRef((_: number) => undefined as void);
  swiped.current = (by) => by > 0 && reduced === false ? advance() : step(by);
  const swipe = useRef(PanResponder.create({
    onMoveShouldSetPanResponder: (_, g) => Math.abs(g.dx) > 12 && Math.abs(g.dx) > Math.abs(g.dy) * 1.5,
    onPanResponderTerminationRequest: () => false,
    onPanResponderRelease: (_, g) => { if (Math.abs(g.dx) > 30) swiped.current(g.dx < 0 ? 1 : -1); },
  })).current;
  const label = (one: Shown) => `${one.caption}${count > 1 ? `, photo ${showing.indexOf(one) + 1} of ${count}` : ""}`;
  // A card moves from its own pose to the one in front of it as the hand-off runs; the top one slides away to the left.
  // The one coming into the back slot fades in where it is, and the one that just left settles in behind.
  const pose = (depth: number, settling: boolean) => {
    const incoming = depth === poses.length, from = poses[Math.min(depth, poses.length - 1)],
      to = incoming ? from : depth ? poses[depth - 1] : { x: -size.width * 0.6, y: 10, turn: -14, scale: 1 },
      at = (a: number | string, z: number | string) => handOff.interpolate({ inputRange: [0, 1], outputRange: [a, z] as number[] | string[] }),
      fade = depth === 0 ? handOff.interpolate({ inputRange: [0, 0.7, 1], outputRange: [1, 0, 0] }) : incoming ? handOff : null;
    return { opacity: settling ? fade ? Animated.multiply(fade, settle) : settle : fade ?? 1,
      transform: [{ translateX: at(from.x, to.x) }, { translateY: at(from.y, to.y) }, { rotate: at(`${from.turn}deg`, `${to.turn}deg`) }, { scale: at(from.scale, to.scale) }] };
  };
  // At most the three that show and the one that's next in, the furthest back drawn first.
  const cards = showing.map((one, at) => ({ one, depth: depthOf(at, turn, count) })).filter(({ depth }) => depth <= Math.min(poses.length, count - 1))
    .sort((x, y) => y.depth - x.depth);
  return <View testID="today-photos" {...swipe.panHandlers} style={{ height }}>
    {/* Nothing until Reduce Motion is known, so a reduced phone never sees a turn first. Before her photos are read, one empty card holds the place. */}
    {reduced !== null && (count ? cards : !rows && !failed ? [{ one: null, depth: 0 }] : []).map(({ one, depth }) => {
      // A card is about a tile's size, so it takes the small picture, from memory once the album or Today has drawn it.
      const source = one && photoSource(b, one, token, "thumb");
      return <Animated.View key={one?.key ?? "waiting"} pointerEvents={depth ? "none" : "auto"} accessibilityElementsHidden={!!depth}
        importantForAccessibility={depth ? "no-hide-descendants" : "auto"}
        style={[{ position: "absolute", left: "50%", marginLeft: -size.width / 2, top: (height - size.height) / 2, width: size.width, height: size.height },
          pose(depth, !!one && one.key === left && depth === count - 1)]}>
        <PressTarget accessibilityRole="button" accessibilityLabel={one ? label(one) : "Your photos, loading"} accessibilityHint="Opens your album"
          accessibilityActions={count > 1 ? [{ name: "next", label: "Next photo" }, { name: "previous", label: "Previous photo" }] : undefined}
          onAccessibilityAction={(e) => step(e.nativeEvent.actionName === "next" ? 1 : -1)}
          onPress={() => openAlbum(childId)}
          style={{ flex: 1, padding: frame, paddingBottom: 0, borderRadius: 4, backgroundColor: c.polaroid,
            shadowColor: "#000", shadowOpacity: 0.16, shadowRadius: 8, shadowOffset: { width: 0, height: 3 } }}>
          <View style={{ width: photoSide(fontScale), height: photoSide(fontScale), backgroundColor: c.soft }}>
            {source && <Image accessibilityIgnoresInvertColors cachePolicy={one.file ? "none" : "memory"} contentFit="cover" source={source} style={{ flex: 1 }}
              onError={() => setBroken((now) => now.includes(one.key) ? now : [...now, one.key])} />}
          </View>
          <View style={{ height: captionStrip, justifyContent: "center", paddingHorizontal: 2 }}>
            {!!one && <Text numberOfLines={1} maxFontSizeMultiplier={1.15} style={{ fontFamily: fonts.displayItalic, fontSize: 15, lineHeight: 19, color: c.polaroidInk, textAlign: "center" }}>
              {one.caption}</Text>}
          </View>
        </PressTarget>
      </Animated.View>;
    })}
    {/* Every one she chose is gone (deleted, or no longer hers to see): the same room, with her album to choose again. */}
    {!count && (!!rows || failed) && <PressTarget accessibilityRole="button" onPress={() => openAlbum(childId)}
      style={{ ...absoluteFill, alignItems: "center", justifyContent: "center", padding: 12, borderRadius: radii.tile, backgroundColor: c.soft }}>
      <Copy kind="small" tone="muted" align="center" lines={2} limit={1.3}>{failed ? "Your photos need a connection." : "Choose photos for Today"}</Copy>
    </PressTarget>}
    {/* In the room's corner, clear of the cards, so it never moves anything. */}
    <PhotosLink childId={childId} />
  </View>;
}

/** Runs `run` once `turnMs` after each change of `deps`, while `on`. */
function useTurnTimer(on: boolean, run: () => void, deps: unknown[]) {
  const latest = useRef(run);
  latest.current = run;
  useLayoutEffect(() => {
    if (!on) return;
    const timer = setTimeout(() => latest.current(), turnMs);
    return () => clearTimeout(timer);
  }, [on, ...deps]);
}

const absoluteFill = { position: "absolute", top: 0, right: 0, bottom: 0, left: 0 } as const;
