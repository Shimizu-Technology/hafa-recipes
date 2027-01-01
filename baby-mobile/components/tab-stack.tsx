import { Stack, router } from "expo-router";
import { Icon, NativeHeaderContext, PressTarget, TabScreenContext, fonts, typeScale, useColors, type IconName } from "./ui";
import { Platform, Text, View, useWindowDimensions, type ViewProps } from "react-native";
import type { NativeStackNavigationOptions } from "expo-router/native-stack";
import { useBaby } from "@/lib/context";
import { useOpenHelp } from "./over-page";

/**
 * Header actions as one custom item. On iOS 26 this hides the shared Liquid Glass capsule, so
 * our own tonal circles look the same as on iOS 18 and Android.
 */
export function headerActions(actions: React.ReactElement): NativeStackNavigationOptions {
  return Platform.OS === "ios"
    ? { unstable_headerRightItems: () => [{ type: "custom", element: actions, hidesSharedBackground: true }] }
    : { headerRight: () => actions };
}

const liquidGlass = Platform.OS === "ios" && parseInt(String(Platform.Version), 10) >= 26;

/**
 * `action` is the first page's own, from the start: a header that gets it a moment later keeps the width it first had on
 * iOS 18, and the account circle ends up past the edge of the phone.
 */
export function TabStack({ title, action }: { title: string; action?: ViewProps["children"] }) {
  const c = useColors();
  return <NativeHeaderContext.Provider value={true}><TabScreenContext.Provider value={true}>
    <Stack screenOptions={{
      title, headerLargeTitle: true, headerBackTitle: "Back", headerTintColor: c.action,
      // A solid background on every OS: no blur or glass, and nothing shows through the title. Leave
      // headerTransparent unset; false makes the iOS bar non-translucent, which hides large titles beside search.
      // iOS 26 draws no large title over a coloured large-title background; the page is the same colour anyway.
      headerStyle: { backgroundColor: c.background }, headerLargeStyle: { backgroundColor: liquidGlass ? "transparent" : c.background },
      headerShadowVisible: true, headerLargeTitleShadowVisible: false,
      // Newsreader for every tab's large title, DM Sans once it collapses into the bar.
      headerTitleStyle: { color: c.text, fontFamily: fonts.semibold },
      headerLargeTitleStyle: { color: c.text, fontFamily: fonts.display, fontSize: 36 },
      contentStyle: { backgroundColor: c.background },
      ...headerActions(<TabActions action={action} />),
    }} />
  </TabScreenContext.Provider></NativeHeaderContext.Provider>;
}

/** The one header button shape: a 36pt tonal circle inside a 44pt target (every header control keeps 44×44). */
export function HeaderIconButton({ icon, label, hint, onPress, disabled = false, color }: {
  icon: IconName; label: string; hint?: string; onPress: () => void; disabled?: boolean; color?: string;
}) {
  const c = useColors();
  return <PressTarget accessibilityRole="button" accessibilityLabel={label} accessibilityHint={hint} accessibilityState={{ disabled }} disabled={disabled} onPress={onPress} style={{ minWidth: 44, minHeight: 44, alignItems: "center", justifyContent: "center" }}>
    <View style={{ width: 36, height: 36, borderRadius: 18, backgroundColor: c.headerFill, alignItems: "center", justifyContent: "center" }}>
      <Icon name={icon} size={20} color={color ?? c.text} />
    </View>
  </PressTarget>;
}

/** A text action (Select, History) in the same tonal fill, so it never reads as bare text. */
export function HeaderPill({ title, icon, label = title, hint, onPress, disabled = false }: {
  title: string; icon?: IconName; label?: string; hint?: string; onPress: () => void; disabled?: boolean;
}) {
  const c = useColors(), { fontScale } = useWindowDimensions();
  return <PressTarget accessibilityRole="button" accessibilityLabel={label} accessibilityHint={hint} accessibilityState={{ disabled }} disabled={disabled} onPress={onPress}
    style={{ minWidth: 44, minHeight: 44, alignItems: "center", justifyContent: "center" }}>
    <View style={{ minHeight: 36, paddingVertical: 6, paddingHorizontal: 14, borderRadius: 18, backgroundColor: c.headerFill, flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 6 }}>
      {icon && <Icon name={icon} size={17} color={c.accentText} />}
      <Text key={fontScale} numberOfLines={1} maxFontSizeMultiplier={1.4} style={{ ...typeScale.subhead, fontFamily: fonts.semibold, color: c.text }}>{title}</Text>
    </View>
  </PressTarget>;
}

