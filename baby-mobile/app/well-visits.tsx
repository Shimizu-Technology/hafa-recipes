import { HealthNote } from "../components/health-note";
import { bodyLimit, overBy, tooLongWords } from "../lib/text-limits";
import { useEffect, useRef, useState } from "react";
import { View } from "react-native";
import { router, useLocalSearchParams } from "expo-router";
import { useBaby } from "@/lib/context";
import { acceptableDay, dayOfRecord, milestoneInstant, milestones } from "@/lib/milestones";
import { growthWords } from "../lib/care-format";
import { dayName as eventDay, eventWhen, occurrenceDays } from "../lib/events";
import { messageFor, type BabyRecord, type EventOccurrence } from "@/lib/models";
import { careWrite, logCare } from "@/lib/quick-care";
import { profileToday, timingChild, todayStage } from "@/lib/timing";
import { useTodayCare } from "@/lib/today-care";
import { keepEvents } from "@/lib/use-events";
import { dayKey, keyDate, recordDay } from "@/lib/tracker";
import { canPreview } from "@/lib/weekly-content";
import { pendingRecords } from "@/lib/outbox";
import { useVisitInfo } from "@/lib/visit-titles";
import { visitDayOf } from "@/lib/visits";
import { appointmentDay, babyVisits, bookedVisit, bookedWords, calendarVisit, recordedShots, shotLabel, visitEvent, visitOnCalendar, pregnancyVisits, unlinkedVisits, visitsFrom, visitsVisible, wellVisits, type WellVisit } from "@/lib/well-visits";
import { canChangeBaby, familySpaces } from "../lib/spaces";
import { Button, Copy, Empty, Field, Grouped, Loading, Notice, PressTarget, QuietRow, Row, Screen, Section, tap, useColors, useToast } from "@/components/ui";
import { ChildFilter } from "@/components/child-filter";
import { DateField } from "@/components/date-field";
import { Disclosure } from "@/components/disclosure";
import { MedicalSource } from "@/components/medical-source";
import { Sheet, SheetProblem } from "@/components/sheet";
import { useMinuteClock } from "@/components/care-glance";

const dayName = (key: string) => keyDate(key).toLocaleDateString(undefined, { month: "long", day: "numeric", year: "numeric" });

/**
 * AAP's visit ages, agent-reviewed for private family use, the shots a parent records, and both vaccine schedules as links.
 * The app says nothing about which vaccines are due, or whether a visit was missed.
 */
export default function WellVisits() {
  const b = useBaby(), { child } = useLocalSearchParams<{ child?: string }>();
  if (child && !b.state.bootstrap!.children.some(one => one.id === child)) return <Screen title="Well visits & shots" back>
    <Notice>That baby’s profile is no longer available.</Notice>
    <Button secondary title="Open Well visits & shots" onPress={() => router.setParams({ child: undefined })} />
  </Screen>;
  return <VisitHistory />;
}

