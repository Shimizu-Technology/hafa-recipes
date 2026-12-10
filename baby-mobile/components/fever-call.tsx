import { router } from "expo-router";
import { Linking, View, useWindowDimensions } from "react-native";
import { useBaby } from "@/lib/context";
import { dialUrl, feverCallNumber } from "../lib/contacts";
import { babyFeverCallLine, babyFeverCallSource, babyFeverCallTitle, babyFeverCallUrl } from "../lib/medical-wording";
import type { Bootstrap } from "../lib/models";
import { MedicalSource } from "./medical-source";
import { Button, Copy, useToast } from "./ui";

/**
 * After a fever is logged for a baby under 12 weeks (`feverCall`): AAP's line, the baby's doctor to call, after hours
 * first when there's a number for it (#893), and the source. Family-only; a clinician review is required before any public release.
 */
export function FeverCall({ childId }: { childId: string }) {
  const b = useBaby(), toast = useToast(), { fontScale } = useWindowDimensions(), bootstrap: Bootstrap | null | undefined = b.state.bootstrap,
    line = feverCallNumber(bootstrap?.children.find((one) => one.id === childId), bootstrap),
    // At the largest sizes a number in the button breaks mid-digits, so it goes under the button, as Help's do.
    apart = fontScale >= 2;
  return <View accessibilityRole="alert" style={{ gap: 8 }}>
    <Copy kind="heading">{babyFeverCallTitle}</Copy>
    <Copy kind="small">{babyFeverCallLine}</Copy>
    {line ? <>
      <Copy kind="label">{line.heading}</Copy>
      {line.dials.map(({ label, phone }) => <View key={label} style={{ gap: 4 }}>
        <Button numeric secondary title={apart ? (label.includes("\n") ? label.split("\n")[0] : "Call") : label} accessibilityLabel={label.replace("\n", ", ")}
          onPress={() => void Linking.openURL(dialUrl(phone)!).catch(() => toast(`This device couldn’t do that. The number is ${phone}.`))} />
        {apart && <Copy numeric kind="small" tone="muted">{phone}</Copy>}
      </View>)}
    </> : <Button secondary title="Open Help" onPress={() => router.push("/help")} />}
    <MedicalSource source={babyFeverCallSource} url={babyFeverCallUrl} />
  </View>;
}
