import { useEffect, useState } from "react";
import { Text, View, useWindowDimensions } from "react-native";
import { router } from "expo-router";
import type { BabyRecord, Child } from "@/lib/models";
import { feedTotals, runningLimit, type RunningFeed } from "../lib/feed-reducer";
import { duration, friendlyTime, timeAgo } from "@/lib/care-format";
import { babyAge, careGlance, nextSide } from "@/lib/care-glance";
import { bottleLeftover, expiredShowsFor, leftoverLine, leftoverRoom, leftoverSpoken, type BottleLeftover } from "../lib/bottle-leftover";
import { Card, Copy, PressTarget, fonts, typeScale, useColors } from "./ui";
import { HeldLine } from "./held-line";
import { activeInterval, activeTimeoutAt } from "../lib/active-timers";

/**
 * Keep elapsed care times current while Today is open, and the moment the app comes back. It rests while the app isn't in
 * front: React Native's timers keep firing in the background, on every wake, with nothing on screen to show.
 */
export function useMinuteClock() {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => activeInterval(() => setNow(new Date()), 30_000, true), []);
  return now;
}

/**
 * `now`, moved on to `at` the moment it arrives, so a line that changes there (a bottle's hour running out) changes on time
 * rather than at the minute clock's next tick, up to 30 s later. Before `at`, or once `now` has passed it, it's `now`.
 */
export function useBoundaryClock(now: Date, at: number | null) {
  const [reached, setReached] = useState<number | null>(null);
  useEffect(() => {
    if (at === null || !(at > now.getTime())) return;
    return activeTimeoutAt(() => setReached(at), at);
  }, [at, now]);
  return reached !== null && reached === at && reached > now.getTime() ? new Date(reached) : now;
}

/** When the leftover's line next changes on its own: the hour's end while it's good, and when it goes after that. */
export const leftoverBoundary = (left: BottleLeftover | null) =>
  !left ? null : Date.parse(left.goodUntil) + (left.expired ? expiredShowsFor : 0);

/** What Next side goes by, in the words reviewed with it. */
const sideNote = "Last record only. Follow your care team’s feeding plan.";

const sideWord = { left: "Left", right: "Right", both: "Both sides" } as const;

