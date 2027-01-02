import { useEffect, useRef } from "react";
import { ScrollView, View } from "react-native";
import { router, useLocalSearchParams, useNavigation } from "expo-router";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useBaby } from "@/lib/context";
import { occurrenceAt } from "@/lib/events";
import { OverPage, onceOnTop } from "../../components/over-page";
import { HelpButton } from "@/components/tab-stack";
import { Copy, Notice, TopBar, space, useColors } from "@/components/ui";
import { keyboardGone, useArrived } from "../../components/form-sheet";
import { VisitMeasurements } from "@/components/visit-measurements";
import { VisitNumbers } from "@/components/visit-numbers";
import { VisitShots } from "@/components/visit-shots";
import { VisitQuestions, VisitSaid } from "@/components/visit-sections";
import { useCoversToasts } from "../../lib/bottom-overlay";

const titles = { numbers: "Measurements", shots: "Shots", said: "What they said", question: "Questions for the doctor" } as const;

/**
 * One of a visit's buttons, or Today's questions row, in a sheet over its page (`/visit/shots?id=…&at=…`), so the page never moves. Save
 * closes it, and a toast offers Undo. What she's typed and not saved stays for the next time she opens it, so a swipe
 * down loses nothing. A caregiver, or a visit this phone doesn't hold, gets a line and nothing to save.
 */
export default function VisitSheet() {
  const { part, id, at } = useLocalSearchParams<{ part: keyof typeof titles; id: string; at?: string }>(),
    b = useBaby(), c = useColors(), insets = useSafeAreaInsets(), navigation = useNavigation(), arrived = useArrived(), closing = useRef(false),
    /** Gone, by its own close, a swipe or back: a save still finishing then never navigates for it. */
    removed = useRef(false),
    event = b.records.find((row) => row.id === id && row.kind === "event"),
    caregiver = b.state.bootstrap?.spaces?.find((one) => one.id === event?.space_id)?.role === "caregiver",
    // The date the page shows, rebuilt from the one it was opened by (`at`), as the page does: a date of a series moved
    // or made all day saves on its own day.
    shown = event && occurrenceAt(event, at),
    visit = event && shown && { ...event, occurred_at: shown.occurrence_start, data: { ...event.data, all_day: shown.all_day } };
  useCoversToasts();
  useEffect(() => navigation.addListener("beforeRemove", () => { removed.current = true; }), [navigation]);
  useEffect(() => () => { removed.current = true; }, []);
  /** Once, after the keyboard has gone; `then` runs with the page back, as a push from inside the sheet never draws (iOS 18.5). */
  const leave = (then?: () => void) => {
    if (closing.current || removed.current) return;
    closing.current = true;
    void keyboardGone().then(() => onceOnTop(navigation as never, () => {
      if (removed.current) return;
      removed.current = true;
      if (navigation.canGoBack()) navigation.goBack(); else router.replace("/(tabs)/(today)");
      then?.();
    }));
  };
  return <OverPage.Provider value><View collapsable={false} style={{ flex: 1, backgroundColor: c.background }}>
    <View style={{ paddingTop: space.md }}><TopBar back={false} close help={<HelpButton />} onClose={() => leave()} /></View>
    <ScrollView automaticallyAdjustKeyboardInsets keyboardShouldPersistTaps="handled" keyboardDismissMode="interactive"
      contentContainerStyle={{ paddingHorizontal: space.gutter, paddingTop: space.header, paddingBottom: space.section + insets.bottom, gap: space.md, width: "100%", maxWidth: 720, alignSelf: "center" }}>
      <Copy kind="title">{titles[part] ?? "Visit"}</Copy>
      {!visit || caregiver || !titles[part] ? <Notice>This can’t be added to this visit from here. Nothing has changed.</Notice>
        // A baby's visit takes the baby's measurements; a parent's, her own weight and blood pressure.
        : part === "numbers" ? visit.child_id ? <VisitMeasurements visit={visit} at={at} adding onSaved={() => leave()} /> : <VisitNumbers visit={visit} at={at} adding arrived={arrived} onSaved={() => leave()} />
        : part === "shots" ? <VisitShots visit={visit} at={at} adding arrived={arrived} onSaved={() => leave()} />
        : part === "question" ? <VisitQuestions visit={visit} arrived={arrived} onSaved={() => leave()} open={(go) => leave(go)} />
        : <VisitSaid visit={visit} onSaved={() => leave()} open={(go) => leave(go)} />}
    </ScrollView>
  </View></OverPage.Provider>;
}