function VisitHistory() {
  const b = useBaby(), c = useColors(), toast = useToast(), minute = useMinuteClock(),
    timeZone = b.state.bootstrap!.profile.timezone, today = profileToday(minute, timeZone), todayKey = dayKey(today),
    // Opened from a baby's page, it's that baby's, whoever Today shows, and the choice stays on this screen (D7).
    params = useLocalSearchParams<{ child?: string }>(),
    child = b.state.bootstrap!.children.find((one) => one.id === params.child) ?? timingChild(b.state, today), childId = child?.id ?? null,
    // Notes and other custom logs share this kind, so every page is read: a shot must not fall off behind months of them.
    // Growth too, for the measurements each done visit shows.
    care = useTodayCare({ kinds: ["custom", "growth"], pages: 50, limit: 5000, poll: false, child: childId }),
    [preview, setPreview] = useState(false), visible = visitsVisible(preview),
    [adding, setAdding] = useState(false), [name, setName] = useState(""), [day, setDay] = useState(todayKey), [note, setNote] = useState(""), [problem, setProblem] = useState(""), [busy, setBusy] = useState(false),
    /** Set while a shot is on its way, so a double tap can't log it twice. */
    saving = useRef(false),
    // The first-week checkup's date is the one her doctor gives, so she picks it. Until she does, the last day it's due.
    [picked, setPicked] = useState<{ child: string; day: string } | null>(null),
    firstWeek = picked && picked.child === childId ? picked.day : null,
    // Every event is read once on opening, so a visit the other parent booked shows too. Until that's answered, or fails
    // with no signal, the booked and past lists wait, so they come in at once at the end of the page.
    [looked, setLooked] = useState(false),
    [visitError, setVisitError] = useState(false),
    [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let active = true;
    void keepEvents(b).catch(() => false).then(result => {
      if (!active) return;
      setVisitError(result !== true);
      setLooked(true);
    });
    return () => { active = false; };
  }, [attempt]);
  const previewing = visible && !wellVisits.approved;
  async function saveShot() {
    if (!childId || saving.current) return;
    // Said in the sheet, under its buttons, which stays open to fix it.
    if (!name.trim()) return setProblem("Add the shot’s name.");
    if (overBy(note, bodyLimit)) return setProblem(tooLongWords("note", overBy(note, bodyLimit)));
    if (!acceptableDay(day, child?.birth_date, todayKey)) return setProblem(`Choose a date from ${dayName(child?.birth_date ?? todayKey)} to today.`);
    setProblem("");
    const record = { ...careWrite("custom", childId, { label: shotLabel }, milestoneInstant(day, timeZone)), title: name.trim(), body: note.trim() };
    saving.current = true;
    setBusy(true);
    try {
      const undo = await logCare(b, record);
      tap("success");
      setAdding(false); setName(""); setNote(""); setDay(todayKey);
      toast("Shot saved.", { label: "Undo", onPress: async () => {
        try { await undo(); } catch (e) { toast(messageFor(e)); }
      } });
    } catch (e) { setProblem(messageFor(e)); }
    finally { saving.current = false; setBusy(false); }
  }
  async function addVisit(visit: WellVisit, visitDay: string) {
    if (!childId) return;
    if (child?.birth_date && visitDay < child.birth_date) return toast(`Choose a date from ${dayName(child.birth_date)}.`);
    const { title, child_id, occurred_at, data } = visitEvent(visit, childId, visitDay, timeZone);
    try {
      const undo = await logCare(b, { ...careWrite("event", child_id, data, occurred_at), title });
      tap("success");
      toast("Added to your calendar.", { label: "Undo", onPress: async () => {
        try { await undo(); } catch (e) { toast(messageFor(e)); }
      } });
    } catch (e) { toast(messageFor(e)); }
  }
  // The visit each shot was given at, named beside its date.
  const visitInfo = useVisitInfo({ records: pendingRecords(b.state), api: b.api },
    care.all.filter(row => row.data.label === shotLabel && row.child_id === childId).map(row => row.data.event_id as string | undefined), care.answer?.seq);
  const shotZone = (row: BabyRecord) => {
    const visit = typeof row.data.event_id === "string" && visitInfo(row.data.event_id);
    if (!visit || visit.child_id !== childId || !visit.data.completed_test || row.data.visit_time_edited) return timeZone;
    const zone = visit.data.timezone ?? timeZone;
    return recordDay(row.occurred_at, zone) === recordDay(visit.occurred_at, zone) ? zone : timeZone;
  };
  const shots = recordedShots(care.all, childId, timeZone, shotZone);
  const notBorn = !child || todayStage(child, today) !== "baby",
    visits = !notBorn && visible ? visitsFrom(child.birth_date!, todayKey) : null,
    // The visits on this baby's calendar, so a checkup lives here too, booked or past (#909 Q4).
    calendar = notBorn ? null : babyVisits(pendingRecords(b.state), childId, child.birth_date!, todayKey, timeZone),
    // Her pregnancy's visits, kept after the birth. A parent's only: they're her own medical history.
    history = child && canChangeBaby(b.state.bootstrap, child) ? pendingRecords(b.state) : [],
    // The birth day can already have started at the hospital while the viewer is a day behind.
    earlyTests = notBorn && child?.birth_date
      ? babyVisits(history.filter(row => row.data.completed_test), childId, child.birth_date, todayKey, timeZone).done : [],
    pregnancy = child ? pregnancyVisits(history, child, todayKey, timeZone) : [],
    unlinked = child ? unlinkedVisits(history, child, todayKey, timeZone, b.state.bootstrap!.personal_space_id) : [],
    // A family can still have visits after its last child is removed. Keep
    // that history separate from the selected baby and any personal visits.
    orphanSpaces = familySpaces(b.state.bootstrap).filter(space => space.role === "parent" &&
      !b.state.bootstrap!.children.some(one => one.space_id === space.id)),
    familyHistory = orphanSpaces.flatMap(space => unlinkedVisits(pendingRecords(b.state),
      { space_id: space.id }, todayKey, timeZone, b.state.bootstrap!.personal_space_id))
      .sort((a, b) => Date.parse(b.occurrence_start) - Date.parse(a.occurrence_start)),
    personal = b.state.bootstrap!.personal_space_id,
    personalHistory = !b.state.bootstrap!.children.some(one => (one.space_id ?? personal) === personal)
      ? unlinkedVisits(pendingRecords(b.state), { space_id: personal }, todayKey, timeZone, personal) : [],
    // What this phone has until the read answers, with its unsent changes and nothing another phone deleted.
    growth = care.all.filter((row) => row.kind === "growth"),
    // "No measurements yet" only once a whole read says so. Before, or with some left unread, a visit shows its date alone.
    measuredAll = !!care.read && !care.incomplete;
  const openVisit = (item: EventOccurrence) => router.push({ pathname: "/event/[id]", params: {
    id: item.event_id, at: item.original_start, history: "1",
  } });
  /** What the baby measured at a visit, the newest first, as the visit's page lists them. A repeating visit's own date only. */
  const measured = (item: EventOccurrence) => growth.filter((row: BabyRecord) => row.data.event_id === item.event_id && (!item.repeats || recordDay(row.occurred_at, timeZone) === occurrenceDays(item, timeZone)[0]))
    .sort((a, b) => b.occurred_at.localeCompare(a.occurred_at)).map((row) => growthWords(row.data as Record<string, unknown>)).filter(Boolean)[0];
  const visitRow = ({ visit, day: visitDay }: { visit: WellVisit; day: string }) => <View key={visit.id} style={{ backgroundColor: c.surface, paddingHorizontal: 16, paddingVertical: 12, gap: 8 }}>
    <Copy kind="label">{visit.title}</Copy>
    <Copy numeric kind="small" tone="muted">{visit.id === "3-5-days" ? "3 to 5 days after birth. Ask your baby’s doctor for the date." : `Around ${dayName(visitDay)}`}</Copy>
    {(() => {
      // The calendar visit this age already is, by name (a "Newborn checkup" too), else the exact title's own event.
      const booked = calendar && bookedVisit(calendar, visit), saved = !booked && calendarVisit(pendingRecords(b.state), visit, childId);
      return <>
        {/* Once it's on the calendar, its saved date, read only, in the same place. */}
        {visit.id === "3-5-days" && <DateField dateOnly label="Checkup date" disabled={!!booked || !!saved}
          value={booked ? appointmentDay(booked, timeZone) : saved ? visitDayOf(saved.occurred_at, saved.data, timeZone) : firstWeek ?? visitDay}
          onChange={(day) => childId && setPicked({ child: childId, day })} />}
        {/* A button's height either way, so adding one never pulls the visits under it up. Once booked, it says when and opens the visit. */}
        {booked ? <Button secondary numeric icon="checkmark" title={bookedWords(booked, todayKey, timeZone)} accessibilityLabel={`${bookedWords(booked, todayKey, timeZone)}. Opens the visit.`} onPress={() => openVisit(booked)} />
          : visitOnCalendar(pendingRecords(b.state), visit, childId) ? <Button secondary disabled icon="checkmark" title="On your calendar" onPress={() => undefined} />
          : <Button secondary title="Add to calendar" onPress={() => void addVisit(visit, visit.id === "3-5-days" ? firstWeek ?? visitDay : visitDay)} />}
      </>;
    })()}
  </View>;
  return <Screen title="Well visits & shots" subtitle={child?.name} back>
    <ChildFilter only={childId ?? undefined} onChoose={params.child ? (id) => router.setParams({ child: id || undefined }) : undefined} />
    {/* As Tracker has it, so the page for a visit is a tap from its history. */}
    {!!child && <QuietRow title="Doctor summary" detail="One page to bring to an appointment" onPress={() => router.push({ pathname: "/doctor-summary", params: { child: child.id } })} />}
    {notBorn ? <Empty icon="medkit-outline" title="These start after birth" body="Add the birth date in Settings when your baby arrives." /> : <>
      <Section title="Well visits">
        {canPreview() && !wellVisits.approved && <PressTarget accessibilityRole="button" onPress={() => setPreview(!preview)}
          accessibilityLabel={`Development only: ${preview ? "hide" : "preview"} unreviewed visits`}
          style={{ minHeight: 44, justifyContent: "center", paddingHorizontal: 12, borderRadius: 12, borderWidth: 1, borderStyle: "dashed", borderColor: c.outline }}>
          <Copy kind="small">{`Development only: ${preview ? "hide" : "preview"} unreviewed visits`}</Copy>
        </PressTarget>}
        {visits ? <View style={{ gap: 12 }}>
          {previewing && <Copy kind="label" tone="error">Development only. Not reviewed by a doctor.</Copy>}
          <Copy kind="small" tone="muted">Dates are counted from the birth date. Your baby’s doctor sets the real schedule.</Copy>
          {!!visits.upcoming.length && <Grouped separatorInset={16}>{visits.upcoming.map(visitRow)}</Grouped>}
          {!!visits.past.length && <Disclosure title="Earlier ages"><Grouped separatorInset={16}>{visits.past.map(visitRow)}</Grouped></Disclosure>}
          <MedicalSource source="American Academy of Pediatrics, well-child visits" url={wellVisits.source.url} />
        </View> : <Copy kind="small" tone="muted">Visit suggestions are unavailable. Your baby’s doctor sets the schedule.</Copy>}
      </Section>
      <Section title="Shots">
        {!!care.error && <Notice>Showing what’s on this phone. {care.error}</Notice>}
        {/* The form opens over the page, so the shots under the button never move for it (UI-07). */}
        <Button secondary title="Record a shot" onPress={() => { setProblem(""); setAdding(true); }} />
        {/* Closed only once nothing is on its way, read from the ref, so Cancel tapped with Save in the same moment can't close it. */}
        <Sheet visible={adding} title="Record a shot" busy={busy} onClose={() => { if (!saving.current) setAdding(false); }}>
          <Field label="Which shot" disabled={busy} value={name} onChange={setName} maxLength={120} />
          <DateField dateOnly label="Date" disabled={busy} value={day} onChange={setDay} />
          <Field label="Note (optional)" disabled={busy} value={note} onChange={setNote} multiline />
          <Button title="Save shot" busy={busy} onPress={() => void saveShot()} />
          <SheetProblem>{problem}</SheetProblem>
          <Button secondary title="Cancel" disabled={busy} onPress={() => { if (!saving.current) setAdding(false); }} />
        </Sheet>
        {shots.length ? <Grouped>
          {shots.map((row) => <Row key={row.id} numericDetail title={row.title} icon="medkit-outline"
            detail={[dayName(dayOfRecord(row, shotZone(row))), row.data.event_id ? visitInfo(row.data.event_id as string)?.title : undefined].filter(Boolean).join(" · ")}
            onPress={() => router.push({ pathname: "/record/[id]", params: { id: row.id } })} />)}
        </Grouped> : <Copy kind="small" tone="muted">Shots you record show up here, and on that day in Tracker.</Copy>}
      </Section>
      <Section title="Vaccine schedules">
        {wellVisits.approved && <Copy kind="small">AAP and CDC publish vaccine schedules. Recommendations can change or differ. Ask your baby’s doctor what’s due.</Copy>}
        <MedicalSource source={wellVisits.vaccine_links.aap.name} url={wellVisits.vaccine_links.aap.url} />
        <MedicalSource source={wellVisits.vaccine_links.cdc.name} url={wellVisits.vaccine_links.cdc.url} />
        <Copy kind="small">{milestones.non_endorsement}</Copy>
      </Section>
      {/* Last on the page, under everything she might tap: they come in once events are read, and a past visit's
          measurements once its logs are, so neither moves anything above them (UI-07). */}
      {calendar && !looked && <Loading label="Looking for booked visits…" />}
      {calendar && looked && <Section title="Booked visits">
        {calendar.booked.length ? <Grouped>{calendar.booked.map((item) => <Row key={`${item.event_id}:${item.original_start}`} numericDetail wrapDetail title={item.title}
          detail={eventWhen(item, todayKey, timeZone)} icon="calendar-outline" hint="Opens this visit" onPress={() => openVisit(item)} />)}</Grouped>
          : <Copy kind="small" tone="muted">{`Visits you book for ${child?.name ?? "your baby"} show up here.`}</Copy>}
      </Section>}
      {calendar && looked && <Section title="Past visits">
        {calendar.done.length ? <Grouped>{calendar.done.map((item) => <Row key={`${item.event_id}:${item.original_start}`} numericDetail wrapDetail title={item.title}
          detail={[item.completed_test ? bookedWords(item, todayKey, timeZone) : eventDay(occurrenceDays(item, timeZone)[0], todayKey), measured(item) ?? (measuredAll ? "No measurements yet" : "")].filter(Boolean).join(" · ")} icon="checkmark-circle-outline" hint="Opens this visit" onPress={() => openVisit(item)} />)}</Grouped>
          : <Copy kind="small" tone="muted">Visits from before today show up here, with their measurements.</Copy>}
      </Section>}
    </>}
    {/* Last, once events are read, as the lists above are (UI-07). Before the birth too, under its note. */}
    {looked && ([["Unlinked personal visits", personalHistory], ["Unlinked family visits", familyHistory],
      ["Unlinked visits", unlinked]] as const).map(([label, items]) => {
      return items.length ? <Section key={label} title={label}>
        <Copy kind="small">These calendar appointments aren’t linked to a child.</Copy>
        <Grouped>{items.map(item => <Row key={`${item.event_id}:${item.original_start}`} numericDetail wrapDetail title={item.title}
          detail={item.completed_test ? bookedWords(item, todayKey, timeZone) : eventDay(occurrenceDays(item, timeZone)[0], todayKey)} icon="calendar-outline" hint="Opens this visit" onPress={() => openVisit(item)} />)}</Grouped>
      </Section> : null;
    })}
    {looked && !!earlyTests.length && <Section title="Past visits">
      <Grouped>{earlyTests.map(item => <Row key={item.event_id} numericDetail wrapDetail title={item.title}
        detail={bookedWords(item, todayKey, timeZone)} icon="checkmark-circle-outline" hint="Opens this visit" onPress={() => openVisit(item)} />)}</Grouped>
    </Section>}
    {looked && !!pregnancy.length && <Section title={child?.birth_date ? "Pregnancy visits" : "Past appointments"}>
      <Grouped>{pregnancy.map((item) => <Row key={`${item.event_id}:${item.original_start}`} numericDetail wrapDetail title={item.title}
        detail={item.completed_test ? bookedWords(item, todayKey, timeZone) : eventDay(occurrenceDays(item, timeZone)[0], todayKey)} icon="checkmark-circle-outline" hint="Opens this visit" onPress={() => openVisit(item)} />)}</Grouped>
    </Section>}
    {visitError && <>
      <Notice error>Couldn’t refresh visits. Only appointments saved on this device are shown.</Notice>
      <Button secondary title="Retry" onPress={() => { setVisitError(false); setAttempt(n => n + 1); }} />
    </>}
    <HealthNote />
  </Screen>;
}
