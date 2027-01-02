import { useEffect, useRef, useState } from "react";
import { Stack, router, useLocalSearchParams } from "expo-router";
import { ScrollView, View, useWindowDimensions } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useBaby } from "@/lib/context";
import { askV2Active } from "@/lib/ask-sources";
import { careLogs } from "../../../lib/use-open-journal";
import { careLogsStarted, profileToday, timingChild, todayStage, trackerStage } from "@/lib/timing";
import { useTodayCare } from "@/lib/today-care";
import { useGrowthCare } from "../../../lib/growth-care";
import { dayKey, dayRange, summaryLine, keyDate, addDays, onDay, timelineKinds, weekOf } from "@/lib/tracker";
import { dayOverlay } from "@/lib/care-summary";
import { otherDayMark } from "@/lib/care-days";
import { useCareSummary, useDeleted, useOtherDays } from "@/lib/use-care-summary";
import { newestFirst } from "@/lib/feed-reducer";
import { useEvents } from "@/lib/use-events";
import { dayTimeline, eventCount } from "@/lib/events";
import { Button, Copy, Empty, Grouped, Icon, Notice, PressTarget, QuietRow, Screen, Segmented, sectionHeadingLimit, useColors } from "@/components/ui";
import { ComingUp, EventRow, UpcomingChildVisit } from "@/components/event-row";
import { CareActions, HeaderPill, SearchButton, TabActions, headerActions } from "@/components/tab-stack";
import { ChildFilter } from "@/components/child-filter";
import { SyncMark, SyncStatus } from "@/components/sync-status";
import { DeleteQuestions } from "../../../components/record-menu";
import { TrackerLogRow } from "../../../components/row-menu";
import { useMinuteClock } from "@/components/care-glance";
import { QuickLog } from "@/components/quick-log";
import { MoreLogs } from "@/components/more-logs";
import { listedWhileOn, loggableWords, trackerOnForChild, trackingKey, type Tracker as CareTracker } from "../../../lib/trackers";
import { LegacyTimer } from "@/components/feed-timer";
import { OrderToggle, WeekStrip, dayTitle } from "@/components/tracker-day";
import { waitingFiles } from "../../../lib/concerns";
import { familyLine } from "../../../lib/logged-by";
import { canChangeBaby, offeredTrackers } from "../../../lib/spaces";
import { TrackerMonth } from "@/components/tracker-month";
import { CalendarDay } from "@/components/calendar-day";
import { TrackerStats } from "@/components/tracker-stats";
import { useCareStats } from "@/lib/use-care-stats";
import { setStatsChoice, singleDay, useStatsChoice, viewAround, viewChoice } from "../../../lib/stats-choice";
import { olderCareChild, olderChild } from "../../../lib/child-home";
import { OlderChildPlaces } from "../../../components/older-child-places";

/** The docked log covers too much of the screen at the largest text sizes, so it scrolls with the page there. */
const dockBelow = 1.5;
/** The small title bar, and the gap under it. */
const barHeight = 44 + 12;

const dayLink = (day?: string) => (day && /^\d{4}-\d{2}-\d{2}$/.test(day) ? day : null);
/** A link can open a view by name, `view=stats` from Today or a baby's page. A day in the link wins: it opens on Day. */
const viewLink = (view?: string) => (view === "day" || view === "month" || view === "stats" ? view : null);

export default function Tracker() { return <TrackerContent />; }

/** `pushed` is Tracker on top of another page, from a link that names its baby, which stays its own and isn't the one selected everywhere else. */
export function TrackerContent({ pushed = false }: { pushed?: boolean }) {
  const b = useBaby(), params = useLocalSearchParams<{ child?: string }>();
  const linkedChild = pushed ? params.child : undefined;
  if (linkedChild && !b.state.bootstrap!.children.some((one) => one.id === linkedChild)) {
    return <Screen title="Tracker" back><Notice>That baby’s profile is no longer available. Go back to choose another baby.</Notice></Screen>;
  }
  return <TrackerDay pushed={pushed} linkedChild={linkedChild} />;
}

