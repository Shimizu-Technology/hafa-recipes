import type { ReactNode } from "react";
import { View, type PressableProps } from "react-native";
import { SavedThumb } from "@/components/saved-thumb";
import { Icon, PressTarget, useColors } from "@/components/ui";

/** A third of the row, square, with a hairline between tiles, as Photos lays them out. */
export const tileCell = { width: "33.333%", aspectRatio: 1, padding: 1 } as const;

/** The round tick in a tile's corner while she's choosing: filled when it's picked. Over the photo, so it moves nothing. */
export function Tick({ on }: { on: boolean }) {
  const c = useColors();
  return <View style={{ position: "absolute", top: 6, right: 6, width: 26, height: 26, borderRadius: 13, alignItems: "center", justifyContent: "center",
    backgroundColor: on ? c.addFill : "rgba(0,0,0,0.35)", borderWidth: 2, borderColor: "#fff" }}>
    {on && <Icon name="checkmark" size={16} color="#fff" />}
  </View>;
}

/**
 * One photo or paper in the album: a square, its picture filling it. `picked` shows the tick while choosing (undefined
 * when she isn't), `onToday` a small sun for one on Today, and `dim` one she can't choose right now.
 */
export function AlbumTile({ id, picked, onToday = false, dim = false, videoPoster, onKnown, onError, children, ...press }: Omit<PressableProps, "children" | "style"> & {
  id: string; picked?: boolean; onToday?: boolean; dim?: boolean; videoPoster?: boolean; onKnown?: () => void; onError?: () => void; children?: ReactNode }) {
  const c = useColors();
  return <View style={tileCell}>
    <PressTarget {...press} style={{ flex: 1, overflow: "hidden", backgroundColor: c.surface, opacity: dim ? 0.4 : 1 }}>
      <SavedThumb id={id} videoPoster={videoPoster} onKnown={onKnown} onError={onError} />
      {onToday && <View accessibilityElementsHidden importantForAccessibility="no-hide-descendants"
        style={{ position: "absolute", left: 6, bottom: 6, width: 22, height: 22, borderRadius: 11, alignItems: "center", justifyContent: "center", backgroundColor: "rgba(0,0,0,0.45)" }}>
        <Icon name="sunny" size={13} color="#fff" />
      </View>}
      {picked !== undefined && <Tick on={picked} />}
      {children}
    </PressTarget>
  </View>;
}
