import { Pressable, View } from "react-native";
import { averageNote, bottlesUsed, feedingMix, last24, longestSleep, perLoggedDay, spokenAverageNote, type CareStats } from "@/lib/care-stats";
import { bottleTotal, duration, timeAgo } from "@/lib/care-format";
import type { BabyRecord } from "@/lib/models";
import { clockIn, dayTitle, recordDay } from "@/lib/tracker";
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
 * "last 2 h ago", from the newest matching log this phone has, even when that's from before today: a poo-only
 * diaper today with the last wet one 2 days ago says "last pee 2 days ago" (`named` is the "pee"). A log with no usable
 * time, or one still in the future, isn't the last of anything.
 */
export function lastAt(rows: readonly BabyRecord[], childId: string | null, now: Date, match: (row: BabyRecord) => boolean, what: string, named = ""): Spoken | null {
  const latest = now.getTime() + skewMs,
    newest = rows.map((row) => ({ row, at: Date.parse(row.occurred_at) }))
      .filter(({ row, at }) => row.child_id === childId && Number.isFinite(at) && at <= latest && match(row))
      .sort((x, y) => y.at - x.at)[0],
    ago = newest && timeAgo(newest.row.occurred_at, now);
  if (!ago) return null;
  return ago === "just now" ? { text: named ? `${named} just now` : "just now", spoken: `Last ${what} just now` } : { text: `last ${named && `${named} `}${ago}`, spoken: `Last ${what} ${ago}` };
}

/**
 * What a parent checks first, before any chart: one day's totals (and how long ago, for today), or per day over a range
 * of days. How much was in the bottles has its own row, as the number asked for most. Then how feeds split between
 * nursing, breast-milk bottles and formula, by count.
 */
