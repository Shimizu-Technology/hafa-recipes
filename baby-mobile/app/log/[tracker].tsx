import { useEffect, useRef, useState } from "react";
import { router, useLocalSearchParams, useNavigation } from "expo-router";
import { ScrollView, View } from "react-native";
import { TopBar, space, useColors, useToast } from "@/components/ui";
import { useMinuteClock } from "@/components/care-glance";
import { useLogFlow, type Saved } from "@/components/quick-log";
import { PanelArrived, SavedLog, TrackerPanel } from "@/components/tracker-panel";
import { useBaby } from "@/lib/context";
import { messageFor } from "@/lib/models";
import { profileToday, timingChild } from "@/lib/timing";
import { trackerById } from "../../lib/trackers";
import { readingFever } from "../../lib/fever-call";

/** She lands back on the page exactly where she left it, with Undo in the toast that outlives the sheet. */
const close = () => (router.canGoBack() ? router.back() : router.replace("/(tabs)/(today)"));

/** False until the sheet has stopped moving, or a moment more if the transition doesn't say. */
function useArrived() {
  const navigation = useNavigation(), [arrived, setArrived] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setArrived(true), 1200);
    const off = navigation.addListener("transitionEnd" as never, () => { clearTimeout(timer); setArrived(true); });
    return () => { clearTimeout(timer); off(); };
  }, []);
  return arrived;
}

/**
 * One tracker's form in a sheet over the page (`/log/vitamins?child=…`). The page underneath never moves: Save closes the
 * sheet and a toast offers Undo. A baby's fever reading keeps it open, so the line to call the doctor is in front of her.
 */
export default function LogSheet() {
  const { tracker: id, child: childId } = useLocalSearchParams<{ tracker: string; child?: string }>(),
    b = useBaby(), c = useColors(), toast = useToast(), now = useMinuteClock(), arrived = useArrived(),
    // What the account holds now, for a save that finishes after it changed.
    latest = useRef(b),
    tracker = trackerById(id ?? ""),
    child = b.state.bootstrap!.children.find((one) => one.id === childId) ?? timingChild(b.state, profileToday(now, b.state.bootstrap!.profile.timezone)),
    afterSave = (saved: Saved, current: boolean) => {
      // Decided when the save finishes, from the baby as they are then, the same way the saved row decides it.
      if (current && readingFever(saved, latest.current.state)) return flow.setSaved(saved);
      toast(`Saved: ${saved.label}`, { label: "Undo", until: saved.until, held: !!saved.held?.length, onPress: async () => {
        try { await saved.undo?.(); toast("Undone."); } catch (e) { toast(messageFor(e)); }
      } });
      if (current) close();
    },
    flow = useLogFlow<string>(undefined, afterSave);
  latest.current = b;
  const missing = !tracker || tracker.opens !== "panel" || !child;
  useEffect(() => { if (missing) close(); }, [missing]);
  if (missing) return null;
  return <View collapsable={false} style={{ flex: 1, backgroundColor: c.background }}>
    <TopBar back={false} close />
    <ScrollView automaticallyAdjustKeyboardInsets keyboardShouldPersistTaps="handled" keyboardDismissMode="interactive"
      contentContainerStyle={{ paddingHorizontal: space.gutter, paddingTop: space.header, paddingBottom: space.section, gap: space.md, width: "100%", maxWidth: 720, alignSelf: "center" }}>
      {/* Once a fever reading is saved, its row and the call line take the form's place until she's done. */}
      {flow.saved ? <SavedLog flow={flow} now={now} timeZone={b.state.bootstrap!.profile.timezone} />
        : <PanelArrived.Provider value={arrived}><TrackerPanel tracker={tracker} child={child} now={now} flow={flow} /></PanelArrived.Provider>}
    </ScrollView>
  </View>;
}