function TrackerDay({ pushed, linkedChild }: { pushed: boolean; linkedChild?: string }) {
  // Keep elapsed times ticking while idle, but include saves made since the last tick on every render.
  useMinuteClock();
  const b = useBaby(), c = useColors(), now = new Date(), params = useLocalSearchParams<{ day?: string; at?: string; child?: string; view?: string }>(),
    timezone = b.state.bootstrap!.profile.timezone,
    today = dayKey(profileToday(now, timezone)),
    [picked, setPicked] = useState<string | null>(dayLink(params.day) === today ? null : dayLink(params.day)),
    [newest, setNewest] = useState(true),
    [calendarRefresh, setCalendarRefresh] = useState(0),
    [chosenView, setView] = useState<string | null>(dayLink(params.day) ? "day" : viewLink(params.view)),
    scroller = useRef<ScrollView>(null), scrolled = useRef(0), insets = useSafeAreaInsets(),
    startAt = (y: number) => scroller.current?.scrollTo({ y, animated: false }),
    // Busiest times on Stats reads its own logs. While it shows, pulling to refresh reads them again too.
    busiestRefresh = useRef<(() => Promise<void>) | null>(null),
    // Shared with the logs a stat opens, so a day chosen there is the one here on coming back.
    { view: statsView } = useStatsChoice(),
    day = picked ?? today,
    range = dayRange(day, timezone),
    children = b.state.bootstrap!.children,
    child = children.find((known) => known.id === linkedChild) ?? timingChild(b.state, keyDate(today)),
    // Tracker is always about one baby: the timeline, totals, dots and logging all use this.
    scope = child?.id ?? null,
    // A day looks back one more, for a sleep that ran over midnight into it.
    care = useTodayCare({ kinds: timelineKinds, occurred_from: dayRange(addDays(day, -1), timezone).from, occurred_to: range.to, pages: 5, limit: 500, poll: day === today, child: scope }),
    // A third vomit just past midnight marks the ones before it (`doctorMark`), so a past day with one reads the next day's too.
    vomitThen = day < today && care.all.some((row) => row.kind === "spit_up" && row.data.type === "vomit"),
    dayAfter = useTodayCare({ kinds: ["spit_up"], occurred_from: range.to, occurred_to: dayRange(addDays(day, 1), timezone).to, limit: 200, poll: false, child: scope, skip: !vomitThen }),
    recent = useTodayCare({ child: scope }),
    // The weeks a swipe away, so their dots are already there.
    strip = Array.from({ length: 90 }, (_, index) => addDays(weekOf(day)[0], index - 42)),
    logging = careLogsStarted(children, keyDate(today)) && !!child && todayStage(child, keyDate(today)) === "baby",
    expecting = !!child && !logging && todayStage(child, keyDate(today)) !== "none",
    stage = child ? trackerStage(child, keyDate(today)) : "born",
    older = !!child && olderCareChild(child, keyDate(today)),
    isOn = (tracker: CareTracker) => trackerOnForChild(tracker, stage, child, keyDate(today)),
    offered = offeredTrackers(b.state.bootstrap, child, stage),
    onNow = child ? offered.filter(isOn) : [],
    // A link can show a baby other than the selected one. A screen a tile opens goes by the selected one, so those wait until she switches.
    elsewhere = pushed && !!scope && scope !== timingChild(b.state, keyDate(today))?.id,
    // Add logs today, so another day keeps a way to log the rest, short of what she's turned off.
    moreShown = (day !== today ? offered.filter((tracker) => tracker.opens === "panel" && child?.details?.tracking?.[trackingKey(tracker.id, stage)] !== false && listedWhileOn(tracker, isOn(tracker)))
      : onNow.filter((tracker) => tracker.opens !== "quick-log" || !logging)).filter((tracker) => !elsewhere || tracker.opens === "panel"),
    // Before the birth she lands on the calendar. Day has what she can log, Today and Add have it too.
    view = chosenView ?? (expecting ? "month" : "day"),
    lately = useCareStats(view === "stats" && singleDay(statsView, today) === today ? { range: "24h" } : null, scope),
    stats = useCareStats(view === "stats" ? viewChoice(statsView, today) : null, scope),
    growthCare = useGrowthCare(scope, view !== "stats" || !logging),
    summary = useCareSummary(scope, strip[0], strip[strip.length - 1], { poll: day === today }),
    others = useOtherDays(scope, strip[0], strip[strip.length - 1]),
    gone = useDeleted(),
    other = otherDayMark(b, scope, timezone, others, gone),
    overlay = dayOverlay(b.state, scope, timezone, now, summary.known),
    rows = care.all.filter((row) => onDay(row, day, timezone, now)).sort((x, y) => (newest ? 1 : -1) * newestFirst(x, y)),
    future = keyDate(day) > keyDate(today),
    // Counts only what has a button, as Today's line does: a tracker switched off stays in the list below and in Stats.
    shown = (...ids: string[]) => onNow.some((tracker) => ids.includes(tracker.id)),
    dayWords = summaryLine(overlay(summary.days?.[day], day), { feeds: shown("breast", "bottle"), diapers: shown("diaper"), sleep: shown("sleep") }),
    { fontScale } = useWindowDimensions(),
    events = useEvents(scope, strip[0], strip[strip.length - 1]),
    dayEvents = events.byDay.get(day) ?? [],
    // Event dots come from `useEvents`, which knows what's queued. The summary's own only knows what's saved.
    marked = new Set(strip.filter((key) => other(key) || events.byDay.has(key) || overlay(summary.days?.[key], key).dots.some((dot) => dot !== "event"))),
    timeline = dayTimeline(rows, dayEvents, newest),
    leadWithPlaces = older && view === "day",
    dockQuickLog = !older && fontScale < dockBelow;
  useEffect(() => {
    // A link to one day, from Today or the calendar.
    const linked = dayLink(params.day);
    if (linked) { setPicked(linked === today ? null : linked); setView("day"); }
    else if (viewLink(params.view)) setView(viewLink(params.view));
  }, [params.day, params.view, params.at]);
  // Search opens its places on the baby this Tracker shows, which can be another than Today's (#1206).
  const searchButton = <SearchButton child={scope || undefined} />;
  /** A day tapped on a Stats chart opens as that day, from its name down, as a day opened from Calendar does. With its name
   *  already in view the page stays put: under a large title that hasn't moved, `scrolled` doesn't know where it rests. */
  const statsDay = (key: string, picker: View | null) => {
    const top = insets.top + barHeight;
    picker?.measureInWindow((_x, y) => { if (y < top) startAt(Math.max(0, scrolled.current + y - top)); });
    setStatsChoice({ view: viewAround("day", key, today) });
  };
  const addEvent = (key: string) => router.push({ pathname: "/edit", params: { kind: "event", day: key, ...(pushed && scope ? { child: scope } : {}) } }),
    pick = (key: string) => setPicked(key === today ? null : key),
    // Each log on Day and on the calendar's day has a long-press menu (`TrackerLogRow`).
    logRow = (entry: (typeof rows)[number]) => <TrackerLogRow key={entry.id} record={entry} units={b.units} rows={care.all} day={day} timeZone={timezone} personalSpace={b.state.bootstrap?.personal_space_id} now={now} logged={familyLine(entry, care.all, b.state.bootstrap, b.owner)} pending={b.state.outbox.some((m) => m.type === "save" && m.record.id === entry.id)} waiting={waitingFiles(b.state, entry)} />,
    blank = (() => {
      if (future) return { title: "Nothing planned yet", body: "This day is still ahead. The calendar is where to add to it.", action: <Button secondary title="Open the calendar" onPress={() => setView("month")} /> };
      const title = day === today ? "Nothing logged today" : "Nothing logged this day";
      if (logging) return { title: "Nothing logged this day", body: onNow.length || moreShown.length ? "Tap one of the log buttons to add one." : "Nothing is switched on to log. Buttons & cards has the list." };
      if (expecting) return { title, body: moreShown.length ? `You can log ${loggableWords(moreShown)}. Tap one above.` : "Nothing is switched on to log. Buttons & cards has the list." };
      if (child) return { title, body: "Add a due date or a birth date, and what you can log will show here.", action: <Button secondary title="Add a date" onPress={() => router.push({ pathname: "/child", params: { id: child.id } })} /> };
      return { title, body: "Set up your baby, and what you can log will show here.", action: <Button secondary title="Set up your baby" onPress={() => router.push("/child")} /> };
    })(),
    // Below the day's logs and the calendar, so neither pushes what she came for down (#11). Stats has both too.
    reports = <>
      {logging && child && !leadWithPlaces && <QuietRow title="Measurements & growth" detail={olderChild(child, keyDate(today)) ? "Height, weight and BMI" : "Latest weight, length and head circumference"}
        onPress={() => router.push({ pathname: "/growth", params: { child: child.id } })} />}
      <QuietRow title="Doctor summary" detail="One page to bring to an appointment"
        onPress={() => router.push({ pathname: "/doctor-summary", params: { child: scope ?? undefined } })} />
    </>,
    quickLog = logging && !future ? <QuickLog key={`${scope}:${day}`} child={child!} rows={recent.all} absentFeeds={recent.absentFeeds} dayRows={care.all} now={now} pastDay={day === today ? undefined : { key: day, timezone }} tiles={onNow.filter((tracker) => tracker.opens === "quick-log")} docked={dockQuickLog} /> : null,
    // A past day is read as she opens it. Until it's here, or can't be, its list would come in above these and move them
    // from under her finger, so they wait for it (UI-07).
    dayHere = !logging || day === today || care.read || !!care.error || b.online === false || !!b.unreachable,
    more = (logging || expecting) && !future && dayHere && <MoreLogs key={`more:${day}`} child={child!} shown={moreShown} title={logging ? undefined : day === today ? "Log now" : "Add to this day"} pastDay={day === today ? undefined : { key: day, timezone }} />;
  return (
    <Screen title="Tracker" back={pushed} scrollRef={scroller} onScrollY={(y) => { scrolled.current = y; }} onRefresh={() => {
      if (leadWithPlaces) setCalendarRefresh((key) => key + 1);
      return Promise.all([care.refresh(), vomitThen && dayAfter.refresh(), recent.refresh(), stats.refresh(), lately.refresh(), growthCare.refresh(), busiestRefresh.current?.()]);
    }} footer={dockQuickLog && view === "day" ? quickLog : undefined}>
      {/* One search across notes, questions, visits and logs (D6). Saved keeps its own. */}
      <Stack.Screen options={{ title: "Tracker", ...headerActions(pushed ? <CareActions action={searchButton} /> : <TabActions action={searchButton} />) }} />
      {children.length > 1 && <ChildFilter only={scope ?? undefined} onChoose={pushed ? (child) => router.setParams({ child }) : undefined} />}
      {/* An Undo from Tracker's quick log the other phone changed first asks here, as it does on Today. */}
      <DeleteQuestions />
      {/* What needs her. The quiet sync line sits beside the day's logs, or last on the page without any, so no empty line is kept here. */}
      <SyncStatus only="alerts" />
      <Segmented label="Tracker view" value={view} onChange={setView} options={[{ label: "Day", value: "day" }, { label: "Calendar", value: "month" }, { label: "Stats", value: "stats" }]} />
      {view === "month" ? <>
        <TrackerMonth today={today} day={day} childId={scope} birthDate={child?.birth_date} onPick={pick} onOpen={(key) => { pick(key); setView("day"); }}>
          <CalendarDay key={day} day={day} today={today} items={dayEvents} known={!events.failed && events.complete} logged={future ? undefined : dayWords} logs={rows.map((entry) => logRow(entry))} onAdd={() => addEvent(day)} onOpen={future ? undefined : () => { setView("day"); startAt(0); }} />
        </TrackerMonth>
        <ComingUp childId={scope} today={today} except={dayEvents} />
        <View>{reports}</View>
        <SyncStatus only="line" />
      </> : view === "stats" ? <>
        <TrackerStats answer={stats} lately={lately} view={statsView} today={today} childId={scope} on={onNow.map((tracker) => tracker.id)} now={now} growth={logging} growthCare={growthCare} rows={recent.all} busiestRefresh={busiestRefresh} onDay={statsDay} />
        <SyncStatus only="line" />
      </> : <>
      <WeekStrip day={day} today={today} marked={marked} onPick={pick} />
      <View style={{ gap: 4 }}>
        {/* At the largest text its controls go under the day, rather than breaking the day mid-word beside them. */}
        <View style={{ flexDirection: fontScale >= dockBelow ? "column" : "row", alignItems: fontScale >= dockBelow ? "flex-start" : "center", justifyContent: "space-between", gap: 4 }}>
          <View style={{ flexShrink: 1 }}><Copy kind="heading" limit={sectionHeadingLimit}>{dayTitle(day, today)}</Copy></View>
          <View style={{ flexDirection: "row", alignItems: "center" }}>
            {day !== today && <HeaderPill title="Back to today" onPress={() => pick(today)} />}
            <PressTarget accessibilityRole="button" accessibilityLabel="Day before" onPress={() => pick(addDays(day, -1))} style={{ width: 44, height: 44, alignItems: "center", justifyContent: "center" }}>
              <Icon name="chevron-back" size={22} color={c.text} />
            </PressTarget>
            <PressTarget accessibilityRole="button" accessibilityLabel="Day after" onPress={() => pick(addDays(day, 1))} style={{ width: 44, height: 44, alignItems: "center", justifyContent: "center" }}>
              <Icon name="chevron-forward" size={22} color={c.text} />
            </PressTarget>
          </View>
        </View>
        {((!future && !!dayWords) || dayEvents.length > 0) && <Copy numeric kind="small" tone="muted">{[!future && dayWords, dayEvents.length > 0 && eventCount(dayEvents.length)].filter(Boolean).join(" · ")}</Copy>}
      </View>
      {leadWithPlaces && child && <OlderChildPlaces child={child.id} />}
      {day === today && <LegacyTimer />}
      {!!care.error && b.online !== false && !b.unreachable && <Notice>Showing what’s on this phone. {care.error}</Notice>}
      {!dockQuickLog && quickLog}
      {/* Before the birth these are the page's log buttons, so they come first. */}
      {!logging && more}
      <View style={{ gap: 4 }}>
        {/* The toggle goes under as a whole at the largest text. One day's logs, so it isn't read as Care logs, the page of
          every day below (#909). */}
        {timeline.length > 0 && <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", justifyContent: "space-between", columnGap: 12 }}>
          {/* A log's "syncing" shows beside the name, in room that's always kept, so it never moves the day (UI-07). */}
          <View style={{ flexDirection: "row", alignItems: "center", columnGap: 10, minHeight: 44, flexShrink: 1 }}>
            <View style={{ flexShrink: 1 }}><Copy kind="small" tone="muted" limit={2}>Logs for this day</Copy></View>
            <SyncMark start />
          </View>
          <OrderToggle newest={newest} onFlip={() => setNewest(!newest)} />
        </View>}
        {timeline.length ? <Grouped separatorInset={0}>{timeline.map((entry) => "event_id" in entry
          ? <EventRow key={`${entry.event_id}:${entry.original_start}`} item={entry} day={day} />
          : logRow(entry)
        )}</Grouped> : <View style={{ gap: 12 }}>
          {/* Offline, an empty past day may only be missing from this phone, and the quiet line is far below. It's under the log
            buttons, as it goes with her first log on the day (UI-07). */}
          {(b.online === false || !!b.unreachable) && logging && !future && day !== today && !care.read && <Notice>Showing what’s on this phone. Older logs will come back when you reconnect.</Notice>}
          <Empty icon="calendar-outline" {...blank} />
        </View>}
      </View>
      {/* The day's logs lead, so the newest is in sight above the docked buttons (#1164). These each open a form of their own,
        so the page never moves under a tap, and Today and Add have them at hand. */}
      {logging && more}
      {/* The logs, searched across every day. Today has it too. */}
      <View>
        {reports}
        {/* Ask goes by the selected baby, so it can't be offered about a different one on screen. */}
        {!future && askV2Active(b.state.bootstrap) && (!pushed || scope === b.state.selectedChild) && <QuietRow title="Ask about this day" onPress={() => router.push({ pathname: "/ask-entry", params: { date: day } })} />}
        {elsewhere && <QuietRow title={`Switch to ${child!.name} for timers and more`} onPress={() => void b.commit((s) => ({ ...s, selectedChild: scope }))} />}
        {/* The baby's name opens their overview (D7). */}
        {!!child && <QuietRow title={child.name.trim() || "Baby"} detail="Photos, visits, growth, shots and firsts" onPress={() => router.push({ pathname: "/child", params: { id: child.id } })} />}
        <QuietRow title="Care logs" onPress={() => router.push(older && scope ? { ...careLogs, params: { ...careLogs.params, child: scope } } : careLogs)} />
        {!!child && canChangeBaby(b.state.bootstrap, child) && <QuietRow title="Buttons & cards" onPress={() => router.push({ pathname: "/what-shows", params: { child: child.id } })} />}
      </View>
      {/* A visit can wrap at large text sizes when the calendar loads. Keep it below the day's controls. */}
      {leadWithPlaces && child && <UpcomingChildVisit child={child} today={today} now={now} refreshKey={calendarRefresh} />}
      {/* With no logs to sit beside, the quiet line is last, as on the other views. */}
      {!timeline.length && <SyncStatus only="line" />}
      </>}
    </Screen>
  );
}
