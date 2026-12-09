import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { Animated, FlatList, Modal, ScrollView, StatusBar, Text, View, useWindowDimensions } from "react-native";
import { Image } from "expo-image";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useBaby } from "@/lib/context";
import type { LocalFile } from "../lib/models";
import { Icon, PressTarget, fonts, typeScale } from "./ui";

/** One photo the viewer shows: a saved one by its id, or one still on this phone on its way (`file`). */
export interface ViewerPhoto {
  key: string;
  file?: LocalFile;
  /** The moment's title, or its date. */
  caption: string;
  /** A second, quieter line: where it's from and when. */
  detail?: string;
  /** Opens its entry. None while it's still uploading. */
  entry?: () => void;
}

/**
 * A signed-in token for private files, fresh each time `active` turns on, and again on `refresh`. When a refresh fails,
 * the last one stays, so a photo already showing keeps showing.
 */
export function useFileToken(active = true) {
  const b = useBaby(), [token, setToken] = useState<string | null>(null), live = useRef(true);
  useEffect(() => { live.current = true; return () => { live.current = false; }; }, []);
  const refresh = useCallback(() => b.getToken().then((value) => { if (live.current && value) setToken(value); }).catch(() => undefined), [b.owner]);
  useEffect(() => { if (active) void refresh(); }, [active, b.owner, b.online, refresh]);
  return { token, refresh };
}

/**
 * Where a photo's picture comes from. Never cached, like every private file in Baby, so a photo taken back can't keep
 * showing from memory; one still on this phone is its own copy there. Null until a saved one has a token.
 */
export function photoSource(b: ReturnType<typeof useBaby>, photo: Pick<ViewerPhoto, "key" | "file">, token: string | null) {
  if (photo.file) return { uri: photo.file.uri };
  return token ? { uri: b.api.attachmentUrl(photo.key), headers: { Authorization: `Bearer ${token}`, ...b.api.fileHeaders() } } : null;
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
  const b = useBaby(), { width, height } = useWindowDimensions(), insets = useSafeAreaInsets(), { token } = useFileToken(),
    [at, setAt] = useState(() => Math.max(0, photos.findIndex((one) => one.key === start))), [key, setKey] = useState(start),
    pull = useRef(new Animated.Value(0)).current,
    // A notice is about the photo it was said on, so it goes when she swipes to another.
    [noticeOn, setNoticeOn] = useState<string | null>(null);
  // The one she was on has gone: the next takes its place, or the one before at the end.
  const found = photos.findIndex((one) => one.key === key), index = found >= 0 ? found : Math.min(at, photos.length - 1), current = photos[index];
  useEffect(() => { if (!photos.length) onClose(); }, [photos.length]);
  useEffect(() => { setNoticeOn(notice?.text ? key : null); }, [notice?.at]);
  useEffect(() => { if (current && current.key !== key) { setKey(current.key); setAt(index); } }, [current?.key]);
  if (!current) return null;
  const turnTo = (page: number) => { const one = photos[Math.max(0, Math.min(photos.length - 1, page))]; if (one) { setAt(photos.indexOf(one)); setKey(one.key); } };
  const fade = pull.interpolate({ inputRange: [-300, 0, 300], outputRange: [0.4, 1, 0.4], extrapolate: "clamp" });
  return <Modal visible transparent animationType="fade" presentationStyle="overFullScreen" statusBarTranslucent onRequestClose={onClose}>
    <StatusBar barStyle="light-content" />
    <View accessibilityViewIsModal onAccessibilityEscape={onClose} style={{ flex: 1 }}>
      <Animated.View style={{ position: "absolute", top: 0, right: 0, bottom: 0, left: 0, backgroundColor: "#000", opacity: fade }} />
      {/* Drawn again when the list changes, so it opens on the one she was on. */}
      <FlatList key={photos.map((one) => one.key).join()} testID="photo-viewer" data={photos} horizontal pagingEnabled showsHorizontalScrollIndicator={false}
        initialScrollIndex={index} getItemLayout={(_, i) => ({ length: width, offset: width * i, index: i })} keyExtractor={(one) => one.key}
        onMomentumScrollEnd={(e) => turnTo(Math.round(e.nativeEvent.contentOffset.x / width))}
        renderItem={({ item }) => {
          const source = photoSource(b, item, token);
          return <ScrollView style={{ width, height }} contentContainerStyle={{ width, height }} maximumZoomScale={4} minimumZoomScale={1} centerContent bouncesZoom
            alwaysBounceVertical showsVerticalScrollIndicator={false} showsHorizontalScrollIndicator={false} scrollEventThrottle={16}
            onScroll={(e) => { if ((e.nativeEvent.zoomScale ?? 1) <= 1.01) pull.setValue(e.nativeEvent.contentOffset.y); }}
            onScrollEndDrag={(e) => { if ((e.nativeEvent.zoomScale ?? 1) <= 1.01 && e.nativeEvent.contentOffset.y < -dismissPull) onClose(); }}>
            {source && <Image accessibilityLabel={item.caption} accessibilityIgnoresInvertColors cachePolicy="none" contentFit="contain" source={source}
              style={{ width, height }} />}
          </ScrollView>;
        }} />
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

/** A light-on-dark pill for the viewer's own actions. */
export function ViewerButton({ icon, title, onPress, busy = false }: { icon: Parameters<typeof Icon>[0]["name"]; title: string; onPress: () => void; busy?: boolean }) {
  return <PressTarget accessibilityRole="button" accessibilityLabel={title} accessibilityState={{ busy }} disabled={busy} onPress={onPress}
    style={{ minHeight: 44, flexDirection: "row", alignItems: "center", gap: 6, paddingHorizontal: 14, borderRadius: 22, backgroundColor: "rgba(255,255,255,0.16)" }}>
    <Icon name={icon} size={18} color="#fff" />
    <Text maxFontSizeMultiplier={1.4} style={{ ...typeScale.subhead, fontFamily: fonts.semibold, color: "#fff" }}>{title}</Text>
  </PressTarget>;
}
