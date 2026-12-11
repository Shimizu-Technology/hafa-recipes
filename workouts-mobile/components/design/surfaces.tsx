import { largeText } from "@/lib/readable-layout";
import { Children, createContext, Fragment, isValidElement, useCallback, useContext, useEffect, useRef, useState, type PropsWithChildren, type ReactElement, type ReactNode, type Ref } from "react";
import {
  AccessibilityInfo,
  AppState,
  Animated,
  useWindowDimensions,
  KeyboardAvoidingView,
  Modal,
  Platform,
  Pressable,
  RefreshControl,
  ScrollView,
  View,
  type RefreshControlProps,
  type ScrollViewProps,
  type StyleProp,
  type ViewStyle,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import Ionicons from "@expo/vector-icons/Ionicons";
import { Image } from "expo-image";
import { Stack as NativeStack, router, useSegments } from "expo-router";
import { isTabRoute, overlayBottom, useTabScreenBottomInset } from "@/lib/bottom-overlay";
import { reportAskScroll } from "@/lib/ask-pill";
import { contentWidth, elevation, motion, radii, spacing, fonts, typography } from "@/constants/theme";
import { BrandLockup, BrandMark } from "../brand-mark";
import { headerActions, headerBack, useNativeHeader } from "../native-tab-stack";
import { TabScrollToTop, tabScrollProps, useScrollRest } from "../tab-scroll-to-top";
import { Copy, GroupedPage, useGroupedPage, SurfaceProvider, useColors, useReducedMotion, useSurface } from "./foundation";
import { BannerShown } from "../../lib/offline-account";
import { Chip, HeaderButton, IconButton, type IconName } from "./controls";
import { animatedPressableComponent, usePressScale } from "./press";

/**
 * Standard scrolling screen. Tab roots use their native stack header;
 * pushed screens retain their back action. `footer` pins actions above the home indicator
 * so the main action stays in thumb reach.
 */
export function Screen({
  children,
  title,
  subtitle,
  eyebrow,
  back = false,
  action,
  footer,
  pinned,
  refreshing,
  onRefresh,
  onEndReached,
  scrollRef,
  onScroll,
  onContentSizeChange,
  disableBrowserScrollAnchoring = false,
  constrainFooter = false,
  dismiss = false,
  hideTitle = false,
  headerHairline = false,
  list,
  native = false,
  grouped = false,
  reserveAskRoom = true,
}: PropsWithChildren<{
  native?: boolean;
  grouped?: boolean;
  reserveAskRoom?: boolean;
  title: string;
  subtitle?: string;
  /** Short context (e.g. the date, or a step count); shown with the subtitle, never above the title. */
  eyebrow?: string;
  back?: boolean;
  /** Modal screens: a close button instead of the back chevron. Implies `back`. */
  dismiss?: boolean;
  /** Pushed screens that lead with their own hero/title (e.g. workout detail) skip the large title. */
  hideTitle?: boolean;
  headerHairline?: boolean;
  action?: ReactNode;
  footer?: ReactNode;
  /** Content held between the header and the scrolling body, so a live readout (a clock) never scrolls out of view. */
  pinned?: ReactNode;
  /** Pull to refresh. */
  refreshing?: boolean;
  onRefresh?: () => void;
  /** Called when the person scrolls near the end (infinite feeds). */
  onEndReached?: () => void;
  /** Opt out when this screen restores reading position itself. Web only. */
  disableBrowserScrollAnchoring?: boolean;
  /** Let a footer with its own scrolling body shrink above the keyboard. */
  constrainFooter?: boolean;
  scrollRef?: Ref<ScrollView>;
  onScroll?: ScrollViewProps["onScroll"];
  onContentSizeChange?: ScrollViewProps["onContentSizeChange"];
  /**
   * Render a virtualized list as the body instead of the scroll view (long
   * feeds). It receives the title block and the screen's scroll styling;
   * `children` then render after the list, so keep them to sheets/modals.
   */
  list?: (body: { header: ReactNode; contentContainerStyle: ViewStyle; refreshControl?: ReactElement<RefreshControlProps> }) => ReactNode;
}>) {
  const c = useColors();
  const { fontScale } = useWindowDimensions();
  const insets = useSafeAreaInsets();
  // Under offline mode's banner, which has taken the top inset; a modal sits apart from it and keeps its own.
  const underBanner = useContext(BannerShown) && !dismiss;
  back = back || dismiss;
  // Main tabs name the screen in a centered bar (like Håfa Recipes) instead of a lockup plus a large title.
  const tabHeader = useNativeHeader();
  const nativePage = native && Platform.OS !== "web";
  const root = nativePage || tabHeader && !back;
  const pageColor = grouped ? c.groupedBackground : c.background;
  // Tab roots scroll back to the top when their selected tab is tapped again.
  const tabRoot = tabHeader && !back;
  const scroller = useRef<ScrollView | null>(null);
  const scrollRest = useScrollRest();
  const askRoom = reserveAskRoom && tabHeader && !back && !footer;
  const heading = root ? (
    !!(subtitle || eyebrow) && (
      <Copy tone="muted">{[eyebrow, subtitle].filter(Boolean).join(" · ")}</Copy>
    )
  ) : !hideTitle ? (
    <View style={{ gap: 6 }}>
      <Copy kind={largeText(fontScale) ? "heading" : "title"}>{title}</Copy>
      {!!(subtitle || eyebrow) && <Copy tone="muted">{[eyebrow, subtitle].filter(Boolean).join(" · ")}</Copy>}
    </View>
  ) : null;
  const contentContainerStyle: ViewStyle = {
    paddingTop: spacing.md,
    // Tab roots end above our tab bar; they leave room for the floating Ask Coach pill (48 + gap).
    paddingBottom: footer ? spacing.lg : askRoom ? spacing.xl + 56 : root && Platform.OS === "ios" ? spacing.xl : insets.bottom + spacing.xl,
    paddingHorizontal: spacing.md,
    gap: spacing.lg,
    width: "100%",
    maxWidth: contentWidth,
    alignSelf: "center",
  };
  const refreshControl = onRefresh ? (
    <RefreshControl refreshing={!!refreshing} onRefresh={onRefresh} tintColor={c.action} colors={[c.action]} />
  ) : undefined;
  return (
    <GroupedPage.Provider value={grouped}>
    {nativePage && <NativeStack.Screen options={{ title: hideTitle ? "" : title.toUpperCase(), headerShown: true, headerTransparent: false, headerLargeTitleEnabled: !hideTitle,
      headerShadowVisible: headerHairline, headerBackButtonDisplayMode: "minimal", headerBackTitle: "Back", headerTintColor: c.text, headerStyle: { backgroundColor: pageColor }, scrollEdgeEffects: { top: "hidden" },
      ...headerBack(back && !tabHeader ? <HeaderButton icon={dismiss ? "close" : "chevron-back"} label={dismiss ? "Close" : "Go back"}
        onPress={() => router.canGoBack?.() ? router.back() : router.replace("/(tabs)/library")} /> : undefined),
      headerTitleStyle: { color: c.text, fontFamily: fonts.semibold }, headerLargeTitleStyle: { color: c.text, fontFamily: fonts.display }, ...headerActions(action ? <>{action}</> : undefined) }} />}
    <KeyboardAvoidingView
      style={{ flex: 1, backgroundColor: pageColor, paddingTop: root || underBanner ? 0 : insets.top }}
      behavior={Platform.OS === "ios" ? "padding" : undefined}
    >
      {!root && <View
        style={{
          borderBottomWidth: root ? 0.5 : 0,
          borderBottomColor: c.border,
        }}
      >
        <View style={{ paddingHorizontal: spacing.md, paddingVertical: 6, width: "100%", maxWidth: contentWidth, alignSelf: "center" }}>
          <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 12, minHeight: root ? Math.max(44, Math.ceil(typography.navTitle.lineHeight * fontScale)) : 44 }}>
            {back ? (
              <IconButton icon={dismiss ? "close" : "chevron-back"} label={dismiss ? "Close" : "Go back"} variant={dismiss ? "soft" : "plain"}
                onPress={() => router.canGoBack() ? router.back() : router.replace("/(tabs)/library")} />
            ) : root ? (
              <View style={{ width: 48, flexShrink: 0 }} />
            ) : (
              <BrandLockup fill />
            )}
            {root && <View style={{ flex: 1, minWidth: 0, alignItems: "center" }}><Copy kind="navTitle" align="center" allowFontScaling={false} style={{ fontSize: typography.navTitle.fontSize * fontScale, lineHeight: typography.navTitle.lineHeight * fontScale }}>{title}</Copy></View>}
            {!!action && <View style={{ flexShrink: 0, width: root ? 48 : undefined, flexDirection: "row", alignItems: "center", justifyContent: "flex-end", gap: 8 }}>{action}</View>}
          </View>
        </View>
      </View>}
      {!!pinned && !list && <View style={{ paddingHorizontal: spacing.md, paddingTop: spacing.md, width: "100%", maxWidth: contentWidth, alignSelf: "center" }}>{pinned}</View>}
      {tabRoot && !list && <TabScrollToTop target={scroller} rest={scrollRest.rest} />}
      {list ? <>{list({ header: heading, contentContainerStyle, refreshControl })}{children}</> : <ScrollView
        contentInsetAdjustmentBehavior={root ? "automatic" : "never"}
        ref={(node: ScrollView | null) => {
          scroller.current = node;
          if (typeof scrollRef === "function") scrollRef(node);
          else if (scrollRef) (scrollRef as { current: ScrollView | null }).current = node;
        }}
        onScrollBeginDrag={tabRoot ? scrollRest.onScrollBeginDrag : undefined}
        scrollToOverflowEnabled={tabRoot ? tabScrollProps.scrollToOverflowEnabled : undefined}
        style={Platform.OS === "web" && disableBrowserScrollAnchoring ? { overflowAnchor: "none" } as ViewStyle : undefined}
        onContentSizeChange={onContentSizeChange}
        keyboardShouldPersistTaps="handled"
        refreshControl={refreshControl}
        scrollEventThrottle={onScroll || askRoom ? 100 : onEndReached ? 200 : undefined}
        onScroll={onScroll || onEndReached || askRoom ? event => {
          onScroll?.(event);
          if (askRoom) reportAskScroll(event.nativeEvent.contentOffset.y);
          const { layoutMeasurement, contentOffset, contentSize } = event.nativeEvent;
          if (onEndReached && layoutMeasurement.height + contentOffset.y >= contentSize.height - 600) onEndReached();
        } : undefined}
        contentContainerStyle={contentContainerStyle}
      >
        {heading}
        {children}
      </ScrollView>}
      {!!footer && (
        <View
          style={{
            ...(constrainFooter ? { flexShrink: 1, minHeight: 0 } : {}),
            paddingHorizontal: spacing.md,
            paddingTop: spacing.sm,
            // A tab root's footer sits on the tab bar, which already clears the home indicator.
            paddingBottom: tabHeader && !back ? spacing.sm : Math.max(insets.bottom, spacing.sm) + 4,
            borderTopWidth: 1,
            borderTopColor: c.border,
            backgroundColor: c.surface,
          }}
        >
          <View style={{ ...(constrainFooter ? { flexShrink: 1, minHeight: 0 } : {}), width: "100%", maxWidth: contentWidth, alignSelf: "center", gap: spacing.xs }}>{footer}</View>
        </View>
      )}
    </KeyboardAvoidingView>
    </GroupedPage.Provider>
  );
}

