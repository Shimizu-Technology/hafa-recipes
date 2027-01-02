import { Children, forwardRef, createContext, isValidElement, useCallback, useContext, useEffect, useMemo, useRef, useState, type Context, type PropsWithChildren, type RefObject } from "react";
import { onHeldReleased } from "../lib/held-release";
import { wordLimit, wordsLimit, wordsScale } from "../lib/text-limit";
import {
  AccessibilityInfo,
  ActivityIndicator,
  Animated,
  Easing,
  InputAccessoryView,
  Keyboard,
  KeyboardAvoidingView,
  PanResponder,
  RefreshControl,
  Platform,
  Pressable,
  ScrollView,
  Text,
  TextInput,
  View,
  useColorScheme,
  useWindowDimensions,
  type GestureResponderEvent,
  type PanResponderGestureState,
  type PressableProps,
  type TextInputProps,
  type TextStyle,
  type ViewStyle,
  type ColorValue,
  type HostInstance,
  type LayoutChangeEvent,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
} from "react-native";
import { dots } from "../lib/care-format";
import { SafeAreaView, useSafeAreaInsets } from "react-native-safe-area-context";
import { Ionicons, MaterialCommunityIcons } from "@expo/vector-icons";
import * as Haptics from "expo-haptics";
import { Stack, router, useScrollToTop, useSegments } from "expo-router";
import { NavigationContext } from "expo-router/react-navigation";
import { OVERLAY_GAP, isTabRoute, overlayBottom, reportDockedFooter, isUnderSheet, reportLowOverlay, useDockedFooterHeight, useLowOverlay, useTabBarHeight, useUnderSheet } from "../lib/bottom-overlay";
import { inputTraits, type InputPurpose } from "@/lib/input-purpose";
import { bodyLimit, overBy, tooLongWords } from "../lib/text-limits";
import { BrandMark } from "./brand-mark";
import { EmptyDrawing, type Drawing } from "./empty-drawing";
import { BannerShown } from "../lib/offline-account";
import { keepInViewBy } from "../lib/keep-in-view";

/**
 * Soft, Kami's Sand & Cocoa: sand behind the whole app (the light splash), the warm near-black splash ground at night,
 * cocoa for actions, clay only in fills, and deep clay for clay-coloured text and the Add circle.
 */
const light = {
  background: "#F8F3EE", groupedBackground: "#F8F3EE", surface: "#FFFFFF",
  soft: "#EFE5DC", tile: "#F3E9E1", hero: "#F1DDD3",
  text: "#5A4740", muted: "#725F56", action: "#5A4740", onAction: "#F8F3EE",
  border: "rgba(90,71,64,0.14)", outline: "rgba(90,71,64,0.24)",
  // Input borders stay ≥3:1 against page, surface and soft card; disabled fills stay quieter with no opacity over text.
  fieldBorder: "#917F76", disabledFill: "#F4EDE6",
  accent: "#C9907E", accentText: "#8E4F3D", error: "#B3261E", errorBg: "#FBE3DE",
  // Tonal fill behind a selected text link; accentText on it stays ≥4.5:1.
  accentTint: "#F1DDD3",
  scrim: "rgba(45,36,32,0.42)",
  // JS-drawn chrome: the same solid bar and tonal header buttons on iOS 18, iOS 26 and Android.
  tabBar: "#FFFDFB", tabBarBorder: "#EADFD2", headerFill: "#EFE5DC",
  // The selected tab's blush pill, and the deep-clay Add: the one filled object in the bar.
  tabIndicator: "#F1DDD3", tabInk: "#5A4740", addFill: "#9A5744", onAdd: "#FFFFFF",
  // The 34-of-40 pregnancy bar, and the blush monogram tile for sources without a photo.
  progressTrack: "rgba(154,87,68,0.16)", progressFill: "#9A5744", placeholder: "#F1DDD3", placeholderInk: "#8E4F3D",
  // Calendar events, by category. Each also has its own icon and name, so colour is never the only signal.
  categories: { appointment: "#9A5744", family: "#557A52", celebration: "#A06F0C", milestone: "#85568A", reminder: "#44708F", other: "#725F56" },
};
const dark: typeof light = {
  background: "#14110F", groupedBackground: "#14110F", surface: "#221B18",
  soft: "#2E2522", tile: "#2A221F", hero: "#33251F",
  text: "#F3E9E2", muted: "#B5A39A", action: "#EBD7CA", onAction: "#2D2420",
  border: "rgba(243,233,226,0.12)", outline: "rgba(243,233,226,0.22)",
  fieldBorder: "#7E7069", disabledFill: "#241D1A",
  accent: "#E0A894", accentText: "#E0A894", error: "#FF6B61", errorBg: "#3A1F1C",
  accentTint: "#3A2A23",
  scrim: "rgba(0,0,0,0.6)",
  tabBar: "#1C1714", tabBarBorder: "#2E2622", headerFill: "#2A221F",
  tabIndicator: "#3A2A23", tabInk: "#F3E9E2", addFill: "#E0A894", onAdd: "#2A1B16",
  progressTrack: "rgba(224,168,148,0.2)", progressFill: "#E0A894", placeholder: "#33251F", placeholderInk: "#E0A894",
  categories: { appointment: "#E0A894", family: "#9CC497", celebration: "#E6C069", milestone: "#CDA2D2", reminder: "#96BEDB", other: "#B5A39A" },
};
export const palettes = { light, dark };
export function useColors() {
  return useColorScheme() === "dark" ? dark : light;
}
/**
 * Newsreader for titles and the week numeral, DM Sans for everything else. Each weight is its own family
 * (loaded in app/_layout.tsx), so styles name a family and never set fontWeight.
 */
export const fonts = {
  regular: "DMSans_400Regular", medium: "DMSans_500Medium", semibold: "DMSans_600SemiBold", bold: "DMSans_700Bold",
  display: "Newsreader_500Medium", displayItalic: "Newsreader_500Medium_Italic",
} as const;
export const typeScale = {
  largeTitle: { fontSize: 32, lineHeight: 38, fontFamily: fonts.display },
  title1: { fontSize: 28, lineHeight: 34, fontFamily: fonts.display },
  title2: { fontSize: 22, lineHeight: 28, fontFamily: fonts.display },
  title3: { fontSize: 24, lineHeight: 30, fontFamily: fonts.display },
  headline: { fontSize: 17, lineHeight: 23, fontFamily: fonts.semibold },
  body: { fontSize: 17, lineHeight: 24, fontFamily: fonts.regular },
  callout: { fontSize: 16, lineHeight: 21, fontFamily: fonts.regular },
  subhead: { fontSize: 15, lineHeight: 20, fontFamily: fonts.regular },
  footnote: { fontSize: 14, lineHeight: 19, fontFamily: fonts.regular },
  caption: { fontSize: 12, lineHeight: 16, fontFamily: fonts.regular },
  caption2: { fontSize: 11, lineHeight: 13, fontFamily: fonts.regular },
  number: { fontSize: 44, lineHeight: 50, fontFamily: fonts.semibold, fontVariant: ["tabular-nums"] },
} satisfies Record<string, TextStyle>;
/** One radius scale: pills for buttons and chips, 22–28 for surfaces. */
export const radii = { hero: 28, card: 24, grouped: 22, field: 16, notice: 20, thumb: 14, tile: 22, toast: 24, bubble: 22 } as const;
/**
 * One spacing scale. `header` is the room from a header to the first content, the same on every screen, tab root or
 * pushed (UI-08); it matches the side gutter so the page sits in an even frame. `section` is between a page's sections.
 */
export const space = { xs: 4, sm: 8, md: 12, gutter: 16, header: 16, card: 22, section: 26 } as const;
/** Strong ease-out for every UI transition; never ease-in. */
export const easeOut = Easing.bezier(0.23, 1, 0.32, 1);
const type = {
  title: typeScale.largeTitle, heading: typeScale.title3, body: typeScale.body,
  label: typeScale.headline, small: typeScale.footnote,
};
/** The docked footer's room above what's in it: its top edge is this far above the footer's own content. */
export const FOOTER_TOP = 10;
/** Tab roots supply their title and controls through a native stack. */
export const NativeHeaderContext = createContext(false);
/** Tab roots end at the top of the JS tab bar, so the home indicator inset is the bar's, not theirs. */
export const TabScreenContext = createContext(false);
const GroupedPageContext = createContext(false);
/** Inside a white (warm-dark at night) card or grouped section, fields take the page ground so they stay visible. */
const OnSurfaceContext = createContext(false);
/** For fields on a panel the same colour as they are, so they still read as fields. */
export const OnSurface = ({ children }: { children: React.ReactNode }) => <OnSurfaceContext.Provider value>{children}</OnSurfaceContext.Provider>;
/** The page's scroll view, for a note box to keep itself in view while she types (iOS does it only for one-line fields). */
type PageScroll = { scroller: RefObject<ScrollView | null>; inner: RefObject<View | null>; top: number; footer: RefObject<number>; mark: object };
const PageScrollContext = createContext<PageScroll | null>(null);
/**
 * ScrollView's own context (its JS has it; its types don't): every scroll view and modal sets it for what's inside. The
 * page sets its own mark in it, so a box in a sheet, a modal or a scroll view of its own, which reset it, leaves the page be.
 * Where there's none (the web), nothing would reset a mark, so no box keeps itself in view there.
 */
const ScrollMark = (ScrollView as unknown as { Context?: Context<unknown> } | undefined)?.Context;
const NoScrollMark = createContext<unknown>(null);

/** Gentle confirmation on deliberate choices, a firmer one when a long press opens something; skipped where the platform has no haptics. */
export function tap(kind: "select" | "success" | "hold" = "select") {
  if (Platform.OS === "web") return;
  void (kind === "success"
    ? Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success)
    : kind === "hold" ? Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium)
    : Haptics.selectionAsync()
  ).catch(() => undefined);
}
const AnimatedPressable = Animated.createAnimatedComponent(Pressable);
/** One press response for daily controls, with no movement under Reduce Motion. */
export const PressTarget = forwardRef<View, PressableProps & { /** Set false when the control draws its own disabled state without dimming its label. */ fadeDisabled?: boolean }>(function PressTarget(
  { style, disabled, fadeDisabled = true, onPressIn, onPressOut, onHoverIn, onHoverOut, ...props }, ref
) {
  const scale = useRef(new Animated.Value(1)).current,
    opacity = useRef(new Animated.Value(1)).current,
    [reduced, setReduced] = useState(true),
    [pressed, setPressed] = useState(false),
    [hovered, setHovered] = useState(false),
    dim = !!disabled && fadeDisabled;
  useEffect(() => {
    let active = true;
    void AccessibilityInfo.isReduceMotionEnabled().then(value => { if (active) setReduced(value); });
    const subscription = AccessibilityInfo.addEventListener("reduceMotionChanged", setReduced);
    return () => { active = false; subscription.remove(); };
  }, []);
  useEffect(() => {
    scale.stopAnimation(); opacity.stopAnimation();
    scale.setValue(1); opacity.setValue(dim ? 0.5 : 1);
    if (disabled) setPressed(false);
  }, [reduced, disabled, dim, scale, opacity]);
  function respond(down: boolean) {
    Animated.parallel([
      Animated.timing(scale, { toValue: down && !reduced ? 0.98 : 1,
        duration: down ? 120 : 180, easing: easeOut, useNativeDriver: Platform.OS !== "web" }),
      Animated.timing(opacity, { toValue: dim ? 0.5 : down ? 0.88 : 1,
        duration: down ? 120 : 180, easing: easeOut, useNativeDriver: Platform.OS !== "web" }),
    ]).start();
  }
  // React Native Web forwards aria-checked but ignores the native accessibilityState object.
  const checked = Platform.OS === "web" && props.accessibilityRole === "checkbox"
    ? props.accessibilityState?.checked : undefined;
  // VoiceOver's double-tap runs the press itself instead of touching the control's centre, so a control partly under a
  // docked bar can't hand the tap to the bar. A press handler never reads its event here.
  const onAccessibilityTap = props.onAccessibilityTap ?? (props.onPress && !disabled && props.accessible !== false
    ? () => props.onPress?.({} as GestureResponderEvent) : undefined);
  return <AnimatedPressable aria-checked={checked} {...props} ref={ref} disabled={disabled} onAccessibilityTap={onAccessibilityTap}
    onPressIn={event => { if (!disabled) { setPressed(true); respond(true); } onPressIn?.(event); }}
    onPressOut={event => { setPressed(false); respond(false); onPressOut?.(event); }}
    onHoverIn={event => { setHovered(true); onHoverIn?.(event); }}
    onHoverOut={event => { setHovered(false); onHoverOut?.(event); }}
    style={[typeof style === "function" ? style({ pressed, hovered }) : style, { opacity, transform: [{ scale }] }]} />;
});

