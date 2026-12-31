import { View } from "react-native";
import { useBaby } from "@/lib/context";
import { doctorLine } from "../lib/doctor-line";
import { stoolLine, stoolSource, stoolUrl } from "../lib/medical-wording";
import type { BabyRecord } from "../lib/models";
import { DoctorDials, FeverCall } from "./fever-call";
import { MedicalSource } from "./medical-source";
import { Card, Copy } from "./ui";

/**
 * Help's line about white, grey, pale or bloody poop, word for word and with its source, for a diaper logged that way
 * (`stoolCall`). `childId` adds the baby's doctor to call, or Help for an entry with no baby (null). Family-only; a clinician review is required before any public release.
 */
export function StoolLine({ childId, compact }: { childId?: string | null; /** In the quick log's dock, where every line covers the page. */ compact?: boolean }) {
  return <View accessibilityRole="alert" style={{ gap: compact ? 0 : 8 }}>
    <Copy kind={compact ? "small" : "label"}>{stoolLine}</Copy>
    {childId !== undefined && <DoctorDials childId={childId} />}
    <MedicalSource source={stoolSource} url={stoolUrl} />
  </View>;
}

/** On the entry's own page, for as long as the entry says so (`doctorLine`). */
export function EntryDoctorLine({ record }: { record: BabyRecord }) {
  const b = useBaby(), line = doctorLine(record, b.state.bootstrap);
  if (!line) return null;
  return <Card>{line === "fever" && record.child_id ? <FeverCall childId={record.child_id} /> : <StoolLine childId={record.child_id} />}</Card>;
}
