import { useState } from "react";
import { router, useLocalSearchParams } from "expo-router";
import { useBaby } from "@/lib/context";
import { useCareStats } from "@/lib/use-care-stats";
import { statsNote, waitingEntries } from "../lib/care-stats";
import { Button, Card, Copy, FilterChips, Loading, Notice, QuietRow, Screen } from "@/components/ui";
import { StatBars, useSeriesColors } from "../components/stat-bars";
import { useMinuteClock } from "@/components/care-glance";
import { compareDays, countChange, trendRange, type Period, type CountLabel } from "../lib/care-trends";
import { bottleNote, duration } from "../lib/care-format";
import { addDays, dayRange, keyDate, recordDay } from "../lib/tracker";
import { assignmentLabel } from "../lib/spaces";

export default function CareTrends() {
  const { child } = useLocalSearchParams<{ child?: string }>(), boot = useBaby().state.bootstrap;
  const baby = boot?.children.find(c => c.id === child);
  if (!boot || !baby) return <Screen title="Compare days" back><Notice>Open Stats again to choose a child.</Notice></Screen>;
  return <Report key={baby.id} child={baby.id} name={assignmentLabel(baby, boot)} />;
}

const sizes = [3, 7, 14].map(n => ({ label: `${n} days`, value: String(n) }));
const topics = ["Feeding", "Diapers"].map(label => ({ label, value: label }));
const date = (key: string) => keyDate(key).toLocaleDateString(undefined, { month: "short", day: "numeric" });
const perDay = (n: number, size: number) => Math.round(n / size * 10) / 10;

function Report({ child, name }: { child: string; name: string }) {
  const colors = useSeriesColors(), b = useBaby(), zone = b.state.bootstrap!.profile.timezone, now = useMinuteClock(),
    today = recordDay(now.toISOString(), zone),
    [size, setSize] = useState(7), [topic, setTopic] = useState("Feeding"),
    feeding = topic === "Feeding",
    answer = useCareStats(trendRange(today, size), child), stats = answer.stats,
    periods = stats && compareDays(stats, today, size),
    waiting = stats && periods ? waitingEntries(b.state, child, stats, zone) : 0,
    note = answer.fetchedAt && statsNote(answer.fetchedAt, !!answer.error, waiting, zone, now),
    coverage = feeding ? "feedingDays" : "diaperDays",
    labels: CountLabel[] = feeding ? ["Feeds"] : ["Diapers", "Pee", "Poo"];

  function open(p: Pick<Period, "from" | "to">, filter: string) {
    router.push({ pathname: "/stat-details", params: { child, kind: feeding ? "feeding" : "diaper", filter,
      start: dayRange(p.from, zone).from, end: dayRange(p.to, zone).to, part: "period" } });
  }

  function card(title: string, filter: string, value: (p: Period) => string, change?: string | null, spoken?: (p: Period) => string) {
    return <Card key={title}>
      {/* One line that shrinks at the largest text, so "Breastfeeding" never breaks mid-word. */}
      <Copy kind="heading" fit>{title}</Copy>
      {!!change && <Copy kind="label" numeric>{change}</Copy>}
      {stats && (title === "Feeds" || title === "Diapers") && <StatBars key={title + size} colors={colors}
        bars={stats.days.map(day => {
          const n = feeding ? day.feeding.count : day.diapers.count;
          return { key: day.date, partial: false, values: [n], cap: n ? String(n) : "–",
            labels: [keyDate(day.date).toLocaleDateString(undefined, { weekday: "short" }), date(day.date)],
            spoken: `${date(day.date)}, ${title}, ${n || "none logged"}` };
        })} onOpen={day => open({ from: day, to: day }, "All")} />}
      {periods?.map((p, i) => <QuietRow key={p.from}
        title={`${i ? "Previous" : "Latest"} · ${date(p.from)} – ${date(p.to)}`}
        detail={value(p)} spokenDetail={spoken?.(p)} onPress={() => open(p, filter)} />)}
    </Card>;
  }

  return <Screen title="Compare days" back onRefresh={answer.refresh}>
    <Copy kind="heading">{name}</Copy>
    <FilterChips wrap label="Compare" value={topic} onChange={setTopic} options={topics} />
    <FilterChips wrap label="Days in each period" value={String(size)} onChange={v => setSize(Number(v))} options={sizes} />
    <Copy kind="small" tone="muted">{`Last ${size} full days through ${date(addDays(today, -1))} compared with the ${size} days before. Tap a date range to see its logs.`}</Copy>
    {answer.loading ? <Loading label="Comparing days…" /> : !periods ? <>
      <Notice>{answer.error || "Some days are missing from this report. Try a shorter range."}</Notice>
      <Button secondary title="Try again" onPress={() => void answer.refresh()} />
    </> : <>
      {!!note && <Notice>{note}</Notice>}
      {periods.every(p => !p[coverage]) ? <Copy>No {feeding ? "feeds" : "diapers"} logged in either period.</Copy> : <>
        {periods.some(p => p[coverage] < size) &&
          <Copy kind="small">Some days have no logs. Averages use only days with {feeding ? "feeds" : "diapers"} logged.</Copy>}
        {labels.map(label => card(label, label === "Pee" || label === "Poo" ? label : "All", p => {
          const days = p[coverage], n = p.count(label);
          if (!days) return "No logs";
          const coverageNote = days < size ? ` · ${days} of ${size} days logged` : "";
          return `${n} logged · ${perDay(n, days)} per day${coverageNote}`;
        }, !note && answer.queueCurrent ? countChange(periods, label) : null))}
        {feeding && periods.some(p => p.bottles) && card("Bottle amounts", "Bottle", p => p.bottles?.text || "No amount logged", null, p => p.bottles?.spoken || "No amount logged")}
        {feeding && periods.some(p => p.bottles?.converted) && <Copy kind="small" tone="muted">{bottleNote}</Copy>}
        {feeding && periods.some(p => p.nursing) && card("Breastfeeding time", "Breast", p => p.nursing ? duration(p.nursing) : "No time logged")}
        <Copy kind="small" tone="muted">{feeding ? "Amounts and times include only what was recorded." : "A mixed diaper counts once in Diapers and appears in both Pee and Poo."}</Copy>
      </>}
    </>}
  </Screen>;
}
