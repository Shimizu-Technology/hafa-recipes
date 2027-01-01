import { useRef, type MutableRefObject } from "react";
import { Pressable, Text, View, useWindowDimensions } from "react-native";
import { router } from "expo-router";
import { useBaby } from "@/lib/context";
import { summaryMaxDays } from "@/lib/doctor-summary";
import { spitUpCountsLine } from "../lib/spit-up";
import { averageNote, blankStats, bottleSplit, bottlesUsed, feedingMix, diaperColorsForDay, diaperStack, longestSleep, nothingLogged, nothingYet, ownLatest, splitAtMidnight, spokenAverageNote, statsNote, waitingEntries, type CareStats, type StatsDay } from "@/lib/care-stats";
import { statWindow, type StatKind } from "../lib/stat-details";
import { bottleIn, bottleNote, bottleTotal, bottleUnit, duration, shortHours, textureOptions, diaperColorSwatches } from "@/lib/care-format";
import { secondsWords } from "@/lib/contractions";
import { keyDate } from "@/lib/tracker";
import { singleDay, viewTitle, type StatsView } from "../lib/stats-choice";
import { Button, Card, Copy, Empty, Notice, QuietRow, fonts, space, typeScale, useColors } from "./ui";
import { StatsRangePicker } from "./stats-range";
import { trackerById, trackerRoute, trackers } from "../lib/trackers";
import { Legend, SplitBar, StatBars, useSeriesColors, type Bar } from "./stat-bars";
import { StatsGlance, StatsLast24 } from "./stats-glance";
import { StatsBusiest } from "./stats-busiest";
import { Disclosure } from "./disclosure";
import type { BabyRecord, Child } from "@/lib/models";
import { displayMeasure } from "../lib/units";
import { growthChange, measuredOn } from "../lib/growth-chart";
import { useVisitInfo } from "../lib/visit-titles";
import type { useGrowthCare } from "../lib/growth-care";
import { useOpenOnce } from "./more-logs";
import { wordsLimit, wordsScale } from "../lib/text-limit";

const words = (count: number, one: string, many = `${one}s`) => `${count} ${count === 1 ? one : many}`;
const nothing = "–", barHint = "Shows this day's totals";

/** `spoken` names the tile out of its section, for labels like "Per day" that repeat across sections. */
function Tile({ label, spoken, value, note, open }: { open: () => void; label: string; spoken?: string; value: string; note?: string }) {
  // At large text a tile is a label and value on one row, so a number doesn't take a third of the screen.
  const c = useColors(), { fontScale, width } = useWindowDimensions(), row = fontScale >= 1.5;
  return <Pressable accessibilityRole="button" onPress={open} accessibilityLabel={[`${spoken ?? label}: ${value}`, note && spokenAverageNote(note)].filter(Boolean).join(", ")} style={({ pressed }) => ({ opacity: pressed ? 0.6 : 1, minHeight: 44, flexGrow: 1, flexBasis: row ? "100%" : "40%", minWidth: row ? undefined : 124 * Math.min(fontScale, 2), gap: 1 })}>
    <View style={row ? { flexDirection: "row", flexWrap: "wrap", alignItems: "baseline", justifyContent: "space-between", columnGap: 12 } : { gap: 1 }}>
      <Copy kind={row ? "label" : "small"} tone={row ? undefined : "muted"}>{label}</Copy>
      {/* In a row it may shrink and wrap, so a long value at the largest text stays on screen. */}
      <Text key={fontScale} maxFontSizeMultiplier={wordsLimit(row ? 17 : 24, width)} style={{ flexShrink: row ? 1 : undefined, fontFamily: fonts.semibold, fontSize: row ? 17 : 24, lineHeight: row ? 22 : 30, color: c.text, fontVariant: ["tabular-nums"] }}>{value}</Text>
    </View>
    {!!note && <Copy numeric kind="small" tone="muted">{note}</Copy>}
  </Pressable>;
}
function StatSection({ title, open, children }: { title: string; open: () => void; children: React.ReactNode }) {
  // The whole row opens the list for a tap; VoiceOver hears the title as a heading and "View all" as the button.
  return <View style={{ gap: 10 }}>
    {/* Not focusable, and unimportant on Android, or TalkBack folds the title into the row and loses the heading. */}
    <Pressable accessible={false} focusable={false} importantForAccessibility="no" onPress={open}
      style={({ pressed }) => ({ minHeight: 44, flexDirection: "row", alignItems: "center", justifyContent: "space-between", flexWrap: "wrap", gap: 8, opacity: pressed ? 0.6 : 1 })}>
      <Copy kind="heading">{title}</Copy>
      <Pressable accessibilityRole="button" accessibilityLabel={`View all ${title}`} onPress={open}
        style={({ pressed }) => ({ minHeight: 44, justifyContent: "center", flexShrink: 1, opacity: pressed ? 0.6 : 1 })}>
        <Copy kind="label">View all ›</Copy>
      </Pressable>
    </Pressable>
    {children}
  </View>;
}
/** What a chart's bars are, and that they open. */
const ByDay = ({ what }: { what: string }) => <Copy kind="small" tone="muted">{`${what} by day · tap a day for its totals`}</Copy>;
const Tiles = ({ children }: { children: React.ReactNode }) =>
  <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 14 }}>{children}</View>;

