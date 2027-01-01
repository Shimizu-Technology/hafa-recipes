import { useEffect } from "react";
import { View } from "react-native";
import { useBaby } from "@/lib/context";
import { doctorLine, openedKey, withOpened, type StoolCall } from "../lib/doctor-line";
import { stoolLines, stoolSource, stoolUrl } from "../lib/medical-wording";
import type { BabyRecord } from "../lib/models";
import { DoctorDials, FeverCall } from "./fever-call";
import { MedicalSource } from "./medical-source";
import { Card, Copy } from "./ui";

/**
 * What a white, red or late black poop needs, naming the colour logged, with its source (`stoolCall`). `childId` adds the
 * baby's doctor to call beside Help, or Help alone for an entry with no baby (null) or no number saved. Family-only; a
 * clinician review is required before any public release.
 */
export function StoolLine({ line, childId, compact }: { line: StoolCall; childId?: string | null; /** In the quick log, where every line covers the page. */ compact?: boolean }) {
  return <View accessibilityRole="alert" style={{ gap: compact && childId === undefined ? 0 : 8 }}>
    <Copy kind={compact ? "small" : "label"}>{stoolLines[line]}</Copy>
    {childId !== undefined && <DoctorDials childId={childId} withHelp />}
    <MedicalSource source={stoolSource} url={stoolUrl} />
  </View>;
}

/** On the entry's own page, for as long as the entry says so (`doctorLine`). Once it's been here, Today's card for it is shorter. */
export function EntryDoctorLine({ record }: { record: BabyRecord }) {
  const b = useBaby(), line = doctorLine(record, b.state.bootstrap), key = line && openedKey(record, line);
  useEffect(() => {
    if (key && !b.state.doctorOpened?.includes(key)) void b.commit((state) => ({ ...state, doctorOpened: withOpened(state.doctorOpened, key) })).catch(() => undefined);
  }, [key]);
  if (!line) return null;
  return <Card>{line === "fever" ? <FeverCall childId={record.child_id!} /> : <StoolLine line={line} childId={record.child_id} />}</Card>;
}
