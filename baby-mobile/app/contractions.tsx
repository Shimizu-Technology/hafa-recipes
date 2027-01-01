import { HealthNote } from "../components/health-note";
import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Share, Text, View, useWindowDimensions } from "react-native";
import * as Clipboard from "expo-clipboard";
import { Stack, router } from "expo-router";
import { useBaby } from "@/lib/context";
import { breaksLeftOut, callSheet, clockWords, stretchBreakMs, fewestForAverage, fullWords, lasted, lengthWords, minutesNumber, minutesWords, nowStats, notesWords, stickyPosition, strengthWords, strongWords, type Position, type Strength, callSheetLine, coverage, currentSession, doctorNote, isContractionTiming, onceEach, ownContractions, runningContractions, runningGap, secondsWords, sessionCutOff, sessionWords, sinceLastContraction, spreadWords, trendWords, type CallSheet, type NowStats, type Spread } from "@/lib/contractions";
import { aboutApart, aboutApartSpoken, aboutLong, aboutLongSpoken, breakSpoken, breakWords, daysPerPage, earlierGroups, hourGroups, hourOpen, oneListItems, roughMinutes, roughSeconds, rowDuration, ruleBeside, shortSeconds, spacingPoints, spacingSummary, timingHint, type Break, type HourGroup, type HourItem, type ListItem, type Listed, type Part } from "../lib/contraction-stats";
import { SpacingChart } from "../components/contraction-chart";
import { ContractionNotes } from "../components/contraction-notes";
import { messageFor, type BabyRecord, type Child } from "@/lib/models";
import { cdcWarningSignsLine, cdcWarningSignsSource, cdcWarningSignsUrl, contractionGuidanceList, contractionSourceUrl, pretermSourceUrl, medlinePretermSourceUrl, unsureLine } from "@/lib/medical-wording";
import { amendCare, careWrite, logCare, queueSessionAction } from "@/lib/quick-care";
import { friendlyTime } from "@/lib/care-format";
import { clockIn } from "../lib/tracker";
import { pregnancyProgress, profileToday, timingChild } from "@/lib/timing";
import { useTodayCare } from "@/lib/today-care";
import { Button, Card, Choice, Copy, Field, Icon, Notice, PressTarget, QuietRow, Screen, Section, fonts, radii, tap, useColors, useToast } from "@/components/ui";
import { useSecondClock } from "@/components/feed-timer";
import { useMinuteClock } from "@/components/care-glance";
import { LaborCard, useLaborFamily } from "../components/labor-card";
import { DoctorNote } from "@/components/doctor-note";
import { RuleBanner, RuleParked } from "../components/labor-rule";
import { useLaborAlert } from "../lib/labor-alert";
import type { Voice } from "../lib/labor";
import { activeRule, matchPast, ruleLine, type LaborRule } from "../lib/labor-rule";
import { doctorNoteLabel } from "../lib/voice-words";
import { careTeamLine } from "../lib/voice-words";
import { callSheetLines, pinnedCall, type CallLine } from "../lib/contacts";
import { CallContact, PinnedCall } from "@/components/call-contact";
import { MedicalSource } from "@/components/medical-source";
import { SyncStatus } from "@/components/sync-status";
import { CareActions, headerActions } from "@/components/tab-stack";
import { BirthDaySteps, WaterRow } from "@/components/birth-day";
import { canChangeBaby } from "../lib/spaces";
import { birthDayDue, bornAt } from "../lib/birth-day";
import { buildCallSheetModel, callSheetAccessSignature, callSheetContentSignature, callSheetExportText, callSheetSymptomsScope, pruneCallSheetSelection, readCallSheetSymptoms, type CallSheetModel, type CallSheetOption } from "../lib/call-sheet";
import { laborScreenDisplay } from "../lib/labor-screen";
import { pendingRecords } from "../lib/outbox";
import { Sheet, SheetProblem } from "../components/sheet";

/** Contractions read for this screen: a whole long labor, with room to spare. Older days come a page at a time. */
const loadLimit = 500;
/** The newest read and every older page she's opened, newest first, each row as this phone has it now. */
function withHistory(rows: readonly BabyRecord[], olderIds: readonly string[], records: readonly BabyRecord[], childId: string | null) {
  if (!olderIds.length) return rows;
  const have = new Set(rows.map((row) => row.id)), byId = new Map(records.map((row) => [row.id, row]));
  const extra = olderIds.flatMap((id) => { const row = byId.get(id); return row && !have.has(id) ? [row] : []; });
  return onceEach(ownContractions([...rows, ...extra], childId));
}
/** A line kept for its room while it has nothing to say: unseen, and skipped by VoiceOver. */
const unseen = (hidden: boolean) => (hidden ? { accessibilityElementsHidden: true, importantForAccessibility: "no-hide-descendants" as const } : {});
/** The room the unseen clock and spacing lines take under Start or Stop, each with its gap, at the size they grow to. */
const unseenBelow = (fontScale: number, clock: boolean, spacing: boolean) =>
  (clock ? 28 * Math.min(fontScale || 1, 1.4) + 4 : 0) + (spacing ? 2 * 20 * Math.min(fontScale || 1, 1.3) + 4 : 0);
/** The same row as before, when nothing about it changed: a save still queued rebuilds every row on each read. */
const sameRow = (a: BabyRecord, b: BabyRecord) => a === b || (a.id === b.id && a.revision === b.revision && a.occurred_at === b.occurred_at && a.created_by === b.created_by
  // A general one given to the baby offline keeps its revision: which baby it's for is part of the row too.
  && a.child_id === b.child_id && JSON.stringify(a.data) === JSON.stringify(b.data));
