import { useState } from "react";
import { View, useWindowDimensions } from "react-native";
import { router } from "expo-router";
import { useBaby } from "@/lib/context";
import type { BabyRecord } from "@/lib/models";
import { profileToday } from "@/lib/timing";
import { dayKey } from "@/lib/tracker";
import { checkupZone, visitDayOf, visitParts, visitStage, type Visit, type VisitPart, type VisitStage } from "@/lib/visits";
import { ActionSheet } from "./detail-chrome";
import { Button, Copy, Notice, type IconName } from "./ui";
import { useVisitPapers } from "./visit-papers";

const buttons: Record<VisitPart, { title: string; icon: IconName }> = {
  numbers: { title: "Measurements", icon: "trending-up-outline" },
  shots: { title: "Shots", icon: "medkit-outline" },
  said: { title: "What they said", icon: "chatbubble-ellipses-outline" },
  paper: { title: "Photo of a paper", icon: "camera-outline" },
};

/** One of the visit's sheets, for the date the page was opened by (`at`), which the sheet shows as the page does. */
export const openVisitSheet = (part: Exclude<VisitPart, "paper">, visit: Visit, at?: string) =>
  router.push({ pathname: "/visit/[part]", params: { part, id: visit.id, ...(at ? { at } : {}) } });

/** One line over the grid saying what it's for now. Always there, so the day coming changes its words and moves nothing. */
const stageLine = (stage: VisitStage, ahead: boolean, measurementsWait: boolean, parts: readonly VisitPart[]) =>
  measurementsWait ? ahead ? "Weight, length, head circumference and shots open on the visit day." : "Measurements open on the visit day. You can log shots now."
    : ahead ? "Measurements are open. Shots follow your profile’s time zone."
    : stage === "after" ? "Add anything you missed. You can also review or edit saved details."
      : parts.includes("shots") ? "At the visit, save weight, length, head circumference and shots as they happen."
        : parts.includes("numbers") ? "Save your measurements, what they said or a photo of a paper."
          : "At the visit, save what they said or a photo of a paper.";

/**
 * The visit's buttons in the order things happen at one, as a fixed grid: two across, or one under another on narrow screens or at large
 * text. Which ones show depends on whom the visit is for, never on what's saved, so a save never moves them; what's
 * saved is listed below. A baby's checkup still to come shows Measurements and Shots in their place, turned off, and
 * the line over the grid says they open on the visit day, so she can see what's coming and nothing moves when it does.
 * Her own visit has her Numbers, on her phone only. Photo of a paper opens the camera; without a photo from it, photos
 * and files are offered. A caregiver gets none.
 */
export function VisitActions({ visit, event, at }: { visit: Visit; event: BabyRecord; at?: string }) {
  const b = useBaby(), { width, fontScale } = useWindowDimensions(), [sheet, setSheet] = useState(false), papers = useVisitPapers(event),
    timeZone = b.state.bootstrap?.profile.timezone ?? "", now = new Date(), today = dayKey(profileToday(now, checkupZone(visit.data, timeZone))),
    when = visit.occurred_at ?? at, day = when ? visitDayOf(when, visit.data, timeZone) : today, stage = visitStage(day, today),
    { ahead, parts } = visitParts(b.state.bootstrap?.children ?? [], visit, day, today, b.owner),
    measurementsWait = !!visit.child_id && day > visitDayOf(now.toISOString(), visit.data, timeZone),
    // Allow for gutters and gap (42), then padding, icon and gap (68 per button).
    // Measurements needs about 130 points at the default text size.
    stacked = fontScale >= 1.5 || width < 42 + 2 * (68 + 130 * fontScale);
  if (papers.caregiver) return null;
  // Turned off until the visit day, still in sight: a checkup's numbers and shots come from the checkup.
  const waits = (part: VisitPart) => part === "shots" ? ahead : part === "numbers" && measurementsWait;
  const row = (pair: VisitPart[]) => <View style={{ flexDirection: stacked ? "column" : "row", gap: 10 }}>
    {pair.map((part) => <View key={part} style={stacked ? undefined : { flex: 1 }}>
      <Button secondary size="lg" icon={buttons[part].icon} title={buttons[part].title} busy={part === "paper" && papers.busy} disabled={waits(part)}
        accessibilityLabel={waits(part) ? `${buttons[part].title}, opens on the visit day` : undefined}
        onPress={() => part === "paper" ? papers.add("camera", undefined, () => setSheet(true)) : openVisitSheet(part, visit, at)} />
    </View>)}
  </View>;
  return <View style={{ gap: 10 }}>
    <Copy kind="small" tone="muted" limit={2}>{stageLine(stage, ahead, measurementsWait, parts)}</Copy>
    {[parts.slice(0, 2), parts.slice(2)].filter((pair) => pair.length).map((pair) => <View key={pair.join()}>{row(pair)}</View>)}
    {/* Under the grid, so no button moves when it shows or goes. */}
    {!!papers.error && <Notice error>{papers.error}</Notice>}
    <ActionSheet visible={sheet} title="Add a paper" message="A summary, handout or the vaccine card. It goes with this visit." onClose={() => setSheet(false)} actions={[
      { title: "Choose from photos", icon: "images-outline", onPress: () => papers.add("photo") },
      { title: "Choose a file", icon: "document-outline", detail: "A PDF from the clinic", onPress: () => papers.add("document") },
    ]} />
  </View>;
}
