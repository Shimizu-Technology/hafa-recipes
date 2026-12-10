import { useEffect, useRef, useState, type PropsWithChildren } from "react";
import { Animated, Easing, Platform, Pressable, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { BannerShown, offlineBanner } from "../lib/offline-account";
import { Copy, useColors } from "./ui";

const native = Platform.OS !== "web";

/**
 * Offline mode's banner, above every page while sign-in can't be reached; a tap checks again. The same tree either way,
 * so when Clerk loads for the same account nothing reopens: the banner fades, then gives its room back. Only its own
 * room moves, and only when sign-in comes back, never on a tap. The pages keep their own safe area, as Modals need.
 */
export function OfflineFrame({ offline, onRetry, children }: PropsWithChildren<{ offline: boolean; onRetry: () => void }>) {
  const c = useColors(), insets = useSafeAreaInsets(),
    [shown, setShown] = useState(offline), opacity = useRef(new Animated.Value(offline ? 1 : 0)).current;
  useEffect(() => {
    if (offline) {
      opacity.setValue(1);
      setShown(true);
      return;
    }
    if (!shown) return;
    const fade = Animated.timing(opacity, { toValue: 0, duration: 220, easing: Easing.bezier(0.23, 1, 0.32, 1), useNativeDriver: native });
    fade.start(({ finished }) => { if (finished) setShown(false); });
    return () => fade.stop();
  }, [offline]);
  return (
    <View style={{ flex: 1 }}>
      {shown && (
        <Animated.View style={{ opacity }} accessibilityLiveRegion="polite">
          <Pressable accessibilityRole="button" accessibilityHint="Checks sign-in again" disabled={!offline} onPress={onRetry}
            style={{ paddingTop: insets.top + 6, paddingBottom: 10, paddingLeft: insets.left + 16, paddingRight: insets.right + 16,
              backgroundColor: c.surface, borderBottomWidth: 1, borderBottomColor: c.border }}>
            <Copy kind="small" tone="muted" maxScale={1.5}>{offlineBanner}</Copy>
          </Pressable>
        </Animated.View>
      )}
      <BannerShown.Provider value={shown}>{children}</BannerShown.Provider>
    </View>
  );
}
