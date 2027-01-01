import { HealthNote } from "../components/health-note";
import { CareActions, headerActions } from "@/components/tab-stack";
import { View, useWindowDimensions } from "react-native";
import { useState } from "react";
import { Stack, router, useLocalSearchParams } from "expo-router";
import { useBaby } from "@/lib/context";
import { dayKey, recordDay } from "../lib/tracker";
import { ageMonths, cdcGrowthSource, chartFromChild, displayChartUnit, growthNotes, lastMonth, latestChange, measurementDay, measureLabel, measuredOn, percentileWords, visibleGrowthNotes, type ChartMeasure, type ChartSex, type GrowthPoint, type GrowthReference } from "../lib/growth-chart";
import { measurementLabels } from "../lib/care-format";
import { olderChild } from "../lib/child-home";
import { trackerById, trackerRoute } from "@/lib/trackers";
import { profileToday, timingChild, todayStage } from "@/lib/timing";
import { useGrowthCare } from "../lib/growth-care";
import { keyDate } from "../lib/tracker";
import { Button, Chips, Copy, Empty, PressTarget, useColors, Grouped, Notice, Row, Screen, Section } from "@/components/ui";
import { ChildFilter } from "@/components/child-filter";
import { useMinuteClock } from "@/components/care-glance";
import { MedicalSource } from "@/components/medical-source";
import { useOpenOnce } from "../components/more-logs";
import { GrowthChart } from "../components/growth-chart";
import { useVisitInfo } from "../lib/visit-titles";
import { canChangeBaby } from "../lib/spaces";

const ageWords = (months: number) => {
  if (months >= lastMonth) {
    const years = Math.floor(months / 12);
    return `${years} years old`;
  }
  const days = Math.round(months * 30.4375);
  return !days ? "At birth" : days < 14 ? `${days} day${days === 1 ? "" : "s"} old` : months < 3 ? `${Math.floor(days / 7)} weeks old` : `${Math.floor(months)} months old`;
};

/** Measurements and percentiles in the reference for the child's age when measured. */
export default function Growth() {
  const b = useBaby(), { child } = useLocalSearchParams<{ child?: string }>();
  // Opened for one baby, it stays theirs. One whose profile has gone, or who this account no longer sees, isn't swapped for a sibling (#1206).
  if (child && !b.state.bootstrap!.children.some((one) => one.id === child)) return <Screen title="Growth" back>
    <Stack.Screen options={headerActions(<CareActions />)} />
    <Notice>That baby’s profile is no longer available.</Notice>
    <Button secondary title="Open Growth" onPress={() => router.setParams({ child: undefined })} />
  </Screen>;
  return <AvailableGrowth />;
}

const infantMeasures = ["weight", "length", "head"] as const;
const olderMeasures = ["weight", "length", "bmi"] as const;
const dateLabel = (day: string) => keyDate(day).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" });

