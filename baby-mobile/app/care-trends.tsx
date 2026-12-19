import { Fragment, useState } from "react";
import { router, useLocalSearchParams } from "expo-router";
import { useBaby } from "@/lib/context";
import { useCareStats } from "@/lib/use-care-stats";
import { basedOn, statsNote, waitingEntries, type StatsDay } from "../lib/care-stats";
import { Button, Card, Copy, FilterChips, Loading, Notice, QuietRow, Screen, useColors } from "@/components/ui";
import { StatBars } from "../components/stat-bars";
import { useMinuteClock } from "@/components/care-glance";
import { compareDays, countChange, dailyBottles, perDay, trendRange, type Period, type CountLabel } from "../lib/care-trends";
import { bottleNote, duration, shortHours } from "../lib/care-format";
import { addDays, dayRange, keyDate, recordDay } from "../lib/tracker";
import { assignmentLabel } from "../lib/spaces";

export default function CareTrends() {
  const { child } = useLocalSearchParams<{ child?: string }>(), boot = useBaby().state.bootstrap;
  const baby = boot?.children.find(c => c.id === child);
  if (!boot || !baby) return <Screen title="Compare days" back><Notice>Open Stats again to choose a child.</Notice></Screen>;
  return <Report key={baby.id} child={baby.id} name={assignmentLabel(baby, boot)} />;
}

const sizes = [3, 7, 14].map(n => ({ label: `${n} days`, value: String(n) }));
const topics = ["Feeding", "Diapers", "Sleep"].map(label => ({ label, value: label }));
const date = (key: string) => keyDate(key).toLocaleDateString(undefined, { month: "short", day: "numeric" });
/** What each topic reads from a day and a period, and what a logged day means for it. */
const reads = {
  Feeding: { kind: "feeding", noun: "feeds", coverage: "feedingDays", day: (d: StatsDay) => d.feeding.count, cap: String },
  Diapers: { kind: "diaper", noun: "diapers", coverage: "diaperDays", day: (d: StatsDay) => d.diapers.count, cap: String },
  // A sleep past midnight is split across the two days, as on Stats.
  Sleep: { kind: "sleep", noun: "sleep", coverage: "sleepDays", day: (d: StatsDay) => d.sleep.total_minutes, cap: shortHours },
} as const;

