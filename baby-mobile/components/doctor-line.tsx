import { useEffect } from "react";
import { View } from "react-native";
import { useBaby } from "@/lib/context";
import { doctorLine, isStoolCall, openedKey, withOpened, type StoolCall } from "../lib/doctor-line";
import { spitUpCallLine, spitUpCallTitle, spitUpEmergency, spitUpErLine, spitUpErSource, spitUpFeedWarning, spitUpSource, stoolLines, stoolSource, stoolUrl, vomitingSource } from "../lib/medical-wording";
import type { SpitUpCall } from "../lib/spit-up";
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

/**
 * What blood, green or yellow, or a third forceful vomit in a day needs (`spitUpCall`), in the words of the alert its save
 * gives, with the source that says so. `childId` adds the baby's doctor to call beside Help. `whole` has the rest of when
 * to call too, for the entry's own page. Family-only; a clinician review is required before any public release.
 */
export function SpitUpLine({ line, childId, whole }: { /** None while she's only reading when to call. */ line: SpitUpCall | null; childId?: string | null; whole?: boolean }) {
  return <View accessibilityRole={line ? "alert" : undefined} style={{ gap: 8 }}>
    <Copy kind={whole && line ? "heading" : "label"}>{spitUpCallTitle}</Copy>
    {(!line || line === "bile") && <Copy kind="label">{spitUpErLine}</Copy>}
    <Copy kind="small">{spitUpCallLine}</Copy>
    {whole && <Copy kind="small">{spitUpFeedWarning}</Copy>}
    {whole && <Copy kind="small">{spitUpEmergency}</Copy>}
    {childId !== undefined && <DoctorDials childId={childId} withHelp />}
    {(!line || line === "bile") && <MedicalSource source="AAP HealthyChildren · Green spit-up" url={spitUpErSource} />}
    {(whole || line === "blood") && <MedicalSource source="AAP HealthyChildren · Spit-up" url={spitUpSource} />}
    {(whole || line !== "blood") && <MedicalSource source="AAP HealthyChildren · Vomiting" url={vomitingSource} />}
  </View>;
}

/** On the entry's own page, for as long as the entry says so (`doctorLine`). Once it's been here, Today's card for it is shorter. */
export function EntryDoctorLine({ record }: { record: BabyRecord }) {
  const b = useBaby(), line = doctorLine(record, b.state.bootstrap, b.records), key = line && openedKey(record, line);
  useEffect(() => {
    if (key && !b.state.doctorOpened?.includes(key)) void b.commit((state) => ({ ...state, doctorOpened: withOpened(state.doctorOpened, key) })).catch(() => undefined);
  }, [key]);
  if (!line) return null;
  return <Card>{line === "fever" ? <FeverCall childId={record.child_id!} /> : isStoolCall(line) ? <StoolLine line={line} childId={record.child_id} /> : <SpitUpLine whole line={line} childId={record.child_id} />}</Card>;
}
