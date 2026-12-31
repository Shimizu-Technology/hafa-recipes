import { type DisplayUnits } from "../lib/units";
import { useState } from "react";
import { Text, View, useWindowDimensions } from "react-native";
import { Stack, router } from "expo-router";
import { useBaby } from "../lib/context";
import { useTodayCare } from "../lib/today-care";
import { useUpcomingEvents } from "../lib/use-events";
import { useGallery } from "../lib/use-gallery";
import { useVisitInfo } from "../lib/visit-titles";
import { eventWhen, nextEvent } from "../lib/events";
import { ageLine, profileToday, todayStage } from "../lib/timing";
import { growthWords } from "../lib/care-format";
import { dayKey, keyDate, recordDay } from "../lib/tracker";
import { birthEntries, birthWords, measurementDay } from "../lib/growth-chart";
import { isGoingHome } from "../lib/birth-sync";
import { recordedShots } from "../lib/well-visits";
import { checkedMilestones, customFirsts, keepsakes } from "../lib/milestones";
import { isPaper, type GalleryItem, type GallerySource } from "../lib/gallery";
import { canChangeBaby } from "../lib/spaces";
import { configuration } from "../lib/config";
import { homeOrder, olderChild, type HomeLine } from "../lib/child-home";
import { amountWords, readBottleSize } from "../lib/bottle-leftover";
import type { BabyRecord, Child, EventOccurrence } from "../lib/models";
import { openEvent } from "./event-row";
import { SavedThumb } from "./saved-thumb";
import { ChildFilter } from "./child-filter";
import { Copy, Grouped, HeaderAction, Icon, PressTarget, Row, Screen, radii, typeScale, useColors, type IconName } from "./ui";
import { CareActions, HeaderIconButton, headerActions } from "./tab-stack";

/** The photo's frame: the same height empty, loading or drawn, so nothing under it moves (UI-07). */
export const photoHeight = 220;

/** "Dec 20", with the year once it isn't this one. */
export function shortDay(key: string, today: string) {
  return keyDate(key).toLocaleDateString(undefined, { month: "short", day: "numeric", ...(key.slice(0, 4) === today.slice(0, 4) ? {} : { year: "numeric" }) });
}

/**
 * The birth day’s entries take precedence over setup’s answers. The viewer’s units lead when both are shown.
 */
export function atBirthWords(rows: readonly BabyRecord[], child: Child, timeZone?: string | null, units?: DisplayUnits, dual = false) {
  const entries = birthEntries(rows, child, timeZone),
    later = rows.filter((row) => row.kind === "growth" && row.child_id === child.id && !entries.includes(row)).sort((a, b) => b.occurred_at.localeCompare(a.occurred_at));
  return birthWords(child, later, timeZone, entries, units, dual);
}

/**
 * The newest measurement and where it's from: the birth, going home, the checkup it was taken at, or only its day. With
 * none logged, what setup says the baby measured at birth.
 */
export function lastGrowth(rows: readonly BabyRecord[], child: Child, today: string, timeZone?: string | null, visitInfo?: ReturnType<typeof useVisitInfo>, now = new Date(), units?: DisplayUnits) {
  const dated = rows.filter(row => row.kind === "growth" && row.child_id === child.id && Date.parse(row.occurred_at) <= now.getTime() && growthWords(row.data))
    .map(row => ({ row, day: measurementDay(row, recordDay(row.occurred_at, timeZone), timeZone, visitInfo) }))
    .filter(({ day }) => !child.birth_date || day >= child.birth_date)
    .sort((a, b) => b.day.localeCompare(a.day) || Date.parse(b.row.occurred_at) - Date.parse(a.row.occurred_at));
  const latest = dated[0]?.row;
  if (!latest) {
    const words = atBirthWords([], child, timeZone, units);
    return words.length && child.birth_date ? `${words.join(", ")} · At birth, ${shortDay(child.birth_date, today)}` : null;
  }
  const visit = latest.data.event_id as string | undefined,
    from = isGoingHome(latest) ? "Going home" : visit ? visitInfo?.(visit)?.title ?? "At a visit"
      : birthEntries(rows, child, timeZone).some((row) => row.id === latest.id) ? "At birth" : "";
  return `${growthWords(latest.data, units)} · ${[from, shortDay(dated[0].day, today)].filter(Boolean).join(", ")}`;
}

