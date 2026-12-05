import { router } from "expo-router";
import { View } from "react-native";
import { useBaby } from "@/lib/context";
import { dialUrl, type CallLine } from "../lib/contacts";
import { babyLabel } from "../lib/spaces";
import { babyFeverCallLine, babyFeverCallSource, babyFeverCallTitle, babyFeverCallUrl } from "../lib/medical-wording";
import type { Bootstrap, Child } from "../lib/models";
import { CallContact } from "./call-contact";
import { MedicalSource } from "./medical-source";
import { Button, Copy } from "./ui";

/**
 * The one number the fever line calls: the doctor of the baby the reading belongs to, and never the parent's own. The
 * reading already qualified on the family's calendar (`feverCall`), so nothing here asks the phone's clock whether the
 * baby is born. Help has every number when the baby has none saved. After-hours first goes here once #875's contacts land.
 */
export function feverCallNumber(child: Pick<Child, "name" | "space_id" | "details"> | null | undefined, bootstrap: Parameters<typeof babyLabel>[1]): CallLine | null {
  // Built from this baby's own contact, not Help's list, which merges babies who share a number under one name.
  const doctor = child?.details?.doctor;
  return child && doctor?.phone && dialUrl(doctor.phone) ? { key: "baby-fever", heading: `${babyLabel(child, bootstrap)}’s doctor`, contact: doctor } : null;
}

/**
 * After a fever is logged for a baby under 12 weeks (`feverCall`): AAP's line, the baby's doctor to call, and the source.
 * Family-only; a clinician review is required before any public release.
 */
export function FeverCall({ childId }: { childId: string }) {
  const b = useBaby(), bootstrap: Bootstrap | null | undefined = b.state.bootstrap, line = feverCallNumber(bootstrap?.children.find((one) => one.id === childId), bootstrap);
  return <View accessibilityRole="alert" style={{ gap: 8 }}>
    <Copy kind="heading">{babyFeverCallTitle}</Copy>
    <Copy kind="small">{babyFeverCallLine}</Copy>
    {line ? <CallContact line={line} /> : <Button secondary title="Open Help" onPress={() => router.push("/help")} />}
    <MedicalSource source={babyFeverCallSource} url={babyFeverCallUrl} />
  </View>;
}
