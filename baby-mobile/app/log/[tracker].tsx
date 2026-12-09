import { useCallback, useEffect, useRef, useState } from "react";
import { router, useLocalSearchParams, useNavigation } from "expo-router";
import { usePreventRemove } from "expo-router/react-navigation";
import { Alert, Keyboard, Platform, ScrollView, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Button, Notice, QuietRow, TopBar, space, useColors, useToast } from "@/components/ui";
import { useMinuteClock } from "@/components/care-glance";
import { useLogFlow, type Saved } from "@/components/quick-log";
import { InSheet, SavedLog, TrackerPanel } from "@/components/tracker-panel";
import { useBaby } from "@/lib/context";
import { messageFor } from "@/lib/models";
import { profileToday, timingChild, trackerStage } from "@/lib/timing";
import { dayKey, realPastDay } from "@/lib/tracker";
import { trackerById, trackersFor } from "../../lib/trackers";
import { readingFever } from "../../lib/fever-call";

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

/** Asks before what she typed is thrown away. On the web an alert can't answer, so the browser asks. */
function confirmDiscard(discard: () => void) {
  const title = "Discard this?", detail = "What you typed here isn’t saved.";
  if (Platform.OS === "web") {
    if ((globalThis as { confirm?: (message: string) => boolean }).confirm?.(`${title} ${detail}`)) discard();
    return;
  }
  Alert.alert(title, detail, [{ text: "Keep it", style: "cancel" }, { text: "Discard", style: "destructive", onPress: discard }]);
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
 * One tracker's form in a sheet over the page (`/log/vitamins?child=…`, and `&day=2026-12-01` for another day). The page
 * underneath never moves: Save closes the sheet and a toast offers Undo. A baby's fever reading keeps it open, so the line
 * to call the doctor is in front of her.
 */
export default function LogSheet() {
  const params = useLocalSearchParams<{ tracker?: string | string[]; child?: string | string[]; day?: string | string[] }>(), id = one(params.tracker), childId = one(params.child),
    b = useBaby(), c = useColors(), toast = useToast(), now = useMinuteClock(), arrived = useArrived(), insets = useSafeAreaInsets(), navigation = useNavigation(),
    timezone = b.state.bootstrap!.profile.timezone,
    // Another day is a real one, and not still to come: anything else asks nothing and saves nothing.
    asked = one(params.day), day = asked && realPastDay(asked, dayKey(profileToday(now, timezone))) ? asked : undefined, badDay = !!asked && !day,
    // What the account holds now, for a save that finishes after it changed.
    latest = useRef(b),
    /** Set once it's on its way out, so a second tap can't save the entry twice or go back twice. */
    closing = useRef(false),
    /** The one removal this sheet makes itself; any other back while it's on its way waits for it. */
    owned = useRef(false),
    /** Gone, by its own close or a swipe or back elsewhere: nothing later may navigate on its behalf. */
    removed = useRef(false),
    /** Which form this is. A link that reuses the sheet for another form starts it over, and a close begun for the last one is dropped. */
    opened = useRef(0),
    [typed, setTyped] = useState(false),
    // While it's on its way out, a swipe can't take it first.
    [holding, setHolding] = useState(false),
    // Tracker's other days log there, asking when, as the panel did on the page.
    pastDay = day ? { key: day, timezone } : undefined,
    child = childId ? b.state.bootstrap!.children.find((known) => known.id === childId) : timingChild(b.state, profileToday(now, timezone)),
    tracker = trackerById(id ?? ""),
    // Only what this baby's stage offers: a link can't open a newborn's form for a baby who's due.
    form = tracker?.opens === "panel" ? tracker : undefined,
    offered = !!child && !!form && trackersFor(trackerStage(child, profileToday(now, timezone))).includes(form),
    /** She lands back on the page exactly where she left it, with Undo in the toast that outlives the sheet. */
    back = () => (navigation.canGoBack() ? navigation.goBack() : router.replace("/(tabs)/(today)")),
    leave = (go: () => void = back) => {
      if (closing.current || removed.current) return;
      closing.current = true;
      setHolding(true);
      const form = opened.current;
      void keyboardGone().then(() => {
        if (removed.current || form !== opened.current) return;
        owned.current = removed.current = true;
        go();
      });
    },
    afterSave = (saved: Saved, current: boolean) => {
      // Decided when the save finishes, from the baby as they are then, the same way the saved row decides it.
      if (current && readingFever(saved, latest.current.state)) return flow.setSaved(saved);
      if (current) leave();
      toast(`Saved: ${saved.label}`, { label: "Undo", until: saved.until, held: !!saved.held?.length, onPress: async () => {
        try { await saved.undo?.(); toast("Undone."); } catch (e) { toast(messageFor(e)); }
      } });
    },
    flow = useLogFlow<string>(pastDay, afterSave),
    // A save on its way out does nothing: the first one is already saved, and its Undo is the one in the toast.
    sheetFlow: typeof flow = { ...flow, save: (...args) => (closing.current ? Promise.resolve() : flow.save(...args)) },
    sheet = { arrived, typed: useCallback((some: boolean) => setTyped(some), []) };
  latest.current = b;
  // A swipe down with something typed asks first. Its own close goes through; another back while that's on its way waits for it.
  usePreventRemove(typed || holding, ({ data }) => {
    if (owned.current) return navigation.dispatch(data.action);
    if (closing.current) return;
    confirmDiscard(() => leave(() => navigation.dispatch(data.action)));
  });
  // Registered after the line above, so it sees whether that kept the sheet. Anything that wasn't kept is the sheet going.
  useEffect(() => navigation.addListener("beforeRemove", (event) => { if (!event.defaultPrevented) removed.current = true; }), [navigation]);
  useEffect(() => () => { removed.current = true; }, []);
  const shown = useRef(`${id}:${childId}:${day}`);
  useEffect(() => {
    if (shown.current === `${id}:${childId}:${day}`) return;
    shown.current = `${id}:${childId}:${day}`;
    opened.current++;
    closing.current = false;
    setHolding(false);
    // A save still finishing for the last form keeps its toast but no longer counts as this one's, so it can't close it.
    flow.close();
    flow.setSaved(null);
    flow.setNotice(null);
  }, [id, childId, day]);
  return <View collapsable={false} style={{ flex: 1, backgroundColor: c.background }}>
    {/* Clear of the grabber at every text size. */}
    <View style={{ paddingTop: space.md }}><TopBar back={false} close onClose={() => leave()} /></View>
    <ScrollView automaticallyAdjustKeyboardInsets keyboardShouldPersistTaps="handled" keyboardDismissMode="interactive"
      contentContainerStyle={{ paddingHorizontal: space.gutter, paddingTop: space.header, paddingBottom: space.section + insets.bottom, gap: space.md, width: "100%", maxWidth: 720, alignSelf: "center" }}>
      {!child || !form ? <Notice>{childId && !child ? "That baby’s profile isn’t on this account now, so nothing can be logged for them here. Nothing has changed." : "This can’t be logged here. Nothing has changed."}</Notice>
        : !offered ? <Notice>{`${form.label} isn’t offered for ${child.name.trim() || "this baby"} right now. Nothing has changed.`}</Notice>
        : badDay ? <Notice>That day can’t be logged: it isn’t a real date, or it hasn’t happened yet. Nothing has changed.</Notice>
        // Once a fever reading is saved, its row and the call line take the form's place until she's done.
        : flow.saved ? <SavedLog flow={flow} now={now} day={pastDay} timeZone={timezone} />
        : <InSheet.Provider value={sheet}><TrackerPanel tracker={form} child={child} now={now} pastDay={pastDay} flow={sheetFlow} /></InSheet.Provider>}
      {/* Under the form from the first draw, so it never moves it: the only other way to the chart is Tracker → Stats. */}
      {/* The sheet goes first and the chart opens on the page: pushed from inside the sheet, it never drew (iOS 18.5). */}
      {!!child && form?.id === "growth" && offered && <QuietRow title="Growth chart" detail="Your measurements on CDC’s WHO charts" onPress={() => {
        const go = () => leave(() => { back(); router.push({ pathname: "/growth", params: { child: child.id } }); });
        if (typed) confirmDiscard(go); else go();
      }} />}
      {(!offered || badDay) && <Button secondary title="Close" onPress={() => leave()} />}
    </ScrollView>
  </View>;
}