function AvailableGrowth() {
  const colors = useColors(), { fontScale } = useWindowDimensions();
  // Keep the screen ticking while idle. A save can rerender it between ticks,
  // so use the current instant for the whole screen on every render.
  useMinuteClock();
  const b = useBaby(), now = new Date(), timeZone = b.state.bootstrap!.profile.timezone, today = profileToday(now, timeZone),
    // Opened from a baby's growth log or record, it's that baby's chart, whoever Today shows.
    params = useLocalSearchParams<{ child?: string }>(),
    child = b.state.bootstrap!.children.find((one) => one.id === params.child) ?? timingChild(b.state, today), childId = child?.id ?? null,
    birthDate = child?.birth_date,
    care = useGrowthCare(childId),
    [selectedMeasure, setMeasure] = useState<ChartMeasure>("weight"),
    [pickedReference, setReference] = useState<{ childId: string | null; reference: GrowthReference } | null>(null),
    visitInfo = useVisitInfo(b, care.all.map(row => row.data.event_id as string | undefined), care.answer?.seq),
    saved = care.all.filter(row => childId && row.kind === "growth" && row.child_id === childId).map(row => ({
      row, day: measurementDay(row, recordDay(row.occurred_at, timeZone), timeZone, visitInfo), at: Date.parse(row.occurred_at),
    })),
    happened = saved.filter(entry => entry.at <= now.getTime()),
    // The clinic can already be on the second birthday while the profile is still a day behind.
    older = !!child && (olderChild(child, today) || happened.some(entry => olderChild(child, keyDate(entry.day)))),
    // Show the switch as soon as a clinic could be on that birthday, before any visit lookup returns.
    canSwitch = older || (!!child && olderChild(child, profileToday(now, "Pacific/Kiritimati"))),
    reference = canSwitch && pickedReference?.childId === childId ? pickedReference.reference : older ? "cdc" : "who",
    measures: readonly ChartMeasure[] = reference === "cdc" ? olderMeasures : infantMeasures,
    measure = measures.includes(selectedMeasure) ? selectedMeasure : "weight",
    // The profile says, once it has an answer. Until then she picks one here, for this baby only, and nothing is stored about them.
    [picked, setPicked] = useState<{ childId: string | null; sex: ChartSex } | null>(null),
    profileSex = child ? chartFromChild(child) : null,
    sex = (picked?.childId === childId ? picked.sex : null) ?? profileSex,
    open = useOpenOnce(),
    tracker = trackerById("growth")!,
    // A recorded birth can already have happened at the clinic while this
    // profile is a day behind. Keep the chart available across measure tabs.
    born = child && (todayStage(child, today) === "baby" || care.all.some(row => {
      if (!child.birth_date || row.child_id !== child.id || typeof row.data.event_id !== "string" || Date.parse(row.occurred_at) > now.getTime()) return false;
      const visit = visitInfo(row.data.event_id);
      return visit?.child_id === child.id && visit.data.completed_test && recordDay(visit.occurred_at, visit.data.timezone ?? timeZone) >= child.birth_date;
    })),
    // A visit may only record weight. Each measurement keeps its own date and unit.
    inAgeRange = (months: number) => reference === "cdc" ? months >= lastMonth : months <= lastMonth,
    recorded = birthDate ? happened.filter(entry => inAgeRange(ageMonths(birthDate, entry.day))).map(entry => entry.row) : [],
    history = (one: ChartMeasure) => child ? measuredOn(recorded, child, one === measure ? sex : null, one, timeZone, dayKey(today), visitInfo, b.units, reference)
      .filter(point => inAgeRange(point.months)) : [],
    series = { weight: history("weight"), length: history("length"), head: history("head"), bmi: history("bmi") },
    // Keep entries dated before birth reachable for correction, below the chart history.
    sinceBirth = (one: ChartMeasure) => series[one].filter(point => point.months >= 0),
    points = sinceBirth(measure),
    listed = [...series[measure].filter(point => point.months < 0), ...points].reverse(),
    listedIds = new Set(born ? listed.map(point => point.record?.id) : []),
    other = saved.filter(entry => !listedIds.has(entry.row.id)).sort((a, b) => b.day.localeCompare(a.day) || b.at - a.at),
    unit = displayChartUnit(measure, b.units),
    latestFor = (one: ChartMeasure) => sinceBirth(one).at(-1),
    partial = care.incomplete || care.stale || !!care.error,
    { cdc } = growthNotes;
  // Measured at a checkup, it says which, so the birth, the visits and what she logs read as one timeline.
  const visitTitle = (id: unknown) => typeof id === "string" && id ? visitInfo(id)?.title ?? "At a visit" : "",
    visitOf = (point: GrowthPoint) => point.record?.data.event_id;
  // A checkup on the birth day is that checkup, never "At birth" (D7): its title says which.
  const ageOf = (point: GrowthPoint) => (visitOf(point) && !Math.round(point.months * 30.4375) ? "" : ageWords(point.months)),
    // Setup's "At birth" is changed in Edit details. A caregiver can't, so they get the baby's page.
    parent = !!child && canChangeBaby(b.state.bootstrap, child);
  // The latest beside the one before, under the button so nothing above it moves when one is added (UI-07).
  const change = child && measure !== "bmi" ? latestChange(points, measure, { child, entries: recorded, now, timeZone, visitInfo, units: b.units, reference, source: (point) => point.atBirth ? "At birth" : point.goingHome ? "Going home" : visitTitle(visitOf(point)) || "Logged" }) : null;
  const labelFor = (one: ChartMeasure) => measureLabel(one, reference);
  const plotted = points.filter(point => point.onChart), latest = plotted.at(-1), label = labelFor(measure);
  const summary = latest ? `${label} chart. ${plotted.length} measurement${plotted.length === 1 ? "" : "s"}. The latest is ${latest.text}${latest.percentile === null ? "" : `, ${percentileWords(latest.percentile, reference)}`}.` : `${label} chart, with no measurements yet.`;
  const chooser = <Section title="Which chart">
    <Copy kind="small" tone="muted">CDC’s charts are separate for boys and girls.</Copy>
    <Chips label="Which chart" value={sex ?? ""} onChange={(next) => setPicked({ childId, sex: next as ChartSex })}
      options={[{ value: "girls", label: "Girls" }, { value: "boys", label: "Boys" }]} />
  </Section>;
  return <Screen title="Growth" subtitle={child?.name} back>
    <Stack.Screen options={headerActions(<CareActions />)} />
    <ChildFilter only={childId ?? undefined} onChoose={params.child ? (id) => router.setParams({ child: id || undefined }) : undefined} />
    {!child || !born ? <Empty icon="trending-up-outline" title="These start after birth" body="Add the birth date in Settings when your baby arrives." /> : <>
      {canSwitch && <Chips label="Age range" value={reference} scroll={fontScale >= 1.3} onChange={(next) => setReference({ childId, reference: next as GrowthReference })}
        options={[{ value: "who", label: "Birth to 24 months" }, { value: "cdc", label: "2 years and older" }]} />}
      <Section title={partial ? "Latest measurements on this phone" : "Latest measurements"}>
        <Grouped separatorInset={16}>
          {measures.map(one => {
            const point = latestFor(one), selected = measure === one,
              label = labelFor(one),
              value = point?.text ?? (care.loading ? "Loading…" : partial ? "Unavailable" : "Not recorded"),
              date = point ? dateLabel(point.day) : "";
            return <PressTarget key={one} accessibilityRole="radio" accessibilityState={{ checked: selected }}
              accessibilityLabel={[label, value, date].filter(Boolean).join(", ")} accessibilityHint="Shows the measurement history below"
              onPress={() => setMeasure(one)}
              style={{ paddingHorizontal: 16, paddingVertical: 10, minHeight: 48, borderLeftWidth: 4,
                borderLeftColor: selected ? colors.accent : "transparent", flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 8 }}>
              <View style={{ flexGrow: 1, flexShrink: 1 }}>
                <Copy kind="label" tone={selected ? "accent" : undefined}>{label}</Copy>
                {!!date && <Copy kind="small" numeric tone="muted">{date}</Copy>}
              </View>
              <Copy numeric kind="label">{selected ? "✓ " : ""}{value}</Copy>
            </PressTarget>;
          })}
        </Grouped>
      </Section>
      <Copy kind="heading">{label} history</Copy>
      {/* One place for it: picking here adds the chart under it, and nothing she tapped moves. With the profile's answer it waits at the bottom. */}
      {!profileSex && chooser}
      {partial && <Notice>Some measurements may be missing. {care.error}</Notice>}
      {sex && <GrowthChart sex={sex} measure={measure} unit={unit} points={points} label={summary} reference={reference} />}
      {/* In its own sheet, so the chart and list stay where they are; the new dot is there when it closes, with Undo in the toast. */}
      <Button secondary size="lg" icon="add" title="Add a measurement" onPress={() => open(trackerRoute(tracker, { child: child.id }))} />
      {measure === "bmi" && <Copy kind="small" tone="muted">BMI uses weight and standing height saved in the same measurement.</Copy>}
      {reference === "cdc" && measure === "length" && <Copy kind="small" tone="muted">This chart uses standing height.</Copy>}
      {!!change && <Section title="Change since last measurement">
        {change.lines.map((line) => <Copy key={line} kind="small">{line}</Copy>)}
      </Section>}
      {listed.length ? <Grouped>
        {listed.map((point) => <Row key={point.record?.id ?? "birth"} numericTitle numericDetail title={point.text}
          detail={[point.atBirth && "At birth", dateLabel(point.day), point.goingHome ? "Going home" : point.months >= 0 && !point.atBirth ? ageOf(point) : "", visitTitle(visitOf(point)), point.percentile !== null ? percentileWords(point.percentile, reference) : point.onChart ? "" : "Outside this chart"].filter(Boolean).join(" · ")}
          icon="trending-up-outline" onPress={() => router.push(point.record ? { pathname: "/record/[id]", params: { id: point.record.id } } : { pathname: "/child", params: { id: child.id, ...(parent ? { edit: "1" } : {}) } })} />)}
      </Grouped> : <Copy kind="small" tone="muted">Measurements you log show up here, and on that day in Tracker.</Copy>}
    </>}
    {!!other.length && <Section title="Other saved measurements">
      <Grouped>
        {other.map(({ row, day, at }) => <Row key={row.id} numericTitle numericDetail
          title={measurementLabels(row.data, b.units, !!child && olderChild(child, keyDate(day))) || row.title}
          detail={[dateLabel(day), visitTitle(row.data.event_id), birthDate && day < birthDate && "Before birth", at > now.getTime() && "Future measurement"].filter(Boolean).join(" · ")}
          icon="trending-up-outline" onPress={() => router.push({ pathname: "/record/[id]", params: { id: row.id } })} />)}
      </Grouped>
    </Section>}
    {born && <>
      {!!profileSex && chooser}
      <Section title="About these charts">
        {reference === "cdc" ? <>
          <Copy kind="small">Source: {cdcGrowthSource.name}. The original data are available free of charge on CDC’s website.</Copy>
          <MedicalSource source="CDC Growth Charts Data Files" url={cdcGrowthSource.url} />
        </> : <>
          <Copy kind="small">{cdc.attribution}</Copy>
          {cdc.lines.map((line) => <Copy key={line.text} kind="small">{`“${line.text}”`}</Copy>)}
          <MedicalSource source={cdc.lines[0].source} url={cdc.lines[0].url} />
          <MedicalSource source={cdc.lines[1].source} url={cdc.lines[1].url} />
        </>}
        <Copy kind="small" tone="muted">Age is counted from the birth date, and each percentile comes from CDC’s data file.</Copy>
        {reference === "who" && visibleGrowthNotes().map((note) => <Copy key={note} kind="small">{note}</Copy>)}
        <Copy kind="small">{cdc.non_endorsement}</Copy>
      </Section>
    </>}
    <HealthNote />
  </Screen>;
}
