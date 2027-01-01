import { holdsSpace } from "../../lib/family-access";
import { estimatedAge, pregnancyVisit, medicalVisit, pregnancyForVisit, visitHasWeeks } from "../../lib/prenatal";
import { useEffect, useState } from "react";
import { View } from "react-native";
import { Stack, router, useLocalSearchParams } from "expo-router";
import * as Crypto from "expo-crypto";
import { useBaby } from "@/lib/context";
import { dayName, eventKindName, eventWhen, occurrenceAt, reminderName, repeatName } from "@/lib/events";
import { messageFor, type BabyRecord } from "@/lib/models";
import { mutationRecordIds } from "@/lib/outbox";
import { readRecord } from "../../lib/record-read";
import { dayKey, recordDay, zonedInstant } from "@/lib/tracker";
import { profileToday } from "@/lib/timing";
import { Button, Card, Copy, Grouped, Loading, Notice, Row, Screen, sectionHeadingLimit, useToast } from "@/components/ui";
import { CategoryTile, openEvent } from "@/components/event-row";
import { EventNotes, VisitLinks, VisitSections } from "@/components/visit-sections";
import { VisitPapers } from "@/components/visit-papers";
import { useUpcomingEvents } from "@/lib/use-events";
import { parentsVisit, parentsVisitLine, visitAfter, visitFollowUps, visitMember } from "@/lib/visits";
import { familySpaces, generationOf, isCaregiver } from "../../lib/spaces";
import { askV2Active } from "../../lib/ask-sources";
import { AskButton, CareActions, headerActions } from "../../components/tab-stack";
import { ActionSheet, MenuButton, type MenuAction } from "../../components/detail-chrome";
import { EditButton } from "../../components/record-menu";
import { addToPhoneCalendar, phoneCalendarAvailable, phoneEvent, phoneEventLine } from "@/lib/phone-calendar";

