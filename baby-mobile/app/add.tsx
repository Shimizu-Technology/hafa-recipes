import { useEffect } from "react";
import { router, useLocalSearchParams } from "expo-router";
import { View, useWindowDimensions } from "react-native";
import { Copy, QuietRow, Row, Screen, tap, useToast } from "@/components/ui";
import { ChildFilter } from "@/components/child-filter";
import { useMinuteClock } from "@/components/care-glance";
import { LegacyTimer } from "@/components/feed-timer";
import { QuickPanels, quickFace, useQuickLog, type Saved } from "@/components/quick-log";
import { LogTile, TrackerTile, tilesPerRow, useOpenOnce } from "@/components/more-logs";
import { kindIcon } from "@/components/record-row";
import { useBaby } from "@/lib/context";
import { useTodayCare } from "@/lib/today-care";
import { journalHome } from "../lib/use-open-journal";
import { canAddBaby, canChangeBaby, isCaregiver } from "../lib/spaces";
import { profileToday, timingChild, todayStage, trackerStage } from "@/lib/timing";
import { messageFor, type Child } from "@/lib/models";
import { keepItems, listedFor, otherStage, trackerById, trackerOn, trackerRoute, trackersFor, type Tracker } from "../lib/trackers";
import { babyLabel } from "../lib/spaces";
import { concernLabel } from "../lib/concerns";
import { momentLabel } from "../lib/moments";

const tileRow = { flexDirection: "row", flexWrap: "wrap", gap: 8 } as const;

/** Close the sheet. She lands back where she was, with Undo in the toast that outlives it. */
const close = () => (router.canGoBack() ? router.back() : router.replace("/(tabs)/(today)"));

/**
 * This baby's main trackers, then what to keep, then the rest of what fits this stage. A feed, diaper or sleep opens its
 * panel right under the row of tiles it was tapped in, so a feed is Breast, then side, and nothing above it moves. A form
 * takes this sheet's place with its own, the same one Today and Tracker open.
 */
function Track({ child, now, stage, opening }: { opening?: string; child: Child; now: Date; stage: ReturnType<typeof trackerStage> }) {
  const b = useBaby(), toast = useToast(), go = useOpenOnce(), { fontScale } = useWindowDimensions(),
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
    listed = trackersFor(stage),
    panel = quick.flow.panel;
  function open(tracker: Tracker) {
    if (tracker.opens === "quick-log") return quick.toggle(tracker.id as Parameters<typeof quick.toggle>[0]);
    quick.flow.close();
    // Saved or closed, she lands back where she was before Add, as she does from its other tiles.
    if (tracker.opens === "panel") return go(trackerRoute(tracker, { child: child.id }), true);
    tap();
    router.replace(tracker.opens);
  }
  // A tile elsewhere sent her here for this. It opens once; after that the page is hers.
  useEffect(() => { const tracker = opening ? trackerById(opening) : undefined; if (tracker && listed.includes(tracker)) open(tracker); }, []);
  const on = listed.filter((tracker) => trackerOn(tracker, stage, child.details)),
    rest = listed.filter((tracker) => !on.includes(tracker) && (!otherStage(tracker, stage) || (tracker.id === "sleep" && !!quick.openSleep))),
    tile = (tracker: Tracker, big: boolean) => <TrackerTile key={tracker.id} tracker={tracker} big={big} {...(tracker.opens === "quick-log" ? quickFace(quick, tracker) : {})}
      open={tracker.opens === "quick-log" ? panel === tracker.id : undefined} onPress={() => open(tracker)} />,
    // Laid out a row at a time, so the open panel goes right under the row of the tile that opened it: what's above stays
    // put, and only what's below makes room. At the largest text each tile is its own row, so it opens just under that tile.
    // One flat list with the panel always under the same key, so a text size change that moves it to another row keeps
    // what she's set in it, a bottle's amount say.
    tiles = (trackers: Tracker[], big: boolean) => {
      const across = tilesPerRow(fontScale, big);
      return Array.from({ length: Math.ceil(trackers.length / across) }, (_, at) => trackers.slice(at * across, (at + 1) * across)).flatMap((row, at) => [
        <View key={`row:${at}`} style={tileRow}>{row.map((tracker) => tile(tracker, big))}</View>,
        ...(row.some((tracker) => tracker.id === panel) ? [<View key="panel" onTouchStart={quick.flow.track}><QuickPanels quick={quick} section="panel" /></View>] : []),
      ]);
    },
    group = (title: string, trackers: Tracker[]) => !!trackers.length && <View style={{ gap: 8 }}>
      <Copy kind="label">{title}</Copy>
      {tiles(trackers, false)}
    </View>;
  return <>
    <View style={{ gap: 8 }}>
      <Copy kind="heading">{who ? `Track for ${who}` : "Track"}</Copy>
      <LegacyTimer />
      {/* What's under way and what just saved were there before she tapped, so they don't move the tiles. */}
      {(quick.flow.saved || quick.running || quick.openSleep) && <View onTouchStart={quick.flow.track} style={{ gap: 8 }}><QuickPanels quick={quick} section="status" /></View>}
      {tiles(on, true)}
    </View>
    {/* A caregiver can't share a journal entry with the family, so a concern would only be hers. */}
    <Keep concernFor={stage === "born" && !isCaregiver(b.state.bootstrap) ? child : undefined} child={child} />
    {group(`For ${babyLabel(child, b.state.bootstrap)}`, rest.filter((tracker) => listedFor(tracker) === "baby"))}
    {group("For you", rest.filter((tracker) => listedFor(tracker) === "her"))}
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
      {/* Last, so nothing above moves: her photos open straight away, then one tap on a photo and Save (#989). With one
          baby it's theirs, so it's in their Photos & papers. */}
      <LogTile icon="image-outline" label="Journal photo" hint="Opens your photos. Pick one, then Save."
        onPress={() => router.replace({ pathname: "/edit", params: { kind: "journal", photo: "1", ...(child && b.state.bootstrap!.children.length === 1 ? { child: child.id } : {}) } })} /></View>
    {/* Quiet, under the tiles: writing stays one tap, and what she's already written is right beside it. */}
    <QuietRow title="Your journal" detail="Past entries and doctor questions" onPress={() => router.replace(journalHome())} />
  </View>;
}

export default function Add() {
  const b = useBaby(), now = useMinuteClock(), { open } = useLocalSearchParams<{ open?: string }>(),
    today = profileToday(now, b.state.bootstrap!.profile.timezone),
    child = timingChild(b.state, today);
  return (
    <Screen title="Add" close>
      {child ? <>
        {b.state.bootstrap!.children.length > 1 && <ChildFilter only={child.id} />}
        {todayStage(child, today) === "none" && canChangeBaby(b.state.bootstrap, child) && <Row title={`Is ${child.name.trim()} here yet?`} detail="Add a due date or birth date and Today fills in." icon="person-add-outline"
          onPress={() => router.replace({ pathname: "/child", params: { id: child.id } })} />}
        <Track child={child} now={now} stage={trackerStage(child, today)} opening={open} />
      </> : <>
        {canAddBaby(b.state.bootstrap) && <Row title="Set up your baby" detail="Tracking starts here, whether you’re expecting or your baby’s here" icon="person-add-outline" onPress={() => router.replace("/child")} />}
        <Keep />
      </>}
    </Screen>
  );
}