export type CardTone = "plain" | "hero" | "sunken" | "accent";
/** Grouped content. `hero` is the one brand-coloured card per screen (e.g. today's session). */
export function Card({
  children,
  tone = "plain",
  onPress,
  accessibilityLabel,
  compact = false,
  style,
}: PropsWithChildren<{
  tone?: CardTone;
  onPress?: () => void;
  accessibilityLabel?: string;
  compact?: boolean;
  style?: StyleProp<ViewStyle>;
}>) {
  const c = useColors();
  const press = usePressScale();
  const grouped = useGroupedPage();
  const bg = { plain: grouped ? c.elevated : c.surface, hero: c.hero, sunken: c.sunken, accent: c.accentSoft }[tone];
  const base: ViewStyle = {
    padding: compact ? spacing.md : spacing.lg - 4,
    gap: compact ? spacing.sm : spacing.md - 2,
    borderRadius: radii.lg,
    backgroundColor: bg,
    borderWidth: 0,
    borderColor: c.border,
    // Resting cards use the hairline border only; the hero keeps its lift.

  };
  const content = <SurfaceProvider value={tone === "hero" ? "hero" : "default"}>{children}</SurfaceProvider>;
  if (!onPress) return <View style={[base, style]}>{content}</View>;
  const AnimatedPressable = animatedPressableComponent();
  return (
    <AnimatedPressable
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      onPress={onPress}
      onPressIn={press.onPressIn}
      onPressOut={press.onPressOut}
      style={[base, { transform: [{ scale: press.scale }], opacity: press.opacity }, style]}
    >
      {content}
    </AnimatedPressable>
  );
}

