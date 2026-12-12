import { View } from "react-native";
import { positionWords, strengthWords, type Position, type Strength } from "../lib/contractions";
import { Chips, Copy } from "@/components/ui";

const strengths = (Object.keys(strengthWords) as Strength[]).map((value) => ({ value, label: strengthWords[value] }));
const positions = (Object.keys(positionWords) as Position[]).map((value) => ({ value, label: positionWords[value] }));
/** A line kept for its room while it has nothing to say: unseen, untouchable, and skipped by VoiceOver. */
const unseen = (hidden: boolean) => hidden
  ? { accessibilityElementsHidden: true, importantForAccessibility: "no-hide-descendants" as const, pointerEvents: "none" as const, style: { opacity: 0 } }
  : {};

/**
 * Her own notes on a contraction, both optional: how strong it felt, and whether she was up and moving or lying down.
 * One tap sets one; tapping the chosen one again clears it. Nothing here is required, and nothing reads what she picks:
 * it's shown back to her and the care team as she said it. Either row can be kept unseen in its room (`strengthShown`,
 * `positionShown`), so showing it later moves nothing (UI-07).
 */
export function ContractionNotes({ strength, position, onStrength, onPosition, strengthShown = true, positionShown = true }: {
  strength?: Strength | null; position?: Position | null; onStrength: (value: Strength | null) => void; onPosition: (value: Position | null) => void;
  strengthShown?: boolean; positionShown?: boolean;
}) {
  return <View style={{ gap: 8 }}>
    <View {...unseen(!strengthShown)}>
      <View style={{ gap: 4 }}>
        <Copy kind="small" tone="muted" limit={1.5}>How strong?</Copy>
        <Chips label="How strong" limit={1.5} options={strengths} value={strength ?? ""} disabled={!strengthShown}
          onChange={(value) => onStrength(value === strength ? null : value as Strength)} />
      </View>
    </View>
    <View {...unseen(!positionShown)}>
      <Chips label="Where you were" limit={1.5} options={positions} value={position ?? ""} disabled={!positionShown}
        onChange={(value) => onPosition(value === position ? null : value as Position)} />
    </View>
  </View>;
}