/** The rows read, kept as the same array while every row in it is the same, so what's worked out from them is worked out once. */
function useStableRows(rows: readonly BabyRecord[]) {
  const kept = useRef(rows);
  if (kept.current !== rows && (kept.current.length !== rows.length || rows.some((row, index) => !sameRow(row, kept.current[index])))) kept.current = rows;
  return kept.current;
}
/** "40 weeks 2 days", in words anyone reads. */
const progressWords = ({ week, day }: { week: number; day: number }) => `${week} week${week === 1 ? "" : "s"}${day ? ` ${day} day${day === 1 ? "" : "s"}` : ""}`;
/** One big target, half asleep and mid-contraction: the first tap starts the clock, the next stops it. Each one saves. */
export default function Contractions() {
  const b = useBaby(), c = useColors(), toast = useToast(), { fontScale, height } = useWindowDimensions(), minute = useMinuteClock(),
    // An iPhone SE: everything down to this session's list has to fit without scrolling.
    small = !!height && height < 700,
    [, setExpiryTick] = useState(0),
    // Which older hours she opened, for this visit only: each one starts closed again next time.
    [opened, setOpened] = useState<Record<string, boolean>>({}),
    timeZone = b.state.bootstrap!.profile.timezone,
    today = profileToday(minute, timeZone),
    child = timingChild(b.state, today),
    childId = child?.id ?? null,
    // A long labor runs past one page: enough pages for this session's start, its count and its averages.
    care = useTodayCare({ kinds: ["contraction"], limit: loadLimit, pages: loadLimit / 100, child: childId }),
    // The minute this screen's lists and groups are worked out for. The second clock below moves only Start and Stop's
    // clock and the now numbers, so a tick never works out the hours, the earlier days or the first one today again.
    minuteKey = Math.floor(minute.getTime() / 60_000),
    loadingCare = !care.read && !care.error && b.online !== false && !b.unreachable,
    careRows = useStableRows(care.all),
    // Each contraction once, even when both phones timed it, for everything this screen counts and lists.
    rows = useMemo(() => onceEach(ownContractions(careRows, childId)), [careRows, childId]),
    // Always ticking: the last hour keeps moving after a stop, as older ones drop out of it.
    tickNow = useSecondClock(true),
    now = new Date(Math.max(tickNow.getTime(), Date.now())),
    // Every phone's timing still going, not only the one kept in the list, so each can be stopped.
    [running, ...others] = runningContractions(care.all, childId, now),
    writing = useRef(false),
    progress = child?.due_date ? pregnancyProgress(child.due_date, today) : null,
    week = progress?.week,
    // Timed together, with a break of over 2 hours between sessions. Only this one is counted and averaged.
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the minute, not the second
    session = useMemo(() => currentSession(rows, minute), [rows, minuteKey]),
    cutOff = sessionCutOff(rows, session, care.incomplete),
    // Older days than the newest 500, read only when she asks for them ("Show earlier days"), a page at a time, and never
    // polled: they don't change under her. What each page read is kept, so every page she's opened stays.
    [olderBefore, setOlderBefore] = useState<string>(),
    older = useTodayCare({ kinds: ["contraction"], limit: loadLimit, pages: loadLimit / 100, child: childId, occurred_to: olderBefore, poll: false, skip: !olderBefore }),
    [olderIds, setOlderIds] = useState<readonly string[]>([]),
    // Every contraction loaded, newest first, for the earlier lists and the call sheet's first today. The now numbers use this session's only.
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the records only matter once older pages are read
    history = useMemo(() => withHistory(rows, olderIds, b.records, childId), [rows, olderIds, childId, olderIds.length ? b.state : null]),
    // More than was read may be on the API: the newest 500 didn't reach the end, or the last older page didn't.
    // While an older page is on its way, or after it failed, there may still be more: the button stays, so it can't vanish.
    mayBeMore = olderBefore ? (!older.read || older.incomplete) : care.incomplete,
    // The call sheet's slow parts by the minute; its now numbers by the second.
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the minute, not the second
    sheetBase = useMemo(() => callSheet(session, progress, minute, timeZone, cutOff, history, mayBeMore), [session, progress?.week, progress?.day, minuteKey, timeZone, cutOff, history, mayBeMore]),
    sheet = { ...sheetBase, now: nowStats(session, now) },
    [daysShown, setDaysShown] = useState(daysPerPage),
    // Which baby the earlier days' paging is for: another baby starts over, never reading with this one's cursor.
    [pagedFor, setPagedFor] = useState(childId),
    // On her partner's phone, timing for her: "Kami's contractions", and the guidance about her. Only when that's
    // been said; until then, everyday words.
    family = useLaborFamily(child), support = family.support,
    guidance = contractionGuidanceList(week, family.voice),
    calls = callSheetLines(b.state.bootstrap, today),
    // Her doctor's rule (5-1-1 until she changes it), checked after every saved contraction, and the alert it raises.
    unborn = !!child && !child.birth_date,
    // Her doctor's rule, checked after every saved contraction (the app-wide `LaborAlertWatcher` raises it). The timer shows
    // the rule only when it can fire: hers, or the app's own 5-1-1 from a known 37 weeks.
    rule = unborn ? activeRule(child, week) : null,
    // The watcher keeps the alert; the timer only reads it, from the same rows the watcher judges on.
    // The rows the alert is judged on: the phone's own, with what's waiting to sync and another phone's synced rows, which
    // the care page's list may not have yet. Its banner's tense comes from these too.
    alertRows = ownContractions(b.records, childId),
    laborAlert = useLaborAlert(unborn ? childId : null, alertRows, now),
    // The first person she chose to call, kept on the first screen so it never moves down as contractions are timed.
    pinned = pinnedCall(calls),
    // When she was born, so a "Going home" after the birth is never read as being sent home (as Birth day and the doctor
    // summary read it). The call sheet's authorized checks, visits and water change by the minute at most, so they're worked out once a minute.
    born = child ? bornAt(child, timeZone) : null,
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the minute, not the second; the records through the state
    callSheetModel = useMemo(
      () => buildCallSheetModel(b.records, child, b.state.bootstrap, b.owner, minute, timeZone, born, laborScreenDisplay(b.state, b.records, b.owner, child, "call_sheet", born), b.units),
      [child?.id, child?.birth_date, child?.space_id, b.state.bootstrap, b.owner, b.units, minuteKey, timeZone, born?.getTime(), b.state.records, b.state.outbox, b.state.changes, b.state.laborGrantFloor],
    );
  // Reset during render, not after it, so the older days' read never runs once for the new baby with the old cursor.
  if (pagedFor !== childId) {
    setPagedFor(childId);
    setOlderBefore(undefined);
    setOlderIds([]);
    setDaysShown(daysPerPage);
  }
  async function save(action: () => Promise<() => Promise<unknown>>, message: string) {
    if (writing.current) return;
    writing.current = true;
    try {
      const undo = await action();
      tap("success");
      toast(message, { label: "Undo", onPress: async () => { try { await undo(); toast("Undone."); } catch (e) { toast(messageFor(e)); } } });
    } catch (e) { toast(messageFor(e)); }
    finally { writing.current = false; }
  }
  /** Its own durable change, so two phones stopping the same one never conflict. Undo takes back this stop. */
  const stop = (row: BabyRecord) => {
    const finishedAt = new Date();
    if (!isContractionTiming(row, finishedAt)) {
      setExpiryTick((n) => n + 1);
      return Promise.resolve();
    }
    return save(async () => {
      const id = await queueSessionAction(b, row.id, { action: "finish", at: finishedAt.toISOString() });
      return () => queueSessionAction(b, row.id, { action: "undo", target: id, at: new Date().toISOString() });
    }, "Stopped");
  };
  /** Hides the alert, with Undo: one tap, and never one she can't take back. */
  const dismissAlert = async () => {
    try {
      await laborAlert.dismiss();
      toast("Alert dismissed.", { label: "Undo", onPress: () => void laborAlert.undo().catch((e) => toast(messageFor(e))) });
    } catch (e) { toast(messageFor(e)); }
  };
  // A new one starts where she last said she was, so she isn't asked each time.
  const toggle = () => { const where = stickyPosition(session); return running ? stop(running) : save(() => logCare(b, careWrite("contraction", childId, where ? { position: where } : {}, new Date())), "Started"); };
  /** Her note on one, kept on its record. Quiet: no toast, and Start and Stop never move for it. */
  const note = (row: BabyRecord, change: { strength?: Strength | null; position?: Position | null }) =>
    void amendCare(b, row.id, (record) => ({ data: { ...record.data, ...change } })).catch((e) => toast(messageFor(e)));
  // The notes are about the newest one: its position while it's timing, and how strong once it's stopped.
  // Only this session's: between sessions the notes never reach back to an old one.
  const noted = running ?? session[0], strengthOpen = !!noted && !running && lasted(noted) !== undefined;
  const elapsed = running ? secondsWords((now.getTime() - new Date(running.occurred_at).getTime()) / 1000) : "";
  const apartNow = running ? runningGap(rows, running) : undefined;
  const recent = !running ? sinceLastContraction(rows, now) : null;
  const subline = running
    ? apartNow !== undefined ? `${secondsWords(apartNow)} from last start` : ""
    : recent
      ? [`${secondsWords(recent.sinceStart)} since last start`, recent.lastDuration !== undefined ? `last ${secondsWords(recent.lastDuration)}` : ""].filter(Boolean).join(" · ")
      : "";
  const drawnDown = unseenBelow(fontScale, !running, !subline) / 2;
  // A stopped row never needs the clock; one with no end reads the minute, for whether it's still timing. So a tick
  // redraws no row.
  // eslint-disable-next-line react-hooks/exhaustive-deps -- the minute, not the second
  // Each row starts with its time alone ("11:47 PM"): its hour, stretch or day header says which hour and day it is, and
  // "Yesterday 11:47 PM" would shrink to nothing in the Started column just after midnight.
  // eslint-disable-next-line react-hooks/exhaustive-deps -- the minute, not the second
  const listed = useCallback((gap: Listed) => <SessionRow key={gap.record.id} gap={gap} at={clockIn(new Date(gap.record.occurred_at), timeZone)} now={gap.seconds === undefined ? minute : undefined} />, [minuteKey, timeZone]),
    listedOnDay = listed,
    hours = useMemo(() => hourGroups(session, timeZone, minute), [session, timeZone, minuteKey]),
    // By hour (the default) or one list, as she last chose on this phone. Only this session's list changes with it.
    listMode = b.state.contractionList ?? "hours",
    oneList = useMemo(() => listMode === "one" ? oneListItems(hours) : [], [hours, listMode]),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the minute, not the second
    points = useMemo(() => spacingPoints(session, minute), [session, minuteKey]),
    chartSummary = useMemo(() => spacingSummary(points), [points]),
    // The chart's "now" by the minute, the same Date all minute, so the memo'd chart isn't drawn again for a tick.
    chartNow = useMemo(() => new Date(minuteKey * 60_000), [minuteKey]),
    toggleHour = useCallback((key: string) => setOpened((was) => ({ ...was, [key]: !was[key] })), []),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the minute, not the second
    earlier = useMemo(() => earlierGroups(history, session, minute, timeZone), [history, session, minuteKey, timeZone]),
    todayFolds = useMemo(() => earlier.today.map((stretch) => ({ key: stretch.key, label: stretch.label, parts: stretch.parts, spoken: stretch.spoken, pinned: stretch.pinned, items: stretch.items as FoldItem[] })), [earlier]),
    dayFolds = useMemo(() => earlier.days.slice(0, daysShown).map((day) => ({ key: day.key, label: day.label, parts: day.parts, spoken: day.spoken, pinned: day.pinned,
      items: day.stretches.flatMap((stretch): FoldItem[] => [{ kind: "label", key: `l:${stretch.key}`, words: stretch.summary, spoken: stretch.spoken }, ...stretch.items]) })), [earlier, daysShown]),
    // More days than show, or more on the API than was read: the button shows the next 7, reading the next page if it needs to.
    showEarlierDays = () => {
      if (daysShown >= earlier.days.length && mayBeMore && history.length) setOlderBefore(history[history.length - 1].occurred_at);
      setDaysShown((shown) => Math.min(shown, earlier.days.length) + daysPerPage);
    };
  // Each page she's asked for stays, as its rows (kept fresh in this phone's records) by id.
  useEffect(() => {
    if (!older.read || !older.all.length) return;
    setOlderIds((ids) => { const known = new Set(ids), fresh = older.all.filter((row) => !known.has(row.id)).map((row) => row.id); return fresh.length ? [...ids, ...fresh] : ids; });
  }, [older.read, older.all]);
  // Started and Stopped, with Undo, sit at the bottom edge rather than over this session's numbers.
  return <Screen title={support?.name ? `${support.name}’s contractions` : "Contractions"} back compactTitle={small} lowToasts>
    <Stack.Screen options={headerActions(<CareActions />)} />
    {/* The timer, what to do before any math, and this session's numbers, together on the first screen. */}
    <View style={{ gap: small ? 8 : 12 }}>
      <PressTarget accessibilityRole="button" accessibilityLabel={running ? [`Stop. Timing, ${elapsed}, started ${friendlyTime(running.occurred_at, minute, timeZone)}`, subline].filter(Boolean).join(". ") : subline ? `Start. ${subline}` : "Start"} accessibilityHint="Saves straight away" onPress={() => void toggle()}
        style={{ minHeight: small ? 140 : 172, borderRadius: radii.card, alignItems: "center", justifyContent: "center", gap: 4, padding: 16, backgroundColor: c.addFill }}>
        {/* Drawn down by half of what's unseen under it, with its clock, so the pair reads centred; the target itself never changes. */}
        <Text key={fontScale} maxFontSizeMultiplier={1.5} style={{ fontFamily: fonts.display, fontSize: 48, lineHeight: 56, color: c.onAdd, transform: [{ translateY: drawnDown }] }}>{running ? "Stop" : "Start"}</Text>
        {/* The clock's and the spacing's lines are always there, unseen when empty, so Start and Stop never change the target's size. */}
        <Text key={`t:${fontScale}`} maxFontSizeMultiplier={1.4} numberOfLines={1} {...unseen(!running)} style={{ fontFamily: fonts.semibold, fontSize: 22, lineHeight: 28, color: c.onAdd, fontVariant: ["tabular-nums"], opacity: running ? 1 : 0, transform: [{ translateY: drawnDown }] }}>{elapsed || secondsWords(0)}</Text>
        <Text key={`s:${fontScale}`} maxFontSizeMultiplier={1.3} numberOfLines={2} {...unseen(!subline)} style={{ fontFamily: fonts.medium, fontSize: 15, lineHeight: 20, minHeight: 2 * 20 * Math.min(fontScale || 1, 1.3), color: c.onAdd, textAlign: "center", textAlignVertical: "center", fontVariant: ["tabular-nums"], opacity: subline ? 1 : 0 }}>{subline}</Text>
      </PressTarget>
      {/* Call has one place, straight under the timer, in every state: an alert raised or parked below it can't move it, and it's on the first screen at any text size. */}
      {!!pinned && <PinnedCall line={pinned} />}
      {/* Under the button and Call, never over them: when her rule is met this says so. Shown until she dismisses it. */}
      {!!laborAlert.alert && <RuleBanner rule={laborAlert.alert.rule} voice={family.voice} at={laborAlert.alert.at}
        past={matchPast(laborAlert.alert.rule, alertRows[0]?.occurred_at, runningContractions(alertRows, childId, now).length > 0, now)} note={doctorNote(b.records, childId)?.body} noteLabel={doctorNoteLabel(family.voice)}
        timeZone={timeZone} now={minute} onDismiss={() => void dismissAlert()} />}
      {/* While its session goes on, a dismissal can always be taken back, even after a Started or Stopped toast has replaced its Undo. */}
      {!!laborAlert.parked && <RuleParked rule={laborAlert.parked.rule} at={laborAlert.parked.at} timeZone={timeZone} now={minute} onShow={() => void laborAlert.undo().catch((e) => toast(messageFor(e)))} />}
      {/* Some calls come before any timing: this never waits on the numbers below it. */}
      <GuidanceNotice guidance={guidance} />
      {/* Under the notice, so nothing above it moves for it, and always there, so it never moves anything either. */}
      <Copy kind="small" tone="muted" limit={1.5}>{timingHint}</Copy>
      {/* Her notes on the newest one, in room that's always kept: a Stop shows "How strong?" without moving anything. */}
      <ContractionNotes strength={noted?.data.strength} position={noted?.data.position} strengthShown={strengthOpen} positionShown={!!noted}
        onStrength={(strength) => noted && note(noted, { strength })} onPosition={(position) => noted && note(noted, { position })} />
      {/* One line each, so a second phone's timer never pushes this session's numbers off the first screen. */}
      {others.map((row) => {
        const seconds = (now.getTime() - new Date(row.occurred_at).getTime()) / 1000;
        return <View key={row.id} style={{ flexDirection: "row", alignItems: "center", gap: 8, paddingLeft: 16, borderRadius: radii.card, backgroundColor: c.tile }}>
          <View accessible accessibilityLabel={`Another one is still timing, started ${friendlyTime(row.occurred_at, minute, timeZone)}, ${secondsWords(seconds)}`} style={{ flex: 1 }}>
            <Copy numeric kind="label" limit={1.5}>{`Also timing · ${fullWords(seconds)}`}</Copy>
          </View>
          <Button secondary title="Stop" accessibilityLabel="Stop this one" maxFontSizeMultiplier={1.3} onPress={() => void stop(row)} />
        </View>;
      })}
      {/* What needs her, such as "Sign-in needed to sync", above this session's numbers, never under a long list. Under every
          Stop, so one showing up never moves a button she's about to tap. */}
      <SyncStatus only="alerts" />
      <NowCard now={sheet.now} rule={rule} rows={session} at={now} unsure={unsureLine(family.voice)} voice={family.voice} />
      {/* The whole session under it, in rounded numbers: the long view. The now card above keeps the exact ones. */}
      <SessionCard title={!session.length ? "This session" : cutOff ? coverage(session.length) : `This session · since ${sheet.began}`}
        weeks={progress ? progressWords(progress) : ""} stats={sheet.stats} />
      {/* Being offline already has its one calm line, under this session's list. */}
      {!!care.error && b.online !== false && !b.unreachable && <View style={{ gap: 8 }}>
        <Notice>Showing what’s on this phone. {care.error}</Notice>
        <Button secondary title="Try again" onPress={() => void care.refresh()} />
      </View>}
      {/* Only once there's a pattern to draw, so it takes no room before. */}
      <SpacingChart points={points} summary={chartSummary} now={chartNow} timeZone={timeZone} />
      {/* Its room is fixed, and it sits under the cards: switching only changes the list below it (UI-07). */}
      {session.length > 0 && <ListMode mode={listMode} onChange={(mode) => void b.commit((state) => ({ ...state, contractionList: mode })).catch(() => undefined)} />}
      {session.length ? listMode === "one" ? <OneList items={oneList} render={listed} /> : <HourList hours={hours} opened={opened} onToggle={toggleHour} render={listed} />
        : <Copy kind="small" tone="muted">{loadingCare ? "Loading contractions…" : "Nothing timed in this session yet."}</Copy>}
      {/* The quiet line, under this session's numbers, with its room kept: a Start or Stop's "syncing" never moves them, or the timer. */}
      <SyncStatus only="line" reserve />
    </View>
    {/* Every contraction before this session, one line each until she opens it: today's first, then each earlier day. */}
    {earlier.today.length > 0 && <Section title="Earlier today">
      <FoldList folds={todayFolds} opened={opened} onToggle={toggleHour} render={listed} />
    </Section>}
    {/* Shown whenever there may be more, even before any earlier day is loaded: the newest 500 can all be this session. */}
    {(earlier.days.length > 0 || mayBeMore) && <Section title="Earlier days">
      <FoldList folds={dayFolds} opened={opened} onToggle={toggleHour} render={listedOnDay} />
      {/* While loading it says so; after a failure it says that, and a tap tries the same page again. */}
      {!!olderBefore && !!older.error && !older.loading && <Copy kind="small" tone="error" limit={1.5}>{`Earlier days couldn’t load. ${older.error}`}</Copy>}
      {(daysShown < earlier.days.length || mayBeMore) && <Button secondary title={older.loading ? "Loading…" : olderBefore && older.error ? "Try again" : "Show earlier days"} disabled={older.loading}
        onPress={() => olderBefore && older.error ? void older.refresh() : showEarlierDays()} />}
    </Section>}
    {/* The water breaking, at any week: under this session, so the timer and its numbers never move for it. Parents only. */}
    {!!child && unborn && canChangeBaby(b.state.bootstrap, child) && <WaterRow child={child} week={week} voice={family.voice} />}
    {/* From 37 weeks: when they left and checked in, one tap each, under this session so the timer never moves for it. */}
    {!!child && unborn && birthDayDue(child, week) && canChangeBaby(b.state.bootstrap, child) && <Section title="Birth day">
      <BirthDaySteps child={child} onEdit={(row) => router.push({ pathname: "/birth-day", params: { child: child.id, edit: row.id } })} />
      <QuietRow title="Add another moment" detail="Water broke, epidural, and more" onPress={() => router.push({ pathname: "/birth-day", params: { child: child.id } })} />
    </Section>}
    <DoctorNote childId={childId} voice={family.voice} child={child} week={week} />
    <CallSheetCard retry={() => void care.refresh()} loading={loadingCare} sheetAt={(at, baby, zone) => {
      const active = currentSession(rows, at);
      const progressAt = baby?.due_date ? pregnancyProgress(baby.due_date, profileToday(at, zone)) : null;
      return callSheet(active, progressAt, at, zone, sessionCutOff(rows, active, care.incomplete), history, mayBeMore);
    }} sheet={sheet} calls={calls} model={callSheetModel} hospital={callSheetModel.hospitalLines} child={child} minute={minute} timeZone={timeZone} />
    {/* Tell her partner, when to call, her doctor's number and the bag, in one place. */}
    <LaborCard child={child} today={today} running={!!running} week={week} family={family} />
    <View style={{ gap: 2 }}>
      <Copy kind="small" tone="muted">{cdcWarningSignsLine}</Copy>
      <MedicalSource source={cdcWarningSignsSource} url={cdcWarningSignsUrl} />
    </View>
    <Copy kind="small">{careTeamLine(family.voice)}</Copy>
    <MedicalSource source="ACOG, when labor begins" url={contractionSourceUrl} />
    <MedicalSource source="ACOG, preterm labor" url={pretermSourceUrl} />
    <MedicalSource source="MedlinePlus, preterm labor" url={medlinePretermSourceUrl} />
    <HealthNote />
  </Screen>;
}

