import { useEffect, useRef } from "react";
import { router, useLocalSearchParams } from "expo-router";
import { View } from "react-native";
import { Copy, QuietRow, Row, Screen, tap, useToast } from "@/components/ui";
import { ChildFilter } from "@/components/child-filter";
import { useMinuteClock } from "@/components/care-glance";
import { LegacyTimer } from "@/components/feed-timer";
import { QuickPanels, quickFace, useLogFlow, useQuickLog, type Saved } from "@/components/quick-log";
import { LogTile, TrackerTile } from "@/components/more-logs";
import { SavedLog, TrackerPanel } from "@/components/tracker-panel";
import { kindIcon } from "@/components/record-row";
import { useBaby } from "@/lib/context";
import { useTodayCare } from "@/lib/today-care";
import { journalHome } from "../lib/use-open-journal";
import { canAddBaby, canChangeBaby, isCaregiver } from "../lib/spaces";
import { profileToday, timingChild, todayStage, trackerStage } from "@/lib/timing";
import { messageFor, type Child } from "@/lib/models";
import { keepItems, otherStage, trackerById, trackerOn, trackersFor, type Tracker } from "../lib/trackers";
import { babyLabel } from "../lib/spaces";
import { readingFever } from "../lib/fever-call";
import { concernLabel } from "../lib/concerns";
import { momentLabel } from "../lib/moments";

const tileRow = { flexDirection: "row", flexWrap: "wrap", gap: 8 } as const;

/** Close the sheet. She lands back where she was, with Undo in the toast that outlives it. */
const close = () => (router.canGoBack() ? router.back() : router.replace("/(tabs)/(today)"));

/** This baby's main trackers, then what to keep, then the rest of what fits this stage. They open the same panels as Today, right here, so a feed is Breast, then side. */
function Track({ child, now, stage, toTop, opening }: { opening?: string; child: Child; now: Date; stage: ReturnType<typeof trackerStage>; toTop: React.RefObject<(() => void) | null> }) {
  const b = useBaby(), toast = useToast(),
    // What the account holds now, for a save that finishes after it changed.
    latest = useRef(b),
    // With two babies she can log for either from here, so it says which.
    who = b.state.bootstrap!.children.length > 1 ? babyLabel(child, b.state.bootstrap) : undefined,
    care = useTodayCare({ child: child.id }),
    afterSave = ({ label, undo, until, held }: Saved, current: boolean) => {
      // A Done or End's Undo takes back a held change, so it goes if leaving the app sends that change.
      toast(`Saved: ${label}`, { label: "Undo", until, held: !!held?.length, onPress: async () => {
        try { await undo?.(); toast("Undone."); } catch (e) { toast(messageFor(e)); }
      } });
      // She's moved on since she tapped, to the other baby or off this sheet altogether, so it stays where she is.
      if (current) close();
    },
    quick = useQuickLog({ child, rows: care.all, now, who, afterSave }),
    // A fever under 12 weeks keeps the sheet open, so the line to call the doctor is in front of her rather than in a toast.
    // Decided when the save finishes, from the baby as they are then, the same way the saved row decides it.
    more = useLogFlow<string>(undefined, (saved, current) => (current && readingFever(saved, latest.current.state) ? more.setSaved(saved) : afterSave(saved, current))),
    listed = trackersFor(stage),
    form = more.panel ? trackerById(more.panel) : undefined,
    panel = quick.flow.panel ?? more.panel,
    closeAll = () => { quick.flow.close(); more.close(); more.setNotice(null); };
  latest.current = b;
  // A tap on the other baby's name closes what's open: its time and whatever's typed were for this one.
  useEffect(() => closeAll, [child.id]);
  // The panel sits at the top of the page, whichever tile opened it, so she's brought back up to it: to the resting top, clear of the header.
  useEffect(() => { if (panel) toTop.current?.(); }, [panel]);
  function open(tracker: Tracker) {
    if (tracker.opens === "quick-log") { more.close(); return quick.toggle(tracker.id as Parameters<typeof quick.toggle>[0]); }
    if (tracker.opens === "panel") { quick.flow.close(); return more.toggle(tracker.id); }
    tap();
    router.replace(tracker.opens);
  }
  // A tile elsewhere sent her here for this. It opens once; after that the page is hers.
  useEffect(() => { const tracker = opening ? trackerById(opening) : undefined; if (tracker && listed.includes(tracker)) open(tracker); }, []);
  const on = listed.filter((tracker) => trackerOn(tracker, stage, child.details)),
    rest = listed.filter((tracker) => !on.includes(tracker) && (!otherStage(tracker, stage) || (tracker.id === "sleep" && !!quick.openSleep))),
    tile = (tracker: Tracker, big: boolean) => <TrackerTile key={tracker.id} tracker={tracker} big={big} {...(tracker.opens === "quick-log" ? quickFace(quick, tracker) : {})}
      open={tracker.opens === "quick-log" || tracker.opens === "panel" ? panel === tracker.id : undefined} onPress={() => open(tracker)} />,
    group = (title: string, trackers: Tracker[]) => !!trackers.length && <View style={{ gap: 8 }}>
      <Copy kind="label">{title}</Copy>
      <View style={tileRow}>{trackers.map((tracker) => tile(tracker, false))}</View>
    </View>;
  return <>
    <View onTouchStart={(event) => { quick.flow.track(event); more.track(event); }} style={{ gap: 8 }}>
      <Copy kind="heading">{who ? `Track for ${who}` : "Track"}</Copy>
      <LegacyTimer />
      <QuickPanels quick={quick} />
      {form && <TrackerPanel tracker={form} child={child} now={now} flow={more} />}
      <SavedLog flow={more} now={now} timeZone={b.state.bootstrap!.profile.timezone} />
      <View style={tileRow}>{on.map((tracker) => tile(tracker, true))}</View>
    </View>
    {/* A caregiver can't share a journal entry with the family, so a concern would only be hers. */}
    <Keep concernFor={stage === "born" && !isCaregiver(b.state.bootstrap) ? child : undefined} child={child} />
    {group(`For ${babyLabel(child, b.state.bootstrap)}`, rest.filter((tracker) => tracker.about === "baby"))}
    {group("For you", rest.filter((tracker) => tracker.about === "her"))}
    {canChangeBaby(b.state.bootstrap, child) && <Row title="What shows" detail="Choose the buttons on Today and Tracker" icon="options-outline" onPress={() => router.replace({ pathname: "/what-shows", params: { child: child.id } })} />}
  </>;
}