/**
 * Image-led card for workouts (Library, Discover). Falls back to a branded
 * placeholder when there's no thumbnail.
 */
export function MediaCard({
  title,
  meta,
  image,
  chips = [],
  badge,
  onPress,
  layout = "row",
  accessibilityLabel,
  icon,
  placeholder,
  footer,
}: {
  title: string;
  meta?: string;
  image?: string | null;
  /** Placeholder glyph when there's no thumbnail (defaults to the brand mark). */
  icon?: IconName;
  /** Custom artwork when there's no thumbnail (fills the thumbnail frame). */
  placeholder?: ReactNode;
  /** Extra line under the chips (e.g. creator credit). */
  footer?: ReactNode;
  chips?: string[];
  badge?: string;
  onPress?: () => void;
  layout?: "row" | "stacked";
  accessibilityLabel?: string;
}) {
  const c = useColors();
  const reduced = useReducedMotion();
  const stacked = layout === "stacked";
  const [failedImage, setFailedImage] = useState<string | null>(null);
  const showImage = !!image && image !== failedImage;
  const thumb = (
    <View
      style={{
        width: stacked ? "100%" : 92,
        height: stacked ? 168 : 92,
        borderRadius: radii.md,
        overflow: "hidden",
        backgroundColor: showImage ? c.sunken : c.actionSoft,
        alignItems: "center",
        justifyContent: "center",
      }}
    >
      {showImage ? (
        <Image
          source={{ uri: image }}
          onError={() => setFailedImage(image ?? null)}
          contentFit="cover"
          transition={reduced ? 0 : motion.base}
          style={{ width: "100%", height: "100%" }}
          accessibilityIgnoresInvertColors
        />
      ) : placeholder ? (
        placeholder
      ) : icon ? (
        <Ionicons name={icon} size={stacked ? 40 : 30} color={c.onActionSoft} />
      ) : (
        <BrandMark height={stacked ? 40 : 26} />
      )}
      {!!badge && stacked && (
        <View style={{ position: "absolute", top: 8, left: 8 }}>
          <Chip label={badge} tone="accent" />
        </View>
      )}
    </View>
  );
  return (
    <Card onPress={onPress} accessibilityLabel={accessibilityLabel ?? [title, meta].filter(Boolean).join(", ")} compact>
      <View style={{ flexDirection: stacked ? "column" : "row", gap: spacing.md - 2, alignItems: stacked ? "stretch" : "center" }}>
        {thumb}
        <View style={{ flex: stacked ? undefined : 1, gap: 6, minWidth: 0 }}>
          <Copy kind="cardTitle" numberOfLines={2}>
            {title}
          </Copy>
          {!!meta && (
            <Copy kind="small" tone="muted" numberOfLines={2}>
              {meta}
            </Copy>
          )}
          {(!!chips.length || (!!badge && !stacked)) && (
            <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
              {!!badge && !stacked && <Chip label={badge} tone="accent" />}
              {chips.slice(0, 3).map((chip) => (
                <Chip key={chip} label={chip} />
              ))}
            </View>
          )}
          {footer}
        </View>
      </View>
    </Card>
  );
}