const nothing = "–";
/** "10 contractions · about 2.8 minutes apart · about 40 seconds long", or that there are too few to average. */
const compact = ({ count, averageApart, averageSeconds }: Spread, spoken = false) => !count ? "none timed"
  : averageApart === undefined && averageSeconds === undefined ? `${count} timed, too few to average`
    : [`${count} contraction${count === 1 ? "" : "s"}`, averageApart === undefined ? "" : (spoken ? aboutApartSpoken : aboutApart)(averageApart),
      averageSeconds === undefined ? "" : (spoken ? aboutLongSpoken : aboutLong)(averageSeconds)].filter(Boolean).join(spoken ? ", " : " · ");
/** Said under the session card when it leaves breaks out. */
const breaksNotCounted = `Breaks over ${stretchBreakMs / 60_000} min aren’t counted`;
/** What "apart" means, in words, on the card. */
const apartMeans = "Apart is from the start of one to the start of the next.";

/**
 * The care team's guidance, as a short lead and its signs as a list: the same reviewed words as `contractionGuidance`,
 * laid out to read at a glance, and always shown. Its text stops growing at 1.5×, as the timer's other lines do, so at
 * the largest size it's a few lines, not screens.
 */
function GuidanceNotice({ guidance: { lead, listLead, items } }: { guidance: ReturnType<typeof contractionGuidanceList> }) {
  const c = useColors();
  return <View style={{ padding: 16, borderRadius: radii.notice, backgroundColor: c.tile, gap: 6 }}>
    <Copy kind="label" limit={1.5}>{lead}</Copy>
    <Copy kind="small" limit={1.5}>{listLead}</Copy>
    {items.map((item) => <View key={item} style={{ flexDirection: "row", gap: 8, paddingLeft: 4 }}>
      <Copy kind="small" limit={1.5}>{"•"}</Copy>
      <View style={{ flex: 1 }}><Copy kind="small" limit={1.5}>{item}</Copy></View>
    </View>)}
  </View>;
}

