import { useState } from "react";
import { View } from "react-native";
import { router, useLocalSearchParams } from "expo-router";
import { useBaby } from "@/lib/context";
import { useTodayCare } from "@/lib/today-care";
import { useMinuteClock } from "@/components/care-glance";
import { Button, Card, Copy, FilterChips, Grouped, Loading, Notice, Screen, useColors } from "@/components/ui";
import { RecordRow } from "@/components/record-row";
import { ChildFilter } from "@/components/child-filter";
import { Legend, SplitBar, StatBars, useSeriesColors } from "../components/stat-bars";
import { busiest, byTime, milkMix, peak, timeBars, type PatternKind } from "../lib/daily-patterns";
import { statFilters, statRows } from "../lib/stat-details";
import { assignmentLabel } from "../lib/spaces";
import { addDays, dayRange, keyDate, recordDay } from "../lib/tracker";
import { ozToMl } from "../lib/care-format";
import type { BabyRecord } from "../lib/models";

const topics = [{ label: "Feeds", value: "feeding" }, { label: "Diapers", value: "diaper" }, { label: "Sleep", value: "sleep" }];
const sizes = [3, 7, 14].map(n => ({ label: `${n} days`, value: String(n) }));
const date = (day: string) => keyDate(day).toLocaleDateString(undefined, { month: "short", day: "numeric" });
const ml = (v: number) => Math.round(v * 10) / 10 + " mL";

export default function DailyPatterns() {
  const { child } = useLocalSearchParams<{ child?: string }>(), boot = useBaby().state.bootstrap;
  const baby = boot?.children.find(c => c.id === child);
  // The activity and range stay put when she switches babies, as Stats keeps its range.
  const [kind, choose] = useState<PatternKind>("feeding"), [size, resize] = useState("7");
  if (!baby || !boot) return <Screen title="Daily patterns" back><Notice>Open Stats again to choose a child.</Notice></Screen>;
  return <Report key={baby.id} child={baby.id} name={assignmentLabel(baby, boot)} kind={kind} choose={choose} size={size} resize={resize} />;
}

function Report({ child, name, kind, choose, size, resize }: {
  child: string; name: string; kind: PatternKind; choose: (kind: PatternKind) => void; size: string; resize: (size: string) => void;
}) {
  const b = useBaby(), zone = b.state.bootstrap!.profile.timezone, today = recordDay(useMinuteClock().toISOString(), zone);
  const first = addDays(today, -Number(size)), start = dayRange(first, zone).from, end = dayRange(today, zone).from;
  const read = (one: PatternKind) => ({ kinds: [one], child, occurred_from: start, occurred_to: end, pages: 10, limit: 1000, poll: false,
    accepts: (row: BabyRecord) => row.kind === one && row.child_id === child && Date.parse(row.occurred_at) >= Date.parse(start) && Date.parse(row.occurred_at) < Date.parse(end) });
  // All three, so Busiest times answers for everything and the chart switches without a new read. One read each keeps a
  // week of one activity inside a single page, as before, so "another phone changed logs" only shows when it might apply.
  const reads = [useTodayCare(read("feeding")), useTodayCare(read("diaper")), useTodayCare(read("sleep"))];
  const care = { all: reads.flatMap(one => one.all), read: reads.every(one => one.read), loading: reads.some(one => one.loading),
    error: reads.find(one => one.error)?.error ?? "", incomplete: reads.some(one => one.incomplete), stale: reads.some(one => one.stale),
    multiPage: reads.some(one => one.multiPage), refresh: async () => { await Promise.all(reads.map(one => one.refresh())); } };
  const partial = care.incomplete || care.error || care.stale, range = { from: Date.parse(start), to: Date.parse(end) };
  return <Screen title="Daily patterns" back onRefresh={care.refresh}>
    <Copy kind="heading">{name}</Copy>
    <ChildFilter only={child} onChoose={id => router.setParams({ child: id })} />
    <FilterChips wrap label="Full days" options={sizes} value={size} onChange={resize} />
    <Copy kind="small" tone="muted">{date(first)} – {date(addDays(today, -1))} · Full days in {zone || "local time"}</Copy>
    {partial ? <>
      <Notice>{care.error || "Some logs may be missing."}{care.incomplete && size !== "3" ? " Try a shorter range." : ""}</Notice>
      <Button secondary title="Try again" busy={care.loading} onPress={() => void care.refresh()} />
    </>
      : !care.read ? <Loading label="Loading logs…" />
      : !care.all.length ? <Copy>No entries logged on these days.</Copy>
      : <>
        {care.multiPage && <Notice>Refresh if another phone changed logs while this loaded.</Notice>}
        <Busiest rows={care.all} child={child} range={range} />
        <FilterChips wrap label="Activity" options={topics} value={kind} onChange={value => choose(value as PatternKind)} />
        <TimeReport key={kind + start} rows={care.all} kind={kind} child={child} from={range.from} to={range.to} />
        {kind === "feeding" && <Milk rows={care.all} />}
      </>}
  </Screen>;
}

