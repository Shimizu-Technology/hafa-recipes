import { useWindowDimensions } from "react-native";
import { useBaby } from "@/lib/context";
import { Chips } from "./ui";
import { assignmentLabel, everyBaby } from "../lib/spaces";
export { everyBaby };
/**
 * `only` is for a screen that's always about one baby: it names that baby, and "Everything" isn't offered. `chosen` is a page's
 * own choice that can be everyone's (null), with Everything offered. `onChoose` keeps a choice to this screen.
 */
export function ChildFilter({ scroll = false, only, chosen, onChoose }: { scroll?: boolean; only?: string; chosen?: string | null; onChoose?: (id: string) => void }) {
  const b = useBaby(), { fontScale } = useWindowDimensions(), boot = b.state.bootstrap!;
  // With one baby, "Everything" and her name show the same entries; the filter only helps with several.
  return boot.children.length > 1 ? (
    <Chips
      // At large text wrapped names can fill a screen before anything else shows.
      scroll={scroll || fontScale >= 1.3}
      value={only ?? (chosen !== undefined ? chosen ?? "" : b.state.selectedChild ?? "")}
      label="Baby"
      options={[
        ...(only ? [] : [{ label: "Everything", value: "" }]),
        // Twins, or two babies with one name, are told apart by their date, on the chip and to VoiceOver.
        ...boot.children.map((child) => ({ label: assignmentLabel(child, boot), value: child.id })),
      ]}
      onChange={(id) => { if (onChoose) onChoose(id); else void b.commit((s) => ({ ...s, selectedChild: id || null })); }}
    />
  ) : null;
}