/**
 * What to keep. A baby who's here also gets a health concern: what she noticed, with photos, shared with the family. Then
 * a moment, a photo and a line the family shares, and a journal photo. Each comes after the tiles she knows, so none of them moves.
 */
function Keep({ concernFor, child }: { concernFor?: Child; child?: Child }) {
  const b = useBaby();
  return <View style={{ gap: 8 }}>
    <Copy kind="heading">Keep</Copy>
    <View style={tileRow}>{keepItems.map((item) => <LogTile key={item.kind} icon={kindIcon[item.kind]} label={item.label} hint={item.detail}
      onPress={() => router.replace({ pathname: "/edit", params: { kind: item.kind } })} />)}
      {concernFor && <LogTile icon="medical-outline" label={concernLabel} hint="Something you noticed, with photos for the doctor"
        onPress={() => router.replace({ pathname: "/edit", params: { kind: "journal", concern: "1", child: concernFor.id } })} />}
      {/* A caregiver's journal is only theirs, so a moment, which is for the family, isn't offered. */}
      {!isCaregiver(b.state.bootstrap) && <LogTile icon="sparkles-outline" label={momentLabel} hint="A photo and a line, shared with family"
        onPress={() => router.replace({ pathname: "/edit", params: { kind: "journal", moment: "1", ...(child ? { child: child.id } : {}) } })} />}
      {/* Last, so nothing above moves: her photos open straight away, then one tap on a photo and Save (#989). */}
      <LogTile icon="image-outline" label="Journal photo" hint="Opens your photos. Pick one, then Save."
        onPress={() => router.replace({ pathname: "/edit", params: { kind: "journal", photo: "1" } })} /></View>
    {/* Quiet, under the tiles: writing stays one tap, and what she's already written is right beside it. */}
    <QuietRow title="Your journal" detail="Past entries and doctor questions" onPress={() => router.replace(journalHome())} />
  </View>;
}

export default function Add() {
  const b = useBaby(), now = useMinuteClock(), toTop = useRef<(() => void) | null>(null), { open } = useLocalSearchParams<{ open?: string }>(),
    today = profileToday(now, b.state.bootstrap!.profile.timezone),
    child = timingChild(b.state, today);
  return (
    <Screen title="Add" close scrollToRest={toTop}>
      {child ? <>
        {b.state.bootstrap!.children.length > 1 && <ChildFilter only={child.id} />}
        {todayStage(child, today) === "none" && canChangeBaby(b.state.bootstrap, child) && <Row title={`Is ${child.name.trim()} here yet?`} detail="Add a due date or birth date and Today fills in." icon="person-add-outline"
          onPress={() => router.replace({ pathname: "/child", params: { id: child.id } })} />}
        <Track child={child} now={now} stage={trackerStage(child, today)} toTop={toTop} opening={open} />
      </> : <>
        {canAddBaby(b.state.bootstrap) && <Row title="Set up your baby" detail="Tracking starts here, whether you’re expecting or your baby’s here" icon="person-add-outline" onPress={() => router.replace("/child")} />}
        <Keep />
      </>}
    </Screen>
  );
}