function Report({ child, name }: { child: string; name: string }) {
  const c = useColors(), b = useBaby(), zone = b.state.bootstrap!.profile.timezone, now = useMinuteClock(),
    today = recordDay(now.toISOString(), zone),
    [size, setSize] = useState(7), [topic, setTopic] = useState<keyof typeof reads>("Feeding"),
    feeding = topic === "Feeding", read = reads[topic],
    answer = useCareStats(trendRange(today, size), child), stats = answer.stats,
    periods = stats && compareDays(stats, today, size),
    waiting = stats && periods ? waitingEntries(b.state, child, stats, zone) : 0,
    note = answer.fetchedAt && statsNote(answer.fetchedAt, !!answer.error, waiting, zone, now),
    coverage = read.coverage,
    labels: CountLabel[] = feeding ? ["Feeds"] : topic === "Diapers" ? ["Diapers", "Pee", "Poo"] : [];

  function open(p: Pick<Period, "from" | "to">, filter: string) {
    router.push({ pathname: "/stat-details", params: { child, kind: read.kind, filter,
      start: dayRange(p.from, zone).from, end: dayRange(p.to, zone).to, part: "period",
      // Sleep looks back from the report's own start, as its hours were counted, so a long sleep from the earlier period still shows.
      ...(read.kind === "sleep" && periods ? { statsStart: dayRange(periods[1].from, zone).from } : {}) } });
  }

  /** Each period's days under its own row, on one scale, the earlier paler: a week fits a phone without scrolling. */
  function bars(title: string, p: Period, earlier: boolean) {
    const days = stats!.days.filter(d => d.date >= p.from && d.date <= p.to);
    return <StatBars key={title + p.from} colors={[c.progressFill]} top={Math.max(...stats!.days.map(read.day))}
      bars={days.map(day => {
        const n = read.day(day), said = topic === "Sleep" ? duration(n) : String(n);
        return { key: day.date, partial: earlier, values: [n], cap: n ? read.cap(n) : "–",
          labels: [keyDate(day.date).toLocaleDateString(undefined, { weekday: "short" }), date(day.date)],
          spoken: `${date(day.date)}, ${title}, ${n ? said : "none logged"}` };
      })} onOpen={day => open({ from: day, to: day }, "All")} />;
  }

  function card(title: string, filter: string, value: (p: Period) => string, change?: string | null, spoken?: (p: Period) => string) {
    const chart = title === "Feeds" || title === "Diapers" || title === "Sleep";
    return <Card key={title}>
      {/* One line that shrinks at the largest text, so "Breastfeeding" never breaks mid-word. */}
      <Copy kind="heading" fit>{title}</Copy>
      {!!change && <Copy kind="label" numeric>{change}</Copy>}
      {periods?.map((p, i) => <Fragment key={p.from}>
        <QuietRow title={`${i ? "Previous" : "Latest"} · ${date(p.from)} – ${date(p.to)}`}
          detail={value(p)} spokenDetail={spoken?.(p)} onPress={() => open(p, filter)} />
        {chart && bars(title, p, !!i)}
      </Fragment>)}
    </Card>;
  }
  /** The average a day and what it rests on, the way Stats says it. */
  const average = (days: number, total: number, say: (n: number) => string) =>
    `${say(perDay(total, days)!)} per day · ${basedOn(days, size)}`,
    // Times keep their own rounding, so a few minutes over a week reads "under 1 min", never "0 min".
    time = (days: number, total: number) => `${duration(total / days)} per day · ${basedOn(days, size)}`,
    // A period whose only sleep carried over from the night before: its hours show on the bars, but, as on Stats, the
    // average waits for a day a sleep began on.
    sleepDetail = (p: Period, spoken = false) => p.sleepDays ? time(p.sleepDays, p.sleep) : !p.sleepShown ? "No sleep logged"
      : spoken ? "No average yet, starts after a full day is logged" : "– per day · starts after a full day is logged";

  return <Screen title="Compare days" back onRefresh={answer.refresh}>
    <Copy kind="heading">{name}</Copy>
    <FilterChips wrap label="Compare" value={topic} onChange={v => setTopic(v as keyof typeof reads)} options={topics} />
    <FilterChips wrap label="Days in each period" value={String(size)} onChange={v => setSize(Number(v))} options={sizes} />
    <Copy kind="small" tone="muted">{`Last ${size} full days through ${date(addDays(today, -1))} compared with the ${size} days before. Tap a date range to see its logs.`}</Copy>
    {answer.loading ? <Loading label="Comparing days…" /> : !periods ? <>
      <Notice>{answer.error || "Some days are missing from this report. Try a shorter range."}</Notice>
      <Button secondary title="Try again" onPress={() => void answer.refresh()} />
    </> : <>
      {!!note && <Notice>{note}</Notice>}
      {periods.every(p => !p[coverage] && !(topic === "Sleep" && p.sleepShown)) ? <Copy>No {read.noun} logged in either period.</Copy> : <>
        {periods.some(p => p[coverage] < size) &&
          <Copy kind="small">Some days have no logs. Averages use only days with {read.noun} logged.</Copy>}
        {labels.map(label => card(label, label === "Pee" || label === "Poo" ? label : "All", p =>
          p[coverage] ? average(p[coverage], p.count(label), String) : "No logs",
        !note && answer.queueCurrent ? countChange(periods, label) : null))}
        {topic === "Sleep" && card("Sleep", "All", p => sleepDetail(p), null, p => sleepDetail(p, true))}
        {feeding && periods.some(p => p.bottles) && card("Bottle amounts", "Bottle", p => {
          const daily = dailyBottles(p);
          return daily ? `${daily.text} per day · ${basedOn(p.feedingDays, size)}` : "No amount logged";
        }, null, p => {
          const daily = dailyBottles(p);
          return daily ? `${daily.spoken} per day, ${basedOn(p.feedingDays, size)}` : "No amount logged";
        })}
        {feeding && periods.some(p => dailyBottles(p)?.converted) && <Copy kind="small" tone="muted">{bottleNote}</Copy>}
        {feeding && periods.some(p => p.nursing) && card("Breastfeeding time", "Breast", p =>
          p.nursing ? time(p.feedingDays, p.nursing) : "No time logged")}
        <Copy kind="small" tone="muted">{feeding ? "Amounts and times include only what was recorded."
          : topic === "Sleep" ? "Only finished sleeps count. A sleep past midnight counts on both days."
          : "A mixed diaper counts once in Diapers and appears in both Pee and Poo."}</Copy>
      </>}
    </>}
  </Screen>;
}