function Busiest({ rows, child, range }: { rows: BabyRecord[]; child: string; range: { from: number; to: number } }) {
  const b = useBaby(), lines = busiest(rows, child, b.owner, range, b.state.bootstrap!.profile.timezone);
  return <Card>
    <Copy kind="heading">Busiest times</Copy>
    {lines.map(line => <View key={line.label} accessible accessibilityLabel={line.spoken}
      style={{ flexDirection: "row", flexWrap: "wrap", justifyContent: "space-between", columnGap: 12, minHeight: 28, alignItems: "center" }}>
      <Copy kind="label">{line.label}</Copy>
      <Copy numeric tone={line.at ? undefined : "muted"}>{line.answer}</Copy>
    </View>)}
    <Copy kind="small" tone="muted">The 4-hour block with the most logs, from at least two days. Logs can’t predict hunger.</Copy>
  </Card>;
}

function Milk({ rows }: { rows: BabyRecord[] }) {
  const colors = useSeriesColors(), mix = milkMix(rows);
  return <Card>
    <Copy kind="heading">By bottle volume</Copy>
    {mix.items.length ? <>
      <SplitBar values={mix.values} colors={colors} label={mix.spoken} />
      <Legend colors={colors} items={mix.items} />
    </> : <Copy>No bottle amounts logged.</Copy>}
    {!!mix.missing && <Copy>{mix.missing} {mix.missing === 1 ? "bottle" : "bottles"} excluded because the amount was missing or zero.</Copy>}
    {!!mix.nursing && <Copy>{mix.nursing} nursing {mix.nursing === 1 ? "session" : "sessions"} logged separately. Time at the breast doesn’t tell us volume.</Copy>}
    {mix.converted && <Copy kind="small" tone="muted">Amounts are approximate using 1 oz ≈ {ozToMl} mL.</Copy>}
  </Card>;
}

function TimeReport({ rows, kind, child, from, to }: {
  rows: BabyRecord[]; kind: PatternKind; child: string; from: number; to: number;
}) {
  const [filter, setFilter] = useState("All"), b = useBaby();
  const selected = statRows(rows, kind, child, b.owner, { from, to }, filter);
  return <>
    <Copy kind="heading">Time of day</Copy>
    {/* One scrolling row, like the stat details' filter, so a larger text size never wraps it 3 + 1 (UI-01). */}
    {kind !== "sleep" && <FilterChips label="Show by time" value={filter} onChange={setFilter}
      options={statFilters[kind].map(value => ({ value, label: value === "Breast" ? "Nursing" : value }))} />}
    {selected.length ? <Times key={filter} filter={filter} rows={selected} kind={kind} /> : <Copy>No matching entries on these days.</Copy>}
  </>;
}

function Times({ rows, kind, filter }: { filter: string; rows: BabyRecord[]; kind: PatternKind }) {
  const b = useBaby(), c = useColors(), [open, setOpen] = useState(""), [limit, show] = useState(10);
  const groups = byTime(rows, b.state.bootstrap!.profile.timezone), busiest = peak(groups, "count");
  const biggest = kind === "feeding" && peak(groups, "median");
  const labels: Record<string, string> = { Breast: "nursing sessions", Bottle: "bottles", Other: "other feeds", Pee: "pee diapers", Poo: "poo diapers", Dry: "dry diapers" };
  const noun = labels[filter] ?? (kind === "feeding" ? "feeds" : kind === "sleep" ? "sleep starts" : "diapers");
  const group = groups.find(one => one.label === open);
  let details: string[] = [];
  if (group?.records.length) {
    const { records, days, amounts, median, total, pee, poo } = group, n = records.length;
    details = [n === 1 ? "1 entry" : n + " entries", days === 1 ? "1 day" : days + " days"];
    if (kind === "diaper" && filter !== "Dry") details.push(pee + " pee", poo + " poo");
    if (median !== null) {
      details.push(amounts.length === 1 ? "1 bottle of " + ml(total) :
        `${ml(total)} across ${amounts.length} bottles · Typical ${ml(median)} (${ml(amounts[0])} to ${ml(amounts[amounts.length - 1])})`);
    }
  }
  return <>
    <Copy>{busiest ? `Most ${noun} logged · ${busiest}` : `No clear busiest time for ${noun} yet`}</Copy>
    <Card>
      <StatBars fromStart bars={timeBars(groups, noun)} colors={[c.progressFill]} selected={open} hint="Shows this time’s logs below"
        onOpen={key => { setOpen(key === open ? "" : key); show(10); }} />
    </Card>
    {!!biggest && <Copy>Largest typical bottle · {biggest}</Copy>}
    <Copy kind="small" tone="muted">{kind === "feeding"
      ? "Times reflect logged feed starts. Typical size is the median recorded bottle amount. These logs can’t predict hunger."
      : kind === "sleep" ? "Each sleep counts once, when it started." : "A mixed diaper counts once and appears under both pee and poo."}</Copy>
    {!group ? <Copy kind="small" tone="muted">Tap a time to see its logs.</Copy> : <Card>
      <Copy kind="label">{group.label}</Copy>
      {!!details.length && <Copy kind="small">{details.join(" · ")}</Copy>}
      {group.records.length ? <Grouped>{group.records.slice(0, limit).map(record => <RecordRow key={record.id} record={record} wrap
        pending={b.state.outbox.some(m => m.type === "save" && m.record.id === record.id)} />)}</Grouped> : <Copy>None logged</Copy>}
      {group.records.length > limit && <Button secondary title="Show older entries" onPress={() => show(limit + 10)} />}
      <Button secondary title="Hide logs" onPress={() => setOpen("")} />
    </Card>}
  </>;
}