/** One event, on the date she opened. A repeating event says which dates a change reaches before making it. */
export default function EventDetail() {
  const { id, at, history } = useLocalSearchParams<{ id: string; at?: string; history?: string }>(), b = useBaby(), toast = useToast(),
    [error, setError] = useState(""), [retry, setRetry] = useState(0), [asking, setAsking] = useState(false), [menu, setMenu] = useState(false),
    row = b.records.find((item) => item.id === id && item.kind === "event"), timezone = b.state.bootstrap!.profile.timezone,
    today = dayKey(profileToday(new Date(), timezone)), children = b.state.bootstrap!.children, upcoming = useUpcomingEvents(row?.child_id ?? null, today);
  useEffect(() => {
    setError("");
    if (row && !row.cache_partial) return;
    let active = true;
    void readRecord(b, id, () => active)
      .then((shown) => { if (!shown && active) setError("This event isn’t here any more."); })
      .catch((e) => { if (active) setError(messageFor(e)); });
    return () => { active = false; };
  }, [id, retry, !!row]);
  // An occurrence alone cannot identify the parent or calendar. Read
  // missing appointments before matching them to a childless visit.
  const candidates = row && !row.child_id && row.space_id && !history ? [...new Set(upcoming.items
    .filter(item => !item.child_id && item.category === "appointment" && !item.completed_test && item.event_id !== id).map(item => item.event_id))] : [];
  useEffect(() => {
    let active = true;
    void (async () => {
      for (const next of candidates) {
        if (!active) return;
        if (!b.records.some(record => record.id === next)) await readRecord(b, next, () => active).catch(() => undefined);
      }
    })();
    return () => { active = false; };
  }, [id, candidates.join()]);
  if (!row) return (
    <Screen title={error ? "Event unavailable" : "Opening this event"} back>
      {error ? <>
        <Notice error>{error}</Notice>
        <Button secondary title="Try again" onPress={() => setRetry(value => value + 1)} />
      </> : <Loading />}
    </Screen>
  );
  const shown = occurrenceAt(row, at), when = eventWhen(shown, today, timezone), original = shown.original_start, repeating = !!row.data.recurrence,
    date = dayName(recordDay(shown.occurrence_start, shown.all_day || shown.completed_test ? shown.timezone : timezone), today),
    // Mid-sentence, "Today" reads as "today": "Changes today only."
    inSentence = /^(Today|Tomorrow|Yesterday)\b/.test(date) ? date[0].toLowerCase() + date.slice(1) : date,
    child = children.find((item) => item.id === row.child_id), pending = b.state.outbox.some((m) => mutationRecordIds(m).includes(row.id) && m.type !== "import");
  const family = familySpaces(b.state.bootstrap)[0], inFamily = !!family && !!row.space_id, justMe = inFamily && row.space_id !== family.id;
  const detached = !child && (!!row.child_id || !row.data.for_member);
  // Calendar and links from notes can reopen the same detached appointment.
  // Only an explicit parent visit may borrow a due date without a linked child.
  const pregnancy = pregnancyForVisit({ child_id: row.child_id, existing: true,
    data: row.data }, children, row.space_id ?? b.state.bootstrap!.personal_space_id);
  // A parent's own visit, which a caregiver sees with nothing to change, its visit buttons too: even a date of a series
  // that only that date's change made a visit (Dec 10).
  const theirs = parentsVisit(b.state.bootstrap, row, b.owner),
    medical = !theirs && (!medicalVisit(row.data) || familySpaces(b.state.bootstrap).find((space) => space.id === row.space_id)?.role !== "caregiver");
  const appointment = shown.category === "appointment", booked = appointment && (!detached || (!history && !row.child_id))
      ? visitAfter(upcoming.items.filter(item => {
        if (item.child_id !== row.child_id) return false;
        if (child || (!row.space_id && !b.state.bootstrap!.spaces)) return true;
        const next = b.records.find(record => record.id === item.event_id);
        const parent = visitMember(row, b.owner);
        return !!parent && next && next.space_id === row.space_id && visitMember(next, b.owner) === parent;
      }), shown) : undefined,
    followUps = appointment ? visitFollowUps(b.records, row.id) : [],
    // Whose visit it is: the parent it names, or whoever booked one from before visits named anyone.
    whose = visitMember(row, b.owner),
    // The pregnancy's weeks are for the expecting parent's own visit, or the baby's, not the other parent's (P3).
    weeks = visitHasWeeks(row, whose, pregnancy),
    due = row.data.due_date_snapshot ?? (history && !child ? undefined : pregnancy?.due_date);
  const edit = (scope?: "one" | "future") => router.push({ pathname: "/edit", params: { kind: "event", id: row.id, ...(scope ? { scope, at: original } : {}) } });
  async function addToPhone() {
    const result = await addToPhoneCalendar(phoneEvent(row!, shown));
    if (result === "saved") toast("Added to your phone’s calendar.");
    if (result === "unavailable") toast("Your phone’s calendar couldn’t open.");
  }
  /** A repeating event asks which dates an edit reaches, as a sheet straight from Edit. */
  const scopes: MenuAction[] = [
    { title: "Just this one", icon: "calendar-number-outline", detail: `Changes ${inSentence} only. The other dates stay as they are.`, onPress: () => edit("one") },
    { title: "All future", icon: "calendar-outline", detail: `Changes ${inSentence} and every date after it. Earlier dates stay as they are.`, onPress: () => edit("future") },
  ];
  // The birth record never repeats, and is the parents' to change: a caregiver sees it on the calendar but has no Edit (#986).
  // A parent's own visit is the same: there for a caregiver to see, with a line saying who changes it (Dec 10).
  const birthRecord = row.data.birth_record === true,
    parentsOnly = theirs || (birthRecord || row.data.completed_test) && familySpaces(b.state.bootstrap).find((space) => space.id === row.space_id)?.role === "caregiver";
  async function followUp(row: BabyRecord) {
    const id = Crypto.randomUUID(), slot = `follow-up:${id}`;
    const visitTitle = shown.title.trim();
    await b.commit((state) => {
      if (!holdsSpace(state.bootstrap, row.space_id, row.generation)) return state;
      return { ...state, drafts: { ...state.drafts, [slot]: {
        id, kind: "event", title: visitTitle ? `Follow up: ${visitTitle}` : "Follow up", body: "", child_id: row.child_id,
        space_id: row.space_id, generation: row.generation ?? generationOf(state.bootstrap, row.space_id), shared: !!row.space_id && row.space_id !== state.bootstrap?.personal_space_id,
        occurred_at: zonedInstant(today, 0, 0, timezone).toISOString(), files: [],
        // From a visit, which D0 keeps and hides from caregivers. That morning, once reminders are on.
        data: { timezone, category: "reminder", all_day: true, reminder_minutes: state.bootstrap?.reminders?.push ? [0] : [], ...(appointment ? { from_visit: row.id } : {}) },
      } } };
    });
    if (!b.latest().drafts[slot]) return;
    router.push({ pathname: "/edit", params: { draft: slot, kind: "event" } });
  }
  // Edit opens the editor, where Delete is (#1054). Adding it to her phone's calendar and Book next are buttons on the page (#909 Q9);
  // More actions is left only for an event that kept follow-up words from before.
  const actions: MenuAction[] = [
    // A visit has Add a follow-up under Next steps; an event that kept follow-up words from before keeps it here.
    ...(medical && !appointment && row.data.follow_up && holdsSpace(b.state.bootstrap, row.space_id, row.generation) ? [{ title: "Make a follow-up calendar item", icon: "arrow-redo-outline" as const, onPress: () => void followUp(row).catch((e) => toast(messageFor(e))) }] : []),
  ];
  const askable = !isCaregiver(b.state.bootstrap) && medical && askV2Active(b.state.bootstrap);
  const visitPage = medical && appointment, barTitle = visitPage ? "Visit" : eventKindName(shown) || "Event";
  const headerButtons = (askable || actions.length > 0 || !parentsOnly) && <View style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
    {askable && <AskButton title={barTitle} help={appointment} menu={actions.length > 0} hint="Opens Ask about this event, with a switch to everything"
      onPress={() => router.push({ pathname: "/ask-entry", params: { record_id: row.id } })} />}
    {actions.length > 0 && <MenuButton label="More actions" onPress={() => setMenu(true)} />}
    {!parentsOnly && <EditButton onPress={() => repeating && !birthRecord ? setAsking(true) : edit()} />}
  </View>;
  // On the page, not behind More actions, where nobody found it (#909 Q9). What goes, and what doesn't, under it.
  const calendar = phoneCalendarAvailable() && <View style={{ gap: 6 }}>
    <Button secondary icon="phone-portrait-outline" title="Add to my phone’s calendar" onPress={() => void addToPhone()} />
    <Copy kind="small" tone="muted">{phoneEventLine(row, shown, today)}</Copy>
  </View>;
  // A visit holds the questions field. On iOS 26 the keyboard scrolls it into view without the drag that settles a large
  // title, which then stops halfway under Back and Edit with no bar behind it, so a visit keeps the bar's own title,
  // in one word, since "Doctor’s appointment" is cut off beside Help and Edit.
  return <Screen title={barTitle} back compactTitle={visitPage}>
    {/* Edit, in words, for whoever can change it. A caregiver on a birth record can't, and nothing to do shows no button.
        A visit has Help before it, as the care pages do (#909 Q9), so a caregiver on a parent's visit still has Help. */}
    <Stack.Screen options={appointment ? headerActions(<CareActions action={headerButtons} />)
      : headerButtons ? headerActions(headerButtons) : { unstable_headerRightItems: () => [], headerRight: () => null }} />
    <ActionSheet visible={menu} title={shown.title} actions={actions} onClose={() => setMenu(false)} />
    <ActionSheet visible={asking} title="This event repeats. What should change?" actions={scopes} cancelTitle="Keep as it is" onClose={() => setAsking(false)} />
    {pending && <Notice>Saved on this phone. It will sync when a connection is available.</Notice>}
    <Card tone="hero" style={{ gap: 8 }}>
      <View style={{ flexDirection: "row", alignItems: "flex-start", gap: 12 }}>
        <CategoryTile category={shown.category} size={44} />
        {/* Capped like a section heading, so a title never breaks mid-word beside its tile at the largest text. */}
        <View style={{ flex: 1, minHeight: 44, justifyContent: "center" }}><Copy kind="heading" limit={sectionHeadingLimit}>{shown.title}</Copy></View>
      </View>
      <Copy numeric>{when}</Copy>
      {!!shown.location && <Copy>{shown.location}</Copy>}
      {shown.attendees.length > 0 && <Copy>With {shown.attendees.join(", ")}</Copy>}
      <Copy kind="small" tone="muted">{[child?.name ?? (appointment ? (whose === b.owner ? "For you" : `For ${b.state.bootstrap!.people?.[whose ?? ""]?.trim() || "a parent"}`) : inFamily && !justMe ? "Whole family" : "Personal"), repeating && repeatName(row.data.recurrence), inFamily && (justMe ? "Just me" : "Shared with family")].filter(Boolean).join(" · ")}</Copy>
      {medical && appointment && weeks && !!estimatedAge(recordDay(shown.occurrence_start, shown.timezone), due, pregnancy?.birth_date) && <Copy kind="small" tone="muted">Estimated from due date: {estimatedAge(recordDay(shown.occurrence_start, shown.timezone), due, pregnancy?.birth_date)}</Copy>}
      {medical && weeks && pregnancyVisit(recordDay(shown.occurrence_start, shown.timezone), pregnancy?.birth_date) && !!row.data.clinician_age && <Copy>Clinic’s stated week: {row.data.clinician_age}</Copy>}
      {medical && !!row.data.doctor && <Copy>Doctor: {row.data.doctor}</Copy>}
      {/* A visit's old Results, Follow up and Note have their own places on the page below (D3b). */}
      {medical && !appointment && (!!row.data.results || !!row.data.result_status) && <Copy>Results ({row.data.result_status ?? "unknown"}){row.data.results ? `: ${row.data.results}` : ""}</Copy>}
      {medical && !appointment && !!row.data.follow_up && <Copy>Follow up: {row.data.follow_up}</Copy>}
      {medical && !!row.data.paste_origin && <><Copy kind="small" tone="muted">Original words</Copy><Copy>{row.data.paste_origin.text}</Copy></>}
      {(!medicalVisit(row.data) || medical) && !appointment && !!row.body && <Copy>{row.body}</Copy>}
      {!!b.state.bootstrap!.reminders?.push && !!row.data.reminder_minutes?.length && <Copy kind="small" tone="muted">{`Reminder: ${row.data.reminder_minutes.map((minutes) => reminderName(minutes, shown.all_day)).join(", ")}`}</Copy>}
    </Card>
    {/* A visit has it last, under what she does before, at and after it, which it buried at the top. */}
    {!visitPage && calendar}
    {theirs && <Copy kind="small" tone="muted">{parentsVisitLine(b.state.bootstrap, row.space_id)}</Copy>}
    {/* A visit's note from before the form stopped asking for one: read here, and changed from Edit while it has words. */}
    {medical && appointment && !!row.body.trim() && <View style={{ gap: 4 }}><Copy kind="label">Note</Copy><Copy>{row.body}</Copy></View>}
    {/* The birth record's papers, from the calendar too. A caregiver never sees them (VisitPapers). */}
    {row.data.birth_record === true && <VisitPapers event={row} on="birth" />}
    {medical && (appointment ? <VisitSections detached={detached} visit={{ ...row, occurred_at: shown.occurrence_start, data: { ...row.data, all_day: shown.all_day } }}>
      {/* Where these go depends on the visit's day: after the visit, straight under what was saved (VisitSections). */}
      <View style={{ gap: 10 }}>
        <Copy kind="heading">Next steps</Copy>
        {!!row.data.follow_up?.trim() && <Card tone="soft" style={{ gap: 4 }}><Copy kind="label">Follow up</Copy><Copy>{row.data.follow_up}</Copy></Card>}
        {(!detached || (!history && !row.child_id)) && <Button size="lg" icon="calendar-outline" title="Book next" onPress={() => router.push({ pathname: "/edit", params: { kind: "event", from: row.id, at: original } })} />}
        {booked && <Row numericDetail title="Next visit" detail={eventWhen(booked, today, timezone)} icon="calendar-outline" onPress={() => openEvent(booked)} />}
        {holdsSpace(b.state.bootstrap, row.space_id, row.generation) && <Button secondary size="lg" icon="arrow-redo-outline" title="Add a follow-up" onPress={() => void followUp(row).catch((e) => toast(messageFor(e)))} />}
        {/* Under the button, so a new one adds a row below her finger. */}
        {followUps.length > 0 && <Grouped>{followUps.map((item) => <Row key={item.event_id} numericDetail title={item.title} detail={eventWhen(item, today, timezone)} icon="arrow-redo-outline"
          onPress={() => openEvent(item)} />)}</Grouped>}
      </View>
    </VisitSections> : familySpaces(b.state.bootstrap).find((space) => space.id === row.space_id)?.role === "caregiver" ? <EventNotes event={row} /> : <VisitLinks visit={{ ...row, occurred_at: shown.occurrence_start, data: { ...row.data, all_day: shown.all_day } }} />)}
    {visitPage && calendar}
  </Screen>;
}
