import { Text, View, useWindowDimensions } from "react-native";
import { typeScale, useColors } from "./ui";

/**
 * One line of changing words that always holds the room of its longest wording, so a ticking countdown, or one that comes
 * and goes, never moves what's under it (UI-07). The room is unseen and unread; what shows sits over it.
 */
export function HeldLine({ text, room, tone, limit = 2 }: { text: string; room: string; tone?: "muted" | "accent"; limit?: number }) {
  const c = useColors(), { fontScale } = useWindowDimensions(),
    style = { ...typeScale.footnote, fontVariant: ["tabular-nums" as const] };
  return <View>
    <Text key={`r:${fontScale}`} accessibilityElementsHidden importantForAccessibility="no-hide-descendants" maxFontSizeMultiplier={limit} style={{ ...style, opacity: 0 }}>{room}</Text>
    <Text key={`t:${fontScale}`} maxFontSizeMultiplier={limit} style={{ ...style, color: tone === "accent" ? c.accentText : tone === "muted" ? c.muted : c.text, position: "absolute", top: 0, left: 0, right: 0 }}>{text}</Text>
  </View>;
}