/** Up to two initials from the profile name; empty when it has no letters to show. */
export function initials(name: string | undefined) {
  const words = (name ?? "").trim().split(/\s+/).map((word) => Array.from(word.replace(/[^\p{L}\p{N}]/gu, ""))[0]).filter(Boolean);
  return (words.length > 1 ? words[0]! + words[words.length - 1]! : words[0] ?? "").toLocaleUpperCase();
}

/** Settings and profiles as a 32pt initials circle, like Recipes and Workouts. */
export function AccountButton() {
  const c = useColors(), { fontScale } = useWindowDimensions(), text = initials(useBaby().state.bootstrap?.profile.display_name);
  return <PressTarget accessibilityRole="button" accessibilityLabel="Settings and profiles" onPress={() => router.push("/settings")}
    style={{ minWidth: 44, minHeight: 44, alignItems: "center", justifyContent: "center" }}>
    <View style={{ minWidth: 32, minHeight: 32, paddingHorizontal: 6, paddingVertical: 4, borderRadius: 16, backgroundColor: c.headerFill, alignItems: "center", justifyContent: "center" }}>
      {text ? <Text key={fontScale} maxFontSizeMultiplier={1.4} style={{ fontFamily: fonts.bold, fontSize: 13, color: c.text }}>{text}</Text>
        : <Icon name="person" size={17} color={c.text} />}
    </View>
  </PressTarget>;
}

/**
 * Help, the word in a pill: easier to spot half asleep than an icon, and a grandparent at the largest text looks for the
 * word (#909). It stays the word at every size, on every tab and pushed page; the bar's own title shortens first, and where a
 * bar runs out of room its other buttons become icons (Ask's New chat and History).
 */
export function HelpButton() {
  return <HeaderPill title="Help" onPress={useOpenHelp()} />;
}

/**
 * Whether a detail page's bar has room for Ask's word, next to Help, More actions (`menu`) and Edit, without cutting off the
 * page's own title: about 8 points a letter, and the back button with the gaps and edges around it, which are wider on
 * iOS 26. The pills' words grow up to 1.4x, and Edit is its pencil alone from 1.5x.
 */
export function askWordFits({ width, fontScale, title, help = true, menu = false }: { width: number; fontScale: number; title: string; help?: boolean; menu?: boolean }) {
  const scale = Math.min(fontScale, 1.4), pills = (help ? 32 + 34 * scale : 0) + 55 + 28 * scale + (menu ? 48 : 0) + (fontScale >= 1.5 ? 44 : 28 + 28 * scale);
  return pills + (liquidGlass ? 84 : 76) + title.length * 8 <= width;
}

/**
 * Ask about the page she's on, in its header, so it never covers a button on the page: a sparkle and the word, so it isn't
 * taken for Help beside it, or the sparkle alone where the word doesn't fit.
 */
export function AskButton({ hint, onPress, ...bar }: { hint: string; onPress: () => void; title: string; help?: boolean; menu?: boolean }) {
  const c = useColors(), { fontScale, width } = useWindowDimensions();
  return askWordFits({ width, fontScale, ...bar })
    ? <HeaderPill icon="sparkles" title="Ask" label="Ask about this" hint={hint} onPress={onPress} />
    : <HeaderIconButton icon="sparkles" color={c.accentText} label="Ask about this" hint={hint} onPress={onPress} />;
}

/** One search over everything, in the same place on Today and Tracker. `child` opens its places on that baby. */
export function SearchButton({ child }: { child?: string }) {
  return <HeaderIconButton icon="search" label="Search everything" onPress={() => router.push(child ? { pathname: "/search", params: { child } } : "/search")} />;
}

/** Help on every tab, then a screen's contextual action, then the account circle; Add lives in the tab bar. */
export function TabActions({ action }: { action?: ViewProps["children"] }) {
  return <View style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
    {/* One tap to 911 and the numbers to call from any tab, half asleep or mid-contraction. */}
    <HelpButton />
    {action}
    <AccountButton />
  </View>;
}

/** A pushed care page's header: Help, then the page's own actions (Ask, ⋯, Edit or Search). Not on forms, whose header is Cancel and Save. */
export function CareActions({ action }: { action?: ViewProps["children"] }) {
  return <View style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
    <HelpButton />
    {action}
  </View>;
}
