import { HealthNote } from "../components/health-note";
import { useRef, useState } from "react";
import { Share, Text, View, useWindowDimensions } from "react-native";
import * as Clipboard from "expo-clipboard";
import { router } from "expo-router";
import { useBaby } from "@/lib/context";
import { callSheet, callSheetLine, callSheetText, clockWords, coverage, currentSession, doctorNote, isContractionTiming, ownContractions, runningContractions, runningGap, secondsWords, sessionCutOff, sessionStats, sessions, sinceLastContraction, weeksDays, withGaps, type CallSheet } from "@/lib/contractions";
import { messageFor, type BabyRecord } from "@/lib/models";
import { cdcWarningSignsLine, cdcWarningSignsSource, cdcWarningSignsUrl, contractionGuidance, contractionSourceUrl, pretermSourceUrl, medlinePretermSourceUrl } from "@/lib/medical-wording";
import { careWrite, logCare, queueSessionAction } from "@/lib/quick-care";
import { friendlyTime } from "@/lib/care-format";
import { pregnancyProgress, profileToday, timingChild } from "@/lib/timing";
import { useTodayCare } from "@/lib/today-care";
import { Button, Card, Copy, Field, Grouped, Notice, PressTarget, QuietRow, Screen, Section, fonts, radii, tap, useColors, useToast } from "@/components/ui";
import { useSecondClock } from "@/components/feed-timer";
import { useMinuteClock } from "@/components/care-glance";
import { LaborCard, useLaborFamily } from "../components/labor-card";
import { DoctorNote } from "@/components/doctor-note";
import { RuleBanner, RuleParked } from "../components/labor-rule";
import { useLaborAlert } from "../lib/labor-alert";
import { activeRule, matchPast, ruleLine } from "../lib/labor-rule";
import { doctorNoteLabel } from "../lib/voice-words";
import { careTeamLine } from "../lib/voice-words";
import { callSheetLines, pinnedCall, type CallLine } from "../lib/contacts";
import { CallContact, PinnedCall } from "@/components/call-contact";
import { MedicalSource } from "@/components/medical-source";
import { SyncStatus } from "@/components/sync-status";
import { HelpButton } from "@/components/tab-stack";
import { BirthDaySteps, WaterRow } from "@/components/birth-day";
import { canChangeBaby } from "../lib/spaces";
import { birthDayDue, recentWater, waterWords } from "../lib/birth-day";

/** Contractions read for this screen: a whole long labor, with room to spare. */
const loadLimit = 500;
/** A line kept for its room while it has nothing to say: unseen, and skipped by VoiceOver. */
const unseen = (hidden: boolean) => (hidden ? { accessibilityElementsHidden: true, importantForAccessibility: "no-hide-descendants" as const } : {});
/** The room the unseen clock and spacing lines take under Start or Stop, each with its gap, at the size they grow to. */
const unseenBelow = (fontScale: number, clock: boolean, spacing: boolean) =>
  (clock ? 28 * Math.min(fontScale || 1, 1.4) + 4 : 0) + (spacing ? 2 * 20 * Math.min(fontScale || 1, 1.3) + 4 : 0);
