import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Text, View, useWindowDimensions } from "react-native";
import { useFocusEffect } from "expo-router";
import { useBaby } from "@/lib/context";
import { careDays, firstCareDay, otherDayMark } from "@/lib/care-days";
import { useDeleted } from "@/lib/use-care-summary";
import { dayOverlay } from "@/lib/care-summary";
import { useEvents } from "@/lib/use-events";
import { categoryName } from "@/lib/events";
import { addDays, dayKey, keyDate, weekOf, type CareDay } from "@/lib/tracker";
import { friendlyDate } from "@/lib/care-format";
import { Copy, Icon, Notice, PressTarget, fonts, useColors } from "./ui";

const letters = ["S", "M", "T", "W", "T", "F", "S"];
const monthKey = (key: string) => key.slice(0, 7);

/** A month's grid: Sunday to Saturday, with the days around it to fill the weeks. */
export function monthGrid(month: string) {
  const first = `${month}-01`, next = keyDate(first);
  next.setMonth(next.getMonth() + 1);
  const end = dayKey(next), weeks: string[][] = [];
  for (let week = weekOf(first)[0]; keyDate(week) < keyDate(end); week = addDays(week, 7)) weeks.push(weekOf(week));
  return { weeks, from: first, to: end };
}
export function stepMonth(month: string, by: number) {
  const date = keyDate(`${month}-01`);
  date.setMonth(date.getMonth() + by);
  return monthKey(dayKey(date));
}

