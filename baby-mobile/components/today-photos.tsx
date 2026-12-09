import { useCallback, useEffect, useState } from "react";
import { ScrollView, Text, View, useWindowDimensions } from "react-native";
import { Image } from "expo-image";
import { router, useFocusEffect } from "expo-router";
import { useBaby } from "@/lib/context";
import type { LocalFile } from "../lib/models";
import { sourceWords, type GalleryItem } from "../lib/gallery";
import { useGallery } from "../lib/use-gallery";
import { stripItems } from "../lib/today-photos";
import { useAddPhotos, useSettleTodayPhotos, useTodayPhotos } from "../lib/use-today-photos";
import { canChangeBaby } from "../lib/spaces";
import { hiddenOnToday, withHidden } from "../lib/this-week";
import { useReducedMotion } from "./motion";
import { Copy, Icon, PressTarget, fonts, radii, typeScale, useColors, useToast } from "./ui";

/** How long each photo stays before the next fades in. */
export const turnMs = 6000;
/** "Not too big". At the largest text sizes it's smaller, so the tiles below still start on a small phone's first screen. */
export const stripHeight = (fontScale: number) => fontScale >= 1.5 ? 88 : 128;

/**
 * The photos she chose, taking turns under the date on Today (Kami, Dec 8). Drawn from her profile with the page, at a
 * fixed height, so it never arrives later and pushes Today down. The slot stays once she's chosen some, even while they
 * load or if every one has gone, so the page never jumps. With none chosen, a parent gets a quiet tile in the same room
 * that adds some, until she hides it; anyone else gets nothing.
 */
export function TodayPhotoStrip({ childId, expecting = false }: { childId: string; expecting?: boolean }) {
  const b = useBaby(), { chosen, waiting } = useTodayPhotos(childId), child = b.state.bootstrap?.children.find((one) => one.id === childId);
  useSettleTodayPhotos();
  if (chosen.length || waiting.length) return <Strip childId={childId} chosen={chosen} waiting={waiting} />;
  return child && canChangeBaby(b.state.bootstrap, child) && !hiddenOnToday(b.state.hiddenToday, `photos:${childId}`)
    ? <AddTile childId={childId} words={expecting ? "Add bump photos to show here" : `Add photos of ${child.name.trim() || "your baby"} to show here`} /> : null;
}

/** The strip's room with nothing in it yet: one tap to her photos, and Hide (with Undo) for someone who'd rather not. */
function AddTile({ childId, words }: { childId: string; words: string }) {
  const b = useBaby(), c = useColors(), toast = useToast(), add = useAddPhotos(), { fontScale } = useWindowDimensions(), card = `photos:${childId}` as const,
    set = (hide: boolean) => b.commit((s) => ({ ...s, hiddenToday: withHidden(s.hiddenToday, card, hide) }));
  const hide = () => void set(true).then(() => toast("Hidden. Photos & papers can still add them, and What shows brings this back.", { label: "Undo", onPress: () => void set(false) }));
  return <View testID="today-photos" style={{ height: stripHeight(fontScale), borderRadius: radii.tile, overflow: "hidden", backgroundColor: c.soft }}>
    <PressTarget accessibilityRole="button" accessibilityLabel={words} accessibilityHint="Opens your photos" onPress={() => add(childId, true, toast)}
      style={{ ...absoluteFill, alignItems: "center", justifyContent: "center", gap: 6, paddingHorizontal: 56 }}>
      <Icon name="camera-outline" size={24} color={c.muted} />
      <Copy kind="small" tone="muted" align="center" lines={2} limit={1.3}>{words}</Copy>
    </PressTarget>
    {/* In a corner of the same room, so it never moves anything. */}
    <PressTarget accessibilityRole="button" accessibilityLabel="Hide the photo space on Today" hitSlop={8} onPress={hide}
      style={{ position: "absolute", top: 0, right: 0, minWidth: 44, minHeight: 44, paddingHorizontal: 12, alignItems: "flex-end", justifyContent: "center" }}>
      <Text maxFontSizeMultiplier={1.3} style={{ ...typeScale.subhead, fontFamily: fonts.semibold, color: c.accentText }}>Hide</Text>
    </PressTarget>
  </View>;
}

const choose = (childId: string) => router.push({ pathname: "/today-photos", params: { child: childId } });
const open = (item: GalleryItem, child: string) =>
  router.push({ pathname: "/photo", params: { id: item.id, record: item.record.id, kind: item.record.kind, source: item.source, child } });
/** One photo on the strip: a saved one, or one still on this phone on its way. */
type Shown = { key: string; item?: GalleryItem; file?: LocalFile };

function Strip({ childId, chosen, waiting }: { childId: string; chosen: string[]; waiting: LocalFile[] }) {
  const b = useBaby(), c = useColors(), { fontScale } = useWindowDimensions(), reduced = useReducedMotion(),
    { rows, failed, items } = useGallery(childId), [broken, setBroken] = useState<string[]>([]),
    [turn, setTurn] = useState(0), [token, setToken] = useState<string | null>(null), [focused, setFocused] = useState(true),
    [width, setWidth] = useState(0),
    // Those on their way come first, as they'll be once they land, so a new one is what she sees on coming back.
    showing: Shown[] = [...waiting.map((file) => ({ key: file.id, file })),
      ...stripItems(items, chosen).map((item) => ({ key: item.id, item }))].filter((one) => !broken.includes(one.key)),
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
  // One still on this phone is its own copy there.
  const photo = (one: Shown, fade: boolean) => !one.file && !token ? null : <Image accessibilityIgnoresInvertColors cachePolicy="none" contentFit="cover"
    source={one.file ? { uri: one.file.uri } : { uri: b.api.attachmentUrl(one.key), headers: { Authorization: `Bearer ${token}`, ...b.api.fileHeaders() } }}
    transition={fade ? { duration: 800, effect: "cross-dissolve" } : 0} style={{ flex: 1 }}
    onError={() => setBroken((now) => now.includes(one.key) ? now : [...now, one.key])} />;
  const label = (one: Shown, at: number) =>
    `${one.item ? `Your photo from ${sourceWords[one.item.source]}` : "Your new photo, still uploading"}${showing.length > 1 ? `, ${at + 1} of ${showing.length}` : ""}`,
    tap = (one: Shown) => one.item ? open(one.item, childId) : choose(childId);
  return <View testID="today-photos" onLayout={(e) => setWidth(e.nativeEvent.layout.width)}
    style={{ height, borderRadius: radii.tile, overflow: "hidden", backgroundColor: c.soft }}>
    {/* Nothing until Reduce Motion is known, so a reduced phone never sees a fade first. */}
    {/* A saved photo waits for a token; one still on this phone doesn't need it. */}
    {(!token && !showing.some((one) => one.file)) || reduced === null ? null : reduced ? <ScrollView horizontal pagingEnabled showsHorizontalScrollIndicator={false}>
      {showing.map((one, at) => <PressTarget key={one.key} accessibilityRole="button" accessibilityLabel={label(one, at)} accessibilityHint="Opens the photo"
        onPress={() => tap(one)} style={{ width, height }}>{photo(one, false)}</PressTarget>)}
    </ScrollView> : current ? <PressTarget accessibilityRole="button" accessibilityLabel={label(current, turn % showing.length)} accessibilityHint="Opens the photo"
      onPress={() => tap(current)} style={{ flex: 1 }}>{photo(current, true)}</PressTarget> : null}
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
