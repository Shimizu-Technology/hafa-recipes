import { router } from "expo-router";
import { View } from "react-native";
import { useBaby } from "@/lib/context";
import { summaryDoctor, type CallLine } from "../lib/contacts";
import { babyFeverCallLine, babyFeverCallSource, babyFeverCallTitle, babyFeverCallUrl } from "../lib/medical-wording";
import { babyLabel } from "../lib/spaces";
import { CallContact } from "./call-contact";
import { MedicalSource } from "./medical-source";
import { Button, Copy } from "./ui";

/**
 * After a fever is logged for a baby under 12 weeks (`feverCall`): AAP's line, the baby's doctor to call, and the source.
 * Without a saved number, Help has every number she has. Family-only; a clinician review is required before any public release.
 */
export function FeverCall({ childId }: { childId: string }) {
  const b = useBaby(), bootstrap = b.state.bootstrap, child = bootstrap?.children.find((one) => one.id === childId) ?? null,
    doctor = summaryDoctor(child, bootstrap),
    line: CallLine | null = child && doctor?.phone ? { key: `fever:${child.id}`, heading: `${babyLabel(child, bootstrap)}’s doctor`, contact: doctor } : null;
  return <View accessibilityRole="alert" style={{ gap: 8 }}>
    <Copy kind="heading">{babyFeverCallTitle}</Copy>
    <Copy kind="small">{babyFeverCallLine}</Copy>
    {line ? <CallContact line={line} /> : <Button secondary title="Open Help" onPress={() => router.push("/help")} />}
    <MedicalSource source={babyFeverCallSource} url={babyFeverCallUrl} />
  </View>;
}
