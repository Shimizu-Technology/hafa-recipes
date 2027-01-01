import { useCallback, useRef } from "react";
import { Text, View, useWindowDimensions } from "react-native";
import { router, useFocusEffect, type Href } from "expo-router";
import { trackerRoute, type Tracker } from "../lib/trackers";
import type { Child } from "@/lib/models";
import { Icon, PressTarget, fonts, radii, tap, typeScale, useColors, type IconName } from "./ui";
import type { PastDay } from "./quick-time";
import { wordsLimit } from "../lib/text-limit";

/** How many tiles fit across at this text size: big ones two to a row, others three, and one each at the largest sizes. */
export const tilesPerRow = (fontScale: number, big?: boolean) => (fontScale >= 2 ? 1 : big || fontScale >= 1.3 ? 2 : 3);
const tileBasis = { 1: "100%", 2: "45%", 3: "30%" } as const;

/** A button in a grid of things to log. `big` is for the ones that are on; one that opens a screen has nothing to be open. */
export function LogTile({ icon, label, hint, big, open, onPress }: { icon: IconName; label: string; hint?: string; big?: boolean; open?: boolean; onPress: () => void }) {
  const c = useColors(), { fontScale, width } = useWindowDimensions();
  return <PressTarget accessibilityRole="button" accessibilityLabel={label} accessibilityHint={hint} accessibilityState={open === undefined ? undefined : { expanded: open }} onPress={onPress}
    style={{ flexGrow: 1, flexBasis: tileBasis[tilesPerRow(fontScale, big)], minWidth: 0, minHeight: big ? 76 : 64, paddingVertical: 8, paddingHorizontal: 4, borderRadius: radii.tile,
      alignItems: "center", justifyContent: "center", gap: 4, backgroundColor: c.surface, borderWidth: 2, borderColor: open ? c.accent : "transparent" }}>
    <Icon name={icon} size={big ? 24 : 20} color={c.accentText} />
    <Text key={fontScale} maxFontSizeMultiplier={wordsLimit(13, width)} style={{ fontFamily: fonts.semibold, fontSize: 13, lineHeight: 16, textAlign: "center", color: c.text }}>{label}</Text>
  </PressTarget>;
}
export const TrackerTile = ({ tracker, label = tracker.label, icon = tracker.icon, hint = tracker.detail, ...rest }: { tracker: Tracker; label?: string; icon?: IconName; hint?: string; big?: boolean; open?: boolean; onPress: () => void }) =>
  <LogTile icon={icon} label={label} hint={hint} {...rest} />;

/**
 * Opens a log form's sheet. A second tap while the first is still coming up would stack another on it, so it waits; back
 * on the page, it answers again. `replace` is for a sheet that takes the place of the one it's on.
 */
export function useOpenOnce() {
  const opening = useRef(0);
  useFocusEffect(useCallback(() => { opening.current = 0; }, []));
  return (to: Href, replace = false) => {
    if (Date.now() - opening.current < 1500) return;
    opening.current = Date.now();
    tap();
    if (replace) router.replace(to); else router.push(to);
  };
}

/** Trackers as tiles. A form opens in its own sheet over the page, so nothing here moves when it opens, saves or closes; any other goes where it goes. */
export function MoreLogs({ child, pastDay, shown, title = "More to log", big }: { child: Child; pastDay?: PastDay; shown: readonly Tracker[]; title?: string; big?: boolean }) {
  const c = useColors(), { fontScale, width } = useWindowDimensions(), open = useOpenOnce();
  if (!shown.length) return null;
  return <View style={{ gap: 8 }}>
    {!!title && <Text key={fontScale} maxFontSizeMultiplier={wordsLimit(14, width)} style={{ ...typeScale.footnote, fontFamily: fonts.semibold, color: c.muted }}>{title}</Text>}
    <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
      {shown.map((tracker) => <TrackerTile key={tracker.id} tracker={tracker} big={big} hint={tracker.opens === "panel" ? "Opens a short form" : undefined}
        onPress={() => { const to = trackerRoute(tracker, { child: child.id, day: pastDay?.key }); if (tracker.opens === "panel") open(to); else { tap(); router.push(to); } }} />)}
    </View>
  </View>;
}