/** The baby's next visit: an appointment on their calendar, never one of hers on no baby. */
export const nextVisit = (items: readonly EventOccurrence[], child: Pick<Child, "id">, now: Date, timeZone?: string | null) =>
  nextEvent(items.filter((item) => item.category === "appointment" && item.child_id === child.id), now, timeZone);

/** The photos that may be a baby's cover: their memories, a good moment or a first. */
const coverSources: ReadonlySet<GallerySource> = new Set(["moment", "milestone"]);
/** The newest visible memory photo, skipping photos the gallery marks as held by a bottle feed. */
export const latestPhoto = (items: readonly GalleryItem[]) =>
  items.find((item) => coverSources.has(item.source) && !item.onFeed && !isPaper(item));

/** A field of Edit details a row on the baby's page opens it at. */
export type DetailField = "birth" | "bottle" | "feeding" | "weeks" | "due" | "sex";
const feedingWords = { nursing: "Nursing", bottle: "Bottle", both: "Nursing and bottle" } as const;
/**
 * What Edit details holds, read only, each with a value: a row with nothing in it says nothing. The usual bottle says
 * when it isn't set, since a formula bottle starts from it. The birth's weight and length are the Birth record's and
 * Growth's, so they aren't repeated. Before the birth there's only the due date and, if they know, girl or boy.
 */
export function babyDetails(child: Child, born: boolean, today: string) {
  const d = child.details ?? {}, bottle = readBottleSize(d.bottle),
    rows: { field: DetailField; title: string; detail: string; icon: IconName }[] = [];
  const older = born && olderChild(child, keyDate(today));
  if (born && (!older || bottle)) rows.push({ field: "bottle", title: "Usual formula bottle", detail: bottle ? amountWords(bottle.amount, bottle.unit) : "Not set", icon: "care:baby-bottle-outline" });
  if (born && d.feeding && feedingWords[d.feeding]) rows.push({ field: "feeding", title: older ? "Feeding as a newborn" : "Feeding", detail: feedingWords[d.feeding], icon: "care:mother-nurse" });
  if (born && d.weeks_at_birth) rows.push({ field: "weeks", title: "Weeks pregnant at birth", detail: `${d.weeks_at_birth} weeks`, icon: "hourglass-outline" });
  if (child.due_date) rows.push({ field: "due", title: "Due date", detail: shortDay(child.due_date, today), icon: "calendar-outline" });
  if (d.sex === "girl" || d.sex === "boy") rows.push({ field: "sex", title: "Girl or boy", detail: d.sex === "girl" ? "Girl" : "Boy", icon: "person-outline" });
  return rows;
}

const counted = (rows: readonly BabyRecord[], one: string, many: string, today: string, timeZone?: string | null) => rows.length
  ? `${rows.length} ${rows.length === 1 ? one : many} · latest ${rows[0].title.trim() || one}, ${shortDay(recordDay(rows[0].occurred_at, timeZone), today)}` : null;

/**
 * `lines` is how many the detail always has, so a row is one height from the first draw. A visit's name and its time each
 * get one. At large text the rows stack and the words wrap instead, since a cut-off line there says nothing.
 */
interface Line { key: HomeLine | DetailField; title: string; detail: string; lines?: number; icon: IconName; open?: () => void }

/**
 * A baby's page (D7): the newest memory's photo, the next visit, the last growth, shots and firsts so far, and the Birth record,
 * each opening its list. The parent's cover waits for the gallery's check for bottle-feed links.
 * Every card is there from the first draw at its height, with an empty line until it has something (UI-07). A caregiver
 * sees what they can open already: no Edit details, no Birth record, and only the photos a parent showed them.
 *
 * With child homes on (#1205), siblings switch here in place, the route keeping whose page it is through back and reload,
 * and every place for this child is a row away: an older child's visits and results lead, and their baby years stay.
 */