/**
 * Right now first: the last hour's count, spacing and length, the biggest numbers on the screen, each with its unit in
 * words, then the last 30 minutes and how the spacing moved since the hour before. Under them her rule, with the same
 * window of her timing beside it in the same words, and the line to call if she isn't sure. It reports them and never
 * says what they mean.
 */
function NowCard({ now: { hour, half, trend }, rule, rows, at, unsure, voice }: { now: NowStats; rule: LaborRule | null; rows: readonly BabyRecord[]; at: Date; unsure: string; voice: Voice }) {
  const c = useColors(), { fontScale } = useWindowDimensions(), beside = rule ? ruleBeside(rule, rows, at, voice) : null,
    few = hour.count > 0 && hour.averageApart === undefined && hour.averageSeconds === undefined,
    tiles = [
      { label: hour.count === 1 ? "contraction" : "contractions", value: String(hour.count), spoken: `${hour.count} timed` },
      // "4 min 36 sec" doesn't fit a third of an SE at this size; "4:36" does, and its label says what the two numbers are.
      { label: "min:sec apart", value: hour.averageApart === undefined ? nothing : clockWords(hour.averageApart), spoken: hour.averageApart === undefined ? "" : `about ${fullWords(hour.averageApart)} apart, start to start` },
      { label: "seconds long", value: hour.averageSeconds === undefined ? nothing : String(Math.round(hour.averageSeconds)), spoken: hour.averageSeconds === undefined ? "" : `about ${fullWords(hour.averageSeconds)} long` },
    ];
  return <View style={{ borderRadius: radii.card, backgroundColor: c.surface, paddingVertical: 12, paddingHorizontal: 12, gap: 6 }}>
    <Copy kind="label" align="center" limit={1.5}>Last hour</Copy>
    <View accessible accessibilityLabel={`Last hour: ${[...tiles.map((tile) => tile.spoken), few ? "too few to average" : ""].filter(Boolean).join(", ")}`} style={{ flexDirection: "row" }}>
      {tiles.map((tile, index) => <View key={tile.label} style={{ flex: 1, alignItems: "center", gap: 2, paddingHorizontal: 4, borderLeftWidth: index ? 1 : 0, borderColor: c.border }}>
        {/* One line, never "4:3 / 3": at the largest sizes it shrinks to its third of the card instead. */}
        <Text key={fontScale} maxFontSizeMultiplier={1.4} numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.5} style={{ fontFamily: fonts.semibold, fontSize: 36, lineHeight: 42, color: c.text, fontVariant: ["tabular-nums"] }}>{tile.value}</Text>
        {/* One long word ("contractions") shrinks to its column rather than breaking mid-word at the largest sizes. */}
        <Copy kind="small" align="center" limit={1.5} fit={!tile.label.includes(" ")}>{tile.label}</Copy>
      </View>)}
    </View>
    {few && <Copy kind="small" align="center" limit={1.5}>{`Averages start at ${fewestForAverage} contractions`}</Copy>}
    {!!strongWords(hour) && <Copy numeric kind="small" align="center" limit={1.5}>{strongWords(hour)}</Copy>}
    {/* Short on screen ("about 4 min 10 sec apart"); VoiceOver hears it in full. */}
    <View accessible accessibilityLabel={`Last 30 minutes: ${compact(half, true)}`}><Copy numeric kind="small" align="center" limit={1.5}>{`Last 30 minutes: ${compact(half)}`}</Copy></View>
    {!!trend && <Copy kind="small" align="center" limit={1.5}>{trendWords[trend]}</Copy>}
    <Copy kind="small" tone="muted" align="center" limit={1.5}>{apartMeans}</Copy>
    {/* What the timer checks her contractions against, always there so she knows, with her own numbers beside it in the
        same words: no tick, colour or "met". Changed in her doctor's note below. */}
    {!!rule && !!beside && <View style={{ gap: 2, borderTopWidth: 1, borderColor: c.border, paddingTop: 6 }}>
      <Copy numeric kind="small" align="center" limit={1.5}>{ruleLine(rule)}</Copy>
      <View accessible accessibilityLabel={beside.spoken}>
        <Copy numeric kind="small" align="center" limit={1.5}>{beside.rule}</Copy>
        <Copy numeric kind="small" align="center" limit={1.5}>{beside.timing}</Copy>
      </View>
      <Copy kind="small" align="center" limit={1.5}>{unsure}</Copy>
    </View>}
  </View>;
}

