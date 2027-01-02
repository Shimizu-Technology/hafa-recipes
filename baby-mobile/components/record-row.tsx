import { useState, type ReactElement, type ReactNode } from "react";
import { eventKindName } from "../lib/events";
import { router, type Href } from "expo-router";
import { PhotoPreview } from "./photo-preview";
import type { BabyRecord, Kind, LocalFile } from "@/lib/models";
import { kindName, kindWord } from "@/lib/models";
import { careSummary, friendlyTime, summaryHoldsTitle, timeBesideDate } from "@/lib/care-format";
import { trackerFor, whoseLog } from "../lib/trackers";
import { familyLine } from "../lib/logged-by";
import { assignmentLabel, visibilityWord } from "../lib/spaces";
import { datedOnly } from "../lib/well-visits";
import { contractionDetail } from "../lib/contractions";
import { kickDetail } from "../lib/kicks";
import { journalName, journalPreview } from "../lib/journal-title";
import { clockIn, keyDate, recordDay } from "../lib/tracker";
import { useBaby } from "@/lib/context";
import { Text, View, type PressableProps } from "react-native";
import { Image } from "expo-image";
import { Row, fonts, useColors, type IconName } from "./ui";
import { SavedThumb } from "./saved-thumb";
import { SavedPostRow } from "./saved-post-row";
import { entryLabel, isConcern, knownNotPhoto, knownPlayableVideo, photoWords, waitingFiles } from "../lib/concerns";
import { spitUpFeedDetail } from "../lib/spit-up";
import { isMoment } from "../lib/moments";
import { doctorMark } from "../lib/doctor-line";
export const kindIcon: Record<Kind, IconName> = {
  source: "bookmark-outline",
  journal: "book-outline",
  feeding: "care:baby-bottle-outline",
  sleep: "moon-outline",
  spit_up: "water-outline",
  diaper: "care:diaper-outline",
  routine: "checkmark-circle-outline",
  question: "chatbubble-ellipses-outline",
  collection: "folder-outline",
  contraction: "pulse-outline",
  kick_session: "footsteps-outline",
  pumping: "care:cup-water",
  medicine: "bandage-outline",
  temperature: "thermometer-outline",
  growth: "trending-up-outline",
  milestone: "ribbon-outline",
  custom: "medkit-outline",
  event: "calendar-outline",
};
/** Its tracker's icon. A shot has none, and keeps the medical cross. */
export const recordIcon = (record: Pick<BabyRecord, "kind" | "data">): IconName => (record.kind === "custom" && trackerFor(record)?.icon) || (isConcern(record) ? "medical-outline" : isMoment(record) ? "sparkles-outline"
  // A breastfeed isn't a bottle.
  : record.kind === "feeding" && record.data.method === "breast" ? "care:mother-nurse" : kindIcon[record.kind]);
