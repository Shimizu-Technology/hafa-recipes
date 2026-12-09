import { useState } from "react";
import { View, useWindowDimensions } from "react-native";
import { router } from "expo-router";
import { useBaby } from "@/lib/context";
import type { BabyRecord } from "@/lib/models";
import { profileToday } from "@/lib/timing";
import { dayKey } from "@/lib/tracker";
import { visitDayOf, visitParts, type Visit, type VisitPart } from "@/lib/visits";
import { ActionSheet } from "./detail-chrome";
import { Button, Copy, Notice, type IconName } from "./ui";
import { useVisitPapers } from "./visit-papers";

const buttons: Record<VisitPart, { title: string; icon: IconName }> = {
  numbers: { title: "Numbers", icon: "trending-up-outline" },
  shots: { title: "Shots", icon: "medkit-outline" },
  said: { title: "What they said", icon: "chatbubble-ellipses-outline" },
  paper: { title: "Photo of a paper", icon: "camera-outline" },
};

/** One of the visit's sheets, for the date shown (`on`), coming back to the date it was opened from (`at`). */
export const openVisitSheet = (part: Exclude<VisitPart, "paper">, visit: Visit, at?: string) =>
  router.push({ pathname: "/visit/[part]", params: { part, id: visit.id, ...(at ? { at } : {}), ...(visit.occurred_at ? { on: visit.occurred_at } : {}) } });

/**
 * The visit's buttons in the order things happen at one, as a fixed grid: two across, or one under another at large
 * text. Which ones show depends on whom the visit is for, never on what's saved, so a save never moves them; what's
 * saved is listed below. A baby's checkup still to come says when they open, in the grid's place and at its height.
 * Photo of a paper opens the camera; without a photo from it, photos and files are offered. A caregiver gets none.
 */
export function VisitActions({ visit, event, at }: { visit: Visit; event: BabyRecord; at?: string }) {
  const b = useBaby(), { fontScale } = useWindowDimensions(), [sheet, setSheet] = useState(false), papers = useVisitPapers(event),
    timeZone = b.state.bootstrap?.profile.timezone ?? "", today = dayKey(profileToday(new Date(), timeZone)),
    when = visit.occurred_at ?? at, { ahead, parts } = visitParts(b.state.bootstrap?.children ?? [], visit, when ? visitDayOf(when, visit.data, timeZone) : today, today),
    stacked = fontScale >= 1.5;
  if (papers.caregiver) return null;
  const grid = <View style={{ gap: 10 }}>
    {[parts.slice(0, 2), parts.slice(2)].filter((pair) => pair.length).map((pair) => <View key={pair.join()} style={{ flexDirection: stacked ? "column" : "row", gap: 10 }}>
      {pair.map((part) => <View key={part} style={stacked ? undefined : { flex: 1 }}>
        <Button secondary size="lg" icon={buttons[part].icon} title={buttons[part].title} busy={part === "paper" && papers.busy}
          onPress={() => part === "paper" ? papers.add("camera", undefined, () => setSheet(true)) : openVisitSheet(part, visit, at)} />
      </View>)}
    </View>)}
  </View>;
  return <View style={{ gap: 10 }}>
    {/* A visit still to come keeps the grid's room unseen, with its line over it, so the day it opens nothing moves. */}
    <View>
      <View accessibilityElementsHidden={ahead} importantForAccessibility={ahead ? "no-hide-descendants" : "auto"} pointerEvents={ahead ? "none" : "auto"} style={{ opacity: ahead ? 0 : 1 }}>{grid}</View>
      <View pointerEvents="none" style={{ position: "absolute", top: 0, left: 0, right: 0, bottom: 0, justifyContent: "center" }}>
        {ahead && <Copy kind="small" tone="muted">Measurements and shots open on the day of the visit.</Copy>}
      </View>
    </View>
    {/* Under the grid, so no button moves when it shows or goes. */}
    {!!papers.error && <Notice error>{papers.error}</Notice>}
    <ActionSheet visible={sheet} title="Add a paper" message="A summary, handout or the vaccine card. It goes with this visit." onClose={() => setSheet(false)} actions={[
      { title: "Choose from photos", icon: "images-outline", onPress: () => papers.add("photo") },
      { title: "Choose a file", icon: "document-outline", detail: "A PDF from the clinic", onPress: () => papers.add("document") },
    ]} />
  </View>;
}