/**
 * This session in three big, rounded numbers ("69 timed · ~5 min apart · ~40 sec long"), under the now card, which keeps
 * the exact ones. VoiceOver hears the exact ones here too, as "This session". Breaks left out are said once, plainly.
 */
function SessionCard({ title, weeks, stats: { count, averageSeconds, averageApart, breaks } }: { title: string; weeks: string; stats: CallSheet["stats"] }) {
  const c = useColors(), { fontScale } = useWindowDimensions(),
    spoken = [`${count} timed`, averageSeconds === undefined ? "" : `average length ${fullWords(averageSeconds)}`, averageApart === undefined ? "" : `average apart ${fullWords(averageApart)}, start to start`, breaksLeftOut(breaks)],
    tiles = [{ value: String(count), label: "timed" }, { value: averageApart === undefined ? nothing : roughMinutes(averageApart), label: "apart" }, { value: averageSeconds === undefined ? nothing : roughSeconds(averageSeconds), label: "long" }];
  return <View style={{ borderRadius: radii.card, backgroundColor: c.surface, paddingVertical: 12, paddingHorizontal: 16, gap: 8 }}>
    <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "baseline", justifyContent: "space-between", columnGap: 12 }}>
      <Copy numeric kind="label" tone="muted" limit={1.5}>{title}</Copy>
      {!!weeks && <Copy numeric kind="small" tone="muted" limit={1.5}>{weeks}</Copy>}
    </View>
    {count > 0 && <View accessible accessibilityLabel={`This session: ${spoken.filter(Boolean).join(", ")}`} style={{ flexDirection: "row" }}>
      {tiles.map((tile) => <View key={tile.label} style={{ flex: 1, alignItems: "center", gap: 2, paddingHorizontal: 6 }}>
        {/* "~5 min" stays one line, shrinking to its third of the card at the largest sizes. */}
        <Text key={fontScale} maxFontSizeMultiplier={1.4} numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.6} style={{ fontFamily: fonts.semibold, fontSize: 24, lineHeight: 30, color: c.text, fontVariant: ["tabular-nums"] }}>{tile.value}</Text>
        <Copy kind="small" tone="muted" align="center" limit={1.5}>{tile.label}</Copy>
      </View>)}
    </View>}
    {breaks > 0 && <Copy kind="small" tone="muted" align="center" limit={1.5}>{breaksNotCounted}</Copy>}
  </View>;
}

/** A break between two contractions: a divider with how long, not "49:50 apart" on a row. */
function BreakLine({ gap }: { gap: Break }) {
  return <View accessible accessibilityLabel={breakSpoken(gap.minutes)} style={{ paddingVertical: 8, paddingHorizontal: 16, alignItems: "center" }}>
    <Copy numeric kind="small" tone="muted" limit={1.5}>{`— ${breakWords(gap.minutes)} —`}</Copy>
  </View>;
}

/** A header: the hour (or stretch, or day) big on the left; a short summary on the right, its numbers bold. */
type Heading = { label: string; parts: readonly Part[]; spoken: string; pinned: boolean };
/** A header. The newest hours can't be closed; an older one opens and closes in place, below its header (UI-07). */
function FoldHeader({ heading, open, onToggle }: { heading: Heading; open: boolean; onToggle: () => void }) {
  const c = useColors(), style = { minHeight: 48, paddingVertical: 10, paddingHorizontal: 16, flexDirection: "row" as const, alignItems: "center" as const, gap: 10, backgroundColor: c.tile,
    borderTopLeftRadius: radii.grouped, borderTopRightRadius: radii.grouped, ...(open ? {} : { borderBottomLeftRadius: radii.grouped, borderBottomRightRadius: radii.grouped }) };
  const words = <>
    <View style={{ minWidth: 64 }}><Copy numeric kind="heading" limit={1.5}>{heading.label}</Copy></View>
    <View style={{ flex: 1 }}>
      <Copy numeric kind="small" tone="muted" limit={1.5}>{heading.parts.map((part, index) => part.bold
        ? <Text key={index} style={{ fontFamily: fonts.semibold, color: c.text }}>{part.text}</Text> : part.text)}</Copy>
    </View>
  </>;
  if (heading.pinned) return <View accessible accessibilityRole="header" accessibilityLabel={heading.spoken} style={style}>{words}</View>;
  return <PressTarget accessibilityRole="button" accessibilityLabel={heading.spoken} accessibilityState={{ expanded: open }} accessibilityHint={open ? "Hides these contractions" : "Shows these contractions"} onPress={onToggle} style={style}>
    {words}
    <Icon name={open ? "chevron-up" : "chevron-down"} size={18} color={c.muted} />
  </PressTarget>;
}