export function StatsGlance({ stats, averages, title = "At a glance", single = false, isToday = false, timeZone, rows, childId, now, open }: {
  stats: CareStats;
  /** Finished days to average over. Without them, totals stand in. */
  averages: boolean;
  /** "Yesterday", for one day. */
  title?: string;
  single?: boolean;
  isToday?: boolean;
  timeZone?: string | null;
  /** Recent logs on this phone, for "last 2 h ago" and whole midnight-crossing sleep lengths. */
  rows: readonly BabyRecord[];
  childId: string | null;
  now: Date;
  open: (kind: StatKind, filter?: string) => void;
}) {
  const c = useColors(), series = useSeriesColors(), { feeding, diapers, sleep, days } = stats,
    mix = feedingMix(feeding), mixColors = [series[2], series[1], series[0], c.muted],
    hasPartial = days.some((day) => day.partial),
    // The spoken label already says "per day".
    perDay = (value: number | null, show: (n: number) => string = String) => (value === null ? plain("–") : { text: `${show(value)} a day`, spoken: show(value) }),
    wetPerDay = perLoggedDay(days, (day) => day.diapers.count > 0, (day) => day.diapers.pee),
    bottleDays = days.filter((day) => !day.partial && day.feeding.count > 0),
    bottles = averages
      ? bottleDays.length ? bottleTotal({ ml: bottleDays.reduce((sum, day) => sum + day.feeding.bottle_ml, 0) / bottleDays.length, oz: bottleDays.reduce((sum, day) => sum + day.feeding.bottle_oz, 0) / bottleDays.length }) : null
      : bottleTotal({ ml: feeding.bottle_ml, oz: feeding.bottle_oz }),
    inAll = bottleTotal({ ml: feeding.bottle_ml, oz: feeding.bottle_oz }),
    logged = (n: number, total: number) => { const text = averageNote(n, total, hasPartial); return { text, spoken: spokenAverageNote(text) }; },
    bottleCount = bottlesUsed(feeding),
    bottleWord = `${bottleCount} ${bottleCount === 1 ? "bottle" : "bottles"}`,
    // When today is in the range, totals include today while daily averages leave it out; say each briefly.
    bottlesNote = averages && hasPartial
      ? joined(
        inAll ? { text: `${bottleWord}, ${inAll.text} with today`, spoken: `${bottleWord}, ${inAll.spoken} in all with today` }
          : { text: `${bottleWord} with today`, spoken: `${bottleWord} in all with today` },
        !bottleDays.length ? plain("starts after a full day is logged")
          : (bottles || inAll) && { text: "avg without today", spoken: "average without today" })
      : joined(plain(`${bottleWord}${averages ? " in all" : ""}`), averages && inAll),
    longest = longestSleep(stats, single, timeZone, rows),
    sleeping = sleep.open.length > 0;
  // Its rows are a baby's care. Before the birth, or with only contractions, kicks or her own logs, there's nothing here.
  if (!feeding.count && !diapers.count && !sleep.total_minutes && !sleeping) return null;
  return <Card>
    <Copy kind="heading">{title}</Copy>
    {feeding.count > 0 && <Row label="Feeds" spoken={averages ? "Feeds per day" : "Feeds"} onPress={() => open("feeding")}
      value={averages ? perDay(feeding.average_per_day) : plain(String(feeding.count))}
      note={averages ? joined(hasPartial ? { text: `${feeding.count} with today`, spoken: `${feeding.count} in all with today` } : plain(`${feeding.count} in all`), logged(feeding.days_logged, feeding.days_total))
        : isToday ? joined(lastAt(rows, childId, now, (row) => row.kind === "feeding", "feed")) : undefined} />}
    {feeding.bottle_count > 0 && <Row label="Bottles" spoken={averages ? "Bottles per day" : "Bottles"} onPress={() => open("feeding", "Bottle")}
      value={bottles ? averages ? { text: `${bottles.text} a day`, spoken: bottles.spoken } : bottles : plain(averages ? "–" : "No amounts")}
      note={bottlesNote} />}
    {single && feeding.timed_breast_feeds > 0 && <Row label="Nursing" spoken="Nursing" onPress={() => open("feeding", "Breast")} value={plain(duration(feeding.breast_minutes))}
      note={plain(`${feeding.timed_breast_feeds} timed ${feeding.timed_breast_feeds === 1 ? "feed" : "feeds"}`)} />}
    {diapers.count > 0 && single && <Row label="Diapers" spoken="Diapers" onPress={() => open("diaper")} value={plain(String(diapers.count))}
      note={joined(plain([`${diapers.pee} pee`, `${diapers.poo} poo`, diapers.dry > 0 && `${diapers.dry} dry`].filter(Boolean).join(", ")),
        isToday && lastAt(rows, childId, now, (row) => row.kind === "diaper" && (row.data.type === "wet" || row.data.type === "both"), "wet diaper", "pee"))} />}
    {/* Wet diapers are the hydration count; the note gives every diaper too, the number the Diapers section's tile shows. */}
    {diapers.count > 0 && !single && <Row label="Wet diapers" spoken={averages ? "Wet diapers per day" : "Wet diapers"} onPress={() => open("diaper", "Pee")}
      value={averages ? perDay(wetPerDay) : plain(String(diapers.pee))}
      note={averages ? joined(diapers.average_per_day !== null && plain(`${diapers.average_per_day} ${diapers.average_per_day === 1 ? "diaper" : "diapers"} a day in all`),
        logged(diapers.days_logged, diapers.days_total)) : plain(`${diapers.count} ${diapers.count === 1 ? "diaper" : "diapers"} in all`)} />}
    {sleep.total_minutes + sleep.open.length > 0 && <Row label="Sleep" spoken={averages ? "Sleep per day" : "Sleep"} onPress={() => open("sleep")}
      value={averages ? perDay(sleep.average_minutes_per_day, duration) : plain(duration(sleep.total_minutes))}
      note={joined(averages && logged(sleep.days_logged, sleep.days_total), longest.minutes > 0 && plain(`${longest.clipped ? (isToday ? "longest today" : "longest this day") : "longest"} ${duration(longest.minutes)}${longest.crosses && !longest.clipped ? ", across midnight" : ""}`), sleeping && plain("sleeping now"))} />}
    {!!mix && <View style={{ gap: 6, paddingTop: 4 }}>
      <Copy kind="label">Feeding mix</Copy>
      <SplitBar colors={mixColors} values={mix.values} label={mix.spoken} />
      <Legend colors={mixColors} items={mix.items} />
      {/* The bar's label already says it. */}
      <View accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
        <Copy numeric kind="small" tone="muted">By number of feeds</Copy>
      </View>
    </View>}
  </Card>;
}

/** The last 24 hours beside today, in one card. Its numbers come with today's, so nothing lands late. */
export function StatsLast24({ stats, stale, today, timeZone }: { stats?: CareStats; stale?: boolean; today: string; timeZone?: string | null }) {
  const line = stats && last24(stats);
  if (stats && !line) return null;
  const at = (iso: string) => new Date(iso),
    when = stats ? `${dayTitle(recordDay(at(stats.range.start).toISOString(), timeZone), today)} ${clockIn(at(stats.range.start), timeZone)} to ${clockIn(at(stats.range.end), timeZone)}` : "",
    text = line?.text ?? "Couldn’t be read just now. Pull down to try again.",
    // Said with the numbers, so a partial or older total is never read as the whole day and night.
    caveat = !line ? "" : stale ? "Couldn’t be refreshed just now, so these may be behind. Pull down to try again." : stats && !stats.complete ? "Not every log is counted here: there were more than Stats can add up at once." : "";
  return <Card>
    <View accessible accessibilityLabel={["Last 24 hours", line?.spoken ?? text, when, caveat].filter(Boolean).join(". ")} style={{ gap: 4 }}>
      <Copy kind="label">Last 24 hours</Copy>
      <Copy numeric>{text}</Copy>
      {!!when && <Copy numeric kind="small" tone="muted">{when}</Copy>}
      {!!caveat && <Copy kind="small" tone="muted">{caveat}</Copy>}
    </View>
  </Card>;
}
