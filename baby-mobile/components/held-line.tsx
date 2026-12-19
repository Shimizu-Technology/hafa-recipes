import { Text, View, useWindowDimensions, type TextStyle } from "react-native";
import { typeScale, useColors } from "./ui";

/**
 * One line of changing words that always holds the room of its longest wording, so a ticking countdown, or one that comes
 * and goes, never moves what's under it (UI-07). The room is unseen and unread; what shows sits over it.
 */
export function HeldLine({ text, room, tone, limit = 2, style: look }: { text: string; room: string; tone?: "muted" | "accent"; limit?: number;
  /** In place of the footnote type, for a line that isn't one (the bottle's size between its steps). */
  style?: TextStyle }) {
  const c = useColors(), { fontScale } = useWindowDimensions(),
    style: TextStyle = { ...typeScale.footnote, fontVariant: ["tabular-nums" as const], ...look };
  return <View>
    <Text key={`r:${fontScale}`} accessibilityElementsHidden importantForAccessibility="no-hide-descendants" maxFontSizeMultiplier={limit} style={{ ...style, opacity: 0 }}>{room}</Text>
    {/* Empty, there's nothing to read: VoiceOver skips it rather than stopping on a blank line. */}
    <Text key={`t:${fontScale}`} accessibilityElementsHidden={!text} importantForAccessibility={text ? "auto" : "no-hide-descendants"} maxFontSizeMultiplier={limit} style={{ ...style, color: tone === "accent" ? c.accentText : tone === "muted" ? c.muted : c.text, position: "absolute", top: 0, left: 0, right: 0 }}>{text}</Text>
  </View>;
}