/** Journal entries and doctor questions lead with their date, not the same glyph on every row. Decorative: the row says the time. */
export function DateBlock({ iso }: { iso: string }) {
  const c = useColors(), date = new Date(iso);
  if (Number.isNaN(date.getTime())) return null;
  return <View accessible={false} importantForAccessibility="no-hide-descendants"
    style={{ width: 44, height: 44, borderRadius: 14, backgroundColor: c.placeholder, alignItems: "center", justifyContent: "center" }}>
    <Text allowFontScaling={false} style={{ fontFamily: fonts.bold, fontSize: 10, lineHeight: 12, letterSpacing: 0.6, color: c.placeholderInk }}>
      {date.toLocaleDateString("en-US", { month: "short" }).toUpperCase()}
    </Text>
    <Text allowFontScaling={false} style={{ fontFamily: fonts.display, fontSize: 20, lineHeight: 24, color: c.text, fontVariant: ["tabular-nums"] }}>{date.getDate()}</Text>
  </View>;
}
/** The photo opens separately from the entry, including while its upload is waiting. */
function JournalThumb({ saved, waiting, onKnown, journalOnly, label }: {
  saved?: string; waiting?: LocalFile; onKnown: () => void; journalOnly?: boolean; label: string;
}) {
  const c = useColors();
  return <View style={{ width: 44, height: 44, borderRadius: 14, overflow: "hidden", backgroundColor: c.placeholder }}>
    {saved ? <SavedThumb id={saved} previewLabel={label} journalOnly={journalOnly} onKnown={onKnown} /> : waiting &&
      <PhotoPreview tile photo={{ key: waiting.id, caption: label, file: waiting }}>
        <Image source={{ uri: waiting.uri }} cachePolicy="none" contentFit="cover" style={{ flex: 1 }} />
      </PhotoPreview>}
  </View>;
}
/** `now` lets a screen share one clock between rows and its summary so durations agree. */
/** `onPress` replaces opening the entry, for a list that opens each one somewhere else (No child assigned opens its editor). */
/** `underDay`: a log under its day's header on one baby's page, so it gives the time alone, without its day, kind or baby. */
/** `menu` puts the row in a long-press menu (`RecordMenuRow`), which then opens `href` on a tap. */
export function RecordRow({ record, pending = false, now, onPress, wrap, underDay, menu }: { record: BabyRecord; wrap?: boolean; pending?: boolean; now?: Date; onPress?: () => void; underDay?: boolean;
  menu?: (row: ReactElement<PressableProps>, href: Href, title: string) => ReactNode }) {
  // Bumped once a thumbnail learns an item's type, so a file it reads isn't an image becomes "1 paper" and is passed by.
  const [, learned] = useState(0);
  const baby = useBaby(), bootstrap = baby.state.bootstrap, children = bootstrap?.children ?? [],
    tracker = trackerFor(record), dated = datedOnly(record),
    // Logs read on the family's clock, as they do in Tracker. Everything else keeps the phone's.
    clock = tracker ? bootstrap?.profile.timezone : undefined,
    summary = careSummary(record.kind, record.data, record.occurred_at, now, clock, baby.units),
    quick = tracker?.opens === "quick-log",
    label = record.title && record.title !== kindName[record.kind] ? record.title : "",
    // A shot or milestone goes by its own name, and its noon is only how the date is stored.
    named = entryLabel(record),
    // A concern or moment with only a photo has no words of its own, and goes by what it is.
    title = dated ? record.title : summary || record.data.label || (record.kind === "journal" ? journalName(record) || named : label) || kindWord(record.kind),
    // Whose, told apart from a sibling with the same name, and said when that profile is no longer here (#1206).
    child = !underDay && children.length > 1 && record.child_id ? ((one) => one ? assignmentLabel(one, bootstrap!) : "Profile no longer available")(children.find((c) => c.id === record.child_id)) : undefined,
    preview = record.kind === "journal" ? journalPreview(record) : "",
    waiting = waitingFiles(baby.state, record),
    savedPhoto = record.kind === "journal" ? record.data.attachment_ids?.find((id) => !knownNotPhoto(id) || knownPlayableVideo(id)) : undefined,
    waitingPhoto = record.kind === "journal" ? waiting.find((file) => file.mime_type.startsWith("image/")) : undefined;
  if (record.kind === "event") return <Row title={record.title} icon="calendar-outline" numericDetail
    detail={[eventKindName(record.data), keyDate(recordDay(record.occurred_at, record.data.timezone)).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" }), record.data.all_day ? "All day" : friendlyTime(record.occurred_at, now, record.data.timezone), pending ? "Saved on this device" : ""].filter(Boolean).join(" · ")}
    onPress={() => router.push({ pathname: "/event/[id]", params: { id: record.id } })} />;
  const details = [
    dated ? record.data.label ?? kindWord(record.kind)
      // Under a day's header the summary says what it was ("Bottle · Breast milk · 75 mL"), so "Bottle" isn't said again.
      : quick ? (underDay && summaryHoldsTitle(record.kind, record.title, summary) ? "" : label)
      : tracker ? (summaryHoldsTitle(record.kind, record.title, summary) || record.title === title ? "" : record.title)
      : named ? (title === named ? "" : named)
      : record.data.provenance === "clinician_instruction" ? "From your doctor" : preview ? "" : kindWord(record.kind),
    // Before the words she wrote, so a long entry can't push who wrote it, or how many photos it has, past the two lines.
    familyLine(record, baby.records ?? [], bootstrap, baby.owner),
    photoWords(record, waiting),
    record.kind === "spit_up" && spitUpFeedDetail(record, baby.records ?? [], time => clockIn(new Date(time), clock), bootstrap?.personal_space_id),
    preview,
    !tracker || quick ? "" : record.kind === "contraction" ? contractionDetail(record, now) : record.kind === "kick_session" ? kickDetail(record, now) : record.body.trim().split("\n")[0],
    dated ? keyDate(recordDay(record.occurred_at, bootstrap?.profile.timezone)).toLocaleDateString(undefined, { month: "long", day: "numeric", year: "numeric" })
      // An unreadable time says nothing, as friendlyTime does, rather than throwing out of Intl.
      : underDay ? (Number.isFinite(Date.parse(record.occurred_at)) ? clockIn(new Date(record.occurred_at), clock) : "") : record.kind === "journal" || record.kind === "question" ? timeBesideDate(record.occurred_at, now, clock) : friendlyTime(record.occurred_at, now, clock),
    whoseLog(record),
    child,
    visibilityWord(record, bootstrap),
    pending ? "Saved on this device" : record.kind === "source" ? String(record.data.status ?? "") : null,
  ]
    .filter(Boolean)
    .join(" · ");
  if (record.kind === "source") return <SavedPostRow record={record} pending={pending} />;
  const href = { pathname: "/record/[id]" as const, params: { id: record.id } };
  return (
    <Row
      title={title}
      detail={details}
      mark={doctorMark(record, bootstrap, baby.records ?? [])}
      wrap={wrap}
      numericTitle={!!summary}
      numericDetail
      icon={recordIcon(record)}
      leading={record.kind === "journal" || record.kind === "question" ? <DateBlock iso={record.occurred_at} /> : undefined}
      // Every journal row keeps the photo's width, with or without one (UI-07).
      thumb={savedPhoto || waitingPhoto ? <JournalThumb label={title} journalOnly={record.data.private_recovery} saved={savedPhoto} waiting={waitingPhoto} onKnown={() => learned((n) => n + 1)} /> : record.kind === "journal" ? null : undefined}
      onPress={onPress ?? (() => router.push(href))}
      menu={menu && !onPress ? (row) => menu(row, href, title) : undefined}
    />
  );
}
