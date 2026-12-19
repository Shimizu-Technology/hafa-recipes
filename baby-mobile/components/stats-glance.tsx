import { Pressable, View } from "react-native";
import { averageNote, feedingMix, perLoggedDay, type CareStats } from "@/lib/care-stats";
import { bottleTotal, duration, timeAgo } from "@/lib/care-format";
import type { BabyRecord } from "@/lib/models";
import type { StatKind } from "../lib/stat-details";
import { Card, Copy, useColors } from "./ui";
import { Legend, SplitBar, useSeriesColors } from "./stat-bars";

/** "about 395 mL (13 oz)", read out with its units in words. */
type Spoken = { text: string; spoken: string };

/** One number a parent checks first: name left, value right, wrapping under it at large text. The whole row opens its logs. */
function Row({ label, value, note, spoken, onPress }: { label: string; value: Spoken; note?: Spoken; spoken: string; onPress: () => void }) {
  return <Pressable accessibilityRole="button" onPress={onPress} accessibilityLabel={[`${spoken}: ${value.spoken}`, note?.spoken].filter(Boolean).join(". ")}
    style={({ pressed }) => ({ minHeight: 44, justifyContent: "center", opacity: pressed ? 0.6 : 1 })}>
    <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "baseline", justifyContent: "space-between", columnGap: 12 }}>
      <Copy kind="label">{label}</Copy>
      <Copy numeric>{value.text}</Copy>
    </View>
    {!!note?.text && <Copy numeric kind="small" tone="muted">{note.text}</Copy>}
  </Pressable>;
}

const plain = (text: string): Spoken => ({ text, spoken: text });
const joined = (...parts: (Spoken | null | undefined | false | "")[]): Spoken | undefined => {
  const kept = parts.filter(Boolean) as Spoken[];
  return kept.length ? { text: kept.map((part) => part.text).join(" · "), spoken: kept.map((part) => part.spoken).join(", ") } : undefined;
};
/** How far ahead of this phone's clock a log can be and still be "just now": another phone's clock may run a little fast. */
const skewMs = 60_000;
/**
 * "last 2 h ago", from the newest matching log this phone has, even when that's from before the 24 hours: a poo-only
 * diaper today with the last wet one 2 days ago says "last 2 days ago". A log with no usable time, or one still in the
 * future, isn't the last of anything.
 */
export function lastAt(rows: readonly BabyRecord[], childId: string | null, now: Date, match: (row: BabyRecord) => boolean, what: string): Spoken | null {
  const latest = now.getTime() + skewMs,
    newest = rows.map((row) => ({ row, at: Date.parse(row.occurred_at) }))
      .filter(({ row, at }) => row.child_id === childId && Number.isFinite(at) && at <= latest && match(row))
      .sort((x, y) => y.at - x.at)[0],
    ago = newest && timeAgo(newest.row.occurred_at, now);
  if (!ago) return null;
  return ago === "just now" ? { text: "just now", spoken: `Last ${what} just now` } : { text: `last ${ago}`, spoken: `Last ${what} ${ago}` };
}

/**
 * What a parent checks first, before any chart: per day over a range of days, or counts and how long ago over the last
 * 24 hours. Then how feeds split between nursing, breast-milk bottles and formula, by count.
 */
export function StatsGlance({ stats, averages, rolling, rows, childId, now, open }: {
  stats: CareStats;
  /** Finished days to average over. Without them, totals stand in. */
  averages: boolean;
  rolling: boolean;
  /** Recent logs on this phone, for "last 2 h ago". */
  rows: readonly BabyRecord[];
  childId: string | null;
  now: Date;
  open: (kind: StatKind, filter?: string) => void;
}) {
  const c = useColors(), series = useSeriesColors(), { feeding, diapers, sleep, days } = stats,
    mix = feedingMix(feeding), mixColors = [series[2], series[1], series[0], c.muted],
    // The spoken label already says "per day".
    perDay = (value: number | null, show: (n: number) => string = String) => (value === null ? plain("–") : { text: `${show(value)} a day`, spoken: show(value) }),
    wetPerDay = perLoggedDay(days, (day) => day.diapers.count > 0, (day) => day.diapers.pee),
    bottleDays = days.filter((day) => !day.partial && day.feeding.count > 0),
    bottles = averages
      ? bottleDays.length ? bottleTotal({ ml: bottleDays.reduce((sum, day) => sum + day.feeding.bottle_ml, 0) / bottleDays.length, oz: bottleDays.reduce((sum, day) => sum + day.feeding.bottle_oz, 0) / bottleDays.length }) : null
      : bottleTotal({ ml: feeding.bottle_ml, oz: feeding.bottle_oz }),
    logged = (n: number, total: number) => plain(averageNote(n, total)),
    sleeping = sleep.open.length > 0;
  // Its rows are a baby's care. Before the birth, or with only contractions, kicks or her own logs, there's nothing here.
  if (!feeding.count && !diapers.count && !sleep.total_minutes && !sleeping) return null;
  return <Card>
    <Copy kind="heading">At a glance</Copy>
    {feeding.count > 0 && <Row label="Feeds" spoken={averages ? "Feeds per day" : "Feeds"} onPress={() => open("feeding")}
      value={averages ? perDay(feeding.average_per_day) : plain(String(feeding.count))}
      note={averages ? joined(plain(`${feeding.count} in all`), logged(feeding.days_logged, feeding.days_total)) : rolling ? joined(lastAt(rows, childId, now, (row) => row.kind === "feeding", "feed")) : undefined} />}
    {diapers.count > 0 && <Row label="Wet diapers" spoken={averages ? "Wet diapers per day" : "Wet diapers"} onPress={() => open("diaper", "Pee")}
      value={averages ? perDay(wetPerDay) : plain(String(diapers.pee))}
      note={averages ? logged(diapers.days_logged, diapers.days_total) : rolling ? joined(lastAt(rows, childId, now, (row) => row.kind === "diaper" && (row.data.type === "wet" || row.data.type === "both"), "wet diaper")) : undefined} />}
    {sleep.total_minutes + sleep.open.length > 0 && <Row label="Sleep" spoken={averages ? "Sleep per day" : "Sleep"} onPress={() => open("sleep")}
      value={averages ? perDay(sleep.average_minutes_per_day, duration) : plain(duration(sleep.total_minutes))}
      note={joined(averages && logged(sleep.days_logged, sleep.days_total), sleep.longest_minutes > 0 && plain(`longest ${duration(sleep.longest_minutes)}`), sleeping && plain("sleeping now"))} />}
    {!!mix && <View style={{ gap: 6, paddingTop: 4 }}>
      <Copy kind="label">Feeding mix</Copy>
      <SplitBar colors={mixColors} values={mix.values} label={[mix.spoken, bottles && `Bottles: ${bottles.spoken}${averages ? " a day" : ""}`].filter(Boolean).join(". ")} />
      <Legend colors={mixColors} items={mix.items} />
      {/* The bar's label already says it. */}
      <View accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
        <Copy numeric kind="small" tone="muted">{["By number of feeds", bottles && `bottles ${bottles.text}${averages ? " a day" : ""}`].filter(Boolean).join(" · ")}</Copy>
      </View>
    </View>}
  </Card>;
}