/** Compact tappable row: settings, secondary actions, sheet actions. */
export function ListRow({
  title,
  detail,
  detailLines,
  leading,
  icon,
  value,
  badge,
  onPress,
  destructive = false,
  trailing = "chevron",
  disabled = false,
}: {
  title: string;
  detail?: string;
  detailLines?: number;
  leading?: string;
  icon?: IconName;
  value?: string;
  badge?: string;
  onPress?: () => void;
  destructive?: boolean;
  trailing?: "chevron" | "external" | "none";
  disabled?: boolean;
}) {
  const c = useColors();
  const { fontScale } = useWindowDimensions();
  const surface = useSurface();
  const fg = destructive ? c.error : surface === "hero" ? c.onHero : c.text;
  const body = (
    <>
      {!!leading && <Copy kind="label" tone="muted" style={{ minWidth: 24 }}>{leading}</Copy>}
      {!!icon && (
        <Ionicons name={icon} size={22} color={destructive ? c.error : surface === "hero" ? c.heroMuted : c.muted} />
      )}
      <View style={{ flex: 1, gap: 2, minWidth: 0 }}>
        <Copy kind="label" color={fg}>
          {title}
        </Copy>
        {!!detail && (
          <Copy kind="small" tone="muted" numberOfLines={largeText(fontScale) ? undefined : detailLines}>
            {detail}
          </Copy>
        )}
      </View>
      {!!badge && <View style={{ backgroundColor: c.accent, borderRadius: 8, paddingHorizontal: 10, paddingVertical: 6 }}>
        <Copy kind="label" color={c.onAccent}>{badge}</Copy>
      </View>}
      {!!value && (
        <Copy kind="small" tone="muted">
          {value}
        </Copy>
      )}
      {!!onPress && trailing !== "none" && (
        <Ionicons
          name={trailing === "external" ? "open-outline" : "chevron-forward"}
          size={18}
          color={surface === "hero" ? c.heroMuted : c.muted}
        />
      )}
    </>
  );
  const style: ViewStyle = { minHeight: 56, paddingVertical: 12, flexDirection: "row", alignItems: detail || leading ? "flex-start" : "center", gap: 14 };
  if (!onPress) return <View style={style}>{body}</View>;
  return (
    <Pressable
      accessibilityRole={trailing === "external" ? "link" : "button"}
      accessibilityLabel={[title, detail, badge === "PR" ? "Personal record" : badge].filter(Boolean).join(". ")}
      accessibilityState={{ disabled }}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => [style, { opacity: disabled ? 0.5 : pressed ? 0.7 : 1 }]}
    >
      {body}
    </Pressable>
  );
}