const growthMeasures = { weight: "Weight", length: "Length", head: "Head circumference" } as const;
const growthTracker = trackerById("growth")!;
type GrowthCare = Pick<ReturnType<typeof useGrowthCare>, "all" | "answer" | "read" | "error" | "incomplete" | "stale">;

function GrowthStats({ child, care, today, now, open }: { child: Child; care: GrowthCare; today: string; now: Date; open: () => void }) {
  const b = useBaby(), { width, fontScale } = useWindowDimensions(), add = useOpenOnce(),
    timeZone = b.state.bootstrap!.profile.timezone,
    records = care.all.filter(row => row.child_id === child.id && Date.parse(row.occurred_at) <= now.getTime()),
    visitInfo = useVisitInfo(b, records.map(row => row.data.event_id as string | undefined), care.answer?.seq),
    // The label's lines and the smaller ones under it stop growing at their own sizes.
    labelScale = wordsScale(typeScale.headline.fontSize, fontScale, width), noteScale = wordsScale(typeScale.footnote.fontSize, fontScale, width),
    across = Math.min(width, 720) - 2 * (space.gutter + space.card), textWidth = across / labelScale, noteWidth = across / noteScale,
    stacked = textWidth < 280,
    partial = care.incomplete || care.stale || !!care.error,
    loading = !care.read && !partial,
    dateLabel = (day: string) => keyDate(day).toLocaleDateString(undefined, { month: "short", day: "numeric", ...(day.slice(0, 4) !== today.slice(0, 4) ? { year: "numeric" } : {}) }),
    readings = (Object.keys(growthMeasures) as (keyof typeof growthMeasures)[]).map(measure => {
      const points = measuredOn(records, child, null, measure, timeZone, today, visitInfo, b.units).filter(point => point.months >= 0),
        latest = points.at(-1), previous = points.at(-2),
        unit = measure === "weight" ? "kg" : "cm",
        value = latest ? displayMeasure(measure, latest.metric, unit, b.units) : "Not recorded",
        change = latest && previous ? growthChange(latest, previous, measure, b.units) : null,
        sameDay = !!previous && latest?.day === previous.day,
        delta = change && (change.sign === 0 ? "No change" : sameDay || change.text.startsWith("less than")
          ? `${change.sign > 0 ? "Up" : "Down"} ${change.text}` : `${change.sign > 0 ? "+" : "−"}${change.text}`),
        comparison = delta && previous && `${delta} ${sameDay ? "on the same day" : `since ${dateLabel(previous.day)}`}`,
        note = latest ? [dateLabel(latest.day), comparison].filter(Boolean).join(" · ") : undefined;
      return { label: growthMeasures[measure], latest, value, note };
    }),
    hasReadings = readings.some(({ latest }) => latest),
    // Reserve room for wrapped labels, values, and cross-year comparisons even during loading (UI-07).
    labelLines = !stacked ? 1 : textWidth >= 175 ? 2 : textWidth >= 110 ? 3 : 5,
    noteLines = noteWidth >= 220 ? 2 : noteWidth >= 155 ? 3 : noteWidth >= 110 ? 4 : 6,
    rowHeight = Math.max(44, Math.ceil(labelScale * typeScale.headline.lineHeight * labelLines + noteScale * typeScale.footnote.lineHeight * noteLines) + 8),
    statusLines = noteWidth >= 250 ? 1 : noteWidth >= 145 ? 2 : noteWidth >= 100 ? 3 : 4,
    statusHeight = Math.ceil(typeScale.footnote.lineHeight * noteScale * statusLines) + 4;
  return <StatSection title="Growth" open={open}>
    <Card>
      <View testID="growth-readings" style={{ height: readings.length * rowHeight + statusHeight }}>
        {loading || !hasReadings ? <Pressable accessibilityRole="button" accessibilityHint="Opens Growth" onPress={open}
          style={({ pressed }) => ({ flex: 1, justifyContent: "center", opacity: pressed ? 0.6 : 1 })}>
          <Copy kind="small" tone="muted" align="center">{loading ? "Loading measurements…" : partial ? "Measurements are unavailable right now." : "No measurements yet."}</Copy>
        </Pressable> : <>
          {readings.map(({ label, value, note }) => <Pressable key={label} accessibilityRole="button" accessibilityLabel={[label, value, note].filter(Boolean).join(", ")}
            accessibilityHint="Opens Growth" onPress={open}
            style={({ pressed }) => ({ height: rowHeight, justifyContent: "center", opacity: pressed ? 0.6 : 1 })}>
            <View style={stacked ? undefined : { flexDirection: "row", flexWrap: "wrap", justifyContent: "space-between", columnGap: 8 }}>
              <Copy kind="label">{label}</Copy>
              <Copy kind="label" numeric>{value}</Copy>
            </View>
            {!!note && <Copy kind="small" tone="muted" numeric>{note}</Copy>}
          </Pressable>)}
          {partial && <Copy kind="small" tone="muted">Some measurements may be missing.</Copy>}
        </>}
      </View>
      <Button secondary icon="add" title="Add a measurement" onPress={() => add(trackerRoute(growthTracker, { child: child.id }))} />
    </Card>
  </StatSection>;
}

