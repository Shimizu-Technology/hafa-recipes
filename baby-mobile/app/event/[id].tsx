import { holdsSpace } from "../../lib/family-access";
import { estimatedAge, pregnancyVisit, medicalVisit, pregnancyForVisit } from "../../lib/prenatal";
import { useEffect, useState } from "react";
import { Alert, View } from "react-native";
import { Stack, router, useLocalSearchParams } from "expo-router";
import * as Crypto from "expo-crypto";
import { useBaby } from "@/lib/context";
import { dayName, eventKindName, eventWhen, occurrenceAt, reminderName, repeatName, withoutDate, withoutFuture } from "@/lib/events";
import { messageFor, type BabyRecord } from "@/lib/models";
import { inheritedFiles, mutationRecordIds, replaceRecord } from "@/lib/outbox";
import { dayKey, recordDay, zonedInstant } from "@/lib/tracker";
import { profileToday } from "@/lib/timing";
import { Button, Card, Copy, Grouped, Loading, Notice, Row, Screen, sectionHeadingLimit, useToast } from "@/components/ui";
import { CategoryTile, openEvent } from "@/components/event-row";
import { EventNotes, VisitLinks, VisitSections } from "@/components/visit-sections";
import { VisitPapers } from "@/components/visit-papers";
import { useUpcomingEvents } from "@/lib/use-events";
import { visitAfter, visitFollowUps, visitMember, visitNotes, visitQuestions } from "@/lib/visits";
import { familySpaces, generationOf, isCaregiver } from "../../lib/spaces";
import { askV2Active } from "../../lib/ask-sources";
import { headerActions } from "../../components/tab-stack";
import { ActionSheet, AskButton, MenuButton, type MenuAction } from "../../components/detail-chrome";
import { EditButton } from "../../components/record-menu";
import { addToPhoneCalendar, phoneCalendarAvailable, phoneEvent, phoneEventLine } from "@/lib/phone-calendar";