/** Groups ListRows inside one card with hairline separators. */
/** `notes`: short lines under the header, inside the group, such as a class part's coach notes. */
export function ListGroup({ children, grouped: explicitGrouped, header, notes, separatorInset = 0 }: PropsWithChildren<{ grouped?: boolean; header?: string; notes?: string[] | null; separatorInset?: number }>) {
  const c = useColors();
  const pageGrouped = useGroupedPage();
  const grouped = explicitGrouped ?? pageGrouped;
  // Flatten arrays and fragments so every row gets its own separator. Keys keep
  // their fragment path: two fragments' children are both ".0", ".1", ...
  // The path is serialized whole so an explicit key can't imitate a delimiter.
  const flatten = (nodes: ReactNode, path: string[] = []): { key: string; node: ReactNode }[] =>
    Children.toArray(nodes).flatMap((child, i) => {
      const segments = [...path, String((isValidElement(child) && child.key) || i)];
      return isValidElement(child) && child.type === Fragment
        ? flatten((child as ReactElement<{ children?: ReactNode }>).props.children, segments)
        : [{ key: JSON.stringify(segments), node: child }];
    });
  const items = flatten(children);
  return (
    <View
      style={{
        backgroundColor: grouped ? c.elevated : c.surface,
        borderRadius: radii.sm,
        borderWidth: 0,
        borderColor: c.border,
        paddingHorizontal: spacing.md,
        paddingVertical: 4,
      }}
    >
      {!!header && <View style={{ paddingTop: 12, paddingBottom: 8 }}><Copy kind="caption" tone="muted">{header}</Copy></View>}
      {!!notes?.length && <View style={{ gap: 4, paddingBottom: 8 }}>{notes.map((line, i) => <Copy key={i} kind="small">{line}</Copy>)}</View>}
      {items.map(({ key, node }, i) => (
        <View key={key}>
          {i > 0 && <View style={{ marginLeft: separatorInset, borderTopWidth: 1, borderTopColor: c.border }} />}
          {node}
        </View>
      ))}
    </View>
  );
}