function PooDetails({ days, count, open }: { days: StatsDay[]; count: number; open: () => void }) {
  // Colors are summed under Diaper colors, below.
  const textures = textureOptions.flatMap(({ value, label }) => {
    const n = days.reduce((sum, day) => sum + ((day.diapers.texture_counts as Partial<Record<string, number>> | undefined)?.[value] ?? 0), 0);
    return n ? [`${label} ${n}`] : [];
  }).join(" · ");
  return <Pressable accessibilityRole="button" onPress={open}
    accessibilityLabel={[`View poo entries, ${count}`, textures && `Texture, ${textures}`].filter(Boolean).join(". ")}
    style={({ pressed }) => ({ opacity: pressed ? 0.6 : 1, gap: 6, minHeight: 44, justifyContent: "center" })}>
    <Copy kind="label">{`View poo entries (${count}) ›`}</Copy>
    {!!textures && <Copy numeric kind="small">Texture · {textures}</Copy>}
  </Pressable>;
}

/** The colors a pediatrician asks about go first, then the rest, most first. */
const tellFirst = ["white", "red", "black"];
export function colorSummary(days: readonly StatsDay[]) {
  return diaperColorSwatches.map(({ label, value }) => ({ label, value, count: days.reduce((sum, day) => sum + (day.diapers.color_counts?.[value] ?? 0), 0) }))
    .filter((one) => one.count > 0)
    .sort((x, y) => (tellFirst.includes(y.value) ? 1 : 0) - (tellFirst.includes(x.value) ? 1 : 0) || y.count - x.count)
    .map(({ label, count }) => `${label} ${count}`).join(" · ");
}

