import { memo, useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { Animated, FlatList, Modal, ScrollView, StatusBar, Text, View, useWindowDimensions } from "react-native";
import { Image } from "expo-image";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useBaby } from "@/lib/context";
import type { LocalFile } from "../lib/models";
import { fileToken, peekFileToken, savedPhotoSource, type PhotoSize } from "../lib/photo-cache";
import { Icon, PressTarget, fonts, typeScale } from "./ui";

/** One photo the viewer shows: a saved one by its id, or one still on this phone on its way (`file`). */
export interface ViewerPhoto {
  key: string;
  file?: LocalFile;
  /** Use Journal's view-only request. No gallery thumbnail or cache for restricted recoveries. */
  journalOnly?: boolean;
  /** The moment's title, or its date. */
  caption: string;
  /** A second, quieter line: where it's from and when. */
  detail?: string;
  /** Opens its entry. None while it's still uploading. */
  entry?: () => void;
}

/**
 * A signed-in token for private files: the one in memory while it's good, so a picture already drawn shows on the first
 * frame, and a fresh one each time `active` turns on, and again on `refresh`. When a refresh fails, the last one stays,
 * so a photo already showing keeps showing.
 */
export function useFileToken(active = true) {
  const b = useBaby(), [token, setToken] = useState<string | null>(() => peekFileToken(b)), [tokenFailed, setTokenFailed] = useState(false), live = useRef(true);
  useEffect(() => { live.current = true; return () => { live.current = false; }; }, []);
  const refresh = useCallback(async (force = false) => {
    const value = await fileToken(b, force).catch(() => null);
    if (live.current) {
      if (value) setToken(value);
      setTokenFailed(!value);
    }
    return value;
  }, [b.owner, b.api]);
  useEffect(() => { if (active) void refresh(); }, [active, b.owner, b.online, refresh]);
  return { token, refresh, tokenFailed };
}

/**
 * Where a photo's picture comes from: a saved one from memory once it's been drawn (lib/photo-cache.ts), never from disk;
 * what may show is still only what the caller lists, so a photo taken back leaves at once. One still on this phone is its
 * own copy there. Null until a saved one has a token.
 */
export function photoSource(b: ReturnType<typeof useBaby>, photo: Pick<ViewerPhoto, "key" | "file">, token: string | null, size: PhotoSize = "full") {
  if (photo.file) return { uri: photo.file.uri };
  return token ? savedPhotoSource(b, photo.key, size, token) : null;
}

/** How far down a pull has to go, at normal zoom, to put the viewer away. */
export const dismissPull = 72;

/**
 * Photos full screen, on black: swipe sideways through them, pinch to zoom, and pull down or Close to put it away. The
 * list is live: one taken back, moved to Just me or deleted leaves at once, and with none left the viewer closes.
 * `actions` adds a photo's own buttons under its caption.
 */