/** One big target, half asleep and mid-contraction: the first tap starts the clock, the next stops it. Each one saves. */
export default function Contractions() {
  const b = useBaby(), c = useColors(), toast = useToast(), { fontScale, height } = useWindowDimensions(), minute = useMinuteClock(),
    // An iPhone SE: everything down to this session's list has to fit without scrolling.
    small = !!height && height < 700,
    [, setExpiryTick] = useState(0),
    timeZone = b.state.bootstrap!.profile.timezone,
    today = profileToday(minute, timeZone),
    child = timingChild(b.state, today),
    childId = child?.id ?? null,
    // A long labor runs past one page: enough pages for this session's start, its count and its averages.
    care = useTodayCare({ kinds: ["contraction"], limit: loadLimit, pages: loadLimit / 100, child: childId }),
    rows = ownContractions(care.all, childId),
    // Always ticking: the last hour keeps moving after a stop, as older ones drop out of it.
    tickNow = useSecondClock(true),
    now = new Date(Math.max(tickNow.getTime(), Date.now())),
    [running, ...others] = runningContractions(rows, childId, now),
    writing = useRef(false),
    progress = child?.due_date ? pregnancyProgress(child.due_date, today) : null,
    week = progress?.week,
    // Timed together, with a break of over 2 hours between sessions. Only this one is counted and averaged.
    session = currentSession(rows, now),
    earlier = sessions(rows).slice(session.length ? 1 : 0),
    cutOff = sessionCutOff(rows, session, care.incomplete),
    sheet = callSheet(session, progress, now, timeZone, cutOff),
    // On her partner's phone, timing for her: "Kami's contractions", and the guidance about her. Only when that's
    // been said; until then, everyday words.
    family = useLaborFamily(child), support = family.support,
    guidance = contractionGuidance(week, family.voice),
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
    // Her water breaking from the last two days, for the call sheet's text (`recentWater`); a false alarm only when
    // there's no real one. Parents only, as the step is, and on the second clock that's caught up since the phone woke (`now`).
    parentHere = unborn && canChangeBaby(b.state.bootstrap, child),
    water = parentHere ? recentWater(b.records, childId, now) ?? recentWater(b.records, childId, now, true) : undefined;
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
  const toggle = () => running ? stop(running) : save(() => logCare(b, careWrite("contraction", childId, {}, new Date())), "Started");
  const elapsed = running ? secondsWords((now.getTime() - new Date(running.occurred_at).getTime()) / 1000) : "";
  const apartNow = running ? runningGap(rows, running) : undefined;
  const recent = !running ? sinceLastContraction(rows, now) : null;
  const subline = running
    ? apartNow !== undefined ? `${secondsWords(apartNow)} from last start` : ""
    : recent
      ? [`${secondsWords(recent.sinceStart)} since last start`, recent.lastDuration !== undefined ? `last ${secondsWords(recent.lastDuration)}` : ""].filter(Boolean).join(" · ")
      : "";
  const drawnDown = unseenBelow(fontScale, !running, !subline) / 2;
  // Earlier sessions, up to 30 rows in all with this one.
  let room = 30 - Math.min(session.length, 30);
  const older = earlier.flatMap((one) => { const shown = one.slice(0, Math.max(0, room)); room -= shown.length; return shown.length ? [shown] : []; });
  const listed = (gap: ReturnType<typeof withGaps>[number]) => <SessionRow key={gap.record.id} gap={gap} at={friendlyTime(gap.record.occurred_at, minute, timeZone)} now={now} />;
  // Started and Stopped, with Undo, sit at the bottom edge rather than over this session's numbers.
  return <Screen title={support?.name ? `${support.name}’s contractions` : "Contractions"} back compactTitle={small} lowToasts
    action={<HelpButton />}>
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
      {!!guidance && <Notice>{guidance}</Notice>}
      {/* One line each, so a second phone's timer never pushes this session's numbers off the first screen. */}
      {others.map((row) => {
        const seconds = (now.getTime() - new Date(row.occurred_at).getTime()) / 1000;
        return <View key={row.id} style={{ flexDirection: "row", alignItems: "center", gap: 8, paddingLeft: 16, borderRadius: radii.card, backgroundColor: c.tile }}>
          <View accessible accessibilityLabel={`Another one is still timing, started ${friendlyTime(row.occurred_at, minute, timeZone)}, ${secondsWords(seconds)}`} style={{ flex: 1 }}>
            <Copy numeric kind="label">{`Also timing · ${clockWords(seconds)}`}</Copy>
          </View>
          <Button secondary title="Stop" accessibilityLabel="Stop this one" maxFontSizeMultiplier={1.3} onPress={() => void stop(row)} />
        </View>;
      })}
      {/* What needs her, such as "Sign-in needed to sync", above this session's numbers, never under a long list. Under every
          Stop, so one showing up never moves a button she's about to tap. */}
      <SyncStatus only="alerts" />
      <StatStrip stats={sessionStats(session)} rule={rule ? ruleLine(rule) : ""} />
      {/* Being offline already has its one calm line, under this session's list. */}
      {!!care.error && b.online !== false && !b.unreachable && <Notice>Showing what’s on this phone. {care.error}</Notice>}
      {/* One line: when this session began, and how far along. */}
      <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "baseline", justifyContent: "space-between", columnGap: 12, marginTop: 4 }}>
        <Copy numeric kind="label">{!session.length ? "This session" : cutOff ? coverage(session.length) : `Timing began ${sheet.began}`}</Copy>
        {!!progress && <Copy numeric kind="small" tone="muted">{weeksDays(progress)}</Copy>}
      </View>
      {session.length ? <Grouped separatorInset={16}>{withGaps(session).slice(0, 30).map(listed)}</Grouped>
        : <Copy kind="small" tone="muted">Tap Start when one begins, and Stop when it ends.</Copy>}
      {/* The quiet line, under this session's numbers, with its room kept: a Start or Stop's "syncing" never moves them, or the timer. */}
      <SyncStatus only="line" reserve />
    </View>
    {/* The water breaking, at any week: under this session, so the timer and its numbers never move for it. Parents only. */}
    {!!child && unborn && canChangeBaby(b.state.bootstrap, child) && <WaterRow child={child} week={week} voice={family.voice} />}
    {/* From 37 weeks: when they left and checked in, one tap each, under this session so the timer never moves for it. */}
    {!!child && unborn && birthDayDue(child, week) && canChangeBaby(b.state.bootstrap, child) && <Section title="Birth day">
      <BirthDaySteps child={child} onEdit={(row) => router.push({ pathname: "/birth-day", params: { child: child.id, edit: row.id } })} />
      <QuietRow title="Add another moment" detail="Water broke, epidural, and more" onPress={() => router.push({ pathname: "/birth-day", params: { child: child.id } })} />
    </Section>}
    <DoctorNote childId={childId} voice={family.voice} child={child} week={week} />
    <CallSheetCard sheet={sheet} calls={calls} water={water ? { at: friendlyTime(water.occurred_at, now, timeZone), words: waterWords(water.data.water, false), falseAlarm: water.data.false_alarm === true } : undefined} />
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
    {/* Past sessions last: the call sheet, the call button and when to call come first. */}
    {older.length > 0 && <Section title="Earlier">
      {older.map((one) => <View key={one[0].id} style={{ gap: 8 }}>
        <Copy numeric kind="small" tone="muted">{`Timing began ${friendlyTime(one[one.length - 1].occurred_at, minute, timeZone)}`}</Copy>
        <Grouped separatorInset={16}>{withGaps(one).map(listed)}</Grouped>
      </View>)}
    </Section>}
    <HealthNote />
  </Screen>;
}