/** One line of color totals, and each day's marks behind "By day", so a month doesn't add 31 rows. */
function DiaperColors({ days }: { days: StatsDay[] }) {
  const c = useColors();
  const rows = days.map((day) => ({ date: keyDate(day.date), key: day.date, colors: diaperColorsForDay(day) }));
  if (!rows.some((row) => row.colors.length)) return null;
  const summary = colorSummary(days);

  return <View style={{ gap: 8 }}>
    <Copy kind="label">Diaper colors</Copy>
    <Copy numeric kind="small">{summary}</Copy>
    <Copy kind="small" tone="muted">Tell your pediatrician about white or very pale stools (log as White), red stools, or stools still black after the first few days.</Copy>
    {days.length > 1 && <Disclosure title="By day">
    {rows.map(({ date, key, colors }) => {
      const label = date.toLocaleDateString(undefined, { weekday: "long", month: "long", day: "numeric" });
      const counts = colors.map(({ color, count }) => `${count} ${color}`).join(", ");
      return <View key={key} accessible accessibilityLabel={`${label}: ${counts || "No colors logged"}`}
        style={{ flexDirection: "row", alignItems: "center", gap: 12 }}>
        <View style={{ flexBasis: "45%" }}>
          <Copy kind="small" tone="muted">{date.toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric" })}</Copy>
        </View>
        <View style={{ flex: 1, flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 4 }}>
          {colors.length ? colors.flatMap(({ color, count, fill }) => Array.from({ length: count }, (_, index) =>
            <View key={`${color}-${index}`} style={{ width: 12, height: 12, borderRadius: 6, backgroundColor: fill, borderWidth: 1, borderColor: c.muted }} />
          )) : <Copy kind="small" tone="muted">{nothing}</Copy>}
        </View>
      </View>;
    })}
    </Disclosure>}
  </View>;
}

/** The Tracker's Stats: what was logged, by the API's numbers, and no opinion on any of them. */
export function TrackerStats({ answer, lately, view, today, childId, on, now, growth, growthCare, rows = [], busiestRefresh, onDay }: {
  answer: { stats?: CareStats; fetchedAt?: Date; error?: string; loading: boolean; refresh: () => void };
  /** The last 24 hours, read beside today. */
  lately?: { stats?: CareStats; fetchedAt?: Date; error?: string; loading: boolean; reading?: boolean; refresh?: () => void };
  /** What `StatsRangePicker` has chosen, which these numbers are for. */
  view: StatsView;
  today: string;
  childId: string | null;
  /** The trackers with a button now, for what to say about a blank range. Logs always show, whether it's on or not. */
  on: readonly string[];
  now: Date;
  /** Whether there's a baby to have measurements. */
  growth?: boolean;
  growthCare?: GrowthCare;
  /** This baby's recent logs on the phone, for "last 2 h ago" today. */
  rows?: readonly BabyRecord[];
  /** Filled in while Busiest times is on screen, so pull-to-refresh reads its logs again too. */
  busiestRefresh?: MutableRefObject<(() => Promise<void>) | null>;
  /** Shows a tapped bar's day. `picker` is where the day's name and numbers begin. */
  onDay: (day: string, picker: View | null) => void;
}) {
  const b = useBaby(), c = useColors(), colors = useSeriesColors(), timezone = b.state.bootstrap!.profile.timezone, fill = [c.progressFill],
    growthChild = growth && b.state.bootstrap!.children.find(child => child.id === childId),
    openGrowth = () => { if (childId) router.push({ pathname: "/growth", params: { child: childId } }); },
    day = singleDay(view, today), single = !!day, isToday = day === today,
    // Today and its last 24 hours come up together, so the second never lands under her finger. One kept from before she
    // looked at another day, or that failed, is waited for too. Once both are up, reading them again blanks nothing.
    todayUp = useRef(false),
    latelyBehind = !!lately?.reading && (!!lately.error || (lately.fetchedAt?.getTime() ?? 0) < (answer.fetchedAt?.getTime() ?? 0)),
    loading = answer.stats ? isToday && (!!lately?.loading || (!todayUp.current && latelyBehind)) : !answer.error,
    stats = loading ? undefined : answer.stats,
    // How tall the numbers were, so the reports under them hold still while another day loads.
    tall = useRef(0),
    waitingHere = stats ? waitingEntries(b.state, childId, stats, timezone) : 0,
    // The last 24 hours reach back before today, and so can what they're missing.
    waiting = stats && isToday && lately?.stats ? Math.max(waitingHere, waitingEntries(b.state, childId, lately.stats, timezone)) : waitingHere,
    note = stats && answer.fetchedAt ? statsNote(answer.fetchedAt, !!answer.error, waiting, timezone, now) : null,
    blank = nothingLogged(day, today),
    labels = (key: string): [string, string] => [key === today ? "Today" : keyDate(key).toLocaleDateString(undefined, { weekday: "short" }), keyDate(key).toLocaleDateString(undefined, { month: "short", day: "numeric" })],
    picker = useRef<View>(null), openDay = (key: string) => onDay(key, picker.current),
    bar = (day: StatsDay, values: number[], cap: string, spoken: string, none = "Nothing logged"): Bar => ({ key: day.date, labels: labels(day.date), values, partial: day.partial,
      cap: values.some(Boolean) ? cap : nothing, spoken: `${keyDate(day.date).toLocaleDateString(undefined, { weekday: "long", month: "long", day: "numeric" })}. ${values.some(Boolean) ? spoken : none}.` }),
    days = stats?.days ?? [];
  todayUp.current = isToday && !!stats;
  function open(kind: StatKind, filter?: string) {
    const range = stats && statWindow(stats.range);
    if (!range) return;
    router.push({ pathname: "/stat-details", params: { kind, child: childId ?? "none", start: new Date(range.from).toISOString(),
      end: new Date(range.to).toISOString(), ...(filter ? { filter } : {}) } });
  }
  const care = stats ? stats.feeding.count + stats.diapers.count + stats.sleep.total_minutes + stats.sleep.open.length > 0 : false,
    logged = stats ? stats.feeding.count + stats.diapers.count + stats.sleep.total_minutes + stats.sleep.open.length + stats.contractions.count + stats.kicks.sessions + (stats.spit_ups?.count ?? 0) + (stats.own?.count ?? 0) > 0 : false,
    ownLogs = stats?.own?.logs ?? [], ownOrder = trackers.filter((tracker) => tracker.about === "her").map((tracker) => tracker.dataLabel),
    quiet = stats && logged ? nothingYet(stats, on, blank) : "",
    averages = !single && days.some((day) => !day.partial),
    hasPartial = days.some((day) => day.partial),
    longest = stats ? longestSleep(stats, single, timezone, rows) : { minutes: 0, clipped: false, crosses: false },
    // The count of each kind of feed leads; formula against breast milk by bottle is for an API that can't count nursing yet.
    milk = stats && !feedingMix(stats.feeding) ? bottleSplit(stats.feeding) : null,
    fullDays = days.filter((day) => !day.partial),
    bottles = stats && stats.feeding.bottle_count > 0 ? { count: words(bottlesUsed(stats.feeding), "bottle"), total: bottleTotal({ ml: stats.feeding.bottle_ml, oz: stats.feeding.bottle_oz }) } : null,
    milkUnit = bottleUnit({ ml: stats?.feeding.bottle_ml ?? 0, oz: stats?.feeding.bottle_oz ?? 0 }),
    bothDiapers = days.some((day) => diaperStack(day.diapers).both > 0),
    // Feeds per day leads At a glance, so the gaps between them are what's added here.
    feedTiles = stats ? [
      stats.feeding.average_gap_minutes !== null && <Tile key="gap" open={() => open("feeding")} label="Average gap" value={duration(stats.feeding.average_gap_minutes)} note="start to start" />,
      !!stats.feeding.longest_gap_minutes && <Tile key="longest" open={() => open("feeding")} label="Longest gap" value={duration(stats.feeding.longest_gap_minutes)} />,
    ].filter(Boolean) : [],
    // On one day a feed with nothing more to say has no card of its own: At a glance already counts it and opens it.
    feedDetail = !!stats && (feedTiles.length > 0 || !single || stats.feeding.left + stats.feeding.right + stats.feeding.both > 0 || !!milk || !!bottles
      || stats.feeding.timed_breast_feeds > 0 || stats.feeding.unknown_end_feeds > 0);
  return <View style={{ gap: 16 }}>
    <View ref={picker} collapsable={false}><StatsRangePicker today={today} /></View>
    {!!answer.error && !answer.stats && <Empty icon="cloud-offline-outline" title="No numbers to show yet" body={`${b.online === false || b.unreachable ? "" : `${answer.error} `}Stats come from Håfa, so they’ll show here once it can be reached.`}
      action={<Button secondary title="Try again" onPress={() => { answer.refresh(); lately?.refresh?.(); }} />} />}
    {loading && <View style={{ minHeight: tall.current }}><Copy kind="small" tone="muted">Adding it up…</Copy></View>}
    {!!stats && <View style={{ gap: 16 }} onLayout={(event) => { tall.current = event.nativeEvent.layout.height; }}>
      {!stats.complete && <Notice>There are more logs in these days than Stats can add up at once, so try fewer days.</Notice>}
      {!!note && <Notice>{note}</Notice>}
      {!logged && (waitingHere ? <Empty icon="stats-chart-outline" title="Nothing has reached Håfa yet" body="What you’ve logged will add up here once it’s synced." />
        : <Empty icon="stats-chart-outline" title={blank} body={single && !isToday ? "Anything you add to this day will show here." : blankStats(on)} />)}
      {/* A baby's care only: contractions, kicks and her own logs have their own sections below. */}
      {care && <StatsGlance stats={stats} averages={averages} timeZone={timezone} rows={rows} {...(view.unit !== "custom" && single ? { title: `${viewTitle(view, today).title}${isToday ? " so far" : ""}` } : {})} single={single} isToday={isToday} childId={childId} now={now} open={open} />}
      {isToday && lately && <StatsLast24 stats={lately.stats} stale={!!lately.error && !!lately.stats} today={today} timeZone={timezone} />}
      {/* Not when these numbers are already too many to add up: its logs would be more again. */}
      {care && stats.complete && !single && !!growth && !!childId && fullDays.length >= 2 && <StatsBusiest child={childId} days={fullDays.map((day) => day.date)} today={today} refresher={busiestRefresh} />}
      {logged && !single && days.some((day) => day.partial) && <Copy kind="small" tone="muted">The paler bar is today so far. It isn’t in the averages.</Copy>}
      {stats.feeding.count > 0 && feedDetail && <StatSection title="Feeding" open={() => open("feeding")}>
          <Card>
            {feedTiles.length > 0 && <Tiles>{feedTiles}</Tiles>}
            {!single && !!bottles?.total && <View style={{ gap: 6 }}>
              <ByDay what={`Milk in bottles, ${milkUnit},`} />
              <StatBars colors={fill} onOpen={openDay} hint={barHint} bars={days.map((day) => { const milk = bottleIn({ ml: day.feeding.bottle_ml, oz: day.feeding.bottle_oz }, milkUnit);
                return bar(day, [milk.value], milk.text, `${bottleTotal({ ml: day.feeding.bottle_ml, oz: day.feeding.bottle_oz }, milkUnit)?.spoken} in bottles`, "No bottle amounts"); })} />
            </View>}
            {!single && <ByDay what="Feeds" />}
            {!single && <StatBars colors={fill} onOpen={openDay} hint={barHint} bars={days.map((day) => bar(day, [day.feeding.count], String(day.feeding.count), words(day.feeding.count, "feed")))} />}
            {stats.feeding.left + stats.feeding.right + stats.feeding.both > 0 && <View style={{ gap: 6 }}>
              <Copy kind="label">Sides</Copy>
              <SplitBar colors={colors} values={[stats.feeding.left, stats.feeding.right, stats.feeding.both]} label={`Left ${stats.feeding.left}, right ${stats.feeding.right}, both ${stats.feeding.both}`} />
              <Legend colors={colors} items={[`Left ${stats.feeding.left}`, `Right ${stats.feeding.right}`, `Both ${stats.feeding.both}`]} />
            </View>}
            {!!milk && <View style={{ gap: 6 }}>
              <Copy kind="label">By bottle count</Copy>
              <SplitBar colors={colors} values={milk.values} label={milk.spoken} />
              <Legend colors={colors} items={milk.items} />
            </View>}
            {!!bottles && <View accessible accessibilityLabel={[bottles.count, bottles.total?.spoken].filter(Boolean).join(": ")}>
              <Copy numeric kind="small">{[bottles.count, bottles.total?.text].filter(Boolean).join(": ")}</Copy>
            </View>}
            {!!bottles?.total?.converted && <Copy kind="small" tone="muted">{bottleNote}</Copy>}
            {stats.feeding.timed_breast_feeds > 0 && <Copy numeric kind="small">{`Breastfeeding: ${duration(stats.feeding.breast_minutes)} over ${words(stats.feeding.timed_breast_feeds, "timed feed")}`}</Copy>}
            {stats.feeding.unknown_end_feeds > 0 && <Copy numeric kind="small" tone="muted">{`${words(stats.feeding.unknown_end_feeds, "feed")} with no end time ${stats.feeding.unknown_end_feeds === 1 ? "isn’t" : "aren’t"} in those minutes.`}</Copy>}
          </Card>
        </StatSection>}
      {!!stats.spit_ups?.count && <StatSection title="Spit-ups" open={() => open("spit_up")}>
        <Card>
          <Copy numeric>{spitUpCountsLine(stats.spit_ups)}</Copy>
          {!single && <ByDay what="Spit-ups" />}
          {!single && <StatBars colors={fill} onOpen={openDay} hint={barHint} bars={days.map(day => {
            const count = day.spit_ups?.count ?? 0;
            return bar(day, [count], String(count), spitUpCountsLine(day.spit_ups).replaceAll(" · ", ", "));
          })} />}
        </Card>
      </StatSection>}
      {stats.diapers.count > 0 && <StatSection title="Diapers" open={() => open("diaper")}>
          <Card>
            <Tiles>
              <Tile open={() => open("diaper")} label="Diapers" value={String(stats.diapers.count)} />
              {averages && <Tile open={() => open("diaper")} label="All per day" spoken="All diapers per day" value={stats.diapers.average_per_day === null ? nothing : String(stats.diapers.average_per_day)} note={averageNote(stats.diapers.days_logged, stats.diapers.days_total, hasPartial)} />}
            </Tiles>
            {!single && <ByDay what="Diapers" />}
            {!single && <StatBars colors={colors} onOpen={openDay} hint={barHint} bars={days.map((day) => {
              const stack = diaperStack(day.diapers);
              return bar(day, stack.values, String(day.diapers.count), `${words(day.diapers.count, "diaper")}: ${stack.spoken}`);
            })} />}
            <Legend colors={colors} items={[`Pee ${stats.diapers.pee}`, `Poo ${stats.diapers.poo}`, `Dry ${stats.diapers.dry}`]} />
            {bothDiapers && !single && <Copy kind="small" tone="muted">A diaper with both is drawn as poo, so each bar matches its number. The Pee and Poo totals count it in both.</Copy>}
            {stats.diapers.poo > 0 && <PooDetails days={days} count={stats.diapers.poo} open={() => open("diaper", "Poo")} />}
            <DiaperColors days={days} />
          </Card>
        </StatSection>}
      {stats.sleep.total_minutes + stats.sleep.open.length + stats.sleep.unusable > 0 && <StatSection title="Sleep" open={() => open("sleep")}>
          <Card>
            <Tiles>
              <Tile open={() => open("sleep")} label={averages ? "Per day" : "Total"} spoken={averages ? "Sleep per day" : "Total sleep"} value={averages ? (stats.sleep.average_minutes_per_day === null ? nothing : duration(stats.sleep.average_minutes_per_day)) : duration(stats.sleep.total_minutes)} note={averages ? averageNote(stats.sleep.days_logged, stats.sleep.days_total, hasPartial) : undefined} />
              <Tile open={() => open("sleep")} label={longest.clipped ? (isToday ? "Longest today" : "Longest this day") : "Longest stretch"} value={longest.minutes ? duration(longest.minutes) : nothing} />
            </Tiles>
            {!single && <ByDay what="Sleep" />}
            {!single && <StatBars colors={fill} onOpen={openDay} hint={barHint} bars={days.map((day) => bar(day, [day.sleep.total_minutes], shortHours(day.sleep.total_minutes), `${duration(day.sleep.total_minutes)} of sleep`))} />}
            {single && !!days[0] && splitAtMidnight(days[0], timezone, rows) && <Copy kind="small" tone="muted">A sleep past midnight counts toward both days, split at midnight.</Copy>}
            {stats.sleep.open.length > 0 && <Copy numeric kind="small" tone="muted">{`${words(stats.sleep.open.length, "sleep")} still going will count once ${stats.sleep.open.length === 1 ? "it ends" : "they end"}.`}</Copy>}
            {stats.sleep.unusable > 0 && <Copy numeric kind="small" tone="muted">{`${words(stats.sleep.unusable, "sleep")} with an end before ${stats.sleep.unusable === 1 ? "its" : "their"} start ${stats.sleep.unusable === 1 ? "isn’t" : "aren’t"} counted.`}</Copy>}
          </Card>
        </StatSection>}
      {stats.contractions.count > 0 && <StatSection title="Contractions" open={() => open("contraction")}>
        <Card>
          <Tiles>
            <Tile open={() => open("contraction")} label="Contractions" value={String(stats.contractions.count)} />
            {stats.contractions.average_seconds !== null && <Tile open={() => open("contraction")} label="Average length" value={secondsWords(stats.contractions.average_seconds)} />}
          </Tiles>
          {!single && <ByDay what="Contractions" />}
          {!single && <StatBars colors={fill} onOpen={openDay} hint={barHint} bars={days.map((day) => bar(day, [day.contractions.count], String(day.contractions.count), [words(day.contractions.count, "contraction"), day.contractions.average_seconds !== null ? `about ${secondsWords(day.contractions.average_seconds)} long` : ""].filter(Boolean).join(", ")))} />}
        </Card>
      </StatSection>}
      {stats.kicks.sessions > 0 && <StatSection title="Kicks" open={() => open("kick_session")}>
        <Card>
          <Tiles>
            <Tile open={() => open("kick_session")} label="Sessions" value={String(stats.kicks.sessions)} />
            <Tile open={() => open("kick_session")} label="Movements" value={String(stats.kicks.movements)} />
          </Tiles>
          {!single && <ByDay what="Movements" />}
          {!single && <StatBars colors={fill} onOpen={openDay} hint={barHint} bars={days.map((day) => bar(day, [day.kicks.movements], String(day.kicks.movements), `${words(day.kicks.movements, "movement")} in ${words(day.kicks.sessions, "session")}`))} />}
        </Card>
      </StatSection>}
      {ownLogs.length > 0 && <StatSection title="Your logs" open={() => open("custom")}>
        <Card>
          {/* The newest word for word, and how many. Nothing here reads a number or compares it to anything. */}
          {[...ownLogs].sort((x, y) => ownOrder.indexOf(x.label) - ownOrder.indexOf(y.label)).map((log) => {
            const name = trackers.find((tracker) => tracker.dataLabel === log.label)?.label ?? log.label, latest = `Latest: ${ownLatest(log)}, ${labels(log.latest_at.slice(0, 10))[1]}`, count = words(log.count, "entry", "entries");
            return <Pressable key={log.label} accessibilityRole="button" onPress={() => open("custom", log.label)} accessible accessibilityLabel={`${name}: ${count}. ${latest}`} style={({ pressed }) => ({ minHeight: 44, opacity: pressed ? 0.6 : 1, flexDirection: "row", flexWrap: "wrap", alignItems: "center", justifyContent: "space-between", columnGap: 12 })}>
              <View style={{ flexShrink: 1 }}>
                <Copy kind="label">{name}</Copy>
                <Copy numeric kind="small" tone="muted">{latest}</Copy>
              </View>
              <Copy numeric kind="small">{count}</Copy>
            </Pressable>;
          })}
          {!single && <ByDay what="Entries" />}
          {!single && <StatBars colors={fill} onOpen={openDay} hint={barHint} bars={days.map((day) => bar(day, [day.own?.count ?? 0], String(day.own?.count ?? 0), words(day.own?.count ?? 0, "entry", "entries")))} />}
        </Card>
      </StatSection>}
      {!!quiet && <Copy numeric kind="small" tone="muted">{quiet}</Copy>}
    </View>}
    {/* The day's numbers lead, since the day picker steers them; growth isn't by day, so it follows them. */}
    {growthChild && growthCare && <GrowthStats child={growthChild} care={growthCare} today={today} now={now} open={openGrowth} />}
    {/* After the numbers, which are what she opened Stats for. Here before they load, too. */}
    <View style={{ gap: 2 }}>
      <Copy kind="heading">More reports</Copy>
      <QuietRow title="Doctor summary" detail="One page to bring to an appointment" onPress={() => router.push({ pathname: "/doctor-summary", params: { child: childId ?? undefined,
        ...(days.length > 1 && days.length <= summaryMaxDays ? { from: days[0].date, to: days[days.length - 1].date } : {}) } })} />
      {!!growth && childId && <>
        <QuietRow title="Daily patterns" detail="Milk mix, bottle sizes and busy times"
          onPress={() => router.push({ pathname: "/daily-patterns", params: { child: childId } })} />
        <QuietRow title="Compare days" detail="Changes in feeds, bottle amounts, diapers and sleep"
          onPress={() => router.push({ pathname: "/care-trends", params: { child: childId } })} />
        <QuietRow title="Measurements & growth" detail="Latest readings and growth charts"
          onPress={openGrowth} />
      </>}
    </View>
  </View>;
}