/** One event, on the date she opened. A repeating event says which dates a change reaches before making it. */
export default function EventDetail() {
  const { id, at } = useLocalSearchParams<{ id: string; at?: string }>(), b = useBaby(), toast = useToast(),
    [error, setError] = useState(""), [missing, setMissing] = useState(false), [asking, setAsking] = useState<"edit" | "delete" | null>(null), [menu, setMenu] = useState(false),
    row = b.records.find((item) => item.id === id && item.kind === "event"), timezone = b.state.bootstrap!.profile.timezone,
    today = dayKey(profileToday(new Date(), timezone)), children = b.state.bootstrap!.children, upcoming = useUpcomingEvents(row?.child_id ?? null, today);
  useEffect(() => {
    if (row && !row.cache_partial) return;
    let active = true;
    void b.api.record(id).then((found) => { if (active) void b.commit((s) => ({ ...s, records: replaceRecord(s.records, found) })); })
      .catch((e) => { if (active) { setError(messageFor(e)); setMissing(true); } });
    return () => { active = false; };
  }, [id]);
  if (!row) return <Screen title={missing ? "Event unavailable" : "Opening this event"} back>{error ? <Notice error>{error}</Notice> : <Loading />}</Screen>;
  const shown = occurrenceAt(row, at), when = eventWhen(shown, today, timezone), original = shown.original_start, repeating = !!row.data.recurrence,
    date = dayName(recordDay(shown.occurrence_start, shown.all_day ? shown.timezone : timezone), today),
    // Mid-sentence, "Today" reads as "today": "Changes today only."
    inSentence = /^(Today|Tomorrow|Yesterday)\b/.test(date) ? date[0].toLowerCase() + date.slice(1) : date,
    child = children.find((item) => item.id === row.child_id), pending = b.state.outbox.some((m) => mutationRecordIds(m).includes(row.id) && m.type !== "import");
  const family = familySpaces(b.state.bootstrap)[0], inFamily = !!family && !!row.space_id, justMe = inFamily && row.space_id !== family.id;
  const pregnancy = pregnancyForVisit(row, children, row.space_id ?? b.state.bootstrap!.personal_space_id);
  const medical = !medicalVisit(row.data) || familySpaces(b.state.bootstrap).find((space) => space.id === row.space_id)?.role !== "caregiver";
  const appointment = shown.category === "appointment", booked = appointment ? visitAfter(upcoming.items, shown) : undefined,
    followUps = appointment ? visitFollowUps(b.records, row.id) : [],
    // Whose visit it is: the parent it names, or whoever booked one from before visits named anyone.
    whose = visitMember(row, b.owner);
  const edit = (scope?: "one" | "future") => router.push({ pathname: "/edit", params: { kind: "event", id: row.id, ...(scope ? { scope, at: original } : {}) } });
  async function save(record: BabyRecord) {
    // Papers still on their way go along, so ending or skipping a date never drops or retires one (#987).
    await b.queue({ id: Crypto.randomUUID(), generation: b.state.bootstrap!.generation, type: "save", record, files: inheritedFiles(b.state, record.id) });
  }
  // A failed action is said in a toast, so nothing above the event moves (UI-07).
  async function remove(change: () => Promise<void>, message: string) {
    try { await change(); toast(message); router.back(); } catch (e) { toast(messageFor(e)); }
  }
  async function addToPhone() {
    const result = await addToPhoneCalendar(phoneEvent(row!, shown));
    if (result === "saved") toast("Added to your phone’s calendar.");
    if (result === "unavailable") toast("Your phone’s calendar couldn’t open.");
  }
  const deleteAll = () => b.queue({ id: Crypto.randomUUID(), generation: b.state.bootstrap!.generation, type: "delete", record: row });
  /** A repeating event asks which dates a change reaches, as a second sheet straight after the menu. */
  const scopes: MenuAction[] = [
    { title: "Just this one", icon: "calendar-number-outline", detail: `${asking === "edit" ? "Changes" : "Removes"} ${inSentence} only. The other dates stay as they are.`,
      onPress: () => asking === "edit" ? edit("one") : void remove(() => save(withoutDate(row, original)), `Removed ${inSentence}.`) },
    { title: "All future", icon: "calendar-outline", detail: `${asking === "edit" ? "Changes" : "Removes"} ${inSentence} and every date after it. Earlier dates stay as they are.`,
      destructive: asking === "delete", onPress: () => {
        if (asking === "edit") return edit("future");
        const ended = withoutFuture(row, original);
        void remove(() => ended ? save(ended) : deleteAll(), ended ? `Removed ${inSentence} and later dates.` : "Event removed.");
      } },
  ];
  // The birth record never repeats, and deleting it always says its papers go with it (#986).
  const birthRecord = row.data.birth_record === true, parentsOnly = birthRecord && familySpaces(b.state.bootstrap).find((space) => space.id === row.space_id)?.role === "caregiver";
  const removeEvent = () => repeating && !birthRecord ? setAsking("delete") : Alert.alert("Delete this event?", row.data.birth_record ? "This removes the birth record and its hospital papers. What’s written on your baby’s profile stays." : appointment || visitQuestions(b.records, row.id).length + visitNotes(b.records, row.id).length > 0 ? "This removes it from your calendar. Its questions and notes stay in your Journal." : "This removes it from your calendar.", [
    { text: "Keep it", style: "cancel" },
    { text: "Delete event", style: "destructive", onPress: () => void remove(deleteAll, "Event removed.") },
  ]);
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
  // Everything that used to wait at the bottom of the page, behind Edit at the top right. Book next stays on the page.
  const actions: MenuAction[] = [
    // A caregiver sees the birth record on the calendar, but it's the parents' to change.
    ...(parentsOnly ? [] : [{ title: "Edit event", icon: "pencil-outline" as const, onPress: () => repeating && !birthRecord ? setAsking("edit") : edit() }]),
    ...(phoneCalendarAvailable() ? [{ title: "Add to my phone’s calendar", icon: "phone-portrait-outline" as const, detail: phoneEventLine(row, shown, today), onPress: () => void addToPhone() }] : []),
    // A visit has Add a follow-up under Next steps; an event that kept follow-up words from before keeps it here.
    ...(medical && !appointment && row.data.follow_up && holdsSpace(b.state.bootstrap, row.space_id, row.generation) ? [{ title: "Make a follow-up calendar item", icon: "arrow-redo-outline" as const, onPress: () => void followUp(row).catch((e) => toast(messageFor(e))) }] : []),
    ...(parentsOnly ? [] : [{ title: "Delete event", icon: "trash-outline" as const, destructive: true, onPress: removeEvent }]),
  ];
  const askable = !isCaregiver(b.state.bootstrap) && medical && askV2Active(b.state.bootstrap);
  return <Screen title={eventKindName(shown) || "Event"} back
    floating={askable && <AskButton hint="Opens Ask about this event, with a switch to everything"
      onPress={() => router.push({ pathname: "/ask-entry", params: { record_id: row.id } })} />}>
    {/* Edit, in words, for whoever can change it. A caregiver on a birth record can't, so theirs stays "More actions", and nothing to do shows no button. */}
    <Stack.Screen options={actions.length ? headerActions(parentsOnly ? <MenuButton label="More actions" onPress={() => setMenu(true)} /> : <EditButton onPress={() => setMenu(true)} />)
      : { unstable_headerRightItems: () => [], headerRight: () => null }} />
    <ActionSheet visible={menu} title={shown.title} actions={actions} onClose={() => setMenu(false)} />
    <ActionSheet visible={!!asking} title={asking === "edit" ? "This event repeats. What should change?" : "This event repeats. What should go?"}
      actions={scopes} cancelTitle="Keep as it is" onClose={() => setAsking(null)} />
    {pending && <Notice>Saved on this phone. It will sync when a connection is available.</Notice>}
    <Card tone="hero" style={{ gap: 8 }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 12 }}>
        <CategoryTile category={shown.category} size={44} />
        {/* Capped like a section heading, so a title never breaks mid-word beside its tile at the largest text. */}
        <View style={{ flex: 1 }}><Copy kind="heading" limit={sectionHeadingLimit}>{shown.title}</Copy></View>
      </View>
      <Copy numeric>{when}</Copy>
      {!!shown.location && <Copy>{shown.location}</Copy>}
      {shown.attendees.length > 0 && <Copy>With {shown.attendees.join(", ")}</Copy>}
      <Copy kind="small" tone="muted">{[child?.name ?? (appointment ? (whose === b.owner ? "For you" : `For ${b.state.bootstrap!.people?.[whose ?? ""]?.trim() || "a parent"}`) : inFamily && !justMe ? "Whole family" : "Personal"), repeating && repeatName(row.data.recurrence), inFamily && (justMe ? "Just me" : "Shared with family")].filter(Boolean).join(" · ")}</Copy>
      {medical && appointment && !!estimatedAge(recordDay(shown.occurrence_start, shown.timezone), row.data.due_date_snapshot ?? pregnancy?.due_date, pregnancy?.birth_date) && <Copy kind="small" tone="muted">Estimated from due date: {estimatedAge(recordDay(shown.occurrence_start, shown.timezone), row.data.due_date_snapshot ?? pregnancy?.due_date, pregnancy?.birth_date)}</Copy>}
      {medical && pregnancyVisit(recordDay(shown.occurrence_start, shown.timezone), pregnancy?.birth_date) && !!row.data.clinician_age && <Copy>Clinic’s stated week: {row.data.clinician_age}</Copy>}
      {medical && !!row.data.doctor && <Copy>Doctor: {row.data.doctor}</Copy>}
      {/* A visit's old Results, Follow up and Note have their own places on the page below (D3b). */}
      {medical && !appointment && (!!row.data.results || !!row.data.result_status) && <Copy>Results ({row.data.result_status ?? "unknown"}){row.data.results ? `: ${row.data.results}` : ""}</Copy>}
      {medical && !appointment && !!row.data.follow_up && <Copy>Follow up: {row.data.follow_up}</Copy>}
      {medical && !!row.data.paste_origin && <><Copy kind="small" tone="muted">Original words</Copy><Copy>{row.data.paste_origin.text}</Copy></>}
      {(!medicalVisit(row.data) || medical) && !appointment && !!row.body && <Copy>{row.body}</Copy>}
      {!!b.state.bootstrap!.reminders?.push && !!row.data.reminder_minutes?.length && <Copy kind="small" tone="muted">{`Reminder: ${row.data.reminder_minutes.map((minutes) => reminderName(minutes, shown.all_day)).join(", ")}`}</Copy>}
    </Card>
    {/* A visit's note from before the form stopped asking for one: read here, and changed from Edit while it has words. */}
    {medical && appointment && !!row.body.trim() && <View style={{ gap: 4 }}><Copy kind="label">Note</Copy><Copy>{row.body}</Copy></View>}
    {/* The birth record's papers, from the calendar too. A caregiver never sees them (VisitPapers). */}
    {row.data.birth_record === true && <VisitPapers event={row} on="birth" />}
    {medical && (appointment ? <VisitSections visit={{ ...row, occurred_at: shown.occurrence_start, data: { ...row.data, all_day: shown.all_day } }} /> : familySpaces(b.state.bootstrap).find((space) => space.id === row.space_id)?.role === "caregiver" ? <EventNotes event={row} /> : <VisitLinks visit={{ ...row, occurred_at: shown.occurrence_start, data: { ...row.data, all_day: shown.all_day } }} />)}
    {/* After the visit, last on the page. */}
    {appointment && medical && <View style={{ gap: 10 }}>
      <Copy kind="heading">Next steps</Copy>
      {!!row.data.follow_up?.trim() && <Card tone="soft" style={{ gap: 4 }}><Copy kind="label">Follow up</Copy><Copy>{row.data.follow_up}</Copy></Card>}
      <Button size="lg" icon="calendar-outline" title="Book next" onPress={() => router.push({ pathname: "/edit", params: { kind: "event", from: row.id, at: original } })} />
      {booked && <Row numericDetail title="Next visit" detail={eventWhen(booked, today, timezone)} icon="calendar-outline" onPress={() => openEvent(booked)} />}
      {holdsSpace(b.state.bootstrap, row.space_id, row.generation) && <Button secondary size="lg" icon="arrow-redo-outline" title="Add a follow-up" onPress={() => void followUp(row).catch((e) => toast(messageFor(e)))} />}
      {/* Under the button, so a new one adds a row below her finger. */}
      {followUps.length > 0 && <Grouped>{followUps.map((item) => <Row key={item.event_id} numericDetail title={item.title} detail={eventWhen(item, today, timezone)} icon="arrow-redo-outline"
        onPress={() => openEvent(item)} />)}</Grouped>}
    </View>}
  </Screen>;
}
