import { useEffect, useRef, useState } from "react";
import { router, useLocalSearchParams, useNavigation } from "expo-router";
import { View, useWindowDimensions } from "react-native";
import { Copy, QuietRow, Row, Screen, tap, useClosingToast, useToast } from "@/components/ui";
import { ChildFilter } from "@/components/child-filter";
import { useMinuteClock } from "@/components/care-glance";
import { LegacyTimer } from "@/components/feed-timer";
import { QuickPanels, quickFace, useQuickLog, type Saved } from "@/components/quick-log";
import { LogTile, TrackerTile, tilesPerRow, useOpenOnce } from "@/components/more-logs";
import { kindIcon } from "@/components/record-row";
import { HelpButton } from "@/components/tab-stack";
import { OverPage, onceOnTop } from "../components/over-page";
import { useBaby } from "@/lib/context";
import { useTodayCare } from "@/lib/today-care";
import { journalHome } from "../lib/use-open-journal";
import { canAddBaby, canChangeBaby, familySpaces, offeredTrackers } from "../lib/spaces";
import { readParents } from "../lib/visits";
import { careChild, profileToday, todayStage, trackerStage } from "@/lib/timing";
import { messageFor, type Child } from "@/lib/models";
import { inAdd, keepItems, listedFor, otherStage, trackerById, trackerOnForChild, trackerRoute, type Tracker } from "../lib/trackers";
import { babyLabel } from "../lib/spaces";
import { useCoversToasts } from "../lib/bottom-overlay";

const tileRow = { flexDirection: "row", flexWrap: "wrap", gap: 8 } as const;

/** Close the sheet. She lands back where she was, with Undo in the toast that outlives it. */
const close = () => (router.canGoBack() ? router.back() : router.replace("/(tabs)/(today)"));

/**
 * This baby's main trackers, with Medicine and Temperature always among them, then what to keep, then the rest of what fits this stage. A feed, diaper or sleep opens its
 * panel right under the row of tiles it was tapped in, so a feed is Breast, then side, and nothing above it moves. A form
 * takes this sheet's place with its own, the same one Today and Tracker open.
 */