export function SectionHeader({ title, action }: { title: string; action?: { label: string; onPress(): void } }) {
  const c = useColors();
  return (
    <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 12, marginBottom: -8 }}>
      <Copy kind="heading">{title}</Copy>
      {!!action && (
        <Pressable accessibilityRole="button" accessibilityLabel={action.label} onPress={action.onPress} hitSlop={12}>
          <Copy kind="label" color={c.onActionSoft}>
            {action.label}
          </Copy>
        </Pressable>
      )}
    </View>
  );
}

export type NoticeTone = "info" | "error" | "success" | "warning";
const noticeIcons: Record<NoticeTone, IconName> = {
  info: "information-circle-outline",
  error: "alert-circle-outline",
  success: "checkmark-circle-outline",
  warning: "warning-outline",
};
export function Notice({
  children,
  error = false,
  tone,
}: PropsWithChildren<{ error?: boolean; tone?: NoticeTone }>) {
  const c = useColors();
  const { fontScale } = useWindowDimensions();
  const stacked = largeText(fontScale);
  const kind: NoticeTone = tone ?? (error ? "error" : "info");
  const fg = { info: c.muted, error: c.error, success: c.success, warning: c.warning }[kind];
  return (
    <View
      accessibilityLiveRegion="polite"
      style={{
        paddingVertical: 12,
        paddingHorizontal: 14,
        gap: 10,
        borderRadius: radii.md,
        backgroundColor: kind === "error" ? c.errorSoft : c.sunken,
        flexDirection: stacked ? "column" : "row",
        alignItems: "flex-start",
      }}
    >
      <Ionicons name={noticeIcons[kind]} size={20} color={fg} style={{ marginTop: 1 }} />
      <Copy kind="small" color={kind === "info" ? c.text : fg} style={{ flex: stacked ? undefined : 1, alignSelf: stacked ? "stretch" : undefined }}>
        {children}
      </Copy>
    </View>
  );
}