type CareGlyph = "baby-bottle-outline" | "cup-water" | "diaper-outline" | "mother-nurse";
/** Ionicons throughout, plus the baby-care glyphs Ionicons lacks (prefixed "care:"). */
export type IconName = React.ComponentProps<typeof Ionicons>["name"] | `care:${CareGlyph}`;
export function Icon({ name, size = 22, color }: { name: IconName; size?: number; color?: ColorValue }) {
  const c = useColors();
  // A kind from a newer build has no icon here yet, and shouldn't take the screen down.
  if (!name) return <Ionicons name="ellipse-outline" size={size} color={color ?? c.action} accessible={false} importantForAccessibility="no" accessibilityElementsHidden />;
  if (name.startsWith("care:"))
    return (
      <MaterialCommunityIcons
        name={name.slice(5) as CareGlyph}
        size={size + 2}
        color={color ?? c.action}
        accessible={false}
        importantForAccessibility="no"
        accessibilityElementsHidden
      />
    );
  return (
    <Ionicons
      name={name as React.ComponentProps<typeof Ionicons>["name"]}
      size={size}
      color={color ?? c.action}
      accessible={false}
      importantForAccessibility="no"
      accessibilityElementsHidden
    />
  );
}
/** `dots` for words written in the JSX too, which React hands over in pieces ("Texture · ", "Runny"). */
function dotted(children: React.ReactNode) {
  const parts = [children].flat();
  return parts.every((part) => part === null || typeof part !== "object") ? dots(parts.filter((part) => typeof part === "string" || typeof part === "number").join("")) : children;
}
/** The words in text that's partly drawn by other Texts too, such as a bold word in one of Ask's answers. */
function wordsIn(children: React.ReactNode): string {
  if (typeof children === "string" || typeof children === "number") return String(children);
  if (Array.isArray(children)) return children.map(wordsIn).join("");
  return isValidElement<{ children?: React.ReactNode }>(children) ? wordsIn(children.props.children) : "";
}
/**
 * iOS draws wrapped text in a box of its measured height and drops a last line that doesn't fit. Far down a long page,
 * rounding can leave the box a hair short, and the last line goes missing ("6 cucumbers, thinly slic"). Lines this much
 * shorter leave room for that; nobody can see it, and the box rounds up to the same height.
 */
export const lineSlack = 0.01;
export function Copy({
  children,
  selectable,
  kind = "body",
  tone,
  align,
  lines,
  numeric = false,
  limit,
  fit = false,
  inside = 0,
}: {
  children: React.ReactNode;
  selectable?: boolean;
  kind?: "body" | "small" | "heading" | "title" | "label";
  tone?: "muted" | "error" | "accent";
  align?: "left" | "center";
  lines?: number;
  numeric?: boolean;
  /** How far it grows with text size. By default as far as she's set it, while a long word still fits on a line (`wordsLimit`). */
  limit?: number;
  /** One line that shrinks to the width rather than breaking mid-word, for a single long word. */
  fit?: boolean;
  /** Room something beside it takes, such as a checkbox. */
  inside?: number;
}) {
  const c = useColors(), { fontScale, width } = useWindowDimensions(),
    style = type[kind], words = dotted(children), most = limit ?? (kind === "title" ? titleLimit : kind === "heading" ? sectionHeadingLimit : wordsLimit(style.fontSize, width));
  return (
    <Text
      selectable={selectable}
      key={`${kind}:${fontScale}`}
      numberOfLines={fit ? 1 : lines}
      adjustsFontSizeToFit={fit}
      minimumFontScale={fit ? 0.4 : undefined}
      // Worked out only once her text is big enough for it to matter.
      maxFontSizeMultiplier={fit || fontScale <= 1.5 ? most : wordLimit(wordsIn(words), { size: style.fontSize, width, limit: most,
        // A title is on the page itself, which has more room than a card.
        face: kind === "title" || kind === "heading" ? "display" : kind === "label" ? "semibold" : "regular", inside: kind === "title" ? -36 : inside })}
      accessibilityRole={kind === "title" || kind === "heading" ? "header" : undefined}
      style={{
        ...style,
        lineHeight: style.lineHeight - lineSlack,
        // Never undefined: when `numeric` turns off on a mounted Text, React Native diffs a removed
        // fontVariant to null and processFontVariant(null) throws a render error.
        fontVariant: numeric ? ["tabular-nums"] : [],
        flexShrink: 1,
        color: tone === "error" ? c.error : tone === "muted" ? c.muted : tone === "accent" ? c.accentText : c.text,
        textAlign: align,
      }}
    >
      {words}
    </Text>
  );
}
/** Fixed bar above scrolling content so Back and Close never scroll away. */
export function TopBar({ back, close, trailing, help, onClose }: { back: boolean; close: boolean; trailing?: React.ReactNode;
  /** Before Close, at the top right, where every page has it. */
  help?: React.ReactNode;
  /** In place of going back, for a sheet that has something to finish first. */
  onClose?: () => void }) {
  const c = useColors(), { fontScale } = useWindowDimensions(),
    leave = onClose ?? (() => (router.canGoBack() ? router.back() : router.replace("/(tabs)/(today)")));
  if (!back && !close) return null;
  return (
    <View
      style={{
        minHeight: 48,
        paddingHorizontal: 12,
        flexDirection: "row",
        alignItems: "center",
        justifyContent: trailing ? "space-between" : close ? "flex-end" : "flex-start",
        gap: 8,
        width: "100%",
        maxWidth: 720,
        alignSelf: "center",
      }}
    >
      {help}
      <PressTarget
        accessibilityRole="button"
        accessibilityLabel={close ? "Close" : "Go back"}
        hitSlop={8}
        onPress={leave}
        style={({ pressed: on }) => ({
          minHeight: 44,
          minWidth: 44,
          paddingHorizontal: 8,
          flexDirection: "row",
          alignItems: "center",
          gap: 2,
          opacity: on ? 0.55 : 1,
        })}
      >
        {close ? (
          <Text key={fontScale} maxFontSizeMultiplier={headerTextLimit} style={{ fontFamily: fonts.semibold, fontSize: 17, lineHeight: 22, color: c.action }}>
            Close
          </Text>
        ) : (
          <>
            <Icon name="chevron-back" size={24} />
            <Text key={fontScale} maxFontSizeMultiplier={headerTextLimit} style={{ fontFamily: fonts.regular, fontSize: 17, lineHeight: 22, color: c.action }}>
              Back
            </Text>
          </>
        )}
      </PressTarget>
      {trailing}
    </View>
  );
}
/** Whether this screen is focused; screens outside a navigator (the root gates) always are. */
function useScreenFocused() {
  const navigation = useContext(NavigationContext);
  const [focused, setFocused] = useState(() => navigation?.isFocused() ?? true);
  useEffect(() => {
    if (!navigation) return;
    setFocused(navigation.isFocused());
    const offFocus = navigation.addListener("focus", () => setFocused(true));
    const offBlur = navigation.addListener("blur", () => setFocused(false));
    return () => { offFocus(); offBlur(); };
  }, [navigation]);
  return focused;
}

/** Where the content rests at its top, or null when it has never been dragged on iOS, so it's still there. */
const restingY = (top: RefObject<number | null>) => top.current ?? (Platform.OS === "ios" ? null : 0);
/**
 * Re-tapping the current tab returns its root list to the top, large title included, as native tabs did.
 * iOS rests a large-title list at a negative offset (the bar's inset), so scroll to where the first drag began.
 */