function Track({ child, now, stage, opening, openKey }: { opening?: string; openKey: string; child: Child; now: Date; stage: ReturnType<typeof trackerStage> }) {
  const b = useBaby(), toast = useToast(), said = useClosingToast(), go = useOpenOnce(), navigation = useNavigation(), { fontScale } = useWindowDimensions(),
    /** Gone, by Close or a swipe, or going: nothing later may close or replace what's then on screen. */
    gone = useRef(false), stopWaiting = useRef<() => void>(undefined),
    /** Now, or once Help over this sheet is closed. Only the last one asked for, and none once the sheet has gone. */
    whenOnTop = (then: () => void) => { stopWaiting.current?.(); stopWaiting.current = onceOnTop(navigation, () => { if (!gone.current) then(); }); },
    // With two babies she can log for either from here, so it says which.
    who = b.state.bootstrap!.children.length > 1 ? babyLabel(child, b.state.bootstrap) : undefined,
    care = useTodayCare({ child: child.id }),
    afterSave = ({ label, undo, until, held }: Saved, current: boolean) => {
      // A Done or End's Undo takes back a held change, so it goes if leaving the app sends that change.
      said(`Saved: ${label}`, { label: "Undo", until, held: !!held?.length, onPress: async () => {
        try { await undo?.(); toast("Undone."); } catch (e) { toast(messageFor(e)); }
      } });
      // She's moved on since she tapped, to the other baby or off this sheet altogether, so it stays where she is. Under
      // Help it waits until that's closed: going back now would take the numbers to call off the screen.
      if (current) whenOnTop(close);
    },
    quick = useQuickLog({ child, rows: care.all, absentFeeds: care.absentFeeds, now, who, afterSave, opensInPlace: true }),
    // Note and Custom aren't here: Save has Note, and Custom is switched on in Buttons & cards.
    listed = offeredTrackers(b.state.bootstrap, child, stage).filter(inAdd),
    panel = quick.flow.panel;
  const [arrival, setArrival] = useState({ key: openKey, opening, stays: false });
  function open(tracker: Tracker) {
    if (tracker.opens === "quick-log") return quick.toggle(tracker.id as Parameters<typeof quick.toggle>[0]);
    quick.flow.close();
    // Saved or closed, she lands back where she was before Add, as she does from its other tiles.
    if (tracker.opens === "panel") return go(trackerRoute(tracker, { child: child.id }), true);
    tap();
    router.replace(tracker.opens);
  }
  const isOn = (tracker: Tracker) => trackerOnForChild(tracker, stage, child, profileToday(now, b.state.bootstrap!.profile.timezone)),
    hasTile = (tracker: Tracker) => isOn(tracker) || !otherStage(tracker, stage) || (tracker.id === "sleep" && !!quick.openSleep),
    asked = opening ? trackerById(opening) : undefined,
    // Only one this baby has a tile for, so a panel never opens with nowhere to show: before the birth there's no Bottle.
    linked = asked && listed.includes(asked) && hasTile(asked) ? asked : undefined;
  // A link that finds its panel already open where she opened it herself (a switched-off Bottle, under its group) leaves
  // it there: moving it would draw the panel anew and lose what she's set in it, an amount say. Worked out as the link
  // arrives, before anything is drawn, from where the last one left it.
  if (arrival.key !== openKey) {
    const lifted = arrival.opening === opening && !arrival.stays;
    setArrival({ key: openKey, opening, stays: !!asked && panel === asked.id && !lifted });
  }
  // Sent here for one that's switched off (Bottle while she's nursing, say): with the main ones for this visit, so its
  // panel opens at the top rather than under Save, off screen.
  const on = listed.filter((tracker) => isOn(tracker) || tracker.urgent || (tracker === linked && !arrival.stays)),
    rest = listed.filter((tracker) => !on.includes(tracker) && hasTile(tracker)),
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
        ...(row.some((tracker) => tracker.id === panel) ? [<View key="panel"><QuickPanels quick={quick} section="panel" /></View>] : []),
      ]);
    },
    group = (title: string, trackers: Tracker[]) => !!trackers.length && <View style={{ gap: 8 }}>
      <Copy kind="label">{title}</Copy>
      {tiles(trackers, false)}
    </View>;
  // A tile elsewhere, or the feeding widget's Bottle, sent her here for this. It opens once for each time she's sent
  // (`openKey`), Add already open included, and never shuts a panel that's open. With an expecting sibling chosen it
  // waits until she picks the baby it's for. After that the page is hers.
  const opened = useRef<string | null>(null);
  useEffect(() => navigation.addListener("beforeRemove", () => { gone.current = true; }), [navigation]);
  useEffect(() => () => stopWaiting.current?.(), []);
  useEffect(() => {
    if (!linked || opened.current === openKey) return;
    opened.current = openKey;
    if (linked.opens !== "quick-log") whenOnTop(() => open(linked));
    // What an earlier link or save was waiting to do isn't what she was sent here for now.
    else { stopWaiting.current?.(); if (panel !== linked.id) open(linked); }
  }, [linked, openKey]);
  return <>
    <View style={{ gap: 8 }}>
      <Copy kind="heading">{who ? `Track for ${who}` : "Track"}</Copy>
      <LegacyTimer />
      {/* What's under way and what just saved were there before she tapped, so they don't move the tiles. */}
      {(quick.flow.saved || quick.running || quick.openSleep) && <View style={{ gap: 8 }}><QuickPanels quick={quick} section="status" /></View>}
      {tiles(on, true)}
    </View>
    <Keep child={child} />
    {group(`For ${babyLabel(child, b.state.bootstrap)}`, rest.filter((tracker) => listedFor(tracker) === "baby"))}
    {group("For you", rest.filter((tracker) => listedFor(tracker) === "her"))}
    {canChangeBaby(b.state.bootstrap, child) && <Row title="Buttons & cards" detail="Choose what’s on Today and Tracker" icon="options-outline" onPress={() => router.replace({ pathname: "/what-shows", params: { child: child.id } })} />}
  </>;
}

/**
 * What to keep: a Photo and a Note first (Batch D), then the rest, each after the tiles she knows so none of them moves,
 * and a Visit last (D3b).
 * A caregiver gets both too: a photo or a note is their own, and a first goes to the family with its baby.
 */