/** "7 min 3 sec" with each number tied to its unit, so a narrow column wraps between "7 min" and "3 sec", never inside. */
const unitsKept = (text: string) => text.replace(/(\d) (min|sec)/g, "$1\u00A0$2");
/** The three columns, the same in the labels and every row, so they line up at any text size. */
const columns = [{ flex: 0.95 }, { flex: 1.15 }, { flex: 1.3, alignItems: "flex-end" as const }];
/** Said once per open hour, over its rows. Hidden from VoiceOver: each row says what it is. */
function ColumnLabels() {
  const c = useColors();
  return <View accessibilityElementsHidden importantForAccessibility="no-hide-descendants" style={{ flexDirection: "row", gap: 8, paddingHorizontal: 16, paddingVertical: 6, borderTopWidth: 0.5, borderColor: c.border }}>
    {["Started", "Apart", "Length"].map((label, index) => <View key={label} style={columns[index]}><Copy kind="small" tone="muted" limit={1.5}>{label}</Copy></View>)}
  </View>;
}

/** What an earlier day lists when open: each stretch's time as a label, then its rows and breaks. */
type FoldItem = HourItem | { kind: "label"; key: string; words: string; spoken: string };
/**
 * One section: its header, and when open its column labels and rows in a grouped card under it. Plain views in the page's
 * own scroll: a closed section draws none of its rows, and the rows themselves are memo'd, so a long labor and a long
 * history stay light (no list nested in the page's scroll view).
 */
function Fold({ heading, items, open, onToggle, render, footer }: { heading: Heading; items: readonly FoldItem[]; open: boolean;
  onToggle: () => void; render: (row: Listed) => React.ReactElement; footer?: React.ReactNode }) {
  const c = useColors();
  return <View style={{ marginTop: 8 }}>
    <FoldHeader heading={heading} open={open} onToggle={onToggle} />
    {open && items.length > 0 && <View style={{ backgroundColor: c.surface, borderBottomLeftRadius: radii.grouped, borderBottomRightRadius: radii.grouped, overflow: "hidden" }}>
      <ColumnLabels />
      {items.map((item) => <View key={item.key} style={{ borderTopWidth: 0.5, borderColor: c.border }}>
        {item.kind === "row" ? render(item.row) : item.kind === "break" ? <BreakLine gap={item.gap} />
          : <View accessible accessibilityRole="header" accessibilityLabel={item.spoken} style={{ paddingHorizontal: 16, paddingTop: 10, paddingBottom: 4 }}><Copy numeric kind="small" tone="muted" limit={1.5}>{item.words}</Copy></View>}
      </View>)}
    </View>}
    {footer}
  </View>;
}

/**
 * This session by hour, newest first (`hourGroups`). A closed hour draws none of its rows: a labor of 100 or more stays
 * light. A break is a divider inside its hour, or between two. Memo'd, so the second clock never redraws it.
 */
const HourList = memo(function HourList({ hours, opened, onToggle, render }: { hours: HourGroup[]; opened: Readonly<Record<string, boolean>>; onToggle: (key: string) => void; render: (row: Listed) => React.ReactElement }) {
  return <View>
    {hours.map((group) => <Fold key={group.key} heading={group} items={group.items} open={hourOpen(group, opened)} onToggle={() => onToggle(group.key)} render={render}
      footer={group.breakAfter ? <BreakLine gap={group.breakAfter} /> : null} />)}
  </View>;
});

/** "By hour" or "One list": two segments in a control of fixed height, each a full 44-point target. */
function ListMode({ mode, onChange }: { mode: "hours" | "one"; onChange: (mode: "hours" | "one") => void }) {
  const c = useColors(), options = [{ value: "hours" as const, label: "By hour" }, { value: "one" as const, label: "One list" }];
  return <View accessibilityRole="radiogroup" accessibilityLabel="Show the list" style={{ height: 44, flexDirection: "row", borderRadius: 12, padding: 2, backgroundColor: c.tile }}>
    {options.map((option) => {
      const on = mode === option.value;
      // 40 points drawn inside the 44-point control, and 2 more above and below to touch: a full 44-point target.
      return <PressTarget key={option.value} accessibilityRole="radio" accessibilityLabel={option.label} accessibilityState={{ selected: on, checked: on }} hitSlop={{ top: 2, bottom: 2 }}
        onPress={() => { if (!on) { tap(); onChange(option.value); } }}
        style={{ flex: 1, height: 40, borderRadius: 10, alignItems: "center", justifyContent: "center", backgroundColor: on ? c.surface : "transparent" }}>
        {/* One line that never grows past its room, so the control's height never changes. */}
        <Text numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.7} maxFontSizeMultiplier={1.3}
          style={{ fontFamily: on ? fonts.semibold : fonts.medium, fontSize: 15, lineHeight: 20, color: on ? c.text : c.muted }}>{option.label}</Text>
      </PressTarget>;
    })}
  </View>;
}

/** Where a new hour starts in the one list: a thin line with its time, and no numbers. */
function HourDivider({ label, spoken }: { label: string; spoken: string }) {
  const c = useColors();
  return <View accessible accessibilityRole="header" accessibilityLabel={spoken} style={{ flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: 16, paddingTop: 8, paddingBottom: 2 }}>
    <Copy numeric kind="small" tone="muted" limit={1.5}>{label}</Copy>
    <View style={{ flex: 1, height: 0.5, backgroundColor: c.border }} />
  </View>;
}

/**
 * This session as one list, newest first: the same rows as by hour, with the column labels once at the top, a thin
 * divider where each hour starts, and every break where it fell. Plain memo'd rows, so 150 and more stay smooth.
 */
const OneList = memo(function OneList({ items, render }: { items: readonly ListItem[]; render: (row: Listed) => React.ReactElement }) {
  const c = useColors();
  return <View style={{ marginTop: 8, backgroundColor: c.surface, borderRadius: radii.grouped, overflow: "hidden" }}>
    <ColumnLabels />
    {items.map((item) => <View key={item.key} style={item.kind === "row" ? { borderTopWidth: 0.5, borderColor: c.border } : undefined}>
      {item.kind === "row" ? render(item.row) : item.kind === "break" ? <BreakLine gap={item.gap} /> : <HourDivider label={item.label} spoken={item.spoken} />}
    </View>)}
  </View>;
});

/** Earlier stretches or days, one line each, closed until she opens one (in place, below its line). */
const FoldList = memo(function FoldList({ folds, opened, onToggle, render }: { folds: (Heading & { key: string; items: FoldItem[] })[];
  opened: Readonly<Record<string, boolean>>; onToggle: (key: string) => void; render: (row: Listed) => React.ReactElement }) {
  return <View>
    {folds.map((fold) => <Fold key={fold.key} heading={fold} items={fold.items} open={hourOpen(fold, opened)} onToggle={() => onToggle(fold.key)} render={render} />)}
  </View>;
});

/** A small word beside a length: "Strong" (her mark) or "short" (under 20 seconds, worth checking). Quiet, never a warning colour. */
function Tag({ children, filled }: { children: string; filled?: boolean }) {
  const c = useColors();
  return <View style={{ borderRadius: 8, paddingHorizontal: 6, paddingVertical: 1, borderWidth: filled ? 0 : 0.5, borderColor: c.border, backgroundColor: filled ? c.accentTint : "transparent" }}>
    <Copy kind="small" tone={filled ? "accent" : "muted"} limit={1.3}>{children}</Copy>
  </View>;
}

/**
 * One contraction, one line in three columns: when it started, how far apart from the one before, how long it lasted, in
 * minutes and seconds ("3 min 56", "44 sec"). At the largest text a column may wrap, and the columns stay lined up. One tap
 * opens its times to fix. Only one with no end gets a clock (the minute's, for whether it's still timing), so a stopped row
 * is drawn once and never again for a tick.
 */