/** The calendar: tap a day to choose it, and what's chosen shows beneath. A dot means there's something on it, and never says whether that's good. */
export function TrackerMonth({ today, day, childId, birthDate, onPick, onOpen, children }: { today: string; day: string; childId: string | null; birthDate?: string | null; onPick: (key: string) => void;
  /** First log and Born go straight to their day. */
  onOpen: (key: string) => void; children?: React.ReactNode }) {
  const b = useBaby(), c = useColors(), { fontScale } = useWindowDimensions(), timezone = b.state.bootstrap!.profile.timezone,
    [month, setMonth] = useState(monthKey(day)), [remote, setRemote] = useState<Record<string, { days: Record<string, CareDay>; others: ReadonlyMap<string, readonly string[]> }>>({}), [error, setError] = useState(false),
    [firstDay, setFirstDay] = useState<string | undefined>(undefined),
    latest = useRef(b), grid = useMemo(() => monthGrid(month), [month]), cacheKey = JSON.stringify([month, childId, b.state.bootstrap?.generation]);
  latest.current = b;
  const events = useEvents(childId, grid.weeks[0][0], grid.weeks[grid.weeks.length - 1][6]),
    // Up to three colors a day, in the order they fall. A day's category names are in its label, so color isn't the only signal.
    kinds = (key: string) => [...new Set((events.byDay.get(key) ?? []).map((item) => item.category ?? "other"))],
    monthDays = grid.weeks.flat().filter((key) => monthKey(key) === month),
    // Colors that mean something: an event with no category has nothing to explain.
    shownKinds = [...new Set(monthDays.flatMap(kinds))].filter((kind) => kind !== "other");
  const gone = useDeleted(), waiting = b.state.outbox.length;
  // Coming back to the tab, and whenever a queued change leaves, because that change is now in these answers.
  useFocusEffect(useCallback(() => {
    let active = true;
    setError(false);
    void careDays(latest.current, childId, grid.weeks[0][0], grid.weeks[grid.weeks.length - 1][6], timezone, () => active)
      .then((days) => { if (active) setRemote((prior) => ({ ...prior, [cacheKey]: days })); })
      // The dots from this phone still show, and the days still open.
      .catch(() => { if (active) setError(true); });
    return () => { active = false; };
  }, [cacheKey, waiting]));
  useEffect(() => {
    let active = true;
    // Never another baby's first log, while this one's is on its way.
    setFirstDay(undefined);
    void firstCareDay(latest.current, childId, timezone).then((key) => { if (active) setFirstDay(key); }).catch(() => undefined);
    return () => { active = false; };
  }, [childId, timezone]);
  // The line at the top of the page says it's offline, unless a notice or a failed change has that line instead.
  const offlineSaid = (b.online === false || !!b.unreachable) && !b.state.feedNotices?.length && !b.state.outbox.some((change) => (change.error || change.conflict) && !change.localOnly),
    saved = remote[cacheKey], overlay = dayOverlay(b.state, childId, timezone), other = otherDayMark(b, childId, timezone, saved?.others, gone),
    has = (key: string) => other(key) || overlay(saved?.days[key], key).dots.some((mark) => mark !== "event"),
    legend = [
      ...(monthDays.some(has) ? [{ key: "entries", label: "Entries", size: 5, color: c.muted }] : []),
      ...shownKinds.map((kind) => ({ key: kind, label: categoryName(kind), size: 6, color: c.categories?.[kind] })),
    ],
    label = keyDate(`${month}-01`).toLocaleDateString(undefined, { month: "long", year: "numeric" }),
    jumps = [firstDay && { key: firstDay, label: "First log" }, birthDate && birthDate !== firstDay && { key: birthDate, label: "Born" }].filter(Boolean) as { key: string; label: string }[];
  return <View style={{ gap: 10 }}>
    <View style={{ flexDirection: "row", alignItems: "center", gap: 2 }}>
      <PressTarget accessibilityRole="button" accessibilityLabel="Previous month" onPress={() => setMonth(stepMonth(month, -1))} style={{ width: 44, height: 44, alignItems: "center", justifyContent: "center" }}>
        <Icon name="chevron-back" size={22} color={c.text} />
      </PressTarget>
      {/* A month is one line whatever the text size: at the largest it broke mid-word and pushed the days off the screen. */}
      <View style={{ flex: 1, alignItems: "center" }}><Copy kind="heading" align="center" lines={1} limit={1.3}>{label}</Copy></View>
      <PressTarget accessibilityRole="button" accessibilityLabel="Next month" onPress={() => setMonth(stepMonth(month, 1))} style={{ width: 44, height: 44, alignItems: "center", justifyContent: "center" }}>
        <Icon name="chevron-forward" size={22} color={c.text} />
      </PressTarget>
    </View>
    <View>
      <View accessibilityElementsHidden importantForAccessibility="no-hide-descendants" style={{ flexDirection: "row" }}>
        {letters.map((letter, index) => <Text key={index} allowFontScaling={false} style={{ flex: 1, textAlign: "center", fontFamily: fonts.semibold, fontSize: 12, lineHeight: 22, color: c.muted }}>{letter}</Text>)}
      </View>
      {grid.weeks.map((week) => <View key={week[0]} style={{ flexDirection: "row" }}>
        {week.map((key) => {
          const date = keyDate(key), other = monthKey(key) !== month, isToday = key === today, dot = has(key), on = kinds(key), named = on.filter((kind) => kind !== "other"), chosen = key === day;
          return <PressTarget key={key} accessibilityRole="button" accessibilityState={{ selected: chosen }}
            accessibilityLabel={`${date.toLocaleDateString(undefined, { weekday: "long", month: "long", day: "numeric" })}${dot ? ", has entries" : ""}${named.length ? `, ${named.map(categoryName).join(", ")}` : on.length ? ", has an event" : ""}${isToday ? ", today" : ""}`}
            onPress={() => { if (other) setMonth(monthKey(key)); onPick(key); }}
            style={{ flex: 1, minHeight: 56, alignItems: "center", justifyContent: "center", gap: 2, opacity: other ? 0.5 : 1 }}>
            <View style={{ minWidth: 30, minHeight: 30, borderRadius: 15, alignItems: "center", justifyContent: "center", backgroundColor: chosen ? c.action : "transparent" }}>
              <Text key={fontScale} maxFontSizeMultiplier={1.3} style={{ fontFamily: chosen || isToday ? fonts.semibold : fonts.medium, fontSize: 16, lineHeight: 21, fontVariant: ["tabular-nums"], color: chosen ? c.onAction : isToday ? c.accentText : other ? c.muted : c.text }}>{date.getDate()}</Text>
            </View>
            <View style={{ flexDirection: "row", gap: 3, height: 6, alignItems: "center" }}>
              {dot && <View style={{ width: 5, height: 5, borderRadius: 2.5, backgroundColor: c.muted }} />}
              {on.slice(0, 3).map((kind) => <View key={kind} style={{ width: 6, height: 6, borderRadius: 3, backgroundColor: c.categories?.[kind] }} />)}
            </View>
          </PressTarget>;
        })}
      </View>)}
    </View>
    {/* Reserved height under the grid so dots arriving as a month loads never shift the days or what sits below (UI-07). */}
    <View testID="calendar-legend" accessibilityElementsHidden importantForAccessibility="no-hide-descendants"
      style={{ flexDirection: "row", flexWrap: "wrap", columnGap: 12, rowGap: 4, paddingHorizontal: 4, minHeight: Math.ceil(18 * Math.min(fontScale, 1.3)) }}>
      {legend.map((item) => <View key={item.key} style={{ flexDirection: "row", alignItems: "center", gap: 5 }}>
        <View style={{ width: item.size, height: item.size, borderRadius: item.size / 2, backgroundColor: item.color }} />
        <Text key={fontScale} maxFontSizeMultiplier={1.3} style={{ fontFamily: fonts.regular, fontSize: 13, lineHeight: 18, color: c.muted }}>{item.label}</Text>
      </View>)}
    </View>
    {error && !offlineSaid && <Notice>Showing what’s on this phone. Older dots will come back when you reconnect.</Notice>}
    {children}
    {jumps.length > 0 && <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
      {jumps.map((jump) => <PressTarget key={jump.label} accessibilityRole="button" accessibilityLabel={`${jump.label}, ${friendlyDate(jump.key)}`} accessibilityHint="Opens that day" onPress={() => onOpen(jump.key)}
        style={{ minHeight: 44, flexDirection: "row", alignItems: "center", gap: 6 }}>
        <Icon name={jump.label === "Born" ? "heart-outline" : "flag-outline"} size={16} color={c.accentText} />
        <Text key={fontScale} maxFontSizeMultiplier={0} style={{ fontFamily: fonts.medium, fontSize: 14, lineHeight: 19, color: c.muted, fontVariant: ["tabular-nums"] }}>{`${jump.label} · ${friendlyDate(jump.key)}`}</Text>
      </PressTarget>)}
    </View>}
  </View>;
}