export function BabyOverview({ child }: { child: Child }) {
  const b = useBaby(), c = useColors(), { fontScale } = useWindowDimensions(), bootstrap = b.state.bootstrap!, timeZone = bootstrap.profile.timezone, now = new Date(),
    today = profileToday(now, timeZone), todayKey = dayKey(today), parent = canChangeBaby(bootstrap, child),
    born = todayStage(child, today) === "baby", name = child.name.trim() || "your baby",
    { coverItems } = useGallery(child.id, parent),
    { items: upcoming } = useUpcomingEvents(child.id, todayKey),
    growth = useTodayCare({ kinds: ["growth"], pages: 5, limit: 500, poll: false, child: child.id }),
    // Notes share this kind, so every page is read, as Well visits & shots does: a shot mustn't fall off behind them.
    custom = useTodayCare({ kinds: ["custom"], pages: 50, limit: 5000, poll: false, child: child.id }),
    milestone = useTodayCare({ kinds: ["milestone"], limit: 500, pages: 2, poll: false, child: child.id }),
    visitInfo = useVisitInfo(b, growth.all.map((row) => row.data.event_id as string | undefined), growth.answer?.seq),
    // A file that turns out not to be a photo (a PDF on a journal entry) drops out, and the next photo takes the frame.
    [, setKnown] = useState(0),
    photo = latestPhoto(coverItems), visit = nextVisit(upcoming, child, now, timeZone),
    firsts = keepsakes(checkedMilestones(milestone.all, child.id), customFirsts(milestone.all, child.id)),
    later = `Starts once ${name} is here`, homes = configuration.childHomes, older = homes && born && olderChild(child, today);
  const lines: Line[] = [
    { key: "visit", title: "Next visit", icon: "medkit-outline", lines: 2,
      detail: visit ? `${visit.title}\n${eventWhen(visit, todayKey, timeZone)}` : "No visit booked\nAdd a visit",
      open: () => visit ? openEvent(visit) : router.push({ pathname: "/edit", params: { kind: "event", day: todayKey, child: child.id } }) },
    { key: "growth", title: "Measurements & growth", icon: "trending-up-outline", detail: born ? lastGrowth(growth.all, child, todayKey, timeZone, visitInfo, now, b.units) ?? "Nothing measured yet" : later,
      open: () => router.push({ pathname: "/growth", params: { child: child.id } }) },
    // Tracker's Stats on this baby, over Tracker, so Back comes here and Today's baby stays as it was.
    ...(born ? [{ key: "stats" as const, title: "Stats", icon: "stats-chart-outline" as const, detail: "Feeds, diapers and sleep by day",
      open: () => router.push({ pathname: "/day", params: { child: child.id, view: "stats" } }) }] : []),
    { key: "shots", title: "Shots", icon: "bandage-outline", detail: born ? counted(recordedShots(custom.all, child.id, timeZone), "shot", "shots", todayKey, timeZone) ?? "None recorded yet" : later,
      open: () => router.push({ pathname: "/well-visits", params: { child: child.id } }) },
    { key: "firsts", title: older ? "Firsts & memories" : "Firsts", icon: "ribbon-outline", detail: born ? counted(firsts, "first", "firsts", todayKey, timeZone) ?? "None yet" : later,
      open: () => router.push({ pathname: "/milestones", params: { child: child.id } }) },
    // Parents only: the hospital's papers aren't a caregiver's to open.
    ...(parent && born && child.birth_date ? [{ key: "birth" as const, title: "Birth record", icon: "document-text-outline" as const,
      detail: [`Born ${shortDay(child.birth_date, todayKey)}`, ...atBirthWords(growth.all, child, timeZone, b.units, true)].join(" · "),
      open: () => router.push({ pathname: "/birth-record", params: { id: child.id } }) }] : []),
    ...(homes && born ? [
      { key: "results" as const, title: "Visits & results", icon: "clipboard-outline" as const, detail: "Checkups, completed tests and their results",
        open: () => router.push({ pathname: "/well-visits", params: { child: child.id } }) },
      { key: "summary" as const, title: "Doctor summary", icon: "document-outline" as const, detail: `${name}’s page to bring to an appointment`,
        open: () => router.push({ pathname: "/doctor-summary", params: { child: child.id } }) },
      { key: "care" as const, title: "Care logs", icon: "time-outline" as const, detail: older ? "Feeds, diapers and sleep from earlier, all kept" : "Every feed, diaper and sleep",
        open: () => router.push({ pathname: "/care-logs", params: { filter: "care", child: child.id } }) },
      // On this child, with what's for no baby in particular too, as each page says (#1206).
      { key: "journal" as const, title: "Journal", icon: "book-outline" as const, detail: `Notes and doctor questions for ${name}`,
        open: () => router.push({ pathname: "/journal", params: { filter: "all", child: child.id } }) },
      { key: "lists" as const, title: "Lists & routines", icon: "checkmark-circle-outline" as const, detail: `Checklists and routines for ${name}`,
        open: () => router.push({ pathname: "/routines", params: { child: child.id } }) },
    ] : []),
  ];
  // Under everything else, so a detail set or cleared on another phone moves nothing above it. A caregiver reads them only.
  const editField = (field: DetailField) => router.push({ pathname: "/child", params: { id: child.id, edit: "1", field } });
  const details: Line[] = babyDetails(child, born, todayKey).map(({ field, ...line }) => ({ key: field, ...line,
    open: parent ? () => editField(field) : undefined }));
  // Off, the cards keep the order they always had, and there's no second group.
  const [lead, rest] = homes ? homeOrder(born, older) : [lines.map((line) => line.key), []],
    group = (keys: Line["key"][]) => keys.flatMap((key) => lines.filter((line) => line.key === key)),
    row = (line: Line) => <Row key={line.key} title={line.title} detail={line.detail} detailLines={fontScale >= 1.3 ? undefined : line.lines ?? 1} numericDetail icon={line.icon} onPress={line.open} />;
  const photoDay = photo && shortDay(recordDay(photo.record.occurred_at, timeZone), todayKey);
  const openEdit = () => router.push({ pathname: "/child", params: { id: child.id, edit: "1" } }),
    // Fold Edit details to a circle at large text so Help and Edit fit on a narrow bar.
    edit = parent ? (fontScale >= 1.5
      ? <HeaderIconButton icon="pencil-outline" label="Edit details" onPress={openEdit} />
      : <HeaderAction title="Edit details" onPress={openEdit} />) : undefined;
  return <Screen title={child.name.trim() || "Baby"} subtitle={born ? ageLine(child, today) : undefined} numericSubtitle back>
    <Stack.Screen options={headerActions(<CareActions action={edit} />)} />
    {/* Siblings, by name: the route changes, so back and reload stay on this child, and Today's choice stays as it was. One child shows none. */}
    {homes && <ChildFilter scroll only={child.id} onChoose={(id) => router.setParams({ id })} />}
    {older && child.birth_date && <Row title="Birthday" detail={shortDay(child.birth_date, todayKey)} numericDetail icon="calendar-outline"
      onPress={parent ? () => editField("birth") : undefined} />}
    <PressTarget accessibilityRole="button" accessibilityLabel={photo ? `Latest photo, ${photoDay}` : "No photos yet"} accessibilityHint="Opens Photos & papers"
      onPress={() => router.push({ pathname: "/photos", params: { child: child.id } })}
      style={{ height: photoHeight, borderRadius: radii.card, overflow: "hidden", backgroundColor: c.surface }}>
      {photo ? <>
        <SavedThumb key={photo.id} id={photo.id} onKnown={() => setKnown((n) => n + 1)} />
        <View style={{ position: "absolute", left: 12, bottom: 12, flexDirection: "row", alignItems: "center", gap: 6, paddingHorizontal: 10, paddingVertical: 4, borderRadius: 12, backgroundColor: "rgba(0,0,0,0.45)" }}>
          <Icon name="images-outline" size={14} color="#fff" />
          <Text maxFontSizeMultiplier={1.3} style={{ ...typeScale.caption, color: "#fff", fontVariant: ["tabular-nums"] }}>{photoDay}</Text>
        </View>
      </> : <View style={{ flex: 1, alignItems: "center", justifyContent: "center", gap: 6, padding: 16 }}>
        <Icon name="images-outline" size={28} color={c.muted} />
        <Copy kind="label" align="center" limit={1.5}>No photos yet</Copy>
        <Copy kind="small" tone="muted" align="center" limit={1.5}>Photos & papers</Copy>
      </View>}
    </PressTarget>
    <Grouped>{group(lead).map(row)}</Grouped>
    {rest.length > 0 && <Grouped>{group(rest).map(row)}</Grouped>}
    {details.length > 0 && <Grouped>{details.map(row)}</Grouped>}
  </Screen>;
}
