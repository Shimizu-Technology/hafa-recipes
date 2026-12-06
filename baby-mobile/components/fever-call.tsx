import { router } from "expo-router";
import { View } from "react-native";
import { useBaby } from "@/lib/context";
import { feverCallLines } from "../lib/contacts";
import { babyFeverCallLine, babyFeverCallSource, babyFeverCallTitle, babyFeverCallUrl } from "../lib/medical-wording";
import type { Bootstrap } from "../lib/models";
import { CallContact } from "./call-contact";
import { MedicalSource } from "./medical-source";
import { Button, Copy } from "./ui";

/**
 * After a fever is logged for a baby under 12 weeks (`feverCall`): AAP's line, the baby's doctor to call (or the people to
 * call, `feverCallLines`), and the source. Family-only; a clinician review is required before any public release.
 */
export function FeverCall({ childId }: { childId: string }) {
  const b = useBaby(), bootstrap: Bootstrap | null | undefined = b.state.bootstrap, lines = feverCallLines(bootstrap?.children.find((one) => one.id === childId), bootstrap);
  return <View accessibilityRole="alert" style={{ gap: 8 }}>
    <Copy kind="heading">{babyFeverCallTitle}</Copy>
    <Copy kind="small">{babyFeverCallLine}</Copy>
    {lines.length ? lines.map((line) => <CallContact key={line.key} line={line} />) : <Button secondary title="Open Help" onPress={() => router.push("/help")} />}
    <MedicalSource source={babyFeverCallSource} url={babyFeverCallUrl} />
  </View>;
}
