import { Text, View, useWindowDimensions } from "react-native";
import { router } from "expo-router";
import { useBaby } from "@/lib/context";
import { comingUpEvents, eventClock, eventKindName, eventWhen, nextEvent } from "@/lib/events";
import type { Child, EventCategory, EventOccurrence } from "@/lib/models";
import { useUpcomingEvents } from "@/lib/use-events";
import { nextAppointment } from "../lib/visits";
import { canChangeBaby } from "../lib/spaces";
import { dots } from "../lib/care-format";
import { useVisitAsk } from "./visit-sections";
import { Copy, Grouped, Icon, PressTarget, Row, fonts, typeScale, useColors, type IconName } from "./ui";
import { wordsLimit } from "../lib/text-limit";

const categoryIcon: Record<EventCategory, IconName> = { appointment: "medkit-outline", family: "people-outline", celebration: "gift-outline",
  milestone: "flag-outline", reminder: "notifications-outline", other: "calendar-outline" };
export const openEvent = (item: EventOccurrence) => router.push({ pathname: "/event/[id]", params: { id: item.event_id, at: item.original_start } });

/** An event's category at a glance: its own colour, and its own glyph for anyone who can't tell the colours apart. */
export function CategoryTile({ category, size = 36 }: { category?: EventCategory | null; size?: number }) {
  const c = useColors(), kind = category ?? "other";
  return <View style={{ width: size, height: size, borderRadius: size * 0.36, alignItems: "center", justifyContent: "center", backgroundColor: c.tile }}>
    <Icon name={categoryIcon[kind]} size={size * 0.53} color={c.categories?.[kind]} />
  </View>;
}
/** An event among the logs on a day's timeline. */
export function EventRow({ item, day }: { item: EventOccurrence; day: string }) {
  const b = useBaby(), c = useColors(), { fontScale, width } = useWindowDimensions(), when = eventClock(item, day, b.state.bootstrap?.profile.timezone), stacked = fontScale >= 1.5,
    detail = [eventKindName(item), item.location].filter(Boolean).join(" · ");
  return <PressTarget accessibilityRole="button" accessibilityLabel={[`${when}, ${item.title}`, detail].filter(Boolean).join(". ")} accessibilityHint="Opens this event" onPress={() => openEvent(item)}
    style={{ flexDirection: stacked ? "column" : "row", alignItems: stacked ? "flex-start" : "center", gap: stacked ? 4 : 10, minHeight: 62, paddingVertical: 9, paddingLeft: 14, paddingRight: 12, backgroundColor: c.surface }}>
    <Text key={`w:${fontScale}`} maxFontSizeMultiplier={wordsLimit(13, width, 56)} style={{ width: stacked ? undefined : Math.ceil(66 * Math.min(fontScale, 1.5)), ...typeScale.caption, fontSize: 13, lineHeight: 18, color: c.muted, fontVariant: ["tabular-nums"] }}>{when}</Text>
    <View style={{ flexDirection: "row", alignItems: "center", gap: 10, flex: stacked ? undefined : 1, minWidth: 0, alignSelf: stacked ? "stretch" : undefined }}>
      <CategoryTile category={item.category} />
      <View style={{ flex: 1, minWidth: 0 }}>
        <Text key={`t:${fontScale}`} maxFontSizeMultiplier={wordsLimit(15, width, 56)} style={{ fontFamily: fonts.semibold, fontSize: 15, lineHeight: 20, color: c.text }}>{item.title}</Text>
        {!!detail && <Text key={`d:${fontScale}`} numberOfLines={2} maxFontSizeMultiplier={wordsLimit(13, width, 56)} style={{ ...typeScale.caption, fontSize: 13, lineHeight: 17, color: c.muted }}>{dots(detail)}</Text>}
      </View>
      <Icon name="chevron-forward" size={18} color={c.muted} />
    </View>
  </PressTarget>;
}
const EventListRow = ({ item, today, timeZone }: { item: EventOccurrence; today: string; timeZone?: string | null }) =>
  <Row numericDetail title={item.title} detail={[eventWhen(item, today, timeZone), item.location].filter(Boolean).join(" · ")} leading={<CategoryTile category={item.category} size={44} />}
    hint="Opens this event" onPress={() => openEvent(item)} />;

const childVisit = (items: readonly EventOccurrence[], child: Child, now: Date, timeZone?: string | null) =>
  nextEvent(items.filter(item => item.category === "appointment" && item.child_id === child.id), now, timeZone);