function ScrollToTopOnTabPress({ scroller, top }: { scroller: RefObject<ScrollView | null>; top: RefObject<number | null> }) {
  useScrollToTop(useRef({ scrollToTop: () => {
    const y = restingY(top);
    if (y !== null) scroller.current?.scrollTo({ y, animated: true });
  } }));
  return null;
}
export function Screen({
  children,
  title,
  subtitle,
  numericSubtitle = false,
  titleKind = "title",
  wrapTitle = false,
  compactTitle = false,
  nativeHeader: nativeHeaderOverride,
  back = false,
  close = false,
  action,
  scroll = true,
  brand = false,
  footer,
  footerBelow = false,
  followEnd = false,
  onRefresh,
  scrollRef,
  onScrollY,
  scrollEnabled = true,
  onContentReady,
  lead,
  leadKey,
  leadNews,
  lowToasts = false,
}: {
  scrollRef?: RefObject<ScrollView | null>;
  /** Where the page is scrolled to, each frame it moves (the album's slide to select scrolls it at the edges). */
  onScrollY?: (y: number) => void;
  /** Off while something on the page holds the finger (the album's slide to select), so the page doesn't take the drag. */
  scrollEnabled?: boolean;
  onContentReady?: () => void;
  /** Above the title, for what can't wait below the fold: at the largest text sizes, a running sleep or what just saved. */
  lead?: React.ReactNode;
  /**
   * A new value means something new is in `lead`. The page never scrolls for it: what she's looking at stays where it
   * is, and if she's scrolled away from the top a toast says so, with Show to go back up.
   */
  leadKey?: number;
  /** What a new `leadKey` is about, for the toast: the last whose count went up says it. */
  leadNews?: readonly { count: number; words?: string; /** Said already, where she tapped. */ quiet?: boolean }[];
  /** Toasts sit at the bottom edge, below what this screen keeps on its first screen (the contraction timer's numbers). */
  lowToasts?: boolean;
  children: React.ReactNode;
  title: string;
  titleKind?: "title" | "heading";
  /** Long screen titles wrap in the scrolling content instead of the native large-title label. */
  wrapTitle?: boolean;
  /** The bar's small title instead of the large one, for a screen whose first view has no room to spare. */
  compactTitle?: boolean;
  /** Independent RN modals must keep their own title and top safe area. */
  nativeHeader?: boolean;
  /** Show the Håfa Baby mark above the title (welcome and first-run screens). */
  brand?: boolean;
  /** Docked below the scrolling content and above the keyboard, for example a message composer. */
  footer?: React.ReactNode;
  /**
   * The footer takes its own room below the page instead of covering the page's end, so nothing on the page can sit
   * half under it. For a form's Save: a control under the bar could hand its tap to Save.
   */
  footerBelow?: boolean;
  /** Keep the newest content in view as it grows (a conversation). */
  followEnd?: boolean;
  /** Pull to refresh. */
  onRefresh?: () => Promise<unknown> | void;
  subtitle?: string;
  numericSubtitle?: boolean;
  back?: boolean;
  /** For screens presented as a sheet: a Close button replaces Back. */
  close?: boolean;
  action?: React.ReactNode;
  scroll?: boolean;
}) {
  /** When Close or Back was last tapped. */
  const left = useRef(0);
  /** Whether the bar has had this page's own button. A page that sets the bar itself never has, and is left alone. */
  const hadAction = useRef(false);
  const inheritedNativeHeader = useContext(NativeHeaderContext),
    nativeHeader = nativeHeaderOverride ?? inheritedNativeHeader, safeArea = useSafeAreaInsets(),
    // Under offline mode's banner, which has taken the top inset. A modal (nativeHeader={false}) still covers it.
    underBanner = useContext(BannerShown) && nativeHeaderOverride !== false,
    // An RN modal (nativeHeader={false}) covers the tab bar and reaches the home indicator again.
    inTabBar = useContext(TabScreenContext) && nativeHeader,
    insets = inTabBar ? { ...safeArea, bottom: 0 } : safeArea,
    { fontScale } = useWindowDimensions();
  const c = useColors(),
    localScroller = useRef<ScrollView>(null), scroller = scrollRef ?? localScroller, restingTop = useRef<number | null>(null),
    [footerHeight, setFooterHeight] = useState(0),
    [keyboardVisible, setKeyboardVisible] = useState(false),
    [refreshing, setRefreshing] = useState(false);
  const hasFooter = !!footer, footerCover = useRef(0);
  // Over the page's bottom while the keyboard is up, the footer sits on top of it.
  // A bar docked below the page (footerBelow) is already outside the scroll view: nothing of it covers the page.
  footerCover.current = hasFooter && !footerBelow ? footerHeight : 0;
  const [mark] = useState(() => Object.freeze({ horizontal: false })), inner = useRef<View>(null),
    page = useMemo(() => ({ scroller, inner, top: nativeHeader ? safeArea.top + 44 : 0, footer: footerCover, mark }), [scroller, nativeHeader, safeArea.top, mark]);
  const focused = useScreenFocused();
  // Toasts float above the docked footer while this screen shows it; above the keyboard it is out of their way.
  const dockedFooter = hasFooter && focused && !keyboardVisible ? footerHeight : 0;
  useEffect(() => {
    const owner = {};
    reportDockedFooter(owner, dockedFooter);
    return () => reportDockedFooter(owner, 0);
  }, [dockedFooter]);
  useEffect(() => {
    const owner = {};
    reportLowOverlay(owner, lowToasts && focused);
    return () => reportLowOverlay(owner, false);
  }, [lowToasts, focused]);
  const leadShown = useRef(leadKey), newsShown = useRef(leadNews), scrolledTo = useRef(0), toast = useToast(), leadApart = leadKey !== undefined;
  useEffect(() => {
    // Every tab stays mounted, so one she isn't on waits to say so until she comes back to it.
    if (leadKey === leadShown.current || !focused) return;
    leadShown.current = leadKey;
    const before = newsShown.current, fresh = leadNews?.filter((one, at) => one.count > (before?.[at]?.count ?? 0)), news = fresh?.filter((one) => !one.quiet).pop()?.words;
    newsShown.current = leadNews;
    const y = restingY(restingTop);
    if (!leadKey || y === null || scrolledTo.current <= y + 40 || (fresh?.length && fresh.every((one) => one.quiet))) return;
    toast(news ?? "New at the top of the page.", { label: "Show", onPress: () => void AccessibilityInfo.isReduceMotionEnabled().catch(() => false)
      .then((reduced) => scroller.current?.scrollTo({ y, animated: !reduced })) });
  }, [leadKey, focused]);
  useEffect(() => {
    if (!hasFooter) return;
    const show = Keyboard.addListener(Platform.OS === "ios" ? "keyboardWillShow" : "keyboardDidShow", () => setKeyboardVisible(true));
    const hide = Keyboard.addListener(Platform.OS === "ios" ? "keyboardWillHide" : "keyboardDidHide", () => setKeyboardVisible(false));
    return () => { show.remove(); hide.remove(); };
  }, [hasFooter]);
  async function pull() {
    setRefreshing(true);
    try {
      await onRefresh?.();
    } finally {
      setRefreshing(false);
    }
  }
  const tracksRest = inTabBar;
  const grouped = back || close;
  const content = (
    <View
      style={{
        paddingHorizontal: space.gutter,
        paddingTop: space.header,
        paddingBottom: (footer || nativeHeader ? 24 : Math.max(24, insets.bottom)),
        gap: space.section,
        width: "100%",
        maxWidth: 720,
        alignSelf: "center",
      }}
    >
      {brand && <BrandMark size={64} />}
      {!leadApart && lead}
      {(!nativeHeader || !!subtitle || (action && !grouped) || titleKind === "heading" || wrapTitle) && (!!title || !!subtitle || !!action) && <View style={{ flexDirection: fontScale >= 1.5 ? "column" : "row", alignItems: fontScale >= 1.5 ? "stretch" : "flex-start", gap: 12 }}>
        <View style={{ flex: fontScale >= 1.5 ? undefined : 1, gap: 4 }}>
          {(!nativeHeader || titleKind === "heading" || wrapTitle) && !!title && <Copy kind={titleKind}>{title}</Copy>}
          {!!subtitle && <Copy numeric={numericSubtitle} tone="muted">{subtitle}</Copy>}
        </View>
        {(!nativeHeader || !grouped) && action}
      </View>}
      <GroupedPageContext.Provider value={grouped}>{children}</GroupedPageContext.Provider>
    </View>
  );
  if (grouped && action) hadAction.current = true;
  return (
    <SafeAreaView collapsable={false} edges={nativeHeader || underBanner ? ["left", "right"] : ["top", "left", "right"]} style={{ flex: 1, backgroundColor: grouped ? c.groupedBackground : c.background }}>
      {nativeHeader && <Stack.Screen options={{ title: titleKind === "heading" ? "Entry" : title, headerShown: true,
        // An empty title is a bare bar (a page whose content leads with its own heading).
        headerLargeTitle: titleKind !== "heading" && !wrapTitle && !compactTitle && !!title,
        // As in tab-stack's `headerActions`: on iOS 26 our own pill, without the bar's glass capsule around it.
        // Once it's had one it says so when it's gone: options are merged, so a missing one leaves the last button there.
        ...(hadAction.current ? Platform.OS === "ios"
          ? { unstable_headerRightItems: () => grouped && action ? [{ type: "custom" as const, element: <>{action}</>, hidesSharedBackground: true }] : [] }
          : { headerRight: () => grouped && action ? action : null } : {}),
        headerLeft: close || (back && !router.canGoBack())
          ? () => <HeaderAction title={close ? "Close" : "Back"}
            onPress={() => {
              // A double tap closes this page only, not the one under it.
              if (Date.now() - left.current < 500) return;
              left.current = Date.now();
              if (router.canGoBack()) router.back(); else router.replace("/(tabs)/(today)");
            }} /> : undefined,
      }} />}
      <TopBar back={!nativeHeader && back && !close} close={!nativeHeader && close} />
      {/* Only the screen she's on makes room for the keyboard, so a page under a sheet stays put while she types in the sheet. */}
      <KeyboardAvoidingView collapsable={false} enabled={focused} behavior={Platform.OS === "ios" ? "padding" : undefined} style={{ flex: 1 }}>
        <View collapsable={false} style={{ flex: 1 }}>
        {scroll && inTabBar && <ScrollToTopOnTabPress scroller={scroller} top={restingTop} />}
        {scroll ? (
          <ScrollView
            style={{ flex: 1 }}
            ref={scroller}
            // The first drag from the content start marks the resting top (Ask may open scrolled to its newest
            // message); scrollTo may go past 0 to get back there.
            onScrollBeginDrag={tracksRest ? event => {
              const y = event.nativeEvent.contentOffset.y;
              if (restingTop.current === null && y <= 0) restingTop.current = y;
            } : undefined}
            // The album's slide to select scrolls a page resting under its large title (below 0) at the edges, and a note
            // box a little way up from there; without it iOS takes any offset below 0 to 0.
            scrollToOverflowEnabled={tracksRest || !!onScrollY || nativeHeader}
            // Its types want a ref that's never empty; React sets it to null on unmount like any other.
            innerViewRef={inner as RefObject<View>}
            scrollEnabled={scrollEnabled}
            onScroll={leadApart || onScrollY ? (event) => {
              const y = event.nativeEvent.contentOffset.y;
              if (leadApart) scrolledTo.current = y;
              onScrollY?.(y);
            } : undefined}
            scrollEventThrottle={onScrollY ? 16 : leadApart ? 100 : undefined}
            // Something new in the lead goes in above what she's reading without moving it. At the top, the lead itself holds still.
            maintainVisibleContentPosition={leadApart ? { minIndexForVisible: 0 } : undefined}
            refreshControl={
              onRefresh ? <RefreshControl refreshing={refreshing} onRefresh={() => void pull()} tintColor={c.muted} /> : undefined
            }
            onContentSizeChange={() => { if (followEnd) scroller.current?.scrollToEnd({ animated: true }); onContentReady?.(); }}
            keyboardShouldPersistTaps="handled"
            keyboardDismissMode="interactive"
            contentInsetAdjustmentBehavior="automatic"
            // On iOS the automatic content inset already covers the home indicator that the docked footer pads (tab roots have none).
            contentContainerStyle={{ flexGrow: 1, paddingBottom: footer && !footerBelow ? Math.max(0, footerHeight - (keyboardVisible || Platform.OS !== "ios" ? 0 : insets.bottom)) : 0 }}
          >
            {/* Its own child of the scroll view, so the content under it is what iOS and Android hold in place when it grows. */}
            {leadApart && <View style={{ paddingHorizontal: space.gutter, paddingTop: lead ? space.header : 0, paddingBottom: lead ? space.section - space.header : 0,
              width: "100%", maxWidth: 720, alignSelf: "center" }}>{lead}</View>}
            {ScrollMark ? <PageScrollContext.Provider value={page}><ScrollMark.Provider value={mark}>{content}</ScrollMark.Provider></PageScrollContext.Provider> : content}
          </ScrollView>
        ) : footerBelow ? (
          <View style={{ flex: 1 }}>{content}</View>
        ) : (
          content
        )}
        {footer && (
          <View
            onLayout={event => setFooterHeight(event.nativeEvent.layout.height)}
            style={{
              ...!footerBelow && { position: "absolute", bottom: 0 },
              backgroundColor: c.background,
              paddingHorizontal: 16,
              paddingTop: FOOTER_TOP,
              paddingBottom: keyboardVisible ? 10 : Math.max(10, insets.bottom),
              width: "100%",
              maxWidth: 720,
              alignSelf: "center",
            }}
          >
            {footer}
          </View>
        )}
        </View>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}
export function Card({
  children,
  tone = "normal",
  style,
}: {
  children: React.ReactNode;
  tone?: "normal" | "hero" | "soft";
  style?: ViewStyle;
}) {
  // A card inside another card or grouped section takes the page ground, so it never melts into its parent.
  const c = useColors(), nested = useContext(OnSurfaceContext);
  return (
    <View
      style={[
        {
          padding: space.card,
          gap: space.md,
          borderRadius: tone === "hero" ? radii.hero : radii.card,
          backgroundColor: tone === "hero" ? c.hero : tone === "soft" ? c.tile : nested ? c.background : c.surface,
        },
        style,
      ]}
    >
      <OnSurfaceContext.Provider value={tone === "normal"}>{children}</OnSurfaceContext.Provider>
    </View>
  );
}
export function Button({
  title,
  accessibilityLabel,
  onPress,
  busy = false,
  disabled = false,
  secondary = false,
  variant,
  icon,
  size,
  numeric = false,
  lines,
  maxFontSizeMultiplier,
}: {
  title: string;
  accessibilityLabel?: string;
  onPress: () => void;
  busy?: boolean;
  disabled?: boolean;
  secondary?: boolean;
  /**
   * ghost: text-only; destructive: text-only in the error colour for permanent actions. A record's editor has its own:
   * discard, outlined beside its filled Save; delete, outlined and tinted in the error colour under a divider of its own.
   */
  variant?: "ghost" | "destructive" | "discard" | "delete";
  icon?: IconName;
  size?: "lg";
  numeric?: boolean;
  /** Caps how many lines the label may wrap to (1 keeps a button's height fixed when its label changes). */
  lines?: number;
  /** Caps how far the label grows with the text size, for a lesser action beside a big one. By default as far as the page's own words. */
  maxFontSizeMultiplier?: number;
}) {
  const c = useColors(), { fontScale, width } = useWindowDimensions(),
    off = disabled || busy,
    limit = maxFontSizeMultiplier ?? wordsLimit(17, width, icon ? 66 : 40),
    grown = fontScale <= 1.5 ? limit : wordLimit(title, { size: 17, width, limit, face: "semibold", inside: icon ? 72 : 44 }),
    // One line stays as tall as any label would make it, so "Resume" turning into a longer "Resuming…" doesn't change the button's height (UI-07).
    lineHeight = lines === 1 && grown !== limit ? 22 * Math.min(fontScale, limit || Infinity) / Math.min(fontScale, grown) : 22,
    plain = variant === "ghost" || variant === "destructive",
    outlined = variant === "discard" || variant === "delete",
    quiet = secondary || plain || outlined,
    red = variant === "destructive" || variant === "delete",
    // Disabled buttons use quieter fill and muted ink instead of wrapper opacity so labels keep ≥4.5:1. A delete under way stays red.
    ink = off && !(busy && red) ? c.muted : red ? c.error : plain || outlined ? c.action : quiet ? c.text : c.onAction;
  const button = (
    <PressTarget
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel ?? title}
      accessibilityState={{ disabled: off, busy }}
      disabled={off}
      fadeDisabled={false}
      onPress={onPress}
      style={({ pressed: on }) => ({
        minHeight: size === "lg" ? 56 : 50,
        paddingHorizontal: 20,
        paddingVertical: 13,
        // Keep the normal pill, but contain every line when the button grows with text.
        borderRadius: size === "lg" ? 28 : 25,
        flexDirection: "row",
        alignItems: "center",
        justifyContent: "center",
        gap: 9,
        backgroundColor: plain ? "transparent" : variant === "delete" ? (disabled && !busy ? c.disabledFill : c.errorBg) : variant === "discard" ? (on && !off ? c.soft : "transparent") : off ? c.disabledFill : quiet ? c.soft : c.action,
        // The border is inside the same height, so an outlined button lines up with a filled one. One that can't be used yet
        // has an edge too: its fill alone is close to the page's. The edge is always there, unseen once it can be used, so the
        // button doesn't change size as it turns on (UI-07).
        ...outlined ? { borderWidth: 1.5, borderColor: ink } : plain ? {} : { borderWidth: 1, borderColor: disabled && !busy ? c.fieldBorder : "transparent" },
      })}
    >
      {busy ? <ActivityIndicator color={ink} /> : icon && <Icon name={icon} size={19} color={ink} />}
      <Text
        key={fontScale}
        numberOfLines={lines}
        maxFontSizeMultiplier={grown}
        style={{ fontFamily: fonts.semibold, fontVariant: numeric ? ["tabular-nums"] : [], fontSize: 17, lineHeight, color: ink, textAlign: "center", flexShrink: 1 }}
      >
        {title}
      </Text>
    </PressTarget>
  );
  // A saved entry's Delete sits apart, so a thumb going for Save or Discard never lands on it.
  return variant === "delete"
    ? <View style={{ marginTop: 8, paddingTop: 20, borderTopWidth: 1, borderColor: c.border }}>{button}</View>
    : button;
}
/** A scalable text action for a screen header. */
const headerTextLimit = 1.6;
export function HeaderAction({ title, onPress, disabled = false }: { title: string; onPress: () => void; disabled?: boolean }) {
  const c = useColors(), { fontScale } = useWindowDimensions();
  return <PressTarget accessibilityRole="button" accessibilityLabel={title} accessibilityState={{ disabled }}
    disabled={disabled} onPress={onPress}
    style={{ minHeight: 44, minWidth: 44, paddingHorizontal: 8, justifyContent: "center", alignItems: "center" }}>
    {/* The bar stays one height, so the words stop growing before it would cut them off. */}
    <Text key={fontScale} numberOfLines={1} maxFontSizeMultiplier={headerTextLimit} style={{ ...typeScale.headline, color: c.action }}>{title}</Text>
  </PressTarget>;
}
let accessoryCount = 0;
/** A panel's Save, for its fields to carry above the keyboard: on a long panel the keyboard covers the one in the panel. */
export const KeyboardSave = createContext<{ label: string; onPress: () => void } | null>(null);
/** Number pads have no return key on iOS; a Done bar keeps Save reachable. */
export function KeyboardDone({ id, save }: { id: string; save?: { label: string; onPress: () => void } | null }) {
  const c = useColors(), { fontScale, width } = useWindowDimensions();
  if (Platform.OS !== "ios") return null;
  return (
    <InputAccessoryView nativeID={id}>
      <View
        style={{
          flexDirection: "row",
          justifyContent: save ? "space-between" : "flex-end",
          backgroundColor: c.surface,
          borderTopWidth: 1,
          borderColor: c.border,
          paddingHorizontal: 12,
        }}
      >
        <PressTarget
          accessibilityRole="button"
          accessibilityLabel="Done"
          onPress={() => Keyboard.dismiss()}
          style={{ minHeight: 44, paddingHorizontal: 12, justifyContent: "center" }}
        >
          <Text key={fontScale} maxFontSizeMultiplier={wordsLimit(17, width)} style={{ fontFamily: fonts.semibold, fontSize: 17, lineHeight: 22, color: c.action }}>Done</Text>
        </PressTarget>
        {/* What it says if something's wrong sits in the panel, so the keyboard gets out of its way first. */}
        {!!save && <PressTarget accessibilityRole="button" accessibilityLabel={save.label} onPress={() => { Keyboard.dismiss(); save.onPress(); }}
          style={{ minHeight: 44, paddingHorizontal: 12, justifyContent: "center" }}>
          <Text key={`s:${fontScale}`} maxFontSizeMultiplier={wordsLimit(17, width)} style={{ fontFamily: fonts.bold, fontSize: 17, lineHeight: 22, color: c.accentText }}>Save</Text>
        </PressTarget>}
      </View>
    </InputAccessoryView>
  );
}
type Measurable = { measureInWindow: (callback: (x: number, y: number, width: number, height: number) => void) => void };
const spanOf = (node: Measurable) => new Promise<{ y: number; height: number }>((resolve) => node.measureInWindow((_x, y, _width, height) => resolve({ y, height })));
/** The keyboard's top, when there's one to read (the web has none, and a hidden one reports 0). */
function keyboardTop() {
  const metrics = Keyboard.metrics?.();
  return metrics && metrics.height > 0 && metrics.screenY > 0 ? metrics.screenY : undefined;
}
/**
 * Scrolls the page so a note box shows above the keyboard and the docked bar; never animated under Reduce Motion.
 * `current` says whether this is still the latest ask, once the measuring is done: a blur, or a newer one, ends it.
 */