export function Empty({
  icon,
  title,
  description,
  action,
  mark = false,
}: {
  icon: IconName;
  title: string;
  description: string;
  action?: ReactNode;
  /** Show the brand mark instead of an icon (first-run moments). */
  mark?: boolean;
}) {
  const c = useColors();
  return (
    <Card>
      {mark ? <BrandMark height={36} /> : <Ionicons name={icon} color={c.muted} size={28} />}
      <Copy kind="heading">{title}</Copy>
      <Copy tone="muted">{description}</Copy>
      {action}
    </Card>
  );
}

/** Placeholder while content is actively loading. Pulses unless Reduce Motion is on. */
export function Skeleton({ height = 16, width = "100%", radius = radii.sm }: { height?: number; width?: ViewStyle["width"]; radius?: number }) {
  const c = useColors();
  const reduced = useReducedMotion();
  const pulse = useRef(new Animated.Value(1)).current;
  const [active, setActive] = useState(AppState.currentState === "active");
  useEffect(() => {
    const sub = AppState.addEventListener("change", state => setActive(state === "active"));
    return () => sub.remove();
  }, []);
  useEffect(() => {
    if (reduced || !active) { pulse.setValue(1); return; }
    const loop = Animated.loop(
      Animated.sequence([
        Animated.timing(pulse, { toValue: 0.45, duration: 700, useNativeDriver: Platform.OS !== "web" }),
        Animated.timing(pulse, { toValue: 1, duration: 700, useNativeDriver: Platform.OS !== "web" }),
      ])
    );
    loop.start();
    return () => loop.stop();
  }, [pulse, reduced, active]);
  return (
    <Animated.View
      style={{ height, width, borderRadius: radius, backgroundColor: c.skeleton, opacity: reduced ? 0.8 : pulse }}
    />
  );
}
export function SkeletonCard({ lines = 2, label = "Loading" }: { lines?: number; label?: string }) {
  return (
    <View accessible accessibilityLabel={label} accessibilityRole="progressbar">
      <Card>
        <Skeleton height={22} width="60%" />
        {Array.from({ length: lines }, (_, i) => (
          <Skeleton key={i} height={14} width={i === lines - 1 ? "40%" : "90%"} />
        ))}
      </Card>
    </View>
  );
}

/** Bottom sheet for quick actions. Keeps the current screen in view behind it. */
export function Sheet({
  visible,
  onClose,
  title,
  children,
}: PropsWithChildren<{ visible: boolean; onClose(): void; title: string }>) {
  const c = useColors();
  const { fontScale } = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const reduced = useReducedMotion();
  return (
    <Modal
      visible={visible}
      transparent
      animationType={reduced ? "fade" : "slide"}
      onRequestClose={onClose}
      statusBarTranslucent
    >
      {/* Lift the sheet above the keyboard so fields inside it stay visible. */}
      <KeyboardAvoidingView style={{ flex: 1, justifyContent: "flex-end" }} behavior={Platform.OS === "ios" ? "padding" : undefined}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Close"
          onPress={onClose}
          style={{ position: "absolute", top: 0, right: 0, bottom: 0, left: 0, backgroundColor: c.overlay }}
        />
        <View
          accessibilityViewIsModal
          style={{
            backgroundColor: c.elevated,
            borderTopLeftRadius: radii.xl,
            borderTopRightRadius: radii.xl,
            paddingHorizontal: spacing.md,
            paddingTop: spacing.sm,
            paddingBottom: insets.bottom + spacing.md,
            gap: spacing.sm,
            maxHeight: "85%",
            shadowColor: c.shadow,
            ...elevation.overlay,
          }}
        >
          <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}>
            <View style={{ flex: 1, minWidth: 0 }}><Copy kind={largeText(fontScale) ? "subheading" : "heading"}>{title}</Copy></View>
            <IconButton icon="close" label={`Close ${title}`} onPress={onClose} size={40} />
          </View>
          <ScrollView contentContainerStyle={{ gap: spacing.xs, paddingBottom: 4 }}>{children}</ScrollView>
        </View>
      </KeyboardAvoidingView>
    </Modal>
  );
}