const nothing = "–";
/** Count, average length and average spacing, readable at a glance. It reports them and never says what they mean. */
function StatStrip({ stats: { count, averageSeconds, averageApart }, rule }: { stats: ReturnType<typeof sessionStats>; rule: string }) {
  const c = useColors(), { fontScale } = useWindowDimensions(),
    tiles = [
      { label: "Timed", value: String(count), spoken: `${count} timed` },
      { label: "Avg length", value: averageSeconds === undefined ? nothing : clockWords(averageSeconds), spoken: averageSeconds === undefined ? "" : `average length ${secondsWords(averageSeconds)}` },
      { label: "Avg apart", value: averageApart === undefined ? nothing : clockWords(averageApart), spoken: averageApart === undefined ? "" : `average apart ${secondsWords(averageApart)}, start to start` },
    ];
  // The caption sits inside the card, so the list below starts a line higher on a small phone.
  return <View style={{ borderRadius: radii.card, backgroundColor: c.surface, paddingVertical: 10, gap: 6 }}>
    <View accessible accessibilityLabel={`This session: ${tiles.map((tile) => tile.spoken).filter(Boolean).join(", ")}`} style={{ flexDirection: "row" }}>
      {tiles.map((tile, index) => <View key={tile.label} style={{ flex: 1, alignItems: "center", gap: 2, paddingHorizontal: 4, borderLeftWidth: index ? 1 : 0, borderColor: c.border }}>
        <Text key={fontScale} maxFontSizeMultiplier={1.5} style={{ fontFamily: fonts.semibold, fontSize: 26, lineHeight: 32, color: c.text, fontVariant: ["tabular-nums"] }}>{tile.value}</Text>
        <Copy kind="small" tone="muted" limit={1.5}>{tile.label}</Copy>
      </View>)}
    </View>
    <Copy kind="small" tone="muted" align="center">Spacing is measured start to start</Copy>
    {/* What the timer checks her contractions against: always there, so she knows. Changed in her doctor's note below. */}
    {!!rule && <Copy numeric kind="small" tone="muted" align="center">{rule}</Copy>}
  </View>;
}

