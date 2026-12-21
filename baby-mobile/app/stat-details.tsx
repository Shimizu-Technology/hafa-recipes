import { useState } from "react";
import { useLocalSearchParams } from "expo-router";
import { View } from "react-native";
import { useBaby } from "@/lib/context";
import { useTodayCare } from "@/lib/today-care";
import { assignmentLabel } from "../lib/spaces";
import { recordDay, keyDate, clockIn } from "../lib/tracker";
import { choiceWindow } from "../lib/stats-choice";
import { feedExtras, filterLabel, matchesStat, sleepStart, type StatRange, statDays, statFilters, statRows, statTitles, statTotals, statWindow, type StatKind } from "../lib/stat-details";
import { Button, Copy, FilterChips, Grouped, Loading, Notice, Screen } from "@/components/ui";
import { trackers } from "../lib/trackers";
import { RecordMenuRow } from "../components/row-menu";
import { DeleteQuestions } from "../components/record-menu";
import { StatsRangePicker } from "../components/stats-range";

export default function StatDetails() {
  const { kind, start, end, child, filter, statsStart, part } = useLocalSearchParams<{ kind: StatKind; start: string; end: string; child: string; filter?: string; statsStart?: string;
    /** Set when opened for one day or period, not Stats' whole range. */
    part?: string }>();
  const b = useBaby(), boot = b.state.bootstrap, baby = boot?.children.find(c => c.id === child);
  const range = statWindow({ start, end });
  const original = statWindow({ start: kind === "sleep" ? statsStart ?? start : start, end });
  if (!range || !original || original.from > range.from || !Object.hasOwn(statTitles, kind) || (!baby && child !== "none")) {
    return <Screen title="Stats" back><Notice>Open Stats again to choose a profile and date range.</Notice></Screen>;
  }
  return <Entries key={JSON.stringify([kind, start, end, child, filter, statsStart, part])} part={!!part} kind={kind} range={{ ...range, statsFrom: original.from }} child={baby?.id ?? null}
    name={baby && boot ? assignmentLabel(baby, boot) : "No child assigned"} initial={filter} />;
}

function Entries({ kind, range: opened, child, name, initial, part }: {
  kind: StatKind; range: StatRange; child: string | null; name: string; initial?: string; part?: boolean;
}) {
  // Opened for one day or period: nothing in the picker is on until she picks one, which then shows Stats' whole range.
  const [own, leave] = useState(!!part);
  const b = useBaby(), zone = b.state.bootstrap?.profile.timezone,
    // Starts as the window Stats opened, then follows the range she picks here, which Stats also shows on going back.
    [range, setRange] = useState(opened);
  const choices = kind === "diaper" ? statFilters.diaper
    // A link for all bottles (Compare days) keeps that choice as one more chip.
    : kind === "feeding" ? [...statFilters.feeding, ...(initial && feedExtras.includes(initial) ? [initial] : [])]
    : kind === "custom" ? ["All", ...trackers.flatMap(t => t.about === "her" && t.dataLabel ? [t.dataLabel] : [])] : [];
  const [filter, choose] = useState(initial && choices.includes(initial) ? initial : "All");
  // Her own trackers go by the name on their button, not the one their logs are saved under.
  const named = (value: string) => kind === "custom" ? trackers.find(t => t.dataLabel === value)?.label ?? value : filterLabel(value);
  const [limit, show] = useState(40);
  const care = useTodayCare({ kinds: [kind], child: kind === "custom" ? null : child, poll: false, pages: 50, limit: 5000,
    accepts: row => matchesStat(row, kind, child, b.owner, range, "All"),
    occurred_from: new Date(kind === "sleep" ? sleepStart(range) : range.from).toISOString(), occurred_to: new Date(range.to).toISOString() });
  // A background sync can supersede the initial request before a first page arrives.
  const offline = !care.read && (care.error || (care.stale && !care.loading));
  const rows = statRows(care.all, kind, child, b.owner, range, filter), totals = statTotals(rows, kind, range);
  const today = recordDay(new Date().toISOString(), zone);
  const date = (at: number) => keyDate(recordDay(new Date(at).toISOString(), zone)).toLocaleDateString(undefined, { month: "short", day: "numeric" });
  return <Screen title={statTitles[kind]} back onRefresh={care.refresh}>
    {kind !== "custom" && <Copy kind="label">{name}</Copy>}
    {/* A log deleted from its long press that the other phone changed first asks here. */}
    <DeleteQuestions />
    <StatsRangePicker label="Date range" selected={!own} today={today} onChoose={view => {
      const next = choiceWindow(view, new Date(), zone);
      // The chips light up only with a window the list now shows.
      if (next) { leave(false); setRange(next); show(40); }
    }} />
    {/* The picker says which days. A window of its own, opened from another report, says so itself. */}
    {own && <Copy kind="small" tone="muted">{date(range.from)} {clockIn(new Date(range.from), zone)} – {date(range.to)} {clockIn(new Date(range.to), zone)}</Copy>}
    {!!choices.length && <FilterChips label="Show" value={filter} options={choices.map(value => ({ label: named(value), value }))}
      onChange={value => { choose(value); show(40); }} />}
    {!!offline && <Notice error>{care.error || "Couldn’t refresh logs."} Only logs on this phone are shown.</Notice>}
    {care.incomplete ? <Notice>Some entries may be missing. Refresh or choose a shorter range.</Notice>
      : care.multiPage && <Notice>This list may miss logs changed while loading. Pull down to refresh.</Notice>}
    {!care.read && !offline ? <Loading label="Loading logs…" /> : rows.length ? <>
      <View accessible accessibilityLabel={`${filter === "All" ? "Total" : named(filter)}: ${totals.spoken}`} style={{ gap: 2 }}>
        <Copy numeric kind="heading">{totals.text}</Copy>
        <Copy kind="small" tone="muted">Newest first</Copy>
      </View>
      {/* Each day under its own header with its totals, so the rows need only their time (#6). */}
      {statDays(rows, kind, today, zone, limit).map(day => <View key={day.key} style={{ gap: 8 }}>
        {/* A header VoiceOver can jump between, read without the middle dot. */}
        <View accessible accessibilityRole="header" accessibilityLabel={`${day.title}, ${day.total.spoken}`}>
          <Copy numeric kind="label">{`${day.title} · ${day.total.text}`}</Copy>
        </View>
        <Grouped>{day.rows.map(record => <RecordMenuRow key={record.id} record={record} rows={care.all} wrap underDay
          pending={b.state.outbox.some(m => m.type === "save" && m.record.id === record.id)} />)}</Grouped>
      </View>)}
      {rows.length > limit && <Button secondary title="Show older entries" onPress={() => show(limit + 40)} />}
    </> : <Copy>{offline || care.incomplete ? "No matches in the available logs." : "No matching entries in this range."}</Copy>}
  </Screen>;
}
