import { Linking, View, useWindowDimensions } from "react-native";
import { useBaby } from "@/lib/context";
import { dialUrl, feverCallNumber } from "../lib/contacts";
import { babyFeverCallLine, babyFeverCallSource, babyFeverCallTitle, babyFeverCallUrl } from "../lib/medical-wording";
import type { Bootstrap } from "../lib/models";
import { MedicalSource } from "./medical-source";
import { useOpenHelp } from "./over-page";
import { Button, Copy, useToast } from "./ui";

/**
 * The doctor of the baby an entry belongs to: after hours first when there's a number for it (#893). Help when none is
 * saved, and beside the numbers `withHelp`.
 */
export function DoctorDials({ childId, withHelp }: { childId: string | null; withHelp?: boolean }) {
  const b = useBaby(), openHelp = useOpenHelp(), toast = useToast(), { fontScale } = useWindowDimensions(), bootstrap: Bootstrap | null | undefined = b.state.bootstrap,
    line = feverCallNumber(bootstrap?.children.find((one) => one.id === childId), bootstrap),
    // At the largest sizes a number in the button breaks mid-digits, so it goes under the button, as Help's do.
    apart = fontScale >= 2,
    // Beside Help the button's own words say whose doctor it is, unless there's another baby or, with the number under it, no name.
    says = !withHelp || (bootstrap?.children.length ?? 0) > 1 || (apart && !line?.dials.some(({ label }) => label.includes("\n"))), help = <Button secondary title="Open Help" onPress={openHelp} />;
  if (!line) return help;
  const dials = line.dials.map(({ label, phone }) => <View key={label} style={{ gap: 4, ...(withHelp && fontScale < 1.3 ? { flexGrow: 1, flexBasis: "45%" } : {}) }}>
      <Button numeric secondary title={apart ? (label.includes("\n") ? label.split("\n")[0] : "Call") : label} accessibilityLabel={label.replace("\n", ", ")}
        onPress={() => void Linking.openURL(dialUrl(phone)!).catch(() => toast(`This device couldn’t do that. The number is ${phone}.`))} />
      {apart && <Copy numeric kind="small" tone="muted">{phone}</Copy>}
    </View>);
  // Two across, or one under the other once the words need the width.
  return <>
    {says && <Copy kind="label">{line.heading}</Copy>}
    {withHelp ? <View style={fontScale >= 1.3 ? { gap: 8 } : { flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
      {dials}
      <View style={fontScale < 1.3 ? { flexGrow: 1, flexBasis: "35%", justifyContent: "center" } : undefined}>{help}</View>
    </View> : dials}
  </>;
}

/**
 * A fever logged for a baby under 12 weeks (`feverCall`): AAP's line, the baby's doctor to call, and the source.
 * Family-only; a clinician review is required before any public release.
 */
export function FeverCall({ childId }: { childId: string }) {
  return <View accessibilityRole="alert" style={{ gap: 8 }}>
    <Copy kind="heading">{babyFeverCallTitle}</Copy>
    <Copy kind="small">{babyFeverCallLine}</Copy>
    <DoctorDials childId={childId} />
    <MedicalSource source={babyFeverCallSource} url={babyFeverCallUrl} />
  </View>;
}
