import { Fragment, useCallback, useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { AppState, View } from "react-native";
import { router, useFocusEffect, useLocalSearchParams } from "expo-router";
import * as Crypto from "expo-crypto";
import { useBaby } from "@/lib/context";
import { eventWhen } from "@/lib/events";
import { messageFor, type BabyRecord, type EventOccurrence, type RecordWrite } from "@/lib/models";
import { useUpcomingEvents } from "@/lib/use-events";
import { useVisitEvent, useVisitRecords } from "@/lib/use-visit";
import { heldDrafts, holdDraft, heldChoices, holdChoice, heldVersion, onHeldDrafts, visitWordsSlot, withVisitWords, withoutVisitWords, looseQuestions, nextAppointment, nextFitting, onVisit, questionDefault, questionFits, questionVisits, questionWords, visitNotes, visitQuestions, visitCapture, checkupZone, visitBaby, visitDayOf, visitIsSeries, visitMember, visitReturn, visitStage } from "@/lib/visits";
import { dayKey, keyDate } from "@/lib/tracker";
import { olderChild } from "../lib/child-home";
import { profileToday } from "@/lib/timing";
import { Button, Card, Choice, Copy, Field, FilterChips, Grouped, Row, tap, useToast } from "./ui";
import { kindIcon } from "./record-row";
import { VisitMeasurements } from "./visit-measurements";
import { VisitNumbers } from "./visit-numbers";
import { VisitPapers } from "./visit-papers";
import { VisitShots } from "./visit-shots";
import { VisitActions } from "./visit-actions";

type Visit = Pick<BabyRecord, "id" | "child_id"> & Partial<Pick<BabyRecord, "title" | "space_id" | "occurred_at" | "data" | "created_by">> & { repeats?: boolean; return_at?: string };
const openRecord = (row: BabyRecord, visit: { id: string }, at?: string) => router.push({ pathname: "/record/[id]", params: { id: row.id, fromVisit: visit.id, ...(at ? { visitAt: at } : {}) } });
/** Her own note kept from the family's visit says so, since it's on a page the family shares. */
const justMe = (row: BabyRecord) => row.data.own_event_id && !row.data.event_id ? "Just me" : undefined;
import { addMutation } from "../lib/outbox";
import { undoSaved } from "../lib/quick-care";
import { assignmentLabel, babyLabel, choiceFor, generationOf, herLog, spaceForNew, startsShared } from "../lib/spaces";
import type { EditorDraft } from "../lib/models";
import { useSaveBeforeReload } from "../lib/offline-account";
const useVisitAt = (visit: { occurred_at?: string; return_at?: string }) => useLocalSearchParams<{ at?: string }>().at ?? visit.return_at ?? visit.occurred_at;

/** What's half-typed, for each visit and baby, outlasting the box: a baby with no appointment, or leaving the screen, doesn't lose it. */
function useHeldDrafts(key: string) {
  useSyncExternalStore(onHeldDrafts, heldVersion);
  return { typed: heldDrafts(key), write: (target: string, text: string) => { holdDraft(key, target, text); }, choices: heldChoices(key), choose: (target: string, shared: boolean) => { holdChoice(key, target, shared); } };
}
/** Her questions, on Today and on each visit's page. */
export const useVisitDrafts = () => useHeldDrafts(`${useBaby().owner}:question`);
/** How long typing rests before it's written to the phone. Leaving the box or the app writes it at once. */
export const wordsRest = 500;
/**
 * A box's words, from what's typed now or what this phone kept when the app last closed, written back to the phone as she
 * types.
 */
function useKeptWords(kind: "question" | "journal", visit: Visit, words: ReturnType<typeof useVisitDrafts>, fallback: boolean) {
  const b = useBaby(), target = draftTarget(visit), slot = visitWordsSlot(kind, target), saved = b.state.drafts[slot],
    text = words.typed[target] ?? saved?.body ?? "", shared = words.choices[target] ?? saved?.shared ?? fallback,
    account = useRef(b), waiting = useRef<{ slot: string; timer: ReturnType<typeof setTimeout>; write: () => Promise<void> } | undefined>(undefined);
  account.current = b;
  const flush = async () => {
    const next = waiting.current;
    if (!next) return;
    clearTimeout(next.timer);
    waiting.current = undefined;
    await next.write();
  };
  const keep = (body: string, share: boolean) => {
    // A save that ends after the screen moved on must not drop what's now waiting for the other visit's box.
    if (waiting.current && waiting.current.slot !== slot) void flush().catch(() => undefined);
    if (waiting.current) clearTimeout(waiting.current.timer);
    const write = async () => {
      if (account.current.current?.() === false) return;
      await account.current.commit((state) => withVisitWords(state, slot, state.drafts[slot]?.id ?? Crypto.randomUUID(), kind, body, visit, share));
    };
    waiting.current = { slot, write, timer: setTimeout(() => void flush().catch(() => undefined), wordsRest) };
  };
  const flushNow = useRef(flush);
  flushNow.current = flush;
  useEffect(() => {
    const leaving = AppState.addEventListener("change", (state) => { if (state !== "active") void flushNow.current().catch(() => undefined); });
    // Another visit's box, or none: what's typed here is written before its words are out of reach.
    return () => { leaving.remove(); void flushNow.current().catch(() => undefined); };
  }, [slot]);
  // Until they're on the phone, a reload of Clerk the app would start by itself waits, and one that's needed writes them first.
  useSaveBeforeReload(flush, !!text.trim() && saved?.body !== text);
  return {
    slot, text, shared,
    /** A save takes the words, and `slot` with them: what's waiting to be written would only bring them back. Returns the way back if the save fails. */
    take: () => {
      if (waiting.current) clearTimeout(waiting.current.timer);
      waiting.current = undefined;
      return () => { if (waiting.current?.slot !== slot) keep(text, shared); };
    },
    /** `at` is the box it was for: once saved, only that one is cleared, wherever the screen has moved on to. */
    write: (next: string, at = target) => { words.write(at, next); if (at === target) keep(next, shared); },
    choose: (next: boolean) => { words.choose(target, next); if (text.trim()) keep(text, next); },
  };
}
const draftTarget = ({ id, child_id }: Visit) => `${id}:${child_id ?? ""}`;
/**
 * A box and a button that saves what's in it, offline too, and clears for the next one. Its words belong to `target`:
 * when the baby changes the box is another one, and what's saved goes where it was typed, wherever the screen has moved on to.
 * `between` goes under the box and above the button: who sees it, chosen once she's written it.
 */
function QuickAdd({ target, text, write, label, action, placeholder, multiline, between, save }: { target: string; text: string; /** `at` is the box it's for, which may no longer be the one shown. */ write: (text: string, at?: string) => void; label: string; action: string; placeholder: string; multiline?: boolean; between?: ReactNode; save: (text: string) => Promise<void> }) {
  const toast = useToast(), [busy, setBusy] = useState(false);
  async function add() {
    if (!text.trim() || busy) return;
    setBusy(true);
    // A problem goes in a toast, so nothing lands above the box she's typing in. Her words stay in it to try again.
    try { await save(text); tap("success"); write("", target); } catch (e) { toast(messageFor(e)); } finally { setBusy(false); }
  }
  return <View style={{ gap: 8 }}>
    <Field key={target} label={label} value={text} onChange={(words) => write(words)} placeholder={placeholder} multiline={multiline} maxLength={multiline ? 4000 : 1000} onSubmit={multiline ? undefined : () => void add()} returnKeyType={multiline ? undefined : "done"} />
    {between}
    <Button secondary size="lg" icon="add" title={action} disabled={!text.trim()} busy={busy} onPress={() => void add()} />
  </View>;
}
/**
 * A choice lives with its words and stays for the next entry until she returns to an empty box. In a sheet, `onSaved`
 * closes it, and `open` takes the way to Journal's editor so it can close first.
 */
function VisitCapture({ visit, kind, drafts, onSaved, open }: { visit: Visit; kind: "question" | "journal"; drafts?: ReturnType<typeof useVisitDrafts>; onSaved?: () => void; open?: (go: () => void) => void }) {
  const b = useBaby(), toast = useToast(), own = useVisitDrafts(), words = drafts ?? own, target = draftTarget(visit),
    // Questions are for the family's visit; her notes start where her new entries do (Settings, #999).
    defaultShared = kind === "question" || startsShared(b.state.bootstrap), box = useKeptWords(kind, visit, words, defaultShared), chosen = box.shared, setShared = box.choose, current = useRef({ words, text: box.text }),
    event = b.records.find((row) => row.id === visit.id) ?? visit,
    family = b.state.bootstrap?.spaces?.find((one) => one.id === event.space_id && one.kind === "family"), series = visit.repeats ?? !!event.data?.recurrence, shared = family?.role === "caregiver" ? false : chosen;
  current.current = { words, text: box.text };
  useEffect(() => { if (family?.role === "caregiver") current.current.words.choose(target, false); }, [family?.role, target]);
  useFocusEffect(useCallback(() => { if (!current.current.text.trim()) current.current.words.choose(target, defaultShared); }, [target, defaultShared]));
  if (kind === "question" && family?.role === "caregiver") return null;
  /** The doctor's words with photos, in Journal's editor: what she's typed so far goes along, with the same sharing. */
  async function withPhotos() {
    const id = Crypto.randomUUID(), slot = `visit-note:${id}`, typed = box.text, putBack = box.take();
    try {
      await b.commit((state) => {
        const record = visitCapture(state, id, "journal", typed, visit, shared),
          space = record.data.just_me ? state.bootstrap!.personal_space_id : (state.records.find((row) => row.id === visit.id)?.space_id ?? visit.space_id);
        return { ...state, drafts: { ...withoutVisitWords(state, box.slot).drafts, [slot]: { ...record, files: [], shared, ...(space ? { space_id: space, generation: generationOf(state.bootstrap, space) ?? state.bootstrap!.generation } : {}) } } };
      });
      // What she typed went to the editor; anything typed while it saved stays in the box.
      if (current.current.text === typed) current.current.words.write(target, "");
      const go = () => router.push({ pathname: "/edit", params: { draft: slot, kind: "journal" } });
      if (open) open(go); else go();
    } catch (e) { putBack(); toast(messageFor(e)); }
  }
  return <View style={{ gap: 8 }}>
    {kind === "journal" && <Copy kind="small" tone="muted">Your own words, kept in your Journal too.</Copy>}
    <QuickAdd target={target} text={box.text} write={box.write} multiline={kind === "journal"}
      label={kind === "journal" ? "In your words" : "Add a question for the doctor"}
      action={kind === "journal" ? "Save this note" : "Add question"}
      placeholder={kind === "journal" ? "Write it here" : "What do you want to ask?"}
      between={family && <>
        {family.role === "parent" && <>
          {/* On Today the two choices sat above the box with nothing saying what they were for (#909). Now the box comes
            first, as she'd write it, and the heading says what the choices under it are for. */}
          <Copy kind="label">{kind === "journal" ? "Who sees this note?" : "Who sees your question?"}</Copy>
          <Choice label="Keep to myself" selected={!shared} onPress={() => setShared(false)} />
          <Choice label={series ? "Share with the family on this repeating visit" : "Share with the family on this visit"} selected={shared} onPress={() => setShared(true)} />
        </>}
        {/* The longer line keeps its room either way, so choosing never moves the button below. */}
        <View>
          <View accessibilityElementsHidden={shared} importantForAccessibility={shared ? "no-hide-descendants" : "auto"} style={{ opacity: shared ? 0 : 1 }}>
            <Copy kind="small" tone="muted">{kind === "journal" ? "Only you will see it, here and in your Journal." : `This will stay in your Journal, on the visit’s day. It won’t be attached to the shared ${series ? "repeating visit" : "visit"}.`}</Copy>
          </View>
          {shared && <View style={{ position: "absolute", top: 0, left: 0, right: 0 }}>
            <Copy kind="small" tone="muted">{series ? "Shared with family on this repeating visit." : "Shared with family on this visit."}</Copy>
          </View>}
        </View>
      </>}
      save={async (text) => {
        const id = Crypto.randomUUID(), change = Crypto.randomUUID(), putBack = box.take(); let privateNote = false, saved: RecordWrite | undefined;
        await b.commit((state) => {
          const record = visitCapture(state, id, kind, text, visit, shared),
            space = record.data.just_me ? state.bootstrap!.personal_space_id : (state.records.find((row) => row.id === visit.id)?.space_id ?? visit.space_id);
          privateNote = !!record.data.just_me;
          saved = record;
          return addMutation(withoutVisitWords(state, box.slot), { id: change, generation: generationOf(state.bootstrap, space) ?? state.bootstrap!.generation, space_id: space, type: "save", record, files: [] });
        }).catch((e) => { putBack(); throw e; });
        // What the doctor said can be taken back from the toast, as Numbers and Shots can.
        const undo = kind === "journal" && saved ? undoSaved(b, saved) : undefined;
        const said = privateNote ? (kind === "journal" ? "Saved. Only you can see it, here and in Journal." : `Saved on this phone in Journal. Not attached to the shared ${series ? "repeating visit" : "visit"}.`) : "Saved on this phone. Waiting to sync.";
        if (undo) toast(said, { label: "Undo", onPress: async () => { try { await undo(); toast("Undone."); } catch (e) { toast(messageFor(e)); } } });
        else toast(said);
        void b.sync();
        onSaved?.();
      }} />
    {kind === "journal" && <Button variant="ghost" icon="camera-outline" title="Add a photo with the doctor’s words" onPress={() => void withPhotos()} />}
  </View>;
}
/** A family visit holds questions about each baby, so it says whose each one is. */
function useWhose(visit: Visit) {
  const children = useBaby().state.bootstrap?.children ?? [];
  return (row: BabyRecord) => {
    const name = !visit.child_id && row.child_id ? children.find((child) => child.id === row.child_id)?.name : undefined;
    return name ? `For ${name}` : undefined;
  };
}
/** Her questions for one visit, and a way to add another without leaving where she is. */
export function VisitQuestions({ visit, limit, drafts }: { visit: Visit; limit?: number; drafts?: ReturnType<typeof useVisitDrafts> }) {
  const b = useBaby(), rows = visitQuestions(b.records, visit.id), shown = limit ? rows.slice(0, limit) : rows, whose = useWhose(visit), at = useVisitAt(visit), series = visitIsSeries(visit, b.records);
  // The box leads, so a question she adds goes in under it and never pushes the box down.
  return <View style={{ gap: 10 }}>
    <VisitCapture visit={visit} kind="question" drafts={drafts} />
    {shown.length > 0 && <Grouped>{shown.map((row) => <Row key={row.id} title={questionWords(row)} detail={[whose(row), series && "Repeating visit"].filter(Boolean).join(" · ") || undefined} icon={kindIcon.question} onPress={() => openRecord(row, visit, at)} />)}</Grouped>}
    {rows.length > shown.length && <Copy kind="small" tone="muted">{`And ${rows.length - shown.length} more`}</Copy>}
  </View>;
}
/** What the doctor said, in the What they said sheet. Half-typed words outlast it, as on the page before. */
export function VisitSaid({ visit, onSaved, open }: { visit: Visit; onSaved: () => void; open: (go: () => void) => void }) {
  return <VisitCapture visit={visit} kind="journal" drafts={useHeldDrafts(`${useBaby().owner}:note`)} onSaved={onSaved} open={open} />;
}
/**
 * Everything about the visit itself, on the appointment's own screen, in the order it's needed. Before the day: questions,
 * the doctor summary and this baby's growth, then what opens on the visit day. On the day: the buttons for what happens at
 * it first, then the questions to ask. After it: what was saved, then Next steps (`children`), then the questions. What's
 * saved always goes under the buttons, so a save adds rows below her finger.
 */
export function VisitSections({ visit, detached = false, children: nextSteps }: { visit: Visit; detached?: boolean; children?: ReactNode }) {
  const b = useBaby(), toast = useToast(), at = useVisitAt(visit), returnAt = at, event = b.records.find((row) => row.id === visit.id && row.kind === "event"), series = visitIsSeries(visit, b.records), notes = visitNotes(b.records, visit.id), loose = looseQuestions(b.records, b.owner, event ?? visit), whose = useWhose(visit),
    // From before What they said: notes kept under "Your own notes", still shown and still opening in Journal.
    own = b.records.filter((row) => onVisit(row, visit.id) && row.data.provenance !== "clinician_instruction"),
    questionDrafts = useHeldDrafts(`${b.owner}:question`),
    // From before the form stopped asking: Results stay hers to read here, under what the doctor said.
    results = !!event?.data.results?.trim() || (!!event?.data.result_status && event.data.result_status !== "unknown"),
    timeZone = b.state.bootstrap?.profile.timezone ?? "", today = dayKey(profileToday(new Date(), checkupZone(visit.data, timeZone))),
    // The date shown, which a moved date of a repeating visit changes, as the buttons have it.
    when = visit.occurred_at ?? at, stage = visitStage(when ? visitDayOf(when, visit.data, timeZone) : today, today);
  useVisitRecords(visit.id, true);
  const [choosing, setChoosing] = useState(false), [allSaved, setAllSaved] = useState(false);
  const children = b.state.bootstrap?.children ?? [];
  const visitOnly = !detached && !visit.child_id && visitMember(visit, b.owner) !== b.owner;
  // Growth only for the born baby this visit is for, in the visit's own family: never a detached visit's or a sibling's.
  const baby = detached ? undefined : visitBaby(children, visit, today);
  const summary = (child?: string) => router.push({ pathname: "/doctor-summary", params: { child, ...(detached ? { detached: "1" } : {}), ...(visitOnly ? { visitOnly: "1" } : {}), visit: visit.id, visitTitle: visit.title, at: visit.occurred_at, visitAt: returnAt, series: visit.data?.recurrence ? "1" : undefined, allDay: visit.data?.all_day ? "1" : undefined, ...(visit.data?.completed_test ? { completedTest: "1" } : {}), eventZone: visit.data?.timezone } });
  // A long list of saved questions waits behind one row, so it never buries what comes after it.
  const shownLoose = allSaved ? loose : loose.slice(0, 3);
  const questions = <Fragment key="questions">
    <View style={{ gap: 10 }}>
      <Copy kind="heading">{series ? "Questions for this repeating visit" : "Questions for the doctor"}</Copy>
      {series && <Copy kind="small" tone="muted">Questions and notes belong to every date of this repeating visit.</Copy>}
      <VisitQuestions visit={visit} drafts={questionDrafts} />
      {detached && <Copy kind="small" tone="muted">This visit isn’t linked to a child.</Copy>}
      {(!detached || children.length > 0) && <Grouped>
        <Row title="Doctor summary" detail={visitOnly ? "Questions and notes for this visit" : detached ? "Choose whose daily totals to include" : "One page with your questions, notes and daily totals"} icon="document-text-outline"
          onPress={() => detached ? setChoosing(!choosing) : summary(visit.child_id ?? undefined)} />
        {detached && choosing && children.map(child => <Row key={child.id} title={babyLabel(child, b.state.bootstrap)} onPress={() => summary(child.id)} />)}
        {!!baby && <Row title="Growth chart" detail={`${assignmentLabel(baby, b.state.bootstrap!) || "This baby"}’s weight, ${olderChild(baby, keyDate(today)) ? "height" : "length"} and head circumference so far`} icon="trending-up-outline"
          onPress={() => router.push({ pathname: "/growth", params: { child: baby.id } })} />}
      </Grouped>}
    </View>
    {loose.length > 0 && <View style={{ gap: 10 }}>
      <Copy kind="label">Saved questions</Copy>
      <Grouped>{shownLoose.map((row) => <Row key={row.id} title={questionWords(row)} detail={[whose(row), series ? "Tap to add to this repeating visit" : "Tap to add to this visit"].filter(Boolean).join(" · ")} icon="add-circle-outline"
        onPress={() => void b.queue(linked(b, row, visit.id)).then(() => toast(series ? "Added to this repeating visit." : "Added to this visit.")).catch((e) => toast(messageFor(e)))} />)}
        {loose.length > shownLoose.length && <Row title={`Show ${loose.length - shownLoose.length} more saved`} icon="chevron-down-outline" onPress={() => setAllSaved(true)} />}
      </Grouped>
    </View>}
  </Fragment>;
  const happened = <Fragment key="visit">
    {event && <View style={{ gap: 10 }}>
      <Copy kind="heading">{stage === "after" ? "From the visit" : "At the visit"}</Copy>
      <VisitActions visit={visit} event={event} at={at} />
    </View>}
    {!detached && <VisitMeasurements visit={visit} at={at} />}
    <VisitNumbers visit={visit} at={at} />
    {!detached && <VisitShots visit={visit} at={at} />}
    {notes.length + own.length + (results ? 1 : 0) > 0 && <View style={{ gap: 10 }}>
      <Copy kind="heading">What they said</Copy>
      {results && <Card tone="soft" style={{ gap: 4 }}><Copy kind="label">{`Results (${event!.data.result_status ?? "unknown"})`}</Copy>{!!event!.data.results?.trim() && <Copy>{event!.data.results}</Copy>}</Card>}
      {notes.length + own.length > 0 && <Grouped>
        {notes.map((row) => <Row key={row.id} title={questionWords(row)} detail={justMe(row)} icon={kindIcon.journal} onPress={() => openRecord(row, visit, at)} />)}
        {own.map((row) => <Row key={row.id} title={questionWords(row)} detail={[row.created_by === undefined || row.created_by === b.owner ? "Your own note" : "A parent’s note", justMe(row)].filter(Boolean).join(" · ")} icon="document-text-outline" onPress={() => openRecord(row, visit, at)} />)}
      </Grouped>}
    </View>}
    {event && <VisitPapers event={event} adding={false} />}
  </Fragment>;
  const steps = <Fragment key="steps">{nextSteps}</Fragment>;
  return stage === "before" ? <>{questions}{happened}{steps}</>
    : stage === "day" ? <>{happened}{questions}{steps}</>
      : <>{happened}{steps}{questions}</>;
}
/** What's already on an event that's no longer an appointment. Changing its category doesn't take her words away. */
export function VisitLinks({ visit }: { visit: Pick<BabyRecord, "id"> & Partial<Pick<BabyRecord, "data" | "occurred_at" | "child_id" | "space_id" | "created_by">> }) {
  const b = useBaby(), at = useVisitAt(visit), series = visitIsSeries(visit, b.records), questions = visitQuestions(b.records, visit.id), notes = visitNotes(b.records, visit.id);
  useVisitRecords(visit.id, true);
  return <>
    {b.records.find((row) => row.id === visit.id && row.kind === "event") && <EventNotes event={b.records.find((row) => row.id === visit.id)!} />}
    {series && notes.length > 0 && <Copy kind="small" tone="muted">These notes belong to every date of this repeating visit.</Copy>}
    {questions.length > 0 && <View style={{ gap: 10 }}>
      <Copy kind="heading">{series ? "Questions for this repeating visit" : "Questions for the doctor"}</Copy>
      <Grouped>{questions.map((row) => <Row key={row.id} title={questionWords(row)} icon={kindIcon.question} onPress={() => openRecord(row, visit, at)} />)}</Grouped>
    </View>}
    {notes.length > 0 && <View style={{ gap: 10 }}>
      <Copy kind="heading">What the doctor said</Copy>
      <Grouped>{notes.map((row) => <Row key={row.id} title={questionWords(row)} detail={justMe(row)} icon={kindIcon.journal} onPress={() => openRecord(row, visit, at)} />)}</Grouped>
    </View>}
    <VisitMeasurements visit={{ ...visit, child_id: visit.child_id ?? null }} at={at} />
    {/* Her numbers from it stay in sight on her phone, whatever it's called now. */}
    <VisitNumbers visit={{ ...visit, child_id: visit.child_id ?? null }} at={at} />
    {/* On the date shown, which a moved date of a repeating visit changes; `at` stays the one to come back to (#996). */}
    <VisitShots visit={{ ...visit, child_id: visit.child_id ?? null, occurred_at: visit.occurred_at ?? at }} at={at} />
    {/* A birth record's papers show once, from the event screen, in its own words. */}
    {b.records.find((row) => row.id === visit.id && row.kind === "event" && row.data.birth_record !== true) && <VisitPapers event={b.records.find((row) => row.id === visit.id)!} adding={false} />}
  </>;
}
function linked(b: ReturnType<typeof useBaby>, row: BabyRecord, eventId: string | null) {
  const prior = [...b.state.outbox].reverse().find((m) => m.type === "save" && m.record.id === row.id);
  return { id: Crypto.randomUUID(), generation: b.state.bootstrap!.generation, type: "save" as const, record: { ...row, data: { ...row.data, event_id: eventId } }, files: prior?.type === "save" ? prior.files : [] };
}
const useToday = () => {
  const zone = useBaby().state.bootstrap?.profile.timezone;
  return dayKey(profileToday(new Date(), zone));
};
function AppointmentRetry({ resolution }: { resolution: ReturnType<typeof useVisitEvent> }) {
  if (!resolution.retry) return null;
  return <View style={{ gap: 8 }}>
    <Copy kind="small" tone="muted">Couldn’t open the appointment for questions.</Copy>
    <Button secondary title="Try again" disabled={resolution.retrying} busy={resolution.retrying} onPress={resolution.retry} />
  </View>;
}

/** On Today: the next appointment's questions, under the next event, which may be something else. */
export function NextVisitQuestions({ items, separate, drafts }: { items: readonly EventOccurrence[]; separate?: boolean; drafts?: ReturnType<typeof useVisitDrafts> }) {
  const b = useBaby(), own = useVisitDrafts(), timeZone = b.state.bootstrap?.profile.timezone, today = useToday(), visit = nextAppointment(items, new Date(), timeZone), resolution = useVisitEvent(visit?.event_id), event = resolution.event;
  useVisitRecords(visit?.event_id);
  if (!visit || !event) return visit ? <AppointmentRetry resolution={resolution} /> : null;
  return <View style={{ gap: 8 }}>
    {separate && <Copy numeric kind="small" tone="muted">{`Questions for ${visit.title}, ${eventWhen(visit, today, timeZone)}`}</Copy>}
    <VisitQuestions visit={{ id: visit.event_id, child_id: visit.child_id, occurred_at: visit.occurrence_start, return_at: visit.original_start, repeats: visit.repeats, space_id: event.space_id, data: { ...event.data, all_day: visit.all_day, timezone: visit.timezone } }} limit={3} drafts={drafts ?? own} />
  </View>;
}
/**
 * In Journal: every saved question onto the next appointment, in one tap. They stay in Journal too. `child` is the baby the
 * page shows, or null for everyone's, never Today's selection when Journal shows someone else (#1206).
 */
export function LinkQuestions({ rows, child }: { rows: readonly BabyRecord[]; child: string | null }) {
  const b = useBaby(), toast = useToast(), today = useToday(), timeZone = b.state.bootstrap?.profile.timezone, { items } = useUpcomingEvents(child, today),
    // The next visit any of these fit, not just the soonest of anyone's.
    visit = nextFitting(items, b.records, new Date(), timeZone, (one) => looseQuestions(rows, b.owner, one).length > 0),
    resolution = useVisitEvent(visit?.event_id), event = resolution.event, target = visit && event ? { ...event, child_id: visit.child_id } : undefined, loose = looseQuestions(rows, b.owner, target);
  if (visit && !event) return <AppointmentRetry resolution={resolution} />;
  if (!visit || !event || !loose.length) return null;
  const count = loose.length === 1 ? "this question" : `these ${loose.length} questions`;
  return <Row numericDetail icon="link-outline" title={`Add ${count} to ${visit.title}`} detail={visit.repeats ? "Every date of this repeating visit" : eventWhen(visit, today, timeZone)} onPress={() => void (async () => {
    for (const row of loose) await b.queue(linked(b, row, visit.event_id));
    tap("success");
    toast(`Added to ${visit.title}${visit.repeats ? ", every date" : ""}.`);
  })().catch((e) => toast(messageFor(e)))} />;
}
/**
 * Add → Question: which upcoming visit it's for. It starts on the asker's own next visit, else a baby's next, once, and
 * choosing one makes the question that person's. A baby from the link (`child`), or whoever a draft she reopened is for,
 * stays: it starts on that person's next visit. A person she's picked herself is never changed for her. Only visits in the space the question goes to are
 * offered. The row is there from the first draw with Not yet.
 */
export function QuestionVisit({ draft, change, child, restored = false }: { draft: EditorDraft; change: (value: Partial<EditorDraft>) => void; child?: string;
  /** A draft she left and came back to: who it's for is hers already, so only that person's next visit is offered as the start. */ restored?: boolean }) {
  const b = useBaby(), today = useToday(), timeZone = b.state.bootstrap?.profile.timezone, { items } = useUpcomingEvents(null, today), boot = b.state.bootstrap!,
    lands = (one: string | null) => choiceFor(boot, { ...draft, child_id: one })?.space_id ?? spaceForNew(b.state, { kind: "question", child_id: one, data: {} }),
    visits = questionVisits(items, b.records, b.owner).filter((item) => b.records.find((row) => row.id === item.event_id)?.space_id === lands(item.child_id)),
    children = boot.children, chosen = draft.data.event_id, choose = (item: EventOccurrence) => change({ child_id: item.child_id, data: { ...draft.data, event_id: item.event_id } }),
    opened = useRef(draft.child_id).current, defaulted = useRef(false),
    kept = restored || (!!child && child === draft.child_id),
    first = draft.child_id !== opened ? undefined : kept ? visits.find((item) => (item.child_id ?? null) === (draft.child_id ?? null)) : questionDefault(visits);
  // Until she chooses, the default is chosen for her, once, when it's known. Not yet is a choice too (null).
  useEffect(() => {
    if (defaulted.current || chosen !== undefined || !first) return;
    defaulted.current = true;
    choose(first);
  }, [first?.event_id]);
  return <View style={{ gap: 8 }}>
    <Copy kind="small">Which visit is it for?</Copy>
    <FilterChips label="Which visit is it for?" value={visits.find((item) => item.event_id === chosen)?.event_id ?? ""} options={[{ label: "Not yet", value: "" }, ...visits.map((item) => ({ value: item.event_id,
      label: [item.title, eventWhen(item, today, timeZone), item.child_id ? children.find((one) => one.id === item.child_id)?.name : "For you"].filter(Boolean).join(" · ") }))]}
      onChange={(id) => { const item = visits.find((one) => one.event_id === id); if (item) choose(item); else change({ data: { ...draft.data, event_id: null } }); }} />
  </View>;
}
/** On a question or note: the visit it's for, or one tap onto the next appointment. */
export function RecordVisit({ record }: { record: BabyRecord }) {
  const params = useLocalSearchParams<{ fromVisit?: string; visitAt?: string }>();
  const b = useBaby(), toast = useToast(), today = useToday(), timeZone = b.state.bootstrap?.profile.timezone, { items } = useUpcomingEvents(record.child_id, today),
    // Her numbers from a family's visit keep it by her own link, which only she reads.
    eventId = (record.data.event_id ?? (record.kind === "custom" ? record.data.own_event_id : undefined)) as string | null | undefined,
    // The next visit this question fits, not just the soonest of anyone's.
    visit = nextFitting(items, b.records, new Date(), timeZone, (one) => questionFits(record, one, b.owner)), resolution = useVisitEvent(eventId ?? (record.kind === "question" ? visit?.event_id : undefined)), resolved = resolution.event, unavailable = resolution.unavailable, event = eventId ? resolved : undefined,
    change = (id: string | null, message: string) => void b.queue(linked(b, record, id)).then(() => toast(message)).catch((e) => toast(messageFor(e)));
  const series = !!event?.data.recurrence;
  if (eventId) return <Grouped>
    {resolution.retry && !event ? <>
      <Copy kind="small" tone="muted">Couldn’t open the linked appointment.</Copy>
      <Button secondary title="Try again" disabled={resolution.retrying} busy={resolution.retrying} onPress={resolution.retry} />
    </> : unavailable && !event ? <Copy kind="small" tone="muted">{record.kind === "growth" ? "Appointment unavailable. These measurements stay in Growth." : record.kind === "custom" ? herLog(record) ? "Appointment unavailable. Your numbers stay in Tracker." : "Appointment unavailable. This shot stays in Well visits & shots." : "Appointment unavailable. Your note stays in Journal."}</Copy> : <Row title={event ? `For ${event.title}${series ? " · Repeats" : ""}` : "Linked appointment"} detail={series ? "Belongs to every date of this repeating visit" : event?.data.category === "appointment" ? "Open appointment" : "Open event"} icon="calendar-outline" onPress={() => router.push({ pathname: "/event/[id]", params: visitReturn(eventId, params.fromVisit, params.visitAt) })} />}
    {(record.kind === "question" || record.kind === "growth") && <Row title={series ? "Take off this repeating visit" : "Take off this visit"} detail={record.kind === "growth" ? "It stays in Growth" : "It stays in Journal"} icon="remove-circle-outline" onPress={() => change(null, series ? "Taken off this repeating visit." : "Taken off this visit.")} />}
  </Grouped>;
  if (record.kind === "question" && visit && !resolved) return <AppointmentRetry resolution={resolution} />;
  return record.kind === "question" && visit && resolved && questionFits(record, { ...resolved, child_id: visit.child_id }, b.owner) ? <Row numericDetail title={`Add to ${visit.title}`} detail={visit.repeats ? "Every date of this repeating visit" : eventWhen(visit, today, timeZone)} icon="link-outline" onPress={() => change(visit.event_id, `Added to ${visit.title}${visit.repeats ? ", every date" : ""}.`)} /> : null;
}

/** Ordinary event notes use Journal's existing photo editor and never imply clinician instructions. */
export function EventNotes({ event }: { event: BabyRecord }) {
  // Only her own tap is held. Until then it follows where her new entries start, as Settings says now.
  const b = useBaby(), toast = useToast(), [chosen, setShared] = useState<boolean>(), shared = chosen ?? startsShared(b.state.bootstrap);
  useVisitRecords(event.id, true);
  const notes = b.records.filter((row) => onVisit(row, event.id) && row.data.provenance !== "clinician_instruction"),
    // Only a parent in the event's family can share a note there; a caregiver's is always her own (#994, #999).
    canShare = (state: typeof b.state) => !!state.bootstrap?.spaces?.some((space) => space.id === event.space_id && space.kind === "family" && space.role === "parent");
  async function write() {
    const id = Crypto.randomUUID(), slot = `event-note:${id}`;
    try {
      await b.commit((state) => {
        const share = canShare(state) && shared,
          record = visitCapture(state, id, "journal", "", event, share), space = record.data.just_me ? state.bootstrap!.personal_space_id : event.space_id;
        return { ...state, drafts: { ...state.drafts, [slot]: { ...record, files: [], shared: share, ...(space ? { space_id: space, generation: generationOf(state.bootstrap, space) ?? state.bootstrap!.generation } : {}), data: { ...record.data, provenance: "caregiver_observation" as const } } } };
      });
      router.push({ pathname: "/edit", params: { draft: slot, kind: "journal" } });
    } catch (e) { toast(messageFor(e)); }
  }
  return <View style={{ gap: 10 }}>
    <Copy kind="heading">Notes & handouts</Copy>
    <Copy kind="small" tone="muted">Your words and photos in Journal. Class material is saved by you, without creating instructions or reminders. A note you keep to yourself shows here only to you.</Copy>
    {canShare(b.state) && <Choice label="Share this new note with the family on this event" selected={shared} onPress={() => setShared(!shared)} />}
    <Grouped>{notes.map((row) => <Row key={row.id} title={questionWords(row)} detail={justMe(row)} icon="document-text-outline" onPress={() => openRecord(row, event, event.occurred_at)} />)}
      <Row title="Write a note or add photos" icon="add-outline" onPress={() => void write()} /></Grouped>
  </View>;
}