function Keep({ child }: { child?: Child }) {
  const b = useBaby();
  return <View style={{ gap: 8 }}>
    <Copy kind="heading">Save</Copy>
    <View style={tileRow}>
      {/* Her photos open straight away, then Save. The baby here is who it's about. */}
      <LogTile icon="image-outline" label="Photo" hint="Pick photos, add a line if you like"
        onPress={() => router.replace({ pathname: "/edit", params: { kind: "journal", mode: "photo", ...(child ? { child: child.id } : {}) } })} />
      {/* About starts where a Note does (the baby once born, else her), so a note she left about herself stays hers. */}
      <LogTile icon="create-outline" label="Note" hint="A thought, a memory, or something you’re worried about"
        onPress={() => router.replace({ pathname: "/edit", params: { kind: "journal", mode: "note" } })} />
      {keepItems.map((item) => <LogTile key={item.kind} icon={kindIcon[item.kind]} label={item.label} hint={item.detail}
        onPress={() => router.replace({ pathname: "/edit", params: { kind: item.kind } })} />)}
      {/* Last, so no tile she knows moves: the calendar form as a doctor's visit, for her or a baby. */}
      <LogTile icon="medkit-outline" label="Visit" hint="A doctor’s visit, for you or your baby"
        onPress={() => router.replace({ pathname: "/edit", params: { kind: "event", category: "appointment" } })} />
      {/* After Visit: a test or checkup that's done, for this baby, kept as its visit. Only a parent keeps a baby's visits. */}
      {child && canChangeBaby(b.state.bootstrap, child) && <LogTile icon="flask-outline" label="Test" hint={`A test or checkup ${babyLabel(child, b.state.bootstrap)} has had`}
        onPress={() => router.replace({ pathname: "/edit", params: { kind: "event", category: "appointment", done: "1", child: child.id } })} />}</View>
    {/* Quiet, under the tiles, so none of them moves: every photo she's kept, in one album, by its one name (#909). */}
    {child && <QuietRow title="Photos & papers" onPress={() => router.replace({ pathname: "/photos", params: { child: child.id } })} />}
    {/* Quiet, under the tiles: what she's already written is right beside them. */}
    <QuietRow title="Your journal" detail="Past entries and doctor questions" onPress={() => router.replace(journalHome())} />
  </View>;
}

export default function Add() {
  const b = useBaby(), now = useMinuteClock(), { open, link } = useLocalSearchParams<{ open?: string; link?: string }>(),
    today = profileToday(now, b.state.bootstrap!.profile.timezone),
    // Add is where care is logged: with nobody chosen, the one baby who's born, even while Today shows a pregnancy (#970).
    child = careChild(b.state, today);
  useCoversToasts();
  // Visit's "Who is it for?" names the other parent from its first draw: what the bootstrap read, freshened before it's tapped.
  useEffect(() => {
    const family = familySpaces(b.state.bootstrap).find((space) => space.role === "parent");
    if (family) void readParents(b, family).catch(() => {});
  }, []);
  return (
    // The header draws it outside this page, so it says itself that it's on a sheet and Help opens over it.
    <Screen title="Add" close action={<OverPage.Provider value><HelpButton /></OverPage.Provider>}>
      {child ? <>
        {b.state.bootstrap!.children.length > 1 && <ChildFilter only={child.id} />}
        {todayStage(child, today) === "none" && canChangeBaby(b.state.bootstrap, child) && <Row title={`Is ${child.name.trim()} here yet?`} detail="Add a due date or birth date and Today fills in." icon="person-add-outline"
          onPress={() => router.replace({ pathname: "/child", params: { id: child.id } })} />}
        <Track child={child} now={now} stage={trackerStage(child, today)} opening={open} openKey={`${open ?? ""}:${link ?? ""}`} />
      </> : <>
        {canAddBaby(b.state.bootstrap) && <Row title="Set up your baby" detail="Tracking starts here, whether you’re expecting or your baby’s here" icon="person-add-outline" onPress={() => router.replace("/child")} />}
        <Keep />
      </>}
    </Screen>
  );
}