async function keepFieldInView(box: Measurable | null, page: PageScroll, seen: { current?: number }, focusing: boolean, current: () => boolean) {
  // `getInnerViewRef` is ScrollView's own older way to the content (its JS has it; its types don't).
  const content = (scroller: ScrollView | null) => page.inner.current
    ?? (scroller as { getInnerViewRef?: () => HostInstance | null } | null)?.getInnerViewRef?.();
  const frame = page.scroller.current?.getNativeScrollRef(), inside = content(page.scroller.current);
  if (!box || !frame || !inside) return;
  const [view, inner, field, reduced] = await Promise.all([spanOf(frame), spanOf(inside as Measurable), spanOf(box),
    AccessibilityInfo.isReduceMotionEnabled().catch(() => false)]);
  const scroller = page.scroller.current;
  if (!current() || !scroller) return;
  const grew = focusing || seen.current === undefined ? undefined : field.height - seen.current;
  seen.current = field.height;
  const by = keepInViewBy({ box: field, page: view, top: page.top, keyboardTop: keyboardTop(), footer: page.footer.current, grew });
  // Where it's scrolled to (below 0 under a large title), and no further down than the content's end.
  const at = view.y - inner.y, y = Math.max(at, Math.min(at + by, inner.height - view.height));
  // Following her typing, it moves at once, line by line as the caret would: a scroll still on its way would be where
  // the next line measures from, and that line would be lost.
  if (y > at) scroller.scrollTo({ y, animated: focusing && !reduced });
}
/** Brings part of the page she's being asked about back under the header, or only up from the bottom edge (`least`); never animated under Reduce Motion. */
export function useShowOnPage() {
  const page = useContext(PageScrollContext);
  return (box: View | null, least = false) => {
    if (least) return void (page && keepFieldInView(box, page, {}, true, () => true));
    const scroller = page?.scroller.current, frame = scroller?.getNativeScrollRef(), inside = page?.inner.current;
    if (!page || !box || !scroller || !frame || !inside) return;
    void Promise.all([spanOf(frame), spanOf(inside as unknown as Measurable), spanOf(box), AccessibilityInfo.isReduceMotionEnabled().catch(() => false)]).then(([view, inner, part, reduced]) => {
      const top = Math.max(view.y, page.top) + space.md;
      // In sight already: under the header, and clear of the bar and of a message over it.
      if (part.y >= top && part.y + part.height <= view.y + view.height - page.footer.current - 120) return;
      scroller.scrollTo({ y: part.y - inner.y - (top - view.y), animated: !reduced });
    });
  };
}
export function Field({
  label,
  value,
  onChange,
  placeholder,
  multiline,
  secret,
  purpose,
  numeric,
  disabled,
  inputRef,
  onSubmit,
  returnKeyType,
  maxLength,
  autoFocus,
  capitalize,
  clearable,
}: {
  label: string;
  value: string;
  onChange: (text: string) => void;
  placeholder?: string;
  multiline?: boolean;
  secret?: boolean;
  purpose?: InputPurpose;
  numeric?: boolean;
  disabled?: boolean;
  inputRef?: RefObject<TextInput | null>;
  onSubmit?: () => void;
  returnKeyType?: TextInputProps["returnKeyType"];
  maxLength?: number;
  autoFocus?: boolean;
  /** For names: "words". Everything else starts its sentences. */
  capitalize?: TextInputProps["autoCapitalize"];
  /** A clear button while typing, for a one-line search. iOS only. */
  clearable?: boolean;
}) {
  const c = useColors(), { fontScale } = useWindowDimensions(), onSurface = useContext(OnSurfaceContext),
    traits = inputTraits(purpose, Platform.OS, numeric),
    pad = traits.keyboardType === "number-pad" || traits.keyboardType === "decimal-pad" || traits.keyboardType === "numeric" || traits.keyboardType === "phone-pad",
    save = useContext(KeyboardSave),
    own = useRef<TextInput>(null), input = inputRef ?? own, [focused, setFocused] = useState(false),
    [accessory] = useState(() => `field-done-${++accessoryCount}`);
  // A box right on a Screen's page (not in a sheet or a scroll view of its own) keeps itself in view as she types. iOS
  // brings a one-line field above the keyboard by itself, but knows nothing of a bar docked over the page's end (Today's
  // log buttons), so with one it's kept clear of that too.
  const page = useContext(PageScrollContext), mark = useContext(ScrollMark ?? NoScrollMark),
    keeps = !!page && !!ScrollMark && mark === page.mark;
  // A new text size draws a new box, which never tells the old one's blur.
  const [sizedFor, setSizedFor] = useState(fontScale);
  if (sizedFor !== fontScale) {
    setSizedFor(fontScale);
    setFocused(false);
  }
  // `seen` is the box's height when last kept in view; `asked` counts asks, so only the latest one scrolls; `asking`
  // is whether the one on its way is for the focus, so a box laid out again meanwhile asks again with what it is now.
  const seen = useRef<number | undefined>(undefined), asked = useRef(0), frame = useRef<number | undefined>(undefined),
    asking = useRef<boolean | undefined>(undefined);
  const keep = (focusing: boolean) => {
    if (!keeps || !page || (!multiline && !page.footer.current)) return;
    const ask = ++asked.current, current = () => ask === asked.current;
    asking.current = focusing;
    if (frame.current !== undefined) cancelAnimationFrame(frame.current);
    frame.current = requestAnimationFrame(() => {
      frame.current = undefined;
      void keepFieldInView(input.current, page, seen, focusing, current).finally(() => { if (current()) asking.current = undefined; });
    });
  };
  const keepNow = useRef(keep);
  keepNow.current = keep;
  useEffect(() => {
    if (!focused || !keeps) return;
    if (Keyboard.isVisible()) keepNow.current(true);
    const shown = Keyboard.addListener("keyboardDidShow", () => keepNow.current(true));
    return () => {
      shown.remove();
      asked.current++;
      if (frame.current !== undefined) cancelAnimationFrame(frame.current);
      frame.current = undefined;
      seen.current = asking.current = undefined;
    };
  }, [focused, keeps]);
  return (
    <View style={{ gap: 7, opacity: disabled ? 0.6 : 1 }}>
      {/* The word above the box focuses it too. VoiceOver reads it once, on the box. */}
      <Pressable accessible={false} accessibilityElementsHidden importantForAccessibility="no-hide-descendants" disabled={disabled} onPress={() => input.current?.focus()}>
        <Copy kind="small">{label}</Copy>
      </Pressable>
      <TextInput
        key={fontScale}
        ref={input}
        accessibilityLabel={label}
        accessibilityState={{ disabled: !!disabled }}
        value={value}
        onChangeText={onChange}
        onFocus={() => setFocused(true)}
        onBlur={() => setFocused(false)}
        // Once it's grown: its content size is told before the box is laid out taller. Only once it's been kept in view
        // with the keyboard up, or is about to be: before that there's nothing to follow.
        onLayout={keeps ? () => { if (focused && (asking.current !== undefined || seen.current !== undefined)) keep(asking.current ?? false); } : undefined}
        placeholder={placeholder}
        placeholderTextColor={c.muted}
        // With a textContentType set, iOS drops a caret colour it was given before focus and goes back to system blue.
        selectionColor={focused ? c.accentText : c.muted}
        secureTextEntry={!!secret}
        editable={!disabled}
        multiline={multiline}
        autoFocus={autoFocus}
        autoCapitalize={purpose || secret ? "none" : capitalize ?? "sentences"}
        {...traits}
        // Long text isn't cut in silence: iOS counts differently from the API, and pasted words can't come back.
        maxLength={maxLength ?? traits.maxLength ?? (multiline ? undefined : 1000)}
        onSubmitEditing={onSubmit}
        returnKeyType={returnKeyType ?? (multiline ? undefined : "done")}
        clearButtonMode={clearable ? "while-editing" : undefined}
        inputAccessoryViewID={pad || multiline || save ? accessory : undefined}
        textAlignVertical={multiline ? "top" : "center"}
        maxFontSizeMultiplier={0}
        style={{
          backgroundColor: onSurface ? c.background : c.surface,
          // Always there and only its colour changes, so focusing never moves the text.
          borderWidth: 1.5,
          borderColor: focused ? c.accentText : c.fieldBorder,
          color: c.text,
          borderRadius: radii.field,
          padding: 14.5,
          fontFamily: fonts.regular,
          fontVariant: numeric ? ["tabular-nums"] : [],
          fontSize: 17,
          lineHeight: 22,
          minHeight: multiline ? 150 : 52,
        }}
      />
      {multiline && maxLength === undefined && overBy(value, bodyLimit) > 0 && <Copy kind="small" tone="error">{tooLongWords("note", overBy(value, bodyLimit))}</Copy>}
      {(pad || multiline || !!save) && <KeyboardDone id={accessory} save={save} />}
    </View>
  );
}
export function Notice({ children, error }: { children: React.ReactNode; error?: boolean }) {
  const c = useColors();
  return (
    <View
      accessibilityRole={error ? "alert" : undefined}
      style={{ padding: 16, borderRadius: radii.notice, backgroundColor: error ? c.errorBg : c.tile }}
    >
      <Copy tone={error ? "error" : "muted"}>{children}</Copy>
    </View>
  );
}
export function Choice({
  label,
  detail,
  selected,
  onPress,
  disabled,
  radio = false,
}: {
  label: string;
  detail?: string;
  selected: boolean;
  onPress: () => void;
  disabled?: boolean;
  /** One answer from a few: VoiceOver says "radio button" and "selected", and it's drawn as a circle. */
  radio?: boolean;
}) {
  // The box sits centred on the label's first line, as tall as that line at her text size, so at the largest sizes it stays
  // beside the name rather than above its middle.
  const c = useColors(), { fontScale, width } = useWindowDimensions(), { fontSize, lineHeight } = typeScale.body,
    // The icon and the gap after it, and how big the label is then drawn, so the icon stays by its first line.
    beside = 22 + 12, scale = Math.min(fontScale, wordLimit(dots(label), { size: fontSize, width, limit: wordsLimit(fontSize, width), inside: beside }));
  return (
    <PressTarget
      accessibilityRole={radio ? "radio" : "checkbox"}
      accessibilityLabel={[label, detail].filter(Boolean).join(". ")}
      accessibilityState={radio ? { selected, disabled } : { checked: selected, disabled }}
      onPress={() => {
        tap();
        onPress();
      }}
      disabled={disabled}
      style={({ pressed: on }) => ({
        paddingVertical: 13,
        minHeight: 50,
        flexDirection: "row",
        gap: 12,
        alignItems: "flex-start",
        opacity: on ? 0.6 : disabled ? 0.5 : 1,
      })}
    >
      <View style={{ height: Math.max(22, lineHeight * scale), justifyContent: "center" }}>
        <Icon name={radio ? (selected ? "radio-button-on" : "radio-button-off") : selected ? "checkbox" : "square-outline"} color={selected ? c.action : c.muted} />
      </View>
      <View style={{ flex: 1, gap: 3 }}>
        <Copy inside={beside}>{label}</Copy>
        {detail && (
          <Copy kind="small" tone="muted" inside={beside}>
            {detail}
          </Copy>
        )}
      </View>
    </PressTarget>
  );
}
export function Chips({
  options,
  value,
  onChange,
  label,
  scroll = false,
  disabled = false,
  limit,
}: {
  options: { label: string; value: string; dot?: ColorValue }[];
  value: string;
  onChange: (v: string) => void;
  /** Read before each option by VoiceOver, for example "Feeding method". */
  label?: string;
  /** Single-row filters scroll; form choices keep their wrapping layout. */
  scroll?: boolean;
  /** Greyed while a save is on its way, so what's sent is what's shown. */
  disabled?: boolean;
  /** How far the labels grow with text size. By default as far as the page's own words. */
  limit?: number;
}) {
  const c = useColors(), { fontScale, width } = useWindowDimensions(), row = useChosenChip(value, scroll);
  const choices = (
    <View accessibilityRole="radiogroup" accessibilityLabel={label} style={{ flexDirection: "row", flexWrap: scroll ? "nowrap" : "wrap", gap: 8 }}>
      {options.map((o) => {
        const on = value === o.value;
        return (
          <PressTarget
            key={o.value}
            onLayout={scroll ? row.chip(o.value) : undefined}
            accessibilityRole="radio"
            accessibilityLabel={o.label}
            accessibilityState={{ selected: on, checked: on, ...(disabled ? { disabled } : {}) }}
            disabled={disabled}
            onPress={() => {
              if (!on) tap();
              onChange(o.value);
            }}
            style={({ pressed: down }) => ({
              opacity: disabled ? 0.5 : 1,
              minHeight: 44,
              flexShrink: scroll ? 0 : 1,
              maxWidth: scroll ? undefined : "100%",
              paddingHorizontal: 16,
              paddingVertical: 10,
              borderRadius: 999,
              flexDirection: "row",
              gap: 7,
              justifyContent: "center",
              alignItems: "center",
              backgroundColor: on ? c.action : c.soft,

            })}
          >
            {!!o.dot && <View style={{ width: 9, height: 9, borderRadius: 4.5, backgroundColor: o.dot }} />}
            <Text
              key={fontScale}
              maxFontSizeMultiplier={limit ?? wordsLimit(15, width, 36)}
              style={{ fontFamily: fonts.semibold, fontSize: 15, lineHeight: 20, textAlign: "center", flexShrink: 1, color: on ? c.onAction : c.text }}
            >
              {o.label}
            </Text>
          </PressTarget>
        );
      })}
    </View>
  );
  return scroll ? <ScrollView {...row.scroller} horizontal showsHorizontalScrollIndicator={false}
    contentContainerStyle={{ paddingBottom: 2 }} keyboardShouldPersistTaps="handled">{choices}</ScrollView> : choices;
}
type Frame = { x: number; width: number };
/**
 * Where a sideways chip row scrolls to show the chosen chip, with 48pt of the row on the side it comes from: null when
 * it shows already, undefined until the row and the chip have laid out. `inset` is the row's leading padding, `fade`
 * what covers its trailing edge.
 */