const SessionRow = memo(function SessionRow({ gap: { record, seconds, apart }, at, now }: { gap: Listed; at: string; now?: Date }) {
  const c = useColors(), length = seconds !== undefined ? unitsKept(rowDuration(seconds)) : now && isContractionTiming(record, now) ? "Timing now" : "No end time",
    short = seconds !== undefined && seconds < shortSeconds, strength = record.data.strength ? strengthWords[record.data.strength] : "";
  return <PressTarget accessibilityRole="button" accessibilityHint="Opens its times to fix" onPress={() => router.push({ pathname: "/edit", params: { id: record.id, kind: record.kind } })}
    accessibilityLabel={[at, seconds !== undefined ? `${fullWords(seconds)} long` : length.toLowerCase(), strength && `marked ${strength.toLowerCase()}`, short ? "short, worth checking" : "", apart === undefined ? "" : `${fullWords(apart)} apart`].filter(Boolean).join(", ")}
    style={{ minHeight: 46, paddingVertical: 4, paddingHorizontal: 16, flexDirection: "row", alignItems: "center", gap: 8, backgroundColor: c.surface }}>
    {/* A time stays whole ("10:57 PM", never "10:57 P / M"): at the largest sizes it shrinks to its column instead. */}
    <View style={columns[0]}><Copy numeric limit={1.5} fit>{at}</Copy></View>
    <View style={columns[1]}><Copy numeric tone="muted" limit={1.5}>{apart === undefined ? "" : unitsKept(rowDuration(apart))}</Copy></View>
    <View style={[columns[2], { flexDirection: "row", flexWrap: "wrap", justifyContent: "flex-end", alignItems: "center", gap: 6 }]}>
      <Copy numeric kind={seconds !== undefined ? "label" : "small"} tone={seconds !== undefined ? undefined : "muted"} limit={1.5}>{length}</Copy>
      {!!strength && <Tag filled>{strength}</Tag>}
      {short && <Tag>short</Tag>}
    </View>
  </PressTarget>;
});

interface CallSheetPreviewState {
  identity: string;
  mode: "copy" | "share";
  accessSig: string;
  contentSig: string;
  selected: ReadonlySet<string>;
  frozenText: string;
  frozenOptions: readonly CallSheetOption[];
  staleReason?: "access" | "content";
  busy: boolean;
  problem: string;
}