type ToastMessage = { id: number; text: string; tone: NoticeTone };
const ToastContext = createContext<(text: string, tone?: NoticeTone) => void>(() => undefined);
export function useToast() {
  return useContext(ToastContext);
}
/** Brief confirmation that doesn't interrupt (e.g. "Saved to your library"). */
export function ToastProvider({ children }: PropsWithChildren) {
  const c = useColors();
  const insets = useSafeAreaInsets();
  const inTabs = isTabRoute(useSegments());
  const tabInset = useTabScreenBottomInset();
  // Above the tab bar and the floating Ask Coach pill (48 + 8) in tabs; elsewhere clear of bottom action bars.
  const bottom = overlayBottom({ inTabs, tabInset, windowInset: insets.bottom, clearance: 72 }) + (inTabs && tabInset > 0 ? 56 : 0);
  const reduced = useReducedMotion();
  const [toast, setToast] = useState<ToastMessage | null>(null);
  const opacity = useRef(new Animated.Value(0)).current;
  const show = useCallback((text: string, tone: NoticeTone = "success") => {
    setToast({ id: Date.now(), text, tone });
  }, []);
  useEffect(() => {
    if (!toast) return;
    if (Platform.OS === "ios") AccessibilityInfo.announceForAccessibility(toast.text);
    opacity.setValue(reduced ? 1 : 0);
    if (!reduced) Animated.timing(opacity, { toValue: 1, duration: motion.base, useNativeDriver: Platform.OS !== "web" }).start();
    const timer = setTimeout(() => setToast((t) => (t?.id === toast.id ? null : t)), 2800);
    return () => clearTimeout(timer);
  }, [toast, opacity, reduced]);
  return (
    <ToastContext.Provider value={show}>
      {children}
      {!!toast && (
        <Animated.View
          accessibilityLiveRegion="polite"
          accessibilityRole="alert"
          pointerEvents="none"
          style={{
            position: "absolute",
            left: spacing.md,
            right: spacing.md,
            bottom,
            alignItems: "center",
            opacity,
          }}
        >
          <View
            style={{
              flexDirection: "row",
              alignItems: "center",
              gap: 10,
              maxWidth: contentWidth,
              paddingVertical: 12,
              paddingHorizontal: 16,
              borderRadius: radii.full,
              backgroundColor: c.text,
              shadowColor: c.shadow,
              ...elevation.raised,
            }}
          >
            <Ionicons name={noticeIcons[toast.tone]} size={20} color={c.background} />
            <Copy kind="label" color={c.background} style={{ flexShrink: 1 }}>
              {toast.text}
            </Copy>
          </View>
        </Animated.View>
      )}
    </ToastContext.Provider>
  );
}

/** Chat bubble for coach conversations. */
export function Bubble({ from, children, meta }: PropsWithChildren<{ from: "you" | "coach"; meta?: string }>) {
  const c = useColors();
  const you = from === "you";
  return (
    <View style={{ alignItems: you ? "flex-end" : "flex-start", gap: 4 }}>
      <View
        style={{
          maxWidth: "88%",
          width: you ? undefined : "88%",
          paddingVertical: 12,
          paddingHorizontal: 16,
          gap: 6,
          borderRadius: radii.lg,
          borderBottomRightRadius: you ? 6 : radii.lg,
          borderBottomLeftRadius: you ? radii.lg : 6,
          backgroundColor: you ? c.actionSoft : c.surface,
          borderWidth: 0,
          borderColor: c.border,
        }}
      >
        {!you && (
          <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
            <BrandMark height={12} mono={c.text} />
            <Copy kind="caption" tone="muted">
              Your AI coach
            </Copy>
          </View>
        )}
        {children}
      </View>
      {!!meta && (
        <Copy kind="small" tone="muted" style={{ fontSize: 12 }}>
          {meta}
        </Copy>
      )}
    </View>
  );
}