export function chipScroll(frame: Frame | undefined, view: Frame, inset: number, fade: number) {
  if (!frame || !view.width) return undefined;
  const left = frame.x + inset, right = left + frame.width;
  if (left < view.x) return Math.max(0, left - 48);
  if (right <= view.x + view.width - fade) return null;
  // A chip wider than the room left for it lines up its start instead, so a long name never loses its first letters.
  const to = Math.min(frame.x, right - view.width + 48);
  return to > view.x ? to : null;
}
/** Scrolls a chip row, gliding only when asked and Reduce Motion is off. */
function scrollChips(scroller: RefObject<ScrollView | null>, x: number, animated: boolean) {
  if (!animated) { scroller.current?.scrollTo({ x, animated: false }); return; }
  void AccessibilityInfo.isReduceMotionEnabled().catch(() => false)
    .then((reduced) => scroller.current?.scrollTo({ x, animated: !reduced }));
}
/**
 * A sideways row shows the chosen chip: at once when it first lays out, so a choice that's already made never opens off
 * the edge, and gliding to one chosen later, even one that arrives with its choice and lays out after it. Visible ones
 * stay still. `revealed` is the choice last shown, null until the row has first laid out.
 */
function useChosenChip(value: string, scrolls = true, inset = 0, fade = 0) {
  const scroller = useRef<ScrollView>(null), frames = useRef<Record<string, Frame>>({}), view = useRef({ x: 0, width: 0 }), revealed = useRef<string | null>(null);
  const reveal = (animated: boolean) => {
    const to = chipScroll(frames.current[value], view.current, inset, fade);
    if (to === undefined) return;
    revealed.current = value;
    if (to !== null) scrollChips(scroller, to, animated);
  };
  const laidOut = () => { if (scrolls && revealed.current !== value) reveal(revealed.current !== null); };
  useEffect(() => { if (scrolls && revealed.current !== null) reveal(true); }, [value]);
  // Large text turns the row sideways and back; a new row starts over rather than scroll to the old one's place.
  useEffect(() => { if (!scrolls) { revealed.current = null; view.current = { x: 0, width: 0 }; frames.current = {}; } }, [scrolls]);
  return {
    chip: (option: string) => (event: LayoutChangeEvent) => { const { x, width } = event.nativeEvent.layout; frames.current[option] = { x, width }; laidOut(); },
    scroller: { ref: scroller, scrollEventThrottle: 64,
      onLayout: (event: LayoutChangeEvent) => { view.current.width = event.nativeEvent.layout.width; laidOut(); },
      onScroll: (event: NativeSyntheticEvent<NativeScrollEvent>) => { view.current.x = event.nativeEvent.contentOffset.x; } },
  };
}
export interface FilterChip { label: string; value: string; icon?: IconName; dot?: ColorValue }
/**
 * The sub-navigation chip row at the top of a list: 34pt pills that scroll edge to edge and fade
 * at the trailing edge instead of clipping a word. Selected is filled cocoa; the rest are sand.
 */