/** Readable from across a dark room: when she last fed, and which side is next, with no tap. */
export function CareGlance({ child, rows, now, running, timeZone, sides = true, whoLogged }: { child: Child; rows: BabyRecord[]; now: Date; running?: RunningFeed; timeZone?: string | null;
  /** Nursing is switched on, so which side is next means something. */
  sides?: boolean;
  /** "You" or "Leon" in a family, from `loggedWord`; nothing in her own space. */
  whoLogged?: (row: BabyRecord) => string }) {
  const c = useColors(), { fontScale } = useWindowDimensions(),
    feed = careGlance(rows, child.id, now, timeZone).lastFeed,
    // The leftover formula, counting down by the minute with this card's clock, and changing right on the hour, never after
    // it (`useBoundaryClock`). No notification: it's here when she looks.
    ticked = bottleLeftover(rows, now, child.id), bottleNow = useBoundaryClock(now, leftoverBoundary(ticked)),
    bottle = bottleNow === now ? ticked : bottleLeftover(rows, bottleNow, child.id),
    // Its line's room is kept while a usual bottle is set, so a bottle logged, running out or going never moves the card (UI-07).
    bottleRoom = !!bottle || !!child.details?.bottle,
    // Only with nothing running: "Feeding now Right, Next side Right" reads like a contradiction.
    next = running || !sides ? undefined : nextSide(rows, child.id),
    // With nursing on, the card is as tall with a side to suggest as without one (a feed running, the very first one, or a
    // bottle last), so starting or ending a feed never moves the page. Without one, the feed's own words get the whole width.
    held = sides,
    elapsed = feed ? Math.max(0, Math.floor((now.getTime() - new Date(feed.occurred_at).getTime()) / 60_000)) : 0,
    value = elapsed < 60 ? `${elapsed}m` : elapsed < 2880 ? `${Math.floor(elapsed / 60)}h ${elapsed % 60}m` : `${Math.floor(elapsed / 1440)}d`,
    side = running?.segments[running.segments.length - 1]?.side,
    // A feed nobody finished doesn't read as "Feeding now" forever: past the hour it asks, and the card below says how to answer.
    seconds = running ? feedTotals(running.segments, now).total : 0,
    overdue = !running?.paused && seconds * 1000 >= runningLimit,
    status = running?.paused ? "Feed paused" : overdue ? "Still feeding?" : "Feeding now",
    active = duration(seconds / 60),
    detail = feed ? [
      feed.data.method === "breast" && feed.data.side ? sideWord[feed.data.side]
        : feed.data.method === "bottle" ? "Bottle" : "Feeding",
      feed.data.amount ? `${feed.data.amount} ${feed.data.unit === "oz" ? "oz" : "mL"}` : "",
      feed.data.duration_minutes != null ? duration(feed.data.duration_minutes) : "",
      friendlyTime(feed.occurred_at, now, timeZone),
      whoLogged?.(feed),
    ].filter(Boolean).join(" · ") : "Log a feed below.",
    stacked = fontScale >= 1.5,
    eyebrow = (text: string) => <Text key={`${text}:${fontScale}`} maxFontSizeMultiplier={0} style={{ ...typeScale.footnote, fontFamily: fonts.semibold, color: c.accentText }}>{text}</Text>;
  // Beside the feed it needs no room of its own: the words about the feed always have two lines, which is the taller. Stacked, it does.
  const words = held && !stacked ? { minHeight: 2 * typeScale.footnote.lineHeight * fontScale } : undefined;
  const content = <Card tone="hero" style={{ gap: 12, flexDirection: stacked ? "column" : "row", alignItems: stacked ? "stretch" : "center" }}>
    <View style={{ flex: stacked ? undefined : 1, gap: 2, minWidth: 0 }}>
      {eyebrow(side ? status : "Last fed")}
      {side ? <Text key={`now:${fontScale}`} numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.6} maxFontSizeMultiplier={1.4} style={{ ...typeScale.number, color: c.text }}>{sideWord[side]}</Text>
        : feed ? <Text key={`value:${fontScale}`} numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.6} maxFontSizeMultiplier={1.4} style={{ ...typeScale.number, color: c.text }}>
          {!Number.isFinite(elapsed) ? "Time not recorded" : elapsed < 1 ? "Just now" : <>{value} <Text style={{ fontSize: typeScale.footnote.fontSize, color: c.muted }}>ago</Text></>}
        </Text> : <Copy kind="heading">No recent feed</Copy>}
      <View style={words}><Copy numeric kind="small" tone="muted">{side ? `Started ${friendlyTime(running!.started_at, now, timeZone)} · ${active} active` : detail}</Copy></View>
      {bottleRoom && <HeldLine text={bottle ? leftoverLine(bottle) : ""} room={leftoverRoom} tone={bottle?.expired ? "accent" : undefined} />}
    </View>
    {/* At most half the row, so it never squeezes "Last fed" out of sight. */}
    {(!!next || (held && stacked)) && <View accessibilityElementsHidden={!next} importantForAccessibility={next ? "auto" : "no-hide-descendants"} style={{ opacity: next ? 1 : 0, gap: 2, alignItems: stacked ? "flex-start" : "flex-end", paddingLeft: stacked ? 0 : 14, flexShrink: 1, maxWidth: stacked ? undefined : "50%",
      borderLeftWidth: stacked ? 0 : 1, borderLeftColor: c.border }}>
      {eyebrow("Next side")}
      <Text key={`next:${fontScale}`} maxFontSizeMultiplier={1.4} style={{ fontFamily: fonts.display, fontSize: 40, lineHeight: 46, color: c.text }}>{sideWord[next ?? "left"]}</Text>
      <View style={{ flexDirection: "row", gap: 6 }}>
        {(["left", "right"] as const).map((s) => <View key={s} style={{ width: 24, height: 24, borderRadius: 12, alignItems: "center", justifyContent: "center",
          borderWidth: 1.5, borderColor: s === next ? c.addFill : c.outline, backgroundColor: s === next ? c.addFill : "transparent" }}>
          <Text allowFontScaling={false} style={{ fontFamily: fonts.semibold, fontSize: 12, lineHeight: 15, color: s === next ? c.onAdd : c.muted }}>{s === "left" ? "L" : "R"}</Text>
        </View>)}
      </View>
    </View>}
  </Card>;
  const spoken = `${side ? `${status}, ${side} side, started ${friendlyTime(running!.started_at, now, timeZone)}, ${active} active.` : feed ? `Last fed ${timeAgo(feed.occurred_at, now)}. ${detail}.` : "No feed logged yet."}${next ? ` Next side ${next}.` : ""}${bottle ? ` ${leftoverSpoken(bottle)}` : ""}`;
  // The card names the running feed when there is one, which may not be the newest record (a bottle top-up can be newer).
  const opens = side ? running!.record.id : feed?.id;
  const card = opens ? <PressTarget accessibilityRole="button" accessibilityLabel={spoken} accessibilityHint="Opens this feeding entry"
    onPress={() => router.push({ pathname: "/record/[id]", params: { id: opens } })}>{content}</PressTarget>
    : <View accessible accessibilityLabel={spoken}>{content}</View>;
  // Under the card, on a line of its own and there whenever a side can be, so it's easy to find and never in the way.
  return held ? <View style={{ gap: 8 }}>
    {card}
    <View style={{ paddingHorizontal: 4 }}><Copy kind="small" tone="muted">{sideNote}</Copy></View>
  </View> : card;
}
