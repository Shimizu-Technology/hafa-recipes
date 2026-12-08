import { useCallback, useEffect, useRef, useState } from "react";
import { router, useLocalSearchParams, useNavigation } from "expo-router";
import { usePreventRemove } from "expo-router/react-navigation";
import { Alert, Keyboard, ScrollView, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Button, Notice, TopBar, space, useColors, useToast } from "@/components/ui";
import { useMinuteClock } from "@/components/care-glance";
import { useLogFlow, type Saved } from "@/components/quick-log";
import { InSheet, SavedLog, TrackerPanel } from "@/components/tracker-panel";
import { useBaby } from "@/lib/context";
import { messageFor } from "@/lib/models";
import { profileToday, timingChild, trackerStage } from "@/lib/timing";
import { trackerById, trackersFor } from "../../lib/trackers";
import { readingFever } from "../../lib/fever-call";

/** She lands back on the page exactly where she left it, with Undo in the toast that outlives the sheet. */
const close = () => (router.canGoBack() ? router.back() : router.replace("/(tabs)/(today)"));
const one = (value?: string | string[]) => (Array.isArray(value) ? value[0] : value);

/**
 * Lets the keyboard finish going before the sheet does. The page underneath heard the keyboard come up, and if it
 * gets focus back before hearing it go, it makes room for a keyboard that isn't there and the page moves.
 */
function keyboardGone() {
  if (!Keyboard.isVisible()) return Promise.resolve();
  return new Promise<void>((done) => {
    const finish = () => { hidden.remove(); clearTimeout(timer); done(); },
      hidden = Keyboard.addListener("keyboardDidHide", finish), timer = setTimeout(finish, 600);
    Keyboard.dismiss();
  });
}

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
  const params = useLocalSearchParams<{ tracker?: string | string[]; child?: string | string[] }>(), id = one(params.tracker), childId = one(params.child),
    b = useBaby(), c = useColors(), toast = useToast(), now = useMinuteClock(), arrived = useArrived(), insets = useSafeAreaInsets(), navigation = useNavigation(),
    // What the account holds now, for a save that finishes after it changed.
    latest = useRef(b),
    /** Set once it's on its way out, so a second tap can't save the entry twice or go back twice. */
    closing = useRef(false),
    [typed, setTyped] = useState(false),
    timezone = b.state.bootstrap!.profile.timezone,
    child = childId ? b.state.bootstrap!.children.find((known) => known.id === childId) : timingChild(b.state, profileToday(now, timezone)),
    tracker = trackerById(id ?? ""),
    // Only what this baby's stage offers: a link can't open a newborn's form for a baby who's due.
    form = tracker?.opens === "panel" ? tracker : undefined,
    offered = !!child && !!form && trackersFor(trackerStage(child, profileToday(now, timezone))).includes(form),
    leave = () => {
      if (closing.current) return;
      closing.current = true;
      void keyboardGone().then(close);
    },
    afterSave = (saved: Saved, current: boolean) => {
      // Decided when the save finishes, from the baby as they are then, the same way the saved row decides it.
      if (current && readingFever(saved, latest.current.state)) return flow.setSaved(saved);
      if (current) leave();
      toast(`Saved: ${saved.label}`, { label: "Undo", until: saved.until, held: !!saved.held?.length, onPress: async () => {
        try { await saved.undo?.(); toast("Undone."); } catch (e) { toast(messageFor(e)); }
      } });
    },
    flow = useLogFlow<string>(undefined, afterSave),
    // A save on its way out does nothing: the first one is already saved, and its Undo is the one in the toast.
    sheetFlow: typeof flow = { ...flow, save: (...args) => (closing.current ? Promise.resolve() : flow.save(...args)) },
    sheet = { arrived, typed: useCallback((some: boolean) => setTyped(some), []) };
  latest.current = b;
  // A swipe down with something typed asks first. Close, Save and leaving after a save go straight through.
  usePreventRemove(typed, ({ data }) => {
    if (closing.current) return navigation.dispatch(data.action);
    Alert.alert("Discard this?", "What you typed here isn’t saved.", [
      { text: "Keep it", style: "cancel" },
      { text: "Discard", style: "destructive", onPress: () => { closing.current = true; void keyboardGone().then(() => navigation.dispatch(data.action)); } },
    ]);
  });
  return <View collapsable={false} style={{ flex: 1, backgroundColor: c.background }}>
    {/* Clear of the grabber at every text size. */}
    <View style={{ paddingTop: space.md }}><TopBar back={false} close onClose={leave} /></View>
    <ScrollView automaticallyAdjustKeyboardInsets keyboardShouldPersistTaps="handled" keyboardDismissMode="interactive"
      contentContainerStyle={{ paddingHorizontal: space.gutter, paddingTop: space.header, paddingBottom: space.section + insets.bottom, gap: space.md, width: "100%", maxWidth: 720, alignSelf: "center" }}>
      {!child || !form ? <Notice>{childId && !child ? "That baby’s profile isn’t on this account now, so nothing can be logged for them here. Nothing has changed." : "This can’t be logged here. Nothing has changed."}</Notice>
        : !offered ? <Notice>{`${form.label} isn’t offered for ${child.name.trim() || "this baby"} right now. Nothing has changed.`}</Notice>
        // Once a fever reading is saved, its row and the call line take the form's place until she's done.
        : flow.saved ? <SavedLog flow={flow} now={now} timeZone={timezone} />
        : <InSheet.Provider value={sheet}><TrackerPanel tracker={form} child={child} now={now} flow={sheetFlow} /></InSheet.Provider>}
      {!offered && <Button secondary title="Close" onPress={leave} />}
    </ScrollView>
  </View>;
}