/** Beside the phone: what labor and delivery will ask, ready to read out, copy or send after preview, and who she chose to call. */
function CallSheetCard({
  loading, retry, sheetAt,
  sheet,
  calls,
  model,
  hospital = [],
  child,
  minute,
  timeZone,
}: {
  loading: boolean;
  retry: () => void;
  sheetAt: (at: Date, baby: Child | null, zone: string) => CallSheet;
  sheet: CallSheet;
  calls: CallLine[];
  model: CallSheetModel;
  hospital?: readonly string[];
  child: Child | null;
  minute: Date;
  timeZone: string;
}) {
  const b = useBaby(), c = useColors(), toast = useToast(),
    childId = child?.id ?? null,
    draftScope = callSheetSymptomsScope(b.state.bootstrap, b.owner, child),
    draftScopeKey = draftScope ? JSON.stringify([draftScope.owner, draftScope.child_id, draftScope.space_id ?? null, draftScope.generation ?? null]) : "",
    storedSymptoms = readCallSheetSymptoms(b.state, b.owner, child),
    sending = useRef(false),
    writeId = useRef(0),
    [saveFailed, setSaveFailed] = useState(false),
    [symptomsFor, setSymptomsFor] = useState(draftScopeKey),
    [symptoms, setSymptoms] = useState(storedSymptoms),
    [preview, setPreview] = useState<CallSheetPreviewState | null>(null),
    { count } = sheet.stats, { hour, half, trend } = sheet.now;

  if (symptomsFor !== draftScopeKey) {
    writeId.current++;
    setSaveFailed(false);
    setSymptomsFor(draftScopeKey);
    setSymptoms(storedSymptoms);
  }

  const changeSymptoms = (value: string) => {
    setSymptoms(value);
    if (!draftScope) return;
    const id = ++writeId.current;
    void b.commit((state) => {
      const next = { ...state.callSheetSymptoms };
      if (!value) {
        delete next[draftScope.key];
      } else {
        next[draftScope.key] = {
          text: value,
          owner: draftScope.owner,
          child_id: draftScope.child_id,
          ...(draftScope.space_id ? { space_id: draftScope.space_id } : {}),
          ...(draftScope.generation !== undefined ? { generation: draftScope.generation } : {}),
        };
      }
      if (!Object.keys(next).length) {
        const { callSheetSymptoms: _, ...rest } = state;
        return rest;
      }
      return { ...state, callSheetSymptoms: next };
    }).then(
      () => { if (writeId.current === id) setSaveFailed(false); },
      () => { if (writeId.current === id) setSaveFailed(true); },
    );
  };

  const readLatestSnapshot = () => {
    const latestState = b.latest?.() ?? b.state;
    const latestTimeZone = latestState.bootstrap?.profile.timezone ?? timeZone;
    const at = new Date(Math.max(minute.getTime(), Date.now()));
    const latestToday = profileToday(at, latestTimeZone);
    const latestChild = timingChild(latestState, latestToday);
    const latestChildId = latestChild?.id ?? null;
    const latestAccess = callSheetAccessSignature(latestState, b.owner, latestChildId, latestTimeZone);
    const latestRecords = latestState === b.state ? b.records : pendingRecords(latestState);
    const latestBorn = latestChild ? bornAt(latestChild, latestTimeZone) : null;
    const latestModel = buildCallSheetModel(latestRecords, latestChild, latestState.bootstrap, b.owner, at, latestTimeZone, latestBorn,
      laborScreenDisplay(latestState, latestRecords, b.owner, latestChild, "call_sheet", latestBorn), b.units);
    const latestSymptoms = latestState.callSheetSymptoms !== b.state.callSheetSymptoms
      ? readCallSheetSymptoms(latestState, b.owner, latestChild)
      : symptoms;
    const renderedContractions = latestState === b.state ? [] : onceEach(ownContractions(b.records, childId));
    const latestContractions = latestState === b.state ? renderedContractions : onceEach(ownContractions(latestRecords, latestChildId));
    const contractionsChanged =
      renderedContractions.length !== latestContractions.length ||
      latestContractions.some((row, index) => !sameRow(row, renderedContractions[index]));
    // Only the bounded care read knows which history pages and coverage notices apply.
    const latestSheet = sheetAt(at, latestChild, latestTimeZone);
    const latestContent = callSheetContentSignature(latestSheet, latestSymptoms, latestModel);
    return { identity: JSON.stringify([b.owner, latestChildId]), latestAccess, latestModel, latestSymptoms, latestSheet, latestContent, contractionsChanged: contractionsChanged || latestChildId !== childId };
  };

  // Compare and edit the preview on the same clock as confirmation. The background
  // card may still show the previous minute or session until its next timer tick.
  const live = preview ? readLatestSnapshot() : null;
  const accessChanged = !!preview && (live?.latestAccess !== preview.accessSig || preview.staleReason === "access");
  const contentChanged = !!preview && !accessChanged &&
    (live?.contractionsChanged || live?.latestContent !== preview.contentSig || preview.staleReason === "content");
  const stale = loading || accessChanged || contentChanged;

  const openPreview = (mode: "copy" | "share") => {
    if (loading) return;
    const snapshot = readLatestSnapshot();
    const empty = new Set<string>();
    setPreview({
      mode,
      identity: snapshot.identity,
      accessSig: snapshot.latestAccess,
      contentSig: snapshot.latestContent,
      selected: empty,
      frozenText: callSheetExportText(snapshot.latestSheet, snapshot.latestSymptoms, snapshot.latestModel, empty),
      frozenOptions: snapshot.latestModel.options,
      busy: false,
      problem: "",
    });
  };

  const closePreview = () => {
    setPreview((current) => (current?.busy ? current : null));
  };

  const toggleOption = (key: string) => {
    setPreview((current) => {
      if (!live || stale || !current || current.busy || current.staleReason || live.latestAccess !== current.accessSig || live.latestContent !== current.contentSig) return current;
      const next = new Set(current.selected);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return {
        ...current,
        selected: next,
        frozenText: callSheetExportText(live.latestSheet, live.latestSymptoms, live.latestModel, next),
        problem: "",
      };
    });
  };

  const refreshPreview = () => {
    const { identity, latestAccess, latestModel, latestSymptoms, latestSheet, latestContent, contractionsChanged } = readLatestSnapshot();
    if (loading || contractionsChanged) {
      setPreview((current) => current && { ...current, staleReason: "content" });
      return;
    }
    setPreview((current) => {
      if (!current || current.busy) return current;
      const nextSelected = identity !== current.identity
        ? new Set<string>()
        : pruneCallSheetSelection(current.selected, current.frozenOptions, latestModel.options);
      return {
        ...current,
        identity,
        accessSig: latestAccess,
        contentSig: latestContent,
        selected: nextSelected,
        frozenText: callSheetExportText(latestSheet, latestSymptoms, latestModel, nextSelected),
        frozenOptions: latestModel.options,
        staleReason: undefined,
        problem: "",
      };
    });
  };

  const confirmPreview = async () => {
    if (!preview || preview.busy || sending.current || stale) return;
    const { latestAccess, latestModel, latestSymptoms, latestSheet, latestContent, contractionsChanged } = readLatestSnapshot();
    const latestText = callSheetExportText(latestSheet, latestSymptoms, latestModel, preview.selected);
    const accessLost = latestAccess !== preview.accessSig;
    const detailsChanged = contractionsChanged || latestContent !== preview.contentSig || latestText !== preview.frozenText;
    if (accessLost || detailsChanged) {
      setPreview((current) => current ? {
        ...current,
        staleReason: accessLost ? "access" : "content",
        problem: accessLost
          ? "Access changed, so nothing was sent. Update the preview to continue."
          : "Details updated, so nothing was sent. Update the preview to continue.",
      } : null);
      return;
    }
    const { mode, frozenText } = preview;
    sending.current = true;
    setPreview((current) => (current ? { ...current, busy: true, problem: "" } : null));
    try {
      if (mode === "copy") {
        if (!await Clipboard.setStringAsync(frozenText)) throw new Error("Clipboard unavailable");
        setPreview(null);
        toast("Copied.");
      } else {
        await Share.share({ message: frozenText });
        setPreview(null);
      }
    } catch {
      setPreview((current) => (current ? {
        ...current,
        busy: false,
        problem: mode === "copy" ? "That couldn’t be copied. Try again." : "Could not open sharing. Try again.",
      } : null));
    } finally {
      sending.current = false;
    }
  };

  return <Section title="Hospital call sheet">
    <Card>
      {!!sheet.progress && <Copy numeric kind="label" limit={1.5}>{progressWords(sheet.progress)}</Copy>}
      {!!model.water && <Copy numeric kind="small" limit={1.5}>{model.water.line}</Copy>}
      {hospital.map((line) => <Copy key={line} numeric kind="small" limit={1.5}>{line}</Copy>)}
      {model.privateLines?.map((line, index) => <Copy key={`${index}:${line}`} numeric kind="small" tone="muted" limit={1.5}>{line}</Copy>)}
      {!!model.privateHidden && <Copy kind="small" tone="muted" limit={1.5}>Some of your private checks are hidden until this phone syncs.</Copy>}
      {/* What's happening now first, as Copy and Share give it; the whole session after, smaller. */}
      {count > 0 && <View style={{ gap: 2 }}>
        <Copy numeric kind="label" limit={1.5}>{`Last hour: ${spreadWords(hour)}`}</Copy>
        {!!notesWords(hour) && <Copy numeric kind="small" limit={1.5}>{`Last hour notes: ${notesWords(hour)}`}</Copy>}
        <Copy numeric kind="small" limit={1.5}>{`Last 30 minutes: ${spreadWords(half)}`}</Copy>
        {!!trend && <Copy kind="small" limit={1.5}>{trendWords[trend]}</Copy>}
        <Copy kind="small" tone="muted" limit={1.5}>Spacing is measured start to start.</Copy>
      </View>}
      {!!sheet.firstToday && <Copy numeric kind="small" limit={1.5}>{`First contraction today: ${sheet.firstToday}`}</Copy>}
      <Copy numeric kind="small" tone={count ? "muted" : undefined} limit={1.5}>{loading && !count ? "Loading contractions…" : sheet.partial ? coverage(count) : sheet.began ? `Timed since ${sheet.began}` : "Nothing timed in this session yet"}</Copy>
      {count > 0 && <Copy numeric kind="small" tone="muted" limit={1.5}>{`Whole session: ${sessionWords(sheet.stats)}`}</Copy>}
      {sheet.recent.length > 0 && <View style={{ gap: 2 }}>
        <Copy kind="small" tone="muted" limit={1.5}>{`Last ${sheet.recent.length}, newest first`}</Copy>
        {sheet.recent.map((line) => <Copy key={line.id} numeric kind="small" limit={1.5}>{callSheetLine(line)}</Copy>)}
      </View>}
      <Field label="Other symptoms" value={symptoms} onChange={changeSymptoms} placeholder="Fluid, bleeding, baby’s movement, pain" />
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
        <Button secondary icon="copy-outline" title="Copy" disabled={loading} onPress={() => openPreview("copy")} />
        <Button secondary icon="share-outline" title="Share" disabled={loading} onPress={() => openPreview("share")} />
      </View>
      {loading && <Button secondary title="Retry loading contractions" onPress={retry} />}
      {saveFailed && <View accessibilityLiveRegion="polite" style={{ gap: 8 }}>
        <Notice error>Symptoms couldn’t be saved on this phone. Try again before leaving.</Notice>
        <Button secondary title="Retry saving symptoms" onPress={() => changeSymptoms(symptoms)} />
      </View>}
      {calls.map((line) => <CallContact key={line.key} line={line} />)}
    </Card>
    <Sheet visible={!!preview} title={preview?.mode === "share" ? "Preview before sharing" : "Preview before copying"} onClose={closePreview} busy={preview?.busy}>
      {!!preview && <>
        {loading ? <View accessibilityLiveRegion="polite" style={{ gap: 8 }}>
          <Notice>Loading contractions… You can retry if this takes too long.</Notice>
          <Button secondary title="Retry loading contractions" onPress={retry} />
        </View> : stale && <View accessibilityLiveRegion="polite" style={{ gap: 8 }}>
          <Notice error>
            {accessChanged
              ? "Access changed while this preview was open. Update the preview to review what can be included."
              : "Details updated while this preview was open. Update the preview before continuing."}
          </Notice>
          <Button secondary title="Update preview" onPress={refreshPreview} />
        </View>}
        {!stale && (preview.frozenOptions.length > 0 ? <View style={{ gap: 4 }}>
          <Copy kind="label" limit={1.5}>Optional details to include</Copy>
          <Copy kind="small" tone="muted" limit={1.5}>Unchecked by default. Select only what you want in this message.</Copy>
          {preview.frozenOptions.map((option) => (
            <Choice
              key={option.key}
              label={option.label}
              detail={option.detail}
              selected={preview.selected.has(option.key)}
              disabled={preview.busy}
              onPress={() => toggleOption(option.key)}
            />
          ))}
        </View> : <Copy kind="small" tone="muted" limit={1.5}>Only contraction timing and any symptoms you typed are included.</Copy>)}
        {!stale && <View style={{ gap: 6 }}>
          <Copy kind="label" limit={1.5}>{preview.mode === "share" ? "Exact text to share" : "Exact text to copy"}</Copy>
          <View accessible accessibilityLabel={`Outgoing text preview. ${preview.frozenText}`}
            style={{ borderRadius: radii.card, padding: 14, backgroundColor: c.surface, borderWidth: 1, borderColor: c.border }}>
            <Copy numeric kind="small" limit={1.5}>{preview.frozenText}</Copy>
          </View>
        </View>}
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
          <Button
            title={preview.mode === "share" ? "Share text" : "Copy text"}
            icon={preview.mode === "share" ? "share-outline" : "copy-outline"}
            disabled={stale || preview.busy}
            onPress={() => void confirmPreview()}
          />
          <Button secondary title="Close" disabled={preview.busy} onPress={closePreview} />
        </View>
        <SheetProblem>{preview.problem}</SheetProblem>
      </>}
    </Sheet>
  </Section>;
}