export function FilterChips({ options, value, onChange, label, wrap = false, maxFontSizeMultiplier, disabled = false }: { options: FilterChip[]; value: string; onChange: (value: string) => void; label: string;
  /** Every chip off, for touch and VoiceOver alike. */
  disabled?: boolean;
  /** Every choice in sight, on as many lines as it takes, for a choice she mustn't have to go looking for. */
  wrap?: boolean;
  /** Caps how far the labels grow with the text size, for a switch that must stay compact. By default as far as the page's own words. */
  maxFontSizeMultiplier?: number }) {
  // Chip x is inside the 16pt content padding, and the trailing fade covers the last 32pt.
  const c = useColors(), { fontScale, width } = useWindowDimensions(), row = useChosenChip(value, !wrap, 16, 32);
  const chips = options.map((option) => {
    const on = value === option.value, ink = on ? c.onAction : c.text;
    return <PressTarget key={option.value} accessibilityRole="radio" accessibilityLabel={option.label}
      accessibilityState={{ selected: on, checked: on, ...(disabled ? { disabled } : {}) }} {...(disabled ? { disabled } : {})}
      onLayout={row.chip(option.value)}
      onPress={() => { if (disabled) return; if (!on) tap(); onChange(option.value); }}
      // A 44×44 minimum target around the 34pt pill, so even a one-word chip is easy to hit. The 4pt above and below keep
      // the lines of a wrapped row apart once large text makes a pill taller than that.
      style={{ minWidth: 44, minHeight: 44, paddingVertical: 4, justifyContent: "center" }}>
      <View style={{ minHeight: 34, paddingHorizontal: 14, paddingVertical: 6, borderRadius: 17, flexDirection: "row", alignItems: "center", gap: 6,
        backgroundColor: on ? c.action : c.surface }}>
        {option.icon && <Icon name={option.icon} size={16} color={ink} />}
        {!!option.dot && <View style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: option.dot }} />}
        <Text key={fontScale} maxFontSizeMultiplier={maxFontSizeMultiplier ?? wordsLimit(15, width, 28)}
          style={{ ...typeScale.subhead, fontFamily: on ? fonts.semibold : fonts.medium, color: ink }}>{option.label}</Text>
      </View>
    </PressTarget>;
  });
  if (wrap) return <View accessibilityRole="radiogroup" accessibilityLabel={label} style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", columnGap: 8 }}>{chips}</View>;
  return <View style={{ marginHorizontal: -16 }}>
    <ScrollView {...row.scroller} horizontal showsHorizontalScrollIndicator={false} keyboardShouldPersistTaps="handled"
      contentContainerStyle={{ paddingHorizontal: 16, paddingRight: 40 }}>
      <View accessibilityRole="radiogroup" accessibilityLabel={label} style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
        {chips}
      </View>
    </ScrollView>
    <EdgeFade color={c.background} />
  </View>;
}
/** 2pt bands easing from clear to the page colour: a soft trailing fade without a gradient module. */
const fadeBands = Array.from({ length: 20 }, (_, index) => Math.min(1, ((index + 1) / 16) ** 1.6));
function EdgeFade({ color }: { color: string }) {
  return <View pointerEvents="none" style={{ position: "absolute", right: 0, top: 0, bottom: 0, width: 40, flexDirection: "row" }}>
    {fadeBands.map((opacity, index) => <View key={index} style={{ flex: 1, backgroundColor: color, opacity }} />)}
  </View>;
}
/** The main views of a screen: one control, the same on every OS. Changes are instant, since it's tapped all day. */
export function Segmented({ options, value, onChange, label }: { options: { label: string; value: string }[]; value: string; onChange: (value: string) => void; label: string }) {
  const c = useColors(), { fontScale } = useWindowDimensions();
  return <View accessibilityRole="tablist" accessibilityLabel={label} style={{ flexDirection: "row", padding: 3, borderRadius: 16, backgroundColor: c.surface }}>
    {options.map((option) => {
      const on = value === option.value;
      return <PressTarget key={option.value} accessibilityRole="tab" accessibilityLabel={option.label} accessibilityState={{ selected: on }} onPress={() => { if (!on) tap(); onChange(option.value); }}
        style={{ flex: 1, minHeight: 44, paddingHorizontal: 4, borderRadius: 13, alignItems: "center", justifyContent: "center", backgroundColor: on ? c.action : "transparent" }}>
        <Text key={fontScale} numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.7} maxFontSizeMultiplier={1.6} style={{ ...typeScale.subhead, fontFamily: on ? fonts.semibold : fonts.medium, color: on ? c.onAction : c.text }}>{option.label}</Text>
      </PressTarget>;
    })}
  </View>;
}
/** A way somewhere that isn't what the page is about: small, with no tile or card. */
export function QuietRow({ title, detail, spokenDetail, disabled, expanded, onPress }: { title: string; detail?: string;
  /** What VoiceOver says for `detail` when its text abbreviates ("mL" read as milliliters). */
  spokenDetail?: string; disabled?: boolean;
  /** For a row that opens content under it: VoiceOver hears open or closed, and the chevron points down or up. */
  expanded?: boolean; onPress: () => void }) {
  const c = useColors(), { fontScale, width } = useWindowDimensions();
  return <PressTarget accessibilityRole="button" accessibilityLabel={[title, spokenDetail ?? detail].filter(Boolean).join(". ")} accessibilityState={disabled || expanded !== undefined ? { ...disabled ? { disabled } : {}, ...expanded !== undefined ? { expanded } : {} } : undefined} disabled={disabled} onPress={onPress}
    style={{ minHeight: 44, paddingVertical: 8, flexDirection: "row", alignItems: "center", gap: 8 }}>
    <View style={{ flex: 1, minWidth: 0 }}>
      <Text key={fontScale} maxFontSizeMultiplier={wordsLimit(15, width)} style={{ fontFamily: fonts.medium, fontSize: 15, lineHeight: 20, color: c.text }}>{dots(title)}</Text>
      {!!detail && <Text key={`d:${fontScale}`} maxFontSizeMultiplier={wordsLimit(12, width)} style={{ ...typeScale.caption, color: c.muted }}>{dots(detail)}</Text>}
    </View>
    <Icon name={expanded === undefined ? "chevron-forward" : expanded ? "chevron-up" : "chevron-down"} size={16} color={c.muted} />
  </PressTarget>;
}
export function Empty({
  title,
  body,
  action,
  drawing,
  tight,
}: {
  icon?: IconName;
  title: string;
  body: string;
  action?: React.ReactNode;
  /** A small drawing over the words, centred with them, for the few pages that are empty until she adds the first thing. */
  drawing?: Drawing;
  /** There's more on the page above it, so the drawing gets less room. */
  tight?: boolean;
}) {
  const align = drawing && "center";
  return (
    <View style={{ gap: 8, paddingVertical: 24, alignItems: align }}>
      {drawing && <EmptyDrawing name={drawing} tight={tight} />}
      <Copy kind="heading" align={align}>{title}</Copy>
      <Copy tone="muted" align={align}>{body}</Copy>
      {action}
    </View>
  );
}
/** As big as the largest body text. Beyond that a long word in a section's name splits, "Emotion/al". */
export const sectionHeadingLimit = 2;
/** A page's own title starts bigger still, and stops about where iOS's do. */
const titleLimit = 1.6;
export function Section({
  title,
  action,
  children,
}: {
  title: string;
  action?: React.ReactNode;
  children: React.ReactNode;
}) {
  const c = useColors(), grouped = useContext(GroupedPageContext);
  return (
    <View style={{ gap: 12, ...(grouped ? { padding: 16, borderRadius: radii.grouped, backgroundColor: c.surface } : {}) }}>
      <View style={{ flexDirection: "row", gap: 12, alignItems: "center", justifyContent: "space-between" }}>
        <View style={{ flex: 1 }}>
          <Copy kind="heading" limit={sectionHeadingLimit}>{title}</Copy>
        </View>
        {action}
      </View>
      <OnSurfaceContext.Provider value={grouped}>{children}</OnSurfaceContext.Provider>
    </View>
  );
}
/** Inset grouped cells share one quiet surface and text-inset separators. */
export function Grouped({ children, separatorInset = 72 }: PropsWithChildren<{ separatorInset?: number }>) {
  const c = useColors(), rows = Children.toArray(children);
  return <View style={{ borderRadius: radii.grouped, overflow: "hidden", backgroundColor: c.surface }}>
    {rows.map((row, index) => <View key={index}>
      {index > 0 && <View style={{ marginLeft: separatorInset, height: 0.5, backgroundColor: c.border }} />}
      {row}
    </View>)}
  </View>;
}
export function Row({
  title,
  detail,
  mark,
  icon,
  onPress,
  trailing,
  hint,
  numericTitle = false,
  numericDetail = false,
  expanded,
  leading,
  thumb,
  wrap = false,
  wrapDetail = false,
  detailLines,
  reservedDetailLines,
  menu,
}: {
  title: string;
  /** Puts the pressable row in a long-press menu (`ItemContextMenu`), which takes over its tap. */
  menu?: (row: React.ReactElement<PressableProps>) => React.ReactNode;
  detail?: string;
  /** A line of its own under the title that a long detail can't push away: a call to the doctor. */
  mark?: string;
  /** Show every line of a long title, for a to-do whose point is the whole sentence. */
  wrap?: boolean;
  /** Show every line of the detail, for a sentence she needs the end of. */
  wrapDetail?: boolean;
  /** At most this many lines at every size, for a detail that always has them, so a tap never changes the row's height (UI-07). */
  detailLines?: number;
  /** Reserve this many detail lines before async text arrives, at the current text size (UI-07). */
  reservedDetailLines?: number;
  icon?: IconName;
  /** Replaces the icon tile, for example a journal entry's date block. */
  leading?: React.ReactNode;
  /**
   * A 44-point picture in place of the chevron, level with the leading tile, so a row with one is as tall as one without
   * (UI-07). `null` keeps the chevron in a slot that wide, for rows that may have one, so a photo arriving never rewraps the words.
   */
  thumb?: React.ReactNode | null;
  /** Without it the row is read only: no chevron, and VoiceOver reads it as text rather than a button. */
  onPress?: () => void;
  trailing?: React.ReactNode;
  hint?: string;
  numericTitle?: boolean;
  numericDetail?: boolean;
  expanded?: boolean;
}) {
  const c = useColors(), { fontScale, width } = useWindowDimensions();
  const firstLineHeight = typeScale.headline.lineHeight * wordsScale(typeScale.headline.fontSize, fontScale, width);
  // At the largest sizes the words take the whole width, under the icon, or "calendar" is cut mid-word.
  const stacked = fontScale >= 2,
    firstLineTop = !stacked && (icon || leading) ? Math.max(0, (44 - firstLineHeight) / 2) : 0,
    iconTop = stacked ? 0 : Math.max(0, (firstLineHeight - 44) / 2),
    accessory = thumb ? <View style={{ width: 44, height: 44, marginLeft: stacked ? "auto" : 0, marginTop: iconTop }} />
      : (onPress || trailing != null || thumb === null) && <View style={{ marginLeft: stacked ? "auto" : 0, paddingTop: stacked ? 13 : firstLineTop + Math.max(0, (firstLineHeight - 17) / 2),
        ...(thumb === null ? { width: 44, alignItems: "flex-end" } : {}) }}>
        {trailing ?? (onPress && <Icon name="chevron-forward" size={17} color={c.muted} />)}
      </View>;
  const box = { minHeight: 68, backgroundColor: c.surface, paddingVertical: 14, paddingHorizontal: 16, borderRadius: radii.grouped,
    flexDirection: "row", flexWrap: "wrap", alignItems: "flex-start", gap: 12 } as const;
  // A fixed-line detail gives each of its lines one line of its own, so a long first line can't push the next out of view.
  const detailText = detail && (detailLines && detail.includes("\n") ? detail.split("\n").slice(0, detailLines).map((line, i) => (
    <Copy key={i} numeric={numericDetail} kind="small" tone="muted" lines={1}>{line}</Copy>
  )) : <Copy numeric={numericDetail} kind="small" tone="muted" lines={detailLines ?? reservedDetailLines ?? (fontScale >= 1.3 || wrapDetail ? undefined : 2)}>{detail}</Copy>);
  const content = <>
      {/* A blush tile around the glyph, the same family as the monogram tiles on saved posts. */}
      {leading ? <View style={{ marginTop: iconTop }}>{leading}</View>
        : icon && <View style={{ width: 44, minHeight: 44, marginTop: iconTop, alignItems: "center", justifyContent: "center" }}>
        <View style={{ width: 40, height: 40, borderRadius: 14, backgroundColor: c.placeholder, alignItems: "center", justifyContent: "center" }}>
          <Icon name={icon} size={20} color={c.placeholderInk} />
        </View>
      </View>}
      {stacked && accessory}
      <View style={{ ...(stacked ? { flexBasis: "100%" } : { flex: 1 }), minWidth: 0, gap: 2, paddingTop: firstLineTop }}>
        <Copy numeric={numericTitle} kind="label" lines={fontScale >= 1.3 || wrap ? undefined : 2}>{title}</Copy>
        {!!mark && <Copy kind="small" tone="error">{mark}</Copy>}
        {reservedDetailLines ? <View>
          <View accessibilityElementsHidden importantForAccessibility="no-hide-descendants" style={{ opacity: 0 }}>
            <Copy kind="small">{Array(reservedDetailLines).fill("\u00a0").join("\n")}</Copy>
          </View>
          <View style={{ position: "absolute", top: 0, right: 0, left: 0 }}>{detailText}</View>
        </View> : detailText}
      </View>
      {!stacked && accessory}
  </>;
  const label = [title, mark, detail].filter(Boolean).join(". ");
  const pressable = onPress && <PressTarget accessibilityRole="button" accessibilityLabel={label} accessibilityHint={hint} accessibilityState={expanded === undefined ? undefined : { expanded }} onPress={onPress} style={box}>{content}</PressTarget>;
  const main = pressable
    ? menu ? menu(pressable) : pressable
    : <View accessible accessibilityRole="text" accessibilityLabel={label} style={box}>{content}</View>;
  // Sibling controls keep tapping and VoiceOver activation separate from row navigation.
  return thumb ? <View>{main}<View style={{ position: "absolute", right: 16, top: 14, marginTop: iconTop }}>{thumb}</View></View> : main;
}
/** Undo ignores taps for this long after it appears, so the second tap of a double tap can't land on it. */
export const undoSettle = 350;
/** How far a finger goes on a toast before it's a swipe rather than a tap, down or to either side. Up starts nothing. */
const swipeSlop = 10;
const swipeStarts = ({ dx, dy }: Pick<PanResponderGestureState, "dx" | "dy">) => Math.abs(dx) > swipeSlop || dy > swipeSlop;
/** Faster than this back toward where it started (points per ms) is a flick back, which keeps the toast. */
const flickBack = 0.1;
/**
 * Whether a swipe that let go sends the toast away: far enough or fast enough, down or to the side it went, and not
 * flicked back the other way as she let go. Short of that it settles back where it was. Up never does. A finger that
 * stops before lifting has a little speed either way, so only a real flick back counts.
 */