function ChildVisitRow({ child, visit, today, failed }: { child: Child; visit?: EventOccurrence; today: string; failed: boolean }) {
  const { state: { bootstrap } } = useBaby(), { fontScale } = useWindowDimensions();
  const unavailable = failed && !visit, canBook = !unavailable && canChangeBaby(bootstrap, child);
  const onPress = visit ? () => openEvent(visit) : canBook
    ? () => router.push({ pathname: "/edit", params: { kind: "event", category: "appointment", startFor: child.id } }) : undefined;
  const detail = visit ? `${visit.title}\n${eventWhen(visit, today, bootstrap?.profile.timezone)}`
    : unavailable ? "Couldn't check visits just now. Pull down to try again." : canBook ? "No visit booked\nBook a visit" : "No visit booked";
  return <Row title="Next visit" icon="medkit-outline" numericDetail detailLines={fontScale >= 1.3 || unavailable ? undefined : 2}
    reservedDetailLines={Math.ceil(fontScale) + 2} detail={detail} onPress={onPress}
    trailing={onPress ? undefined : <View style={{ width: 17, height: 17 }} />} />;
}

export function UpcomingChildVisit({ child, today, now, refreshKey }: { child: Child; today: string; now: Date; refreshKey?: number }) {
  const timeZone = useBaby().state.bootstrap?.profile.timezone, { items, failed } = useUpcomingEvents(child.id, today, refreshKey);
  return <ChildVisitRow child={child} today={today} visit={childVisit(items, child, now, timeZone)} failed={failed} />;
}

/** Next on the calendar, under the month. */
export function ComingUp({ childId, today, except = [] }: { childId: string | null; today: string;
  /** What's already on the page, so it isn't listed twice. */
  except?: readonly EventOccurrence[] }) {
  const b = useBaby(), timeZone = b.state.bootstrap?.profile.timezone, { items } = useUpcomingEvents(childId, today), now = new Date(),
    list = comingUpEvents(items, now, timeZone, except);
  return list.length ? <View style={{ gap: 8 }}>
    <Copy kind="heading">Coming up</Copy>
    <Grouped>{list.map((item) => <EventListRow key={`${item.event_id}:${item.original_start}`} item={item} today={today} timeZone={timeZone} />)}</Grouped>
  </View> : null;
}
/** The next thing on the calendar, or the way to add one. It's on Today before and after the birth. */
export function NextEvent({ childId, today, now, quiet, visitChild, refreshKey }: { childId: string | null; today: string; now: Date;
  visitChild?: Child;
  refreshKey?: number;
  /** With nothing coming up, say nothing: Add has the calendar. */
  quiet?: boolean }) {
  const b = useBaby(), timeZone = b.state.bootstrap?.profile.timezone, { items, failed } = useUpcomingEvents(childId, today, refreshKey), next = nextEvent(items, now, timeZone);
  // The visit to get ready for shows even when something else comes first.
  const visit = visitChild && childVisit(items, visitChild, now, timeZone), appointment = nextAppointment(items, now, timeZone),
    questions = useVisitAsk(items, now),
    coming = [next, appointment].filter((item, at, all): item is EventOccurrence => !!item && item !== visit && all.indexOf(item) === at),
    // The questions go under the visit they're for: the child's own row above, or the checkup in the list.
    ownVisit = !!visit && visit === appointment;
  if (!next && !visitChild) {
    if (quiet) return null;
    return <Row title="Add to the calendar" detail="A visit, a birthday, anything with a date" icon="calendar-outline"
      onPress={() => router.push({ pathname: "/edit", params: { kind: "event", day: today } })} />;
  }
  return <View style={{ gap: 8 }}>
    {visitChild && <ChildVisitRow child={visitChild} visit={visit} today={today} failed={failed} />}
    {ownVisit && !!questions.row && <Grouped>{questions.row}</Grouped>}
    {coming.length > 0 && <Copy kind="label" tone="muted">Next up</Copy>}
    {(coming.length > 0 || (!ownVisit && !!questions.row)) && <Grouped>
      {coming.map((item) => <EventListRow key={`${item.event_id}:${item.original_start}`} item={item} today={today} timeZone={timeZone} />)}
      {!ownVisit && questions.row}
    </Grouped>}
    {questions.retry}
  </View>;
}