/** One contraction: when it began and how far from the one before on the left, how long it lasted on the right. */
function SessionRow({ gap: { record, seconds, apart }, at, now }: { gap: ReturnType<typeof withGaps>[number]; at: string; now: Date }) {
  const c = useColors(), length = seconds !== undefined ? clockWords(seconds) : isContractionTiming(record, now) ? "Timing" : "No end";
  return <PressTarget accessibilityRole="button" onPress={() => router.push({ pathname: "/record/[id]", params: { id: record.id } })}
    accessibilityLabel={[at, seconds !== undefined ? `${secondsWords(seconds)} long` : length === "Timing" ? "timing now" : "no end time", apart === undefined ? "" : `${secondsWords(apart)} apart`].filter(Boolean).join(", ")}
    style={{ minHeight: 52, paddingVertical: 8, paddingHorizontal: 16, flexDirection: "row", alignItems: "center", gap: 12, backgroundColor: c.surface }}>
    <View style={{ flex: 1, gap: 1 }}>
      <Copy numeric kind="label">{at}</Copy>
      {apart !== undefined && <Copy numeric kind="small" tone="muted">{`${clockWords(apart)} apart`}</Copy>}
    </View>
    <Copy numeric kind={seconds !== undefined ? "label" : "small"} tone={seconds !== undefined ? undefined : "muted"}>{length}</Copy>
  </PressTarget>;
}

/** Beside the phone: what labor and delivery will ask, ready to read out, copy or send, and who she chose to call. Measurements only. */
function CallSheetCard({ sheet, calls, water }: { sheet: CallSheet; calls: CallLine[]; water?: { at: string; words: string; falseAlarm?: boolean } }) {
  const toast = useToast(), [symptoms, setSymptoms] = useState(""), text = callSheetText(sheet, symptoms, water), { count, averageSeconds, averageApart } = sheet.stats;
  return <Section title="Hospital call sheet">
    <Card>
      {!!sheet.progress && <Copy numeric kind="label">{weeksDays(sheet.progress)}</Copy>}
      <Copy numeric kind="small">{sheet.partial ? coverage(count) : sheet.began ? `Timing began ${sheet.began}` : "Nothing timed in this session yet"}</Copy>
      {count > 0 && <Copy numeric kind="small">{[`${count} timed`, averageSeconds === undefined ? "" : `about ${secondsWords(averageSeconds)} long`,
        averageApart === undefined ? "" : `about ${secondsWords(averageApart)} apart, start to start`].filter(Boolean).join(" · ")}</Copy>}
      {sheet.recent.length > 0 && <View style={{ gap: 2 }}>
        <Copy kind="small" tone="muted">{`Last ${sheet.recent.length}, newest first`}</Copy>
        {sheet.recent.map((line) => <Copy key={line.id} numeric kind="small">{callSheetLine(line)}</Copy>)}
      </View>}
      <Field label="Other symptoms" value={symptoms} onChange={setSymptoms} placeholder="Fluid, bleeding, baby’s movement, pain" />
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
        <Button secondary icon="copy-outline" title="Copy" onPress={() => void Clipboard.setStringAsync(text).then(() => toast("Copied."), () => toast("That couldn’t be copied. Try again."))} />
        <Button secondary icon="share-outline" title="Share" onPress={() => void Share.share({ message: text }).catch(() => toast("Could not open sharing. Try again."))} />
      </View>
      {calls.map((line) => <CallContact key={line.key} line={line} />)}
    </Card>
  </Section>;
}