export function swipesAway({ dx, dy, vx, vy }: Pick<PanResponderGestureState, "dx" | "dy" | "vx" | "vy">) {
  if (Math.abs(dx) > Math.abs(dy)) {
    const onward = Math.sign(dx) * vx;
    return onward > -flickBack && (Math.abs(dx) > 72 || (Math.abs(dx) > 24 && onward > 0.6));
  }
  return vy > -flickBack && (dy > 32 || (dy > 16 && vy > 0.5));
}
export interface ToastAction {
  label: string;
  onPress: () => void | Promise<void>;
  /** When it stops being able to work, as an absolute time. It goes then, whatever else the toast is doing. */
  until?: number;
  /** It takes back a change held on this phone, so it goes when leaving the app sends that change (`onHeldReleased`). */
  held?: boolean;
}
/**
 * Shows a toast, and returns what takes that one away early, say once its Undo has nothing left to undo. A `second`
 * action (Open album beside Undo) puts both buttons on their own row under the words, so neither crowds them.
 */
type ShowToast = (value: string, action?: ToastAction, second?: ToastAction, afterSheet?: boolean) => () => void;
const ToastContext = createContext<ShowToast>(() => () => undefined);
export function useToast() {
  return useContext(ToastContext);
}
/** For what a save that closes its sheet says: it shows once the sheet has gone. Anything else said under one shows, and goes, as it would anywhere. */
export function useClosingToast() {
  const toast = useContext(ToastContext);
  return useCallback((value: string, action?: ToastAction) => toast(value, action, undefined, true), [toast]);
}
export function ToastProvider({ children }: PropsWithChildren) {
  const insets = useSafeAreaInsets(), { fontScale } = useWindowDimensions();
  const inTabs = isTabRoute(useSegments());
  const tabInset = useTabBarHeight();
  const footer = useDockedFooterHeight(), low = useLowOverlay();
  // Above the tab bar in tabs (Undo after a quick log) and any docked footer such as the Ask composer.
  const bottom = overlayBottom({ inTabs, tabInset, windowInset: insets.bottom, clearance: low ? OVERLAY_GAP : 88, footer });
  const [toast, setToast] = useState<{ message: string; actions: ToastAction[]; key: number } | null>(null),
    c = useColors(),
    enter = useRef(new Animated.Value(0)).current,
    [still, setStill] = useState(false),
    // Each action that can't work any more, as `key:index`: the other one on the same toast stays.
    [spent, setSpent] = useState<string[]>([]),
    shown = useRef(0),
    appeared = useRef(0),
    // The toast showing now, known at once: two taps in one turn (a double tap, or two fingers on Undo and Open album)
    // see the first one's effect here before React draws again, so only one action runs.
    open = useRef<number | null>(null),
    /** Takes toast `key` away, if it's still the one showing; a toast shown since stays. */
    close = (key: number) => {
      if (open.current === key) open.current = null;
      setToast((current) => (current?.key === key ? null : current));
    },
    /** What a save said as its sheet closed (`useClosingToast`). It shows, and its time starts, once she can see it. */
    waiting = useRef<{ message: string; actions: ToastAction[]; key: number } | null>(null),
    present = (next: { message: string; actions: ToastAction[]; key: number }) => {
      appeared.current = Date.now();
      open.current = next.message ? next.key : null;
      setToast(next.message ? next : null);
    },
    show = useRef<ShowToast>((message, action, second, afterSheet) => {
      const key = ++shown.current, next = { message, actions: [action, second].filter((one): one is ToastAction => !!one), key };
      waiting.current = null;
      if (message && afterSheet && isUnderSheet()) waiting.current = next; else present(next);
      return () => { if (waiting.current?.key === key) waiting.current = null; close(key); };
    }),
    underSheet = useUnderSheet(),
    spend = (key: number, at: number) => setSpent((now) => [...now.filter((one) => one.startsWith(`${key}:`)), `${key}:${at}`]),
    live = (toast?.actions ?? []).map((one, at) => !spent.includes(`${toast!.key}:${at}`) && !(one.until && one.until <= Date.now()) ? one : undefined),
    two = (toast?.actions.length ?? 0) > 1;
  const showing = useRef(toast), dragX = useRef(new Animated.Value(0)).current, dragY = useRef(new Animated.Value(0)).current,
    stillNow = useRef(still),
    /** The toast a swipe started on. One shown mid-swipe isn't moved or sent away by it, and keeps its own settle. */
    grabbed = useRef<number | undefined>(undefined),
    /** The timer that clears the toast by itself, so a swipe that sends it away can stop it. */
    hide = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  showing.current = toast;
  stillNow.current = still;
  /**
   * Swiping it down or to the side sends it away; nothing it offers runs. A move past the slop takes the touch from
   * whatever it started on, so a swipe that starts on Undo can't undo. It follows her finger, but with Reduce Motion
   * it stays put and fades. The toast floats over the page, so a scroll under it never sees these touches.
   */
  const swipe = useMemo(() => {
    // With Reduce Motion it never moved, so there's nothing to put back.
    const back = () => stillNow.current || [dragX, dragY].forEach((value) => Animated.timing(value, { toValue: 0, duration: 160, easing: easeOut, useNativeDriver: true }).start());
    return PanResponder.create({
      onMoveShouldSetPanResponderCapture: (_, gesture) => swipeStarts(gesture),
      onMoveShouldSetPanResponder: (_, gesture) => swipeStarts(gesture),
      onPanResponderTerminationRequest: () => false,
      onPanResponderGrant: () => { grabbed.current = showing.current?.key; },
      onPanResponderMove: (_, { dx, dy }) => {
        if (stillNow.current || grabbed.current === undefined || showing.current?.key !== grabbed.current) return;
        dragX.setValue(Math.abs(dx) > Math.abs(dy) ? dx : 0);
        dragY.setValue(Math.abs(dx) > Math.abs(dy) ? 0 : Math.max(0, dy));
      },
      onPanResponderRelease: (_, gesture) => {
        const key = grabbed.current;
        grabbed.current = undefined;
        // The toast it started on has gone, and any shown since stays where it is.
        if (key === undefined || showing.current?.key !== key) return;
        if (open.current !== key || !swipesAway(gesture)) return back();
        // From here no action can run, a tap on its way finds nothing, and the timer can't start a fade of its own.
        open.current = null;
        clearTimeout(hide.current);
        if (!stillNow.current) {
          const sideways = Math.abs(gesture.dx) > Math.abs(gesture.dy);
          Animated.timing(sideways ? dragX : dragY, { toValue: sideways ? Math.sign(gesture.dx) * 480 : 120, duration: 180, easing: easeOut, useNativeDriver: true }).start();
        }
        Animated.timing(enter, { toValue: 0, duration: 180, easing: easeOut, useNativeDriver: true }).start(() => close(key));
      },
      onPanResponderTerminate: () => {
        const key = grabbed.current;
        grabbed.current = undefined;
        if (key !== undefined && showing.current?.key === key) back();
      },
    });
  }, []);
  useEffect(() => () => [enter, dragX, dragY].forEach((value) => value.stopAnimation()), []);
  useEffect(() => {
    const next = waiting.current;
    if (underSheet || !next) return;
    waiting.current = null;
    // An Undo whose time ran out while it waited isn't offered, or said to VoiceOver.
    present({ ...next, actions: next.actions.filter((one) => !(one.until && one.until <= Date.now())) });
  }, [underSheet]);
  useEffect(() => onHeldReleased(() => {
    // One still waiting can't take back what has been sent either.
    const next = waiting.current;
    if (next) next.actions = next.actions.filter((one) => !one.held);
  }), []);
  useEffect(() => onHeldReleased(() => { showing.current?.actions.forEach((one, at) => { if (one.held) spend(showing.current!.key, at); }); }), []);
  useEffect(() => {
    if (!toast) return;
    const timers = toast.actions.flatMap((one, at) => one.until ? [setTimeout(() => spend(toast.key, at), Math.max(0, one.until - Date.now()))] : []);
    return () => timers.forEach(clearTimeout);
  }, [toast]);
  useEffect(() => {
    if (!toast) return;
    // Rise 8pt and fade in quickly; with Reduce Motion only the fade remains. VoiceOver hears the
    // message, and an Undo stays much longer so it can be reached by swiping.
    let active = true;
    enter.setValue(0);
    dragX.setValue(0);
    dragY.setValue(0);
    void Promise.all([AccessibilityInfo.isReduceMotionEnabled(), AccessibilityInfo.isScreenReaderEnabled()]).then(
      ([reduce, reader]) => {
        if (!active) return;
        setStill(reduce);
        if (reader) AccessibilityInfo.announceForAccessibility(toast.actions.length ? `${toast.message}. ${toast.actions.map((one) => one.label).join(" or ")} available.` : toast.message);
        Animated.timing(enter, { toValue: 1, duration: 200, easing: Easing.out(Easing.cubic), useNativeDriver: true }).start();
        hide.current = setTimeout(
          () =>
            Animated.timing(enter, { toValue: 0, duration: 150, easing: easeOut, useNativeDriver: true }).start(
              () => close(toast.key)
            ),
          // Leave time to reach Undo; plain confirmations clear sooner.
          toast.actions.length ? (reader ? 20000 : 8000) : 4500
        );
      }
    );
    return () => {
      active = false;
      clearTimeout(hide.current);
      hide.current = undefined;
      // A fade or swipe still running on the toast that's going ends here; its own close finds a newer toast and leaves it.
      [enter, dragX, dragY].forEach((value) => value.stopAnimation());
    };
  }, [toast]);
  function press(at: number) {
    const action = live[at];
    if (!toast || !action || open.current !== toast.key || Date.now() - appeared.current < undoSettle) return;
    // A tap already on its way when the time came.
    if (action.until && action.until <= Date.now()) return spend(toast.key, at);
    close(toast.key);
    void action.onPress();
  }
  /** The ×: it takes the toast away and runs nothing. It waits out the same settle as Undo, for a double tap's second tap. */
  function dismiss() {
    if (!toast || open.current !== toast.key || Date.now() - appeared.current < undoSettle) return;
    close(toast.key);
  }
  // One action sits beside the words, with the × after it. Two, or one at large text, go on their own row under the
  // words, and the × stays up with the words, so neither crowds an action.
  const stacked = two || (!!toast?.actions.length && fontScale >= 1.5),
    words = toast && <PressTarget style={{ flex: 1, paddingVertical: 9 }} onPress={() => close(toast.key)}>
      <Text key={fontScale} maxFontSizeMultiplier={2} style={{ color: c.text, fontFamily: fonts.medium, fontSize: 15, lineHeight: 20 }}>
        {toast.message}
      </Text>
    </PressTarget>;
  return (
    <ToastContext.Provider value={show.current}>
      {children}
      {!!toast && (
        <Animated.View
          {...swipe.panHandlers}
          // VoiceOver's escape (two-finger Z) from anywhere in it takes it away, as the × does.
          onAccessibilityEscape={() => { if (open.current === toast.key) close(toast.key); }}
          accessibilityRole="alert"
          accessibilityLiveRegion="polite"
          style={{
            position: "absolute",
            bottom,
            left: 22,
            right: 22,
            // The same card as the row that says what just saved, so every message looks like one thing.
            backgroundColor: c.surface,
            borderWidth: 1,
            borderColor: c.outline,
            paddingVertical: 7,
            paddingLeft: 16,
            paddingRight: 7,
            borderRadius: radii.toast,
            flexDirection: stacked ? "column" : "row",
            alignItems: stacked ? "stretch" : "center",
            gap: stacked ? 0 : 8,
            minHeight: 56,
            opacity: enter,
            transform: still ? [] : [{ translateY: enter.interpolate({ inputRange: [0, 1], outputRange: [8, 0] }) }, { translateX: dragX }, { translateY: dragY }],
            shadowColor: "#000",
            shadowOpacity: 0.16,
            shadowRadius: 14,
            shadowOffset: { width: 0, height: 6 },
            elevation: 6,
          }}
        >
          {stacked ? <View style={{ flexDirection: "row", alignItems: "flex-start", gap: 8 }}>{words}<ToastClose onPress={dismiss} /></View> : words}
          {/* Two actions get their own row, end-aligned. One that stops working keeps its room there, so the other stays put. */}
          {two ? <View style={{ flexDirection: "row", flexWrap: "wrap", justifyContent: "flex-end", gap: 4 }}>
            {toast.actions.map((one, at) => <ToastButton key={at} action={live[at]} placeholder={one} onPress={() => press(at)} />)}
          </View> : live[0] && (stacked
            ? <View style={{ flexDirection: "row", justifyContent: "flex-end" }}><ToastButton action={live[0]} onPress={() => press(0)} /></View>
            : <ToastButton action={live[0]} onPress={() => press(0)} />)}
          {!stacked && <ToastClose onPress={dismiss} />}
        </Animated.View>
      )}
    </ToastContext.Provider>
  );
}
/** Takes a toast away by hand, in the toast's own colours, as big a target as its actions. */
function ToastClose({ onPress }: { onPress: () => void }) {
  const c = useColors();
  return <PressTarget
    accessibilityRole="button"
    accessibilityLabel="Dismiss"
    onPress={onPress}
    style={({ pressed: on }) => ({ width: 44, height: 44, borderRadius: 14, alignItems: "center", justifyContent: "center", opacity: on ? 0.6 : 1 })}
  >
    <Icon name="close" size={20} color={c.muted} />
  </PressTarget>;
}
/** A toast's action. With no `action` it's an empty, hidden slot as wide as `placeholder`'s, for one gone from a row of two. */
function ToastButton({ action, placeholder, onPress }: { action?: ToastAction; placeholder?: ToastAction; onPress: () => void }) {
  const c = useColors(), { fontScale } = useWindowDimensions(),
    box = { minHeight: 44, minWidth: 64, paddingHorizontal: 14, borderRadius: 14, alignItems: "center", justifyContent: "center" } as const,
    words = (label: string) => <Text key={fontScale} maxFontSizeMultiplier={2} style={{ color: c.accentText, fontFamily: fonts.bold, fontSize: 15, lineHeight: 20 }}>
      {label}
    </Text>;
  if (!action) return <View testID="toast-slot" pointerEvents="none" accessibilityElementsHidden importantForAccessibility="no-hide-descendants"
    style={{ ...box, opacity: 0 }}>{words(placeholder!.label)}</View>;
  return <PressTarget
    accessibilityRole="button"
    accessibilityLabel={action.label}
    onPress={onPress}
    style={({ pressed: on }) => ({ ...box, opacity: on ? 0.6 : 1 })}
  >
    {words(action.label)}
  </PressTarget>;
}
export function Loading({ label = "Opening your private space…" }: { label?: string }) {
  const c = useColors();
  return (
    <View style={{ padding: 30, gap: 20 }}>
      <ActivityIndicator accessibilityLabel={label} color={c.muted} />
      <Copy align="center" tone="muted">
        {label}
      </Copy>
    </View>
  );
}
