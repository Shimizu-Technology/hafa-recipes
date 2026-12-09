import { useRef } from "react";
import { ScrollView, View } from "react-native";
import { router, useLocalSearchParams, useNavigation } from "expo-router";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useBaby } from "@/lib/context";
import { Copy, Notice, TopBar, space, useColors } from "@/components/ui";
import { keyboardGone, useArrived } from "../../components/form-sheet";
import { VisitMeasurements } from "@/components/visit-measurements";
import { VisitShots } from "@/components/visit-shots";
import { VisitSaid } from "@/components/visit-sections";

const titles = { numbers: "Numbers", shots: "Shots", said: "What they said" } as const;

/**
 * One of a visit's buttons, in a sheet over its page (`/visit/shots?id=…&at=…&on=…`), so the page never moves. Save
 * closes it, and a toast offers Undo. What she's typed and not saved stays for the next time she opens it, so a swipe
 * down loses nothing. A caregiver, or a visit this phone doesn't hold, gets a line and nothing to save.
 */
export default function VisitSheet() {
  const { part, id, at, on } = useLocalSearchParams<{ part: keyof typeof titles; id: string; at?: string; on?: string }>(),
    b = useBaby(), c = useColors(), insets = useSafeAreaInsets(), navigation = useNavigation(), arrived = useArrived(), closing = useRef(false),
    event = b.records.find((row) => row.id === id && row.kind === "event"),
    caregiver = b.state.bootstrap?.spaces?.find((one) => one.id === event?.space_id)?.role === "caregiver",
    visit = event && { ...event, occurred_at: on ?? event.occurred_at };
  /** Once, after the keyboard has gone; `then` runs with the page back, as a push from inside the sheet never draws (iOS 18.5). */
  const leave = (then?: () => void) => {
    if (closing.current) return;
    closing.current = true;
    void keyboardGone().then(() => { if (navigation.canGoBack()) navigation.goBack(); else router.back(); then?.(); });
  };
  return <View collapsable={false} style={{ flex: 1, backgroundColor: c.background }}>
    <View style={{ paddingTop: space.md }}><TopBar back={false} close onClose={() => leave()} /></View>
    <ScrollView automaticallyAdjustKeyboardInsets keyboardShouldPersistTaps="handled" keyboardDismissMode="interactive"
      contentContainerStyle={{ paddingHorizontal: space.gutter, paddingTop: space.header, paddingBottom: space.section + insets.bottom, gap: space.md, width: "100%", maxWidth: 720, alignSelf: "center" }}>
      <Copy kind="title">{titles[part] ?? "Visit"}</Copy>
      {!visit || caregiver || !titles[part] ? <Notice>This can’t be added to this visit from here. Nothing has changed.</Notice>
        : part === "numbers" ? <VisitMeasurements visit={visit} at={at} adding onSaved={() => leave()} />
        : part === "shots" ? <VisitShots visit={visit} at={at} adding arrived={arrived} onSaved={() => leave()} />
        : <VisitSaid visit={visit} onSaved={() => leave()} open={(go) => leave(go)} />}
    </ScrollView>
  </View>;
}
