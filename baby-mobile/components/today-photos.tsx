import { useCallback, useEffect, useState } from "react";
import { ScrollView, View, useWindowDimensions } from "react-native";
import { Image } from "expo-image";
import { router, useFocusEffect } from "expo-router";
import { useBaby } from "@/lib/context";
import { sourceWords, type GalleryItem } from "../lib/gallery";
import { useGallery } from "../lib/use-gallery";
import { chosenFor, stripItems } from "../lib/today-photos";
import { useReducedMotion } from "./motion";
import { Copy, Icon, PressTarget, radii, useColors } from "./ui";

/** How long each photo stays before the next fades in. */
export const turnMs = 6000;
/** "Not too big". At the largest text sizes it's smaller, so the tiles below still start on a small phone's first screen. */
export const stripHeight = (fontScale: number) => fontScale >= 1.5 ? 88 : 128;

/**
 * The photos she chose, taking turns under the date on Today (Kami, Dec 8). Drawn from her profile with the page, at a
 * fixed height, so it never arrives later and pushes Today down; with none chosen for this baby there's nothing at all.
 * The slot stays once she's chosen some, even while they load or if every one has gone, so the page never jumps.
 */
export function TodayPhotoStrip({ childId }: { childId: string }) {
  const b = useBaby(), chosen = chosenFor(b.state.bootstrap, childId);
  return chosen.length ? <Strip childId={childId} chosen={chosen} /> : null;
}

const choose = (childId: string) => router.push({ pathname: "/today-photos", params: { child: childId } });
const open = (item: GalleryItem) =>
  router.push({ pathname: "/photo", params: { id: item.id, record: item.record.id, kind: item.record.kind, source: item.source } });

function Strip({ childId, chosen }: { childId: string; chosen: string[] }) {
  const b = useBaby(), c = useColors(), { fontScale } = useWindowDimensions(), reduced = useReducedMotion(),
    { rows, failed, items } = useGallery(childId, true), [broken, setBroken] = useState<string[]>([]),
    [turn, setTurn] = useState(0), [token, setToken] = useState<string | null>(null), [focused, setFocused] = useState(true),
    [width, setWidth] = useState(0),
    showing = stripItems(items, chosen).filter((item) => !broken.includes(item.id)),
    current = showing[turn % Math.max(showing.length, 1)], height = stripHeight(fontScale);
  useFocusEffect(useCallback(() => { setFocused(true); return () => setFocused(false); }, []));
  // The files need a signed-in request. A fresh token comes each time Today is back on screen or back online, and with
  // each turn, so a photo shown later still opens; when a refresh fails, the last one stays.
  useEffect(() => {
    if (!focused) return;
    let active = true;
    void b.getToken().then((value) => { if (active && value) setToken(value); }).catch(() => undefined);
    return () => { active = false; };
  }, [b.owner, focused, b.online]);
  // Only while Today is on screen, and never under Reduce Motion: then she swipes through them herself.
  useEffect(() => {
    if (reduced !== false || !focused || showing.length < 2) return;
    let active = true;
    const timer = setTimeout(() => void b.getToken().catch(() => null).then((value) => {
      if (!active) return;
      if (value) setToken(value);
      setTurn((n) => n + 1);
    }), turnMs);
    return () => { active = false; clearTimeout(timer); };
  }, [reduced, focused, showing.length, turn]);
  // Never cached, like every private file in Baby, so a photo taken back can't keep showing from memory.
  const photo = (item: GalleryItem, fade: boolean) => <Image accessibilityIgnoresInvertColors cachePolicy="none" contentFit="cover"
    source={{ uri: b.api.attachmentUrl(item.id), headers: { Authorization: `Bearer ${token}`, ...b.api.fileHeaders() } }}
    transition={fade ? { duration: 800, effect: "cross-dissolve" } : 0} style={{ flex: 1 }}
    onError={() => setBroken((now) => now.includes(item.id) ? now : [...now, item.id])} />;
  const label = (item: GalleryItem, at: number) =>
    `Your photo from ${sourceWords[item.source]}${showing.length > 1 ? `, ${at + 1} of ${showing.length}` : ""}`;
  return <View testID="today-photos" onLayout={(e) => setWidth(e.nativeEvent.layout.width)}
    style={{ height, borderRadius: radii.tile, overflow: "hidden", backgroundColor: c.soft }}>
    {/* Nothing until Reduce Motion is known, so a reduced phone never sees a fade first. */}
    {!token || reduced === null ? null : reduced ? <ScrollView horizontal pagingEnabled showsHorizontalScrollIndicator={false}>
      {showing.map((item, at) => <PressTarget key={item.id} accessibilityRole="button" accessibilityLabel={label(item, at)} accessibilityHint="Opens the photo"
        onPress={() => open(item)} style={{ width, height }}>{photo(item, false)}</PressTarget>)}
    </ScrollView> : current ? <PressTarget accessibilityRole="button" accessibilityLabel={label(current, turn % showing.length)} accessibilityHint="Opens the photo"
      onPress={() => open(current)} style={{ flex: 1 }}>{photo(current, true)}</PressTarget> : null}
    {/* Every one she chose is gone (deleted, or no longer hers to see): the same room, with a way to choose again. */}
    {!showing.length && (!!rows || failed) && <PressTarget accessibilityRole="button" onPress={() => choose(childId)}
      style={{ ...absoluteFill, alignItems: "center", justifyContent: "center", padding: 12 }}>
      <Copy kind="small" tone="muted" align="center" lines={2} limit={1.3}>{failed ? "Your photos need a connection." : "Choose photos for Today"}</Copy>
    </PressTarget>}
    {/* Over the photo, so it never moves anything. */}
    {!!showing.length && <PressTarget accessibilityRole="button" accessibilityLabel="Choose photos for Today" onPress={() => choose(childId)}
      hitSlop={8} style={{ position: "absolute", right: 6, bottom: 6, width: 36, height: 36, borderRadius: 18, alignItems: "center", justifyContent: "center", backgroundColor: c.scrim }}>
      <Icon name="images-outline" size={18} color="#fff" />
    </PressTarget>}
  </View>;
}

const absoluteFill = { position: "absolute", top: 0, right: 0, bottom: 0, left: 0 } as const;
