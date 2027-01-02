import { useEffect, useState } from "react";
import { Text, View, useWindowDimensions } from "react-native";
import { router } from "expo-router";
import type { BabyRecord, Child } from "@/lib/models";
import { feedTotals, runningLimit, type RunningFeed } from "../lib/feed-reducer";
import { bottleAmountText, duration, friendlyTime, nbsp, timeAgo } from "@/lib/care-format";
import { babyAge, careGlance, lastSide, nextSide } from "@/lib/care-glance";
import { bottleLeftover, expiredShowsFor, leftoverLine, leftoverRoom, leftoverSpoken, type BottleLeftover } from "../lib/bottle-leftover";
import { Card, Copy, PressTarget, fonts, typeScale, useColors } from "./ui";
import { HeldLine } from "./held-line";
import { activeInterval, activeTimeoutAt } from "../lib/active-timers";
import { longestRun, wordsLimit, wordsScale } from "../lib/text-limit";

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
/** In large letters, in half the card. */
const sideShort = { ...sideWord, both: "Both" } as const;

/** How large the line under the side grows: past this it would push the log buttons down the page. */
const underLimit = 1.6;

/** Readable from across a dark room: when she last fed, and which side is next, with no tap. */
export function CareGlance({ child, rows, now, running, timeZone, sides = true, whoLogged }: { child: Child; rows: BabyRecord[]; now: Date; running?: RunningFeed; timeZone?: string | null;
  /** Nursing is switched on, so which side is next means something. */
  sides?: boolean;
  /** "You" or "Leon" in a family, from `loggedWord`; nothing in her own space. */
  whoLogged?: (row: BabyRecord) => string }) {
  const c = useColors(), { fontScale, width } = useWindowDimensions(),
    feed = careGlance(rows, child.id, now, timeZone).lastFeed,
    // The leftover formula, counting down by the minute with this card's clock, and changing right on the hour, never after
    // it (`useBoundaryClock`). No notification: it's here when she looks.
    ticked = bottleLeftover(rows, now, child.id), bottleNow = useBoundaryClock(now, leftoverBoundary(ticked)),
    bottle = bottleNow === now ? ticked : bottleLeftover(rows, bottleNow, child.id),
    // Its line's room is kept while a usual bottle is set, so a bottle logged, running out or going never moves the card (UI-07).
    bottleRoom = !!bottle || !!child.details?.bottle,
    // Only with nothing running: "Feeding now Right, Next side Right" reads like a contradiction.
    next = running || !sides ? undefined : nextSide(rows, child.id),
    // After a bottle nothing says which side is next, so its place has the side she last fed on, and how long ago.
    last = running || !sides || next ? undefined : lastSide(rows, child.id, now), aside = next ?? last?.side,
    held = sides,
    elapsed = feed ? Math.max(0, Math.floor((now.getTime() - new Date(feed.occurred_at).getTime()) / 60_000)) : 0,
    value = elapsed < 2880 ? duration(elapsed) : `${Math.floor(elapsed / 1440)}${nbsp}days`,
    side = running?.segments[running.segments.length - 1]?.side,
    // A feed nobody finished doesn't read as "Feeding now" forever: past the hour it asks, and the card below says how to answer.
    seconds = running ? feedTotals(running.segments, now).total : 0,
    overdue = !running?.paused && seconds * 1000 >= runningLimit,
    status = running?.paused ? "Feed paused" : overdue ? "Still feeding?" : "Feeding now",
    active = duration(seconds / 60),
    detail = feed ? [
      feed.data.method === "breast" && feed.data.side ? sideWord[feed.data.side]
        : feed.data.method === "bottle" ? "Bottle" : "Feeding",
      feed.data.amount ? bottleAmountText(feed.data.amount, feed.data.unit) : "",
      feed.data.duration_minutes != null ? duration(feed.data.duration_minutes) : "",
      friendlyTime(feed.occurred_at, now, timeZone),
      whoLogged?.(feed),
    ].filter(Boolean).join(" · ") : "Log a feed below.",
    stacked = fontScale >= 1.5,
    // Stacked, the time has the card's whole width, and its size is worked out here: iOS's own fitting shrinks words that
    // had room, to less than half the label above them. On the same line height at any size, so a longer time moves nothing.
    wide = (text: string) => longestRun(text.replace(/\s/g, nbsp)) * 1.07, agoShare = stacked ? 0.45 : typeScale.footnote.fontSize / typeScale.number.fontSize,
    main = (text: string, ago = false) => {
      const { fontSize } = typeScale.number, size = stacked ? Math.min(1.4 * fontSize, (width - 76) / (wide(text) + (ago ? wide(" ago") * agoShare : 0))) : fontSize;
      return <Text key={`main:${fontScale}`} numberOfLines={1} {...(stacked ? { allowFontScaling: false } : { adjustsFontSizeToFit: true, minimumFontScale: 0.6, maxFontSizeMultiplier: 1.4 })}
        style={{ ...typeScale.number, ...(stacked ? { fontSize: size, lineHeight: typeScale.number.lineHeight * 1.4 } : {}), color: c.text }}>
        {/* The space is the small word's, as it's counted above, so the two stay on the one line. */}
        {ago ? <>{text}<Text style={{ fontSize: agoShare * size, color: c.muted }}>{`${nbsp}ago`}</Text></> : text}
      </Text>;
    },
    eyebrow = (text: string) => <Text key={`${text}:${fontScale}`} maxFontSizeMultiplier={wordsLimit(14, width)} style={{ ...typeScale.footnote, fontFamily: fonts.semibold, color: c.accentText }}>{text}</Text>;
  // Starting or ending a feed never moves the page (UI-07). The side to suggest comes and goes, so the top of the card is
  // always as tall as it, and the words about the feed go under both, on the same width with a side or without. They're one
  // line that shrinks to fit, or two lines' room at larger text. Stacked, the side keeps its own room instead.
  // The line under the side is one height whether it has the two letters or how long ago, at every text size.
  const under = Math.max(24, Math.ceil(typeScale.footnote.lineHeight * Math.min(fontScale, underLimit))),
    top = held && !stacked ? { minHeight: typeScale.footnote.lineHeight * wordsScale(typeScale.footnote.fontSize, fontScale, width) + 46 * Math.min(fontScale, 1.4) + under + 2 * 2 } : undefined,
    roomy = !stacked && fontScale > 1.15,
    about = side ? `Started ${friendlyTime(running!.started_at, now, timeZone)} · ${active} active` : detail,
    facts = <>
      <View style={roomy ? { minHeight: 2 * typeScale.footnote.lineHeight * wordsScale(typeScale.footnote.fontSize, fontScale, width) } : undefined}><Copy fit={!stacked && !roomy} lines={roomy ? 2 : undefined} numeric kind="small" tone="muted">{about}</Copy></View>
      {bottleRoom && <HeldLine text={bottle ? leftoverLine(bottle) : ""} room={leftoverRoom} tone={bottle?.expired ? "accent" : undefined} />}
    </>;
  const content = <Card tone="hero" style={{ gap: stacked ? 12 : 8 }}>
    <View style={{ gap: 12, flexDirection: stacked ? "column" : "row", alignItems: stacked ? "stretch" : "center", ...top }}>
      <View style={{ flex: stacked ? undefined : 1, gap: 2, minWidth: 0 }}>
        {eyebrow(side ? status : "Last fed")}
        {side ? main(sideWord[side]) : !feed ? <Copy kind="heading">No recent feed</Copy>
          : !Number.isFinite(elapsed) ? main("Time not recorded") : elapsed < 1 ? main("Just now") : main(value, true)}
      </View>
      {/* A block of its own on either side of the side, so starting or ending a feed keeps the card's height (UI-07). */}
      {stacked && !aside && <View style={{ gap: 2 }}>{facts}</View>}
      {/* At most half the row, so it never squeezes "Last fed" out of sight. */}
      {(!!aside || (held && stacked)) && <View accessibilityElementsHidden={!aside} importantForAccessibility={aside ? "auto" : "no-hide-descendants"} style={{ opacity: aside ? 1 : 0, gap: 2, alignItems: stacked ? "flex-start" : "flex-end", paddingLeft: stacked ? 0 : 14, flexShrink: 1, maxWidth: stacked ? undefined : "50%",
        borderLeftWidth: stacked ? 0 : 1, borderLeftColor: c.border }}>
        {eyebrow(last ? "Last side" : "Next side")}
        <Text key={`next:${fontScale}`} maxFontSizeMultiplier={1.4} style={{ fontFamily: fonts.display, fontSize: 40, lineHeight: 46, color: c.text }}>{sideShort[aside ?? "left"]}</Text>
        {last ? <View style={{ height: under, justifyContent: "center" }}><Copy numeric fit kind="small" tone="muted" limit={underLimit}>{timeAgo(last.at, now)}</Copy></View> : <View style={{ flexDirection: "row", gap: 6 }}>
          {(["left", "right"] as const).map((s) => <View key={s} style={{ width: under, height: under, borderRadius: under / 2, alignItems: "center", justifyContent: "center",
            borderWidth: 1.5, borderColor: s === next ? c.addFill : c.outline, backgroundColor: s === next ? c.addFill : "transparent" }}>
            <Text allowFontScaling={false} style={{ fontFamily: fonts.semibold, fontSize: under / 2, lineHeight: under / 2 + 3, color: s === next ? c.onAdd : c.muted }}>{s === "left" ? "L" : "R"}</Text>
          </View>)}
        </View>}
      </View>}
      {/* The side comes before the rest, so at the largest text both are in sight above the log buttons. */}
      {stacked && !!aside && <View style={{ gap: 2 }}>{facts}</View>}
    </View>
    {!stacked && <View style={{ gap: 2 }}>{facts}</View>}
  </Card>;
  const spoken = `${side ? `${status}, ${side} side, started ${friendlyTime(running!.started_at, now, timeZone)}, ${active} active.` : feed ? `Last fed ${timeAgo(feed.occurred_at, now)}. ${detail}.` : "No feed logged yet."}${next ? ` Next side ${next}.` : last ? ` Last side ${last.side}, ${timeAgo(last.at, now)}.` : ""}${bottle ? ` ${leftoverSpoken(bottle)}` : ""}`;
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