export function PhotoViewer({ photos, start, onClose, actions, notice }: { photos: readonly ViewerPhoto[]; start: string; onClose: () => void;
  actions?: (photo: ViewerPhoto) => ReactNode;
  /** What an action needs to say, here because the viewer covers the page's toasts. A new `at` says it again. */ notice?: { text: string; at: number } }) {
  const { width, height } = useWindowDimensions(), insets = useSafeAreaInsets(), { token, refresh, tokenFailed } = useFileToken(), close = useRef(onClose),
    [at, setAt] = useState(() => Math.max(0, photos.findIndex((one) => one.key === start))), [key, setKey] = useState(start),
    pull = useRef(new Animated.Value(0)).current,
    // A notice is about the photo it was said on, so it goes when she swipes to another.
    [noticeOn, setNoticeOn] = useState<string | null>(null);
  // The one she was on has gone: the next takes its place, or the one before at the end.
  const found = photos.findIndex((one) => one.key === key), index = found >= 0 ? found : Math.min(at, photos.length - 1), current = photos[index];
  useEffect(() => { if (!photos.length) onClose(); }, [photos.length]);
  useEffect(() => { setNoticeOn(notice?.text ? key : null); }, [notice?.at]);
  useEffect(() => { if (current && current.key !== key) { setKey(current.key); setAt(index); } }, [current?.key]);
  close.current = onClose;
  if (!current) return null;
  const turnTo = (page: number) => { const one = photos[Math.max(0, Math.min(photos.length - 1, page))]; if (one) { setAt(photos.indexOf(one)); setKey(one.key); } };
  const fade = pull.interpolate({ inputRange: [-300, 0, 300], outputRange: [0.4, 1, 0.4], extrapolate: "clamp" });
  return <Modal visible transparent animationType="fade" presentationStyle="overFullScreen" statusBarTranslucent onRequestClose={onClose}>
    <StatusBar barStyle="light-content" />
    <View accessibilityViewIsModal onAccessibilityEscape={onClose} style={{ flex: 1 }}>
      <Animated.View style={{ position: "absolute", top: 0, right: 0, bottom: 0, left: 0, backgroundColor: "#000", opacity: fade }} />
      {/* Drawn again when the list changes, so it opens on the one she was on. Only that photo and the ones either side
          are drawn, so the one she tapped comes first and a swipe finds the next one already there. */}
      <FlatList key={photos.map((one) => one.key).join()} testID="photo-viewer" data={photos} horizontal pagingEnabled showsHorizontalScrollIndicator={false}
        initialScrollIndex={index} getItemLayout={(_, i) => ({ length: width, offset: width * i, index: i })} keyExtractor={(one) => one.key}
        windowSize={3} initialNumToRender={1} maxToRenderPerBatch={2}
        onMomentumScrollEnd={(e) => turnTo(Math.round(e.nativeEvent.contentOffset.x / width))}
        renderItem={({ item }) => <Page id={item.key} uri={item.file?.uri} journalOnly={item.journalOnly} caption={item.caption} token={token} refresh={refresh} tokenFailed={tokenFailed} width={width} height={height} pull={pull} close={close} />} />
      <View pointerEvents="box-none" style={{ position: "absolute", top: insets.top + 8, left: 12, right: 12, flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}>
        <PressTarget accessibilityRole="button" accessibilityLabel="Close" onPress={onClose} hitSlop={6}
          style={{ width: 44, height: 44, borderRadius: 22, alignItems: "center", justifyContent: "center", backgroundColor: "rgba(255,255,255,0.16)" }}>
          <Icon name="close" size={22} color="#fff" />
        </PressTarget>
        {photos.length > 1 && <Text maxFontSizeMultiplier={1.3} style={{ ...typeScale.subhead, fontFamily: fonts.semibold, color: "#fff", fontVariant: ["tabular-nums"] }}>
          {`${index + 1} of ${photos.length}`}</Text>}
        <View style={{ width: 44 }} />
      </View>
      <View pointerEvents="box-none" style={{ position: "absolute", left: 0, right: 0, bottom: 0, paddingTop: 16, paddingHorizontal: 20, paddingBottom: insets.bottom + 12,
        gap: 10, backgroundColor: "rgba(0,0,0,0.45)" }}>
        <View style={{ gap: 2 }}>
          <Text numberOfLines={2} maxFontSizeMultiplier={1.4} style={{ ...typeScale.headline, color: "#fff" }}>{current.caption}</Text>
          {!!current.detail && <Text numberOfLines={1} maxFontSizeMultiplier={1.4} style={{ ...typeScale.footnote, color: "rgba(255,255,255,0.75)" }}>{current.detail}</Text>}
        </View>
        {!!notice?.text && noticeOn === current.key && <Text accessibilityLiveRegion="polite" maxFontSizeMultiplier={1.4} style={{ ...typeScale.footnote, color: "#fff" }}>{notice.text}</Text>}
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
          {current.entry && <ViewerButton icon="document-text-outline" title="Open entry" onPress={() => { onClose(); current.entry!(); }} />}
          {actions?.(current)}
        </View>
      </View>
    </View>
  </Modal>;
}

/**
 * One photo, zoomable, and pulled down to put away. The small picture the album already drew shows at once, and the whole
 * photo sharpens over it when it comes. Drawn again only when its own photo or the token changes, not as the page around it does.
 */
const Page = memo(function Page({ id, uri, journalOnly, caption, token, refresh, tokenFailed, width, height, pull, close }: { refresh: (force?: boolean) => Promise<string | null>; tokenFailed: boolean; id: string; uri?: string; journalOnly?: boolean; caption: string; token: string | null;
  width: number; height: number; pull: Animated.Value; close: { current: () => void } }) {
  const [failed, setFailed] = useState(false), [attempt, setAttempt] = useState(0);
  const b = useBaby(), photo = { key: id, file: uri ? { uri } as LocalFile : undefined },
    small = photo.file || journalOnly ? null : photoSource(b, photo, token, "thumb"),
    whole = journalOnly ? (token ? { uri: b.api.attachmentUrl(id) + "?size=journal",
      headers: { Authorization: `Bearer ${token}`, ...b.api.fileHeaders() } } : null) : photoSource(b, photo, token),
    fill = { position: "absolute", top: 0, left: 0, width, height } as const;
  return <ScrollView style={{ width, height }} contentContainerStyle={{ width, height }} maximumZoomScale={4} minimumZoomScale={1} centerContent bouncesZoom
    alwaysBounceVertical showsVerticalScrollIndicator={false} showsHorizontalScrollIndicator={false} scrollEventThrottle={16}
    onScroll={(e) => { if ((e.nativeEvent.zoomScale ?? 1) <= 1.01) pull.setValue(e.nativeEvent.contentOffset.y); }}
    onScrollEndDrag={(e) => { if ((e.nativeEvent.zoomScale ?? 1) <= 1.01 && e.nativeEvent.contentOffset.y < -dismissPull) close.current(); }}>
    {small && <Image accessibilityIgnoresInvertColors cachePolicy="memory" contentFit="contain" source={small} priority="high" style={fill} />}
    {whole && <Image key={attempt} onError={() => setFailed(true)} onLoad={() => setFailed(false)} accessibilityLabel={caption} accessibilityIgnoresInvertColors cachePolicy={photo.file || journalOnly ? "none" : "memory"} contentFit="contain" source={whole}
      style={fill} />}
    {(failed || (!uri && !token && tokenFailed)) && <View style={{ ...fill, alignItems: "center", justifyContent: "center", gap: 12 }}>
      <Text accessibilityLiveRegion="polite" style={{ color: "#fff" }}>Couldn’t load the full photo.</Text>
      <ViewerButton title="Try again" icon="refresh" onPress={async () => {
        if (!uri && !await refresh(true)) return;
        setFailed(false);
        setAttempt(value => value + 1);
      }} />
    </View>}
  </ScrollView>;
});

/** A light-on-dark pill for the viewer's own actions. */
export function ViewerButton({ icon, title, onPress, busy = false }: { icon: Parameters<typeof Icon>[0]["name"]; title: string; onPress: () => void; busy?: boolean }) {
  return <PressTarget accessibilityRole="button" accessibilityLabel={title} accessibilityState={{ busy }} disabled={busy} onPress={onPress}
    style={{ minHeight: 44, flexDirection: "row", alignItems: "center", gap: 6, paddingHorizontal: 14, borderRadius: 22, backgroundColor: "rgba(255,255,255,0.16)" }}>
    <Icon name={icon} size={18} color="#fff" />
    <Text maxFontSizeMultiplier={1.4} style={{ ...typeScale.subhead, fontFamily: fonts.semibold, color: "#fff" }}>{title}</Text>
  </PressTarget>;
}
