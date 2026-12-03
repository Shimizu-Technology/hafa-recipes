import { HealthNote } from "../components/health-note";
import { useRef, useState } from "react";
import { Text, View, useWindowDimensions } from "react-native";
import { router } from "expo-router";
import { useBaby } from "@/lib/context";
import { contractionDetail, hourLine, isContractionTiming, lastHour, ownContractions, runningContractions, runningGap, secondsWords, sinceLastContraction, withGaps } from "@/lib/contractions";
import { messageFor, type BabyRecord } from "@/lib/models";
import { cdcWarningSignsLine, cdcWarningSignsSource, cdcWarningSignsUrl, contractionGuidance, contractionSourceUrl, pretermSourceUrl, medlinePretermSourceUrl } from "@/lib/medical-wording";
import { careWrite, logCare, queueSessionAction } from "@/lib/quick-care";
import { friendlyTime } from "@/lib/care-format";
import { pregnancyProgress, profileToday, timingChild } from "@/lib/timing";
import { useTodayCare } from "@/lib/today-care";
import { Button, Card, Copy, Empty, Grouped, Notice, PressTarget, Row, Screen, Section, fonts, radii, tap, typeScale, useColors, useToast } from "@/components/ui";
import { useSecondClock } from "@/components/feed-timer";
import { useMinuteClock } from "@/components/care-glance";
import { LaborCard, useLaborFamily } from "../components/labor-card";
import { DoctorNote } from "@/components/doctor-note";
import { careTeamLine } from "../lib/voice-words";
import { MedicalSource } from "@/components/medical-source";
import { SyncStatus } from "@/components/sync-status";

/** One big target, half asleep and mid-contraction: the first tap starts the clock, the next stops it. Each one saves. */
export default function Contractions() {
  const b = useBaby(), c = useColors(), toast = useToast(), { fontScale } = useWindowDimensions(), minute = useMinuteClock(),
    [, setExpiryTick] = useState(0),
    timeZone = b.state.bootstrap!.profile.timezone,
    today = profileToday(minute, timeZone),
    child = timingChild(b.state, today),
    childId = child?.id ?? null,
    care = useTodayCare({ kinds: ["contraction"], limit: 100, child: childId }),
    rows = ownContractions(care.all, childId),
    // Always ticking: the last hour keeps moving after a stop, as older ones drop out of it.
    tickNow = useSecondClock(true),
    now = new Date(Math.max(tickNow.getTime(), Date.now())),
    [running, ...others] = runningContractions(rows, childId, now),
    writing = useRef(false),
    week = child?.due_date ? pregnancyProgress(child.due_date, today)?.week : undefined,
    // On her partner's phone, timing for her: "Kami's contractions", and the guidance about her. Only when that's
    // been said; until then, everyday words.
    family = useLaborFamily(child), support = family.support,
    guidance = contractionGuidance(week, family.voice);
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
  const toggle = () => running ? stop(running) : save(() => logCare(b, careWrite("contraction", childId, {}, new Date())), "Started");
  const elapsed = running ? secondsWords((now.getTime() - new Date(running.occurred_at).getTime()) / 1000) : "";
  const apartNow = running ? runningGap(rows, running) : undefined;
  const recent = !running ? sinceLastContraction(rows, now) : null;
  const subline = running
    ? apartNow !== undefined ? `${secondsWords(apartNow)} from last start` : ""
    : recent
      ? [`${secondsWords(recent.sinceStart)} since last start`, recent.lastDuration !== undefined ? `last ${secondsWords(recent.lastDuration)}` : ""].filter(Boolean).join(" · ")
      : "";
  return <Screen title={support?.name ? `${support.name}’s contractions` : "Contractions"} back>
    <PressTarget accessibilityRole="button" accessibilityLabel={running ? [`Stop. Timing, ${elapsed}, started ${friendlyTime(running.occurred_at, minute, timeZone)}`, subline].filter(Boolean).join(". ") : subline ? `Start. ${subline}` : "Start"} accessibilityHint="Saves straight away" onPress={() => void toggle()}
      style={{ minHeight: 172, borderRadius: radii.card, alignItems: "center", justifyContent: "center", gap: 4, padding: 16, backgroundColor: c.addFill }}>
      <Text key={fontScale} maxFontSizeMultiplier={1.5} style={{ fontFamily: fonts.display, fontSize: 48, lineHeight: 56, color: c.onAdd }}>{running ? "Stop" : "Start"}</Text>
      {!!running && <Text key={`t:${fontScale}`} maxFontSizeMultiplier={1.4} style={{ fontFamily: fonts.semibold, fontSize: 22, lineHeight: 28, color: c.onAdd, fontVariant: ["tabular-nums"] }}>{elapsed}</Text>}
      {!!subline && <Text key={`s:${fontScale}`} maxFontSizeMultiplier={1.3} style={{ fontFamily: fonts.medium, fontSize: 15, lineHeight: 20, color: c.onAdd, textAlign: "center", fontVariant: ["tabular-nums"] }}>{subline}</Text>}
    </PressTarget>
    {/* Secondary to Start, and capped at the same 1.5× so it never outgrows it at the largest text sizes. */}
    <Button secondary icon="help-circle-outline" title="Open Help" maxFontSizeMultiplier={1.5} onPress={() => router.push("/help")} />
    {!!guidance && <Notice>{guidance}</Notice>}
    <SyncStatus />
    <DoctorNote childId={childId} voice={family.voice} />
    {others.map((row) => <Card key={row.id} tone="soft">
      <Copy kind="label">Another one is still timing</Copy>
      <Copy numeric kind="small" tone="muted">{`Started ${friendlyTime(row.occurred_at, minute, timeZone)} · ${secondsWords((now.getTime() - new Date(row.occurred_at).getTime()) / 1000)}`}</Copy>
      <Button secondary title="Stop this one" onPress={() => void stop(row)} />
    </Card>)}
    <Copy numeric kind="label">{hourLine(lastHour(rows, now))}</Copy>
    {/* Tell her partner, when to call, the numbers she saved and the bag, in one place under the timer. */}
    <LaborCard child={child} today={today} running={!!running} week={week} family={family} />

    {/* Being offline already has its one calm line, up top. */}
    {!!care.error && b.online !== false && !b.unreachable && <Notice>Showing what’s on this phone. {care.error}</Notice>}
    {rows.length ? <Section title="Recent">
      <Grouped>{withGaps(rows).slice(0, 30).map(({ record, apart }) => <Row key={record.id} numericTitle numericDetail title={friendlyTime(record.occurred_at, minute, timeZone)}
        detail={[contractionDetail(record, now), apart === undefined ? "" : `${secondsWords(apart)} apart`].filter(Boolean).join(" · ")}
        onPress={() => router.push({ pathname: "/record/[id]", params: { id: record.id } })} />)}</Grouped>
    </Section> : <Empty icon="pulse-outline" title="Nothing timed yet" body="Tap Start when one begins, and Stop when it ends." />}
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
