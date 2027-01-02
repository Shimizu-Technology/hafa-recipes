import { spitUpCountsLine, spitUpFlags, spitUpLabel } from "../lib/spit-up";
import { ApiError } from "../lib/api";
import { useEffect, useMemo, useRef, useState } from "react";
import { Linking, View, useWindowDimensions } from "react-native";
import { usePreventRemove } from "expo-router/react-navigation";
import { Stack, router, useLocalSearchParams, useNavigation } from "expo-router";
import { useBaby } from "@/lib/context";
import { customProblem, waitingEntries, type CareStats } from "@/lib/care-stats";
import { kindWord, messageFor, type BabyRecord, type CareContact, type DeviceState } from "@/lib/models";
import { diaperTexture, duration, friendlyTime } from "@/lib/care-format";
import { bottlesLine, ownReading, concernTitle, atBirthWords, checkupTotals, newbornReferenceShown, lastSummaryLevel, summaryShortened, localEntries, logCounts, selectableHospitalLines, summaryEntries, SummaryReadConflict, SummaryTooLong, summaryFileName, summaryHtml, summaryMaxDays, summaryPreview, summaryWords, visitSummaryRange, withDoctor, withoutVideos, type HospitalSummaryLine, type SummaryPage, type SummaryPreview } from "@/lib/doctor-summary";
import { madeBy, visitMember } from "../lib/visits";
import { accessFence } from "@/lib/family-access";
import { fitOnePagePdf, shareOnePagePdf } from "@/lib/files";
import { profileToday, timingChild } from "@/lib/timing";
import { addDays, dayKey, keyDate, recordDay } from "@/lib/tracker";
import { useCareStats } from "@/lib/use-care-stats";
import { Button, Card, Chips, Choice, Copy, Grouped, Notice, PressTarget, QuietRow, Screen, Section } from "@/components/ui";
import { mutationRecordId } from "../lib/outbox";
import { DateField } from "@/components/date-field";
import { SyncStatus } from "@/components/sync-status";
import { CareActions, headerActions } from "@/components/tab-stack";
import { accessKey, assignmentLabel, isCaregiver, visibilityWord } from "../lib/spaces";
import { isConcern, photoWords, waitingFiles } from "../lib/concerns";
import { contactWords, summaryDoctor } from "../lib/contacts";
import { careLogs } from "../lib/use-open-journal";
import { newbornReferenceLine, newbornReferenceSource, newbornReferenceUrl } from "../lib/medical-wording";

/** How much of a long note shows beside its tick. The page itself has all it can fit. */
const clipped = 160;
const isDay = (value?: string) => !!value && /^\d{4}-\d{2}-\d{2}$/.test(value);
type Entries = ReturnType<typeof localEntries> & { visitGone?: boolean };
type Dates = { from: string; to: string };
/** Her own page, apart from every child's (#1208): her logs, questions and notes, never a child's totals. */
export const herOwn = "me";
const rangeLabel = (day: string) => keyDate(day).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" });

class SummaryStaleError extends Error {}

function rowStamp(row: Pick<BabyRecord, "id" | "occurred_at" | "kind" | "space_id" | "child_id" | "title" | "body" | "data"> & { revision?: number; updated_at?: string }) {
  return [row.id, row.revision, row.updated_at, row.occurred_at, row.kind, row.space_id, row.child_id, row.title, row.body, row.data];
}

// A sync can correct a linked log or its clinic date without touching this
// phone's queue. Invalidate the fetched rows and any PDF built from them.
function checkupFingerprint(state: DeviceState, childId: string | null, visitId?: string) {
  const appointment = visitId && state.records.find(row => row.id === visitId);
  const visitStamp = appointment && rowStamp(appointment);
  // Me and parent visits can span personal and family spaces. Include the
  // cursors for uncached changes and cached rows for offline reassignments.
  if (!childId) return JSON.stringify([visitStamp, state.changes?.cursor, state.removalHistoryVersion,
    state.records.filter(row => !row.child_id && ["question", "journal", "custom", "event"].includes(row.kind)).map(rowStamp)]);
  // Summary reads can include rows never cached on this phone. A deletion
  // or unlink can advance the feed without leaving any linked row to compare.
  const space = state.bootstrap?.children.find(child => child.id === childId)?.space_id ?? state.bootstrap?.personal_space_id;
  const cursor = space ? state.changes?.cursor[space] : state.changes?.cursor;
  return JSON.stringify([visitStamp, cursor, state.removalHistoryVersion, state.records.filter(row => row.child_id === childId &&
    (row.kind === "event" ? row.data.completed_test : (row.kind === "growth" || row.kind === "custom") && row.data.event_id))
    .map(row => [row.id, row.revision, row.updated_at, row.space_id, row.occurred_at, row.data.event_id, row.data.timezone, row.data.visit_time_edited])]);
}

function pendingFingerprint(state: Pick<DeviceState, "outbox" | "fileUploads">) {
  return JSON.stringify({
    outbox: state.outbox.map((change) => ({
      id: change.id,
      type: change.type,
      generation: change.generation,
      space_id: change.space_id,
      record: "record" in change && change.record ? rowStamp(change.record) : undefined,
      files: "files" in change && change.files ? change.files.map((file) => [file.id, file.mime_type, file.name]) : undefined,
    })),
    uploads: Object.entries(state.fileUploads ?? {}).sort(([a], [b]) => a.localeCompare(b)),
  });
}

function rowsFingerprint(rows: Entries | undefined, server: boolean) {
  if (!rows) return "";
  return JSON.stringify({
    server,
    visitGone: rows.visitGone,
    questions: rows.questions.map(rowStamp),
    logNotes: rows.logNotes.map(rowStamp),
    concerns: rows.concerns.map(rowStamp),
    journal: rows.journal.map(rowStamp),
    logs: rows.logs.map(row => [rowStamp(row), row.summaryZone]),
    her: rows.her.map(rowStamp),
    birth: rows.birth.map(rowStamp),
    hospitalSteps: rows.hospitalSteps.map(rowStamp),
  });
}

function canShowMine(bootstrap: DeviceState["bootstrap"]) {
  return !!bootstrap && bootstrap.active !== false && !isCaregiver(bootstrap) &&
    bootstrap.children.some((one) => !!one.birth_date || !one.due_date);
}

// Whose page it is, read from the phone's latest state: a child removed, moved or born while the page is made stops it (#1208).
function childStamp(state: DeviceState, childId: string | null) {
  const one = childId ? state.bootstrap?.children.find((known) => known.id === childId) : undefined;
  return JSON.stringify(childId ? [childId, !!one, one?.space_id, one?.birth_date, one?.due_date] : canShowMine(state.bootstrap));
}

function statsFingerprint(stats: CareStats | null | undefined) {
  return stats ? JSON.stringify(stats) : "";
}

function stablePicks(map: Record<string, boolean>) {
  return Object.entries(map).sort(([a], [b]) => a.localeCompare(b));
}

interface PreviewSnapshot {
  visitRevision?: number;
  key: string;
  queue: string;
  rows: string;
  selections: string;
  baseSelections: string;
  heldServer: boolean;
  child: string;
  stats: string;
  baseStats: string;
}

interface FrozenPreview {
  mode: "full" | "picked";
  page: SummaryPage;
  doctor: CareContact | null;
  level: number;
  html: string;
  rendered: SummaryPreview;
  fileName: string;
  check: () => void;
  snapshot: PreviewSnapshot;
}

// A failed retry cannot authorize a cached export after access was denied.
// Keep the refusal across navigation for this account until a fresh read succeeds.
const refusedSummaries = new WeakMap<object, Set<string>>();
function refuseCached(api: object, ...scopes: (string | undefined)[]) {
  const denied = new Set(refusedSummaries.get(api));
  for (const scope of scopes) if (scope) denied.add(scope);
  refusedSummaries.set(api, denied);
}

function deniedRead(error: unknown) {
  return error instanceof ApiError && [401, 403, 404, 409, 410].includes(error.status);
}

/** Choose dates and a baby, and get one page for the doctor. Open it from Tracker, Journal or `?child=&from=&to=` on an appointment. */
export default function DoctorSummary() {
  const { choose, child, visit } = useLocalSearchParams<{ choose?: string; child?: string; visit?: string }>();
  const boot = useBaby().state.bootstrap!;
  // From Everything, wait for an explicit choice before loading any report data.
  if (choose !== "1" || child || visit) return <SummaryReport />;
  const mine = canShowMine(boot);
  return <Screen title="Doctor summary" back>
    {boot.children.length || mine ? <Copy>Whose summary would you like to prepare?</Copy>
      : <Notice>This summary is no longer available.</Notice>}
    {boot.children.map((one) => <Button key={one.id} title={assignmentLabel(one, boot)}
      onPress={() => router.setParams({ child: one.id })} />)}
    {mine && <Button title="Me" onPress={() => router.setParams({ child: herOwn })} />}
  </Screen>;
}

function SummaryReport() {
  const b = useBaby(), navigation = useNavigation(),
    route = useLocalSearchParams<{ child?: string; from?: string; to?: string; visit?: string; visitTitle?: string; visitOnly?: string; detached?: string; at?: string; visitAt?: string; series?: string; allDay?: string; completedTest?: string; eventZone?: string }>(),
    { generation, children, profile: { timezone } } = b.state.bootstrap!, nowDate = new Date(),
    today = dayKey(profileToday(nowDate, timezone)),
    week = { from: addDays(today, -6), to: today },
    // A visit without a child is never an invitation to use Today's selected child.
    visitOnly = !!route.visit && route.visitOnly === "1",
    [initialChild] = useState(() => visitOnly ? null : route.child || (route.visit && children.some((one) => one.birth_date || !one.due_date)
      ? herOwn : timingChild(b.state, profileToday(nowDate, timezone))?.id ?? null)),
    [chosen, setChild] = useState<string | null>(initialChild),
    // Visit filters, titles and return links belong only to the person the visit opened for.
    params: typeof route = chosen === (route.child || initialChild) ? route : {},
    checkupZone = params.completedTest === "1" ? params.eventZone : undefined,
    recordedDay = params.allDay === "1" || params.completedTest === "1",
    linked = visitSummaryRange(params.at, today, timezone, params.eventZone, recordedDay),
    linkedDates = { from: isDay(params.from) ? params.from! : linked.from, to: isDay(params.to) ? params.to! : linked.to },
    visitDay = params.at && Number.isFinite(new Date(params.at).getTime()) ? recordDay(params.at, recordedDay ? params.eventZone ?? timezone : timezone) : undefined,
    [otherQuestions, setOtherQuestions] = useState(false), eventId = otherQuestions ? undefined : params.visit,
    // Once a baby is born their page is theirs alone, so her own logs get a page of their own.
    offerMine = canShowMine(b.state.bootstrap),
    mePage = chosen === herOwn, childId = chosen === herOwn ? null : chosen,
    child = children.find((one) => one.id === childId) ?? null,
    unavailable = visitOnly ? isCaregiver(b.state.bootstrap) || b.state.bootstrap?.active === false : mePage ? !offerMine : !!childId && !child,
    birthDate = child?.birth_date,
    sinceBirth = birthDate && !customProblem(birthDate, today, today, summaryMaxDays) ? { from: birthDate, to: today } : null,
    [range, setRange] = useState<"week" | "birth" | Dates>(() => params.visit || params.at || isDay(params.from) || isDay(params.to) ? linkedDates : "week"),
    dates = typeof range === "object" ? range : range === "birth" && sinceBirth ? sinceBirth : week,
    selectedRange = typeof range === "object" ? "custom" : range === "birth" && sinceBirth ? "birth" : "week",
    { from, to } = dates,
    // A clinic day may have started before the profile day. Only confirmed
    // checkup logs can be exported then. Profile totals have no interval yet.
    clinicOnly = !!childId && from > today && from <= recordDay(nowDate.toISOString(), "Pacific/Kiritimati"),
    rangeProblem = customProblem(from, to, clinicOnly ? from : today, summaryMaxDays),
    // Care logs with no baby aren't hers either, so her page has no totals.
    choice = useMemo(() => (unavailable || visitOnly || rangeProblem || clinicOnly || mePage ? null : { range: "custom" as const, from, to }), [unavailable, visitOnly, rangeProblem, clinicOnly, mePage, from, to]),
    answer = useCareStats(choice, childId),
    // `server` is false for what this phone holds, up at once and kept if the API can't be read (`failed`).
    [entries, setEntries] = useState<{ key: string; rows: Entries; server: boolean; failed: boolean; offline?: boolean; tooLong?: string } | null>(null),
    // Questions and log notes start ticked. A journal entry is private, so it's only on the page if she ticks it.
    [picks, setPicks] = useState<Record<string, boolean>>({}),
    // Legacy shared hospital lines start unchecked for every export (#1112).
    [hospitalPicks, setHospitalPicks] = useState<Record<string, boolean>>({}),
    // Exact fitted preview frozen before system share (#1112).
    [preview, setPreview] = useState<FrozenPreview | null>(null),
    // The same for naming the doctor: only if she ticks it, and only on this baby's page.
    [doctorFor, setDoctorFor] = useState<string | null>(null),
    [busy, setBusy] = useState<"full" | "picked" | null>(null),
    [retrying, setRetrying] = useState(false), [attempt, setAttempt] = useState(0),
    [error, setError] = useState(""), [outcome, setOutcome] = useState(""),
    liveState = () => b.latest?.() ?? b.state,
    subjectScope = JSON.stringify([b.owner, generation, childId, mePage, visitOnly]),
    readScope = JSON.stringify([b.owner, generation, childId, mePage, visitOnly, params.visit]),
    accessStamp = accessKey(b.state.bootstrap),
    synced = useMemo(() => checkupFingerprint(b.state, childId, params.visit), [b.state.records, b.state.changes, b.state.removalHistoryVersion, b.state.bootstrap, childId, params.visit]),
    key = JSON.stringify([b.owner, generation, timezone, childId, mePage, visitOnly, unavailable, from, to, clinicOnly, synced, params.visit, params.detached, params.visitTitle, params.series, otherQuestions, visitDay, checkupZone, child?.name, child?.birth_date, child?.due_date, child?.details, children.map((one) => [one.id, one.name])]),
    queueFp = useMemo(() => pendingFingerprint(b.state), [b.state.outbox, b.state.fileUploads]),
    held = entries?.key === key ? entries : undefined, rows = held?.rows, stats = clinicOnly ? undefined : answer.stats,
    problem = rangeProblem || (clinicOnly && held?.server && !rows?.logs.length ? "Choose dates that have already started" : ""),
    // A concern was written for the doctor, so it starts ticked. Only one kept as Just me inside a family she parents in
    // starts unticked, like any private entry; with no family there's nobody it's private from.
    privateRow = (row: BabyRecord) => visibilityWord(row, b.state.bootstrap) === "Just me",
    on = (row: BabyRecord) => picks[row.id] ?? ((row.kind !== "journal" || (isConcern(row) && !privateRow(row))) && !row.data.just_me && (!params.visit || row.kind !== "question" || row.data.event_id === params.visit) && (row.kind !== "question" || !row.child_id || row.child_id === childId)),
    flip = (row: BabyRecord) => setPicks((prior) => ({ ...prior, [row.id]: !on(row) })),
    availableHospitalLines = useMemo(() => (rows ? selectableHospitalLines(rows.hospitalSteps, child, timezone, b.state.bootstrap) : []), [rows, child, timezone, b.state.bootstrap]),
    availableHospitalKey = useMemo(() => availableHospitalLines.map((line) => line.id).join("\n"), [availableHospitalLines]),
    selectedHospitalLines = availableHospitalLines.filter((line) => !!hospitalPicks[line.id]),
    flipHospital = (id: string) => setHospitalPicks((prior) => ({ ...prior, [id]: !prior[id] })),
    // A born baby's page never carries hers (#1208): she has her own page for that.
    mineOnPage = !visitOnly && (!child || (!child.birth_date && !!child.due_date)),
    pageDoctor = visitOnly ? undefined : summaryDoctor(child, b.state.bootstrap, profileToday(nowDate, timezone)),
    doctorKey = JSON.stringify([childId, pageDoctor?.name, pageDoctor?.phone]),
    doctorOnPage = !!pageDoctor && doctorFor === doctorKey,
    rowsFp = useMemo(() => rowsFingerprint(rows, !!held?.server), [rows, held?.server]),
    statsFp = useMemo(() => statsFingerprint(stats), [stats]),
    baseSelectionsFp = useMemo(() => JSON.stringify({ picks: stablePicks(picks), mineOnPage, doctorOnPage, pageDoctor, otherQuestions, units: b.units }), [picks, mineOnPage, doctorOnPage, pageDoctor, otherQuestions, b.units]),
    selectionsFp = useMemo(() => JSON.stringify({ base: baseSelectionsFp, hospitalPicks: stablePicks(hospitalPicks) }), [baseSelectionsFp, hospitalPicks]),
    // What the screen is on now, for async reads/fitting/confirm that resolve after state moved on.
    current = useRef({ key, queue: queueFp, rows: rowsFp, selections: selectionsFp, baseSelections: baseSelectionsFp, heldServer: !!held?.server, stats: statsFp, state: b.state, refresh: answer.refresh });
  current.current = { key, queue: queueFp, rows: rowsFp, selections: selectionsFp, baseSelections: baseSelectionsFp, heldServer: !!held?.server, stats: statsFp, state: b.state, refresh: answer.refresh };

  function filterDates(data: Entries): Entries {
    if (visitOnly) {
      const linked = (row: BabyRecord) => !row.child_id && row.data.event_id === params.visit && !privateRow(row) && !row.data.just_me;
      return { questions: data.questions.filter(linked), journal: data.journal.filter(linked),
        concerns: data.concerns.filter(linked), logs: [], her: [], logNotes: [], birth: [], hospitalSteps: [] };
    }
    if (mineOnPage && !clinicOnly) {
      // The absence of a child link does not identify the parent. Use the
      // same author rule as the visit editor, including pending local rows.
      const mine = (row: BabyRecord) => !!row.child_id || madeBy(row, b.owner) === b.owner;
      return { ...data, questions: data.questions.filter(mine), journal: data.journal.filter(mine),
        concerns: data.concerns.filter(mine), her: data.her.filter(mine) };
    }
    if (!clinicOnly) return data;
    const logs = data.logs.filter(row => {
      if (!row.summaryZone) return false;
      const day = recordDay(row.occurred_at, row.summaryZone);
      return from <= day && day <= to && day <= recordDay(nowDate.toISOString(), row.summaryZone);
    });
    return { logs, visitGone: data.visitGone, questions: [], concerns: [], journal: [], logNotes: [], hospitalSteps: [], her: [], birth: [] };
  }

  const visitScope = params.visit ? "visit:" + params.visit : undefined;
  function blocked(server: boolean) {
    const denied = refusedSummaries.get(b.api);
    return denied?.has("account") || denied?.has(subjectScope) || denied?.has(readScope) || (!server && visitScope && denied?.has(visitScope));
  }
  function rememberReadFailure(error: unknown) {
    if (error instanceof SummaryReadConflict) {
      refuseCached(b.api, readScope, visitScope);
      return;
    }
    if (!deniedRead(error)) return;
    // A sibling read can establish account access but cannot authorize
    // this child's cached records, including on a different visit.
    refuseCached(b.api, "account", subjectScope, readScope, visitScope);
  }
  function recordFailure(error: unknown) {
    if (!(error instanceof SummaryReadConflict) && !(error instanceof ApiError && error.status)) return;
    rememberReadFailure(error);
    setEntries(current => current?.key === key ? { ...current, failed: true, offline: false, server: false } : current);
  }

  useEffect(() => { setOutcome(""); setError(""); }, [key]);
  useEffect(() => {
    let active = true;
    if (unavailable || rangeProblem) return;
    const beforeRead = refusedSummaries.get(b.api);
    const phone = filterDates(localEntries(b.state, childId, from, to, timezone, eventId, params.visit, visitDay, child?.birth_date, checkupZone, params.detached === "1" ? null : childId));
    setEntries((prior) => (prior?.key === key ? prior : { key, rows: phone, server: false, failed: false }));
    void summaryEntries(b.api, b.state, childId, from, to, timezone, eventId, params.visit, visitDay, child?.birth_date, checkupZone, params.detached === "1" ? null : childId).then(
      (loaded) => {
        if (!active) return;
        // Only a read started after the refusal can restore access. A
        // successful list alone cannot establish access to a specific visit.
        if (beforeRead !== refusedSummaries.get(b.api)) {
          setEntries({ key, rows: phone, server: false, failed: true, offline: false });
          return;
        }
        beforeRead?.delete("account");
        beforeRead?.delete(subjectScope);
        beforeRead?.delete(readScope);
        setEntries({ key, rows: filterDates(loaded), server: true, failed: false });
      },
      (e) => {
        if (!active) return;
        rememberReadFailure(e);
        const offline = e instanceof ApiError && e.status === 0 && !blocked(false);
        setEntries({ key, rows: phone, server: false, failed: true, offline, tooLong: e instanceof SummaryTooLong ? e.message : undefined });
      });
    return () => { active = false; };
  }, [key, queueFp, attempt]);
  useEffect(() => {
    setOtherQuestions(false);
    if (params.visit) setRange(linkedDates);
  }, [params.visit, params.at]);
  // A tick is for this baby's page. An entry with no baby shows on each, and shouldn't arrive already ticked.
  useEffect(() => { setPicks({}); }, [b.owner, generation, accessStamp, childId, mePage, params.visit]);
  // Legacy hospital opt-ins start unchecked whenever the target baby, visit, dates, or access changes (#1112).
  useEffect(() => { setHospitalPicks({}); }, [b.owner, generation, accessStamp, childId, params.visit, from, to]);
  // Drop any hospital tick whose underlying line disappeared, reordered, or changed text (#1112).
  useEffect(() => {
    setHospitalPicks((prior) => {
      const valid = new Set(availableHospitalLines.map((line) => line.id));
      const kept = Object.fromEntries(Object.entries(prior).filter(([id, checked]) => checked && valid.has(id)));
      return Object.keys(kept).length === Object.keys(prior).length ? prior : kept;
    });
  }, [availableHospitalKey]);
  // Native-stack needs the removal guard before a swipe begins. On a cold link
  // the header replaces the route with Today instead of popping the stack.
  usePreventRemove(!!preview, ({ data }) => {
    const type = data.action.type;
    const fallbackBack = type === "REPLACE" && !navigation.canGoBack();
    if (type !== "GO_BACK" && type !== "POP" && !fallbackBack) return navigation.dispatch(data.action);
    if (!busy) {
      setError("");
      setPreview(null);
    }
  });
  // If access or any summary input changes while the preview is open, close it without silently replacing it.
  useEffect(() => {
    if (!preview || busy) return;
    try {
      preview.check();
    } catch (e) {
      setError(messageFor(e));
      setPreview(null);
      return;
    }
    const live = liveState();
    if (
      preview.snapshot.key !== key ||
      preview.snapshot.queue !== pendingFingerprint(live) ||
      preview.snapshot.rows !== rowsFp ||
      preview.snapshot.selections !== selectionsFp ||
      preview.snapshot.heldServer !== !!held?.server ||
      preview.snapshot.child !== childStamp(live, childId) ||
      (preview.mode === "full" && preview.page.stats && (
        waitingEntries(live, childId, preview.page.stats, timezone) > 0 ||
        (!!statsFp && statsFp !== preview.snapshot.stats && statsFp !== preview.snapshot.baseStats)
      ))
    ) {
      setPreview(null);
      setOutcome("Preview closed because your summary data changed. Review and preview again.");
    }
  }, [preview, busy, key, accessStamp, b.state.bootstrap?.active, b.state.bootstrap?.spaces, queueFp, rowsFp, selectionsFp, held?.server, statsFp, childId, timezone]);
  useEffect(() => { setDoctorFor(null); }, [doctorKey]);

  const picked = rows ? { questions: rows.questions.filter(on), concerns: rows.concerns.filter(on), notes: [...rows.journal, ...rows.logNotes].filter(on) } : null,
    clinicPending = clinicOnly && rows?.logs.some(row => b.state.outbox.some(change => {
      const id = mutationRecordId(change);
      return id === row.id || id === row.data.event_id;
    })),
    waiting = stats ? waitingEntries(b.state, childId, stats, timezone) : 0,
    // Why the totals can't go on a page right now. A wrong total is worse than no page.
    why = problem ? "" : held?.failed && !held.offline && !held.tooLong ? "Refresh your notes before sharing." : clinicPending ? "Sync these checkup records before sharing." : held?.tooLong ? held.tooLong : clinicOnly && held?.failed ? "Connect to check the clinic records before sharing." : answer.error || held?.failed ? "Håfa can’t be reached right now, and the totals come from there. You can still share your questions and notes."
      : stats && !stats.complete ? "There are more logs in these days than a summary can add up at once, so its totals wouldn’t be right. Choose fewer days."
      : waiting === 1 ? "1 entry is still waiting to sync, so the totals would leave it out. You can share the full page once it’s synced, or your questions and notes now."
      : waiting ? `${waiting} entries are still waiting to sync, so the totals would leave them out. You can share the full page once they’ve synced, or your questions and notes now.` : "",
    ready = !problem && !why && (clinicOnly || (answer.queueCurrent && !!stats)) && !!held?.server,
    list = (items: BabyRecord[], detail: (row: BabyRecord) => string, title: (row: BabyRecord) => string) => <Grouped separatorInset={16}>
      {items.map((row) => <View key={row.id} style={{ paddingHorizontal: 16 }}>
        <Choice label={title(row) || "Untitled"} detail={detail(row)} selected={on(row)} onPress={() => flip(row)} />
        {/* Only where the entry holds more than the line above already says: words that were cut, photos and files (one still
            waiting to upload too), a diaper's color, or whose instruction it is. */}
        {(!`${title(row)}\n${detail(row)}`.includes(row.body.trim()) || !!row.data.attachment_ids?.length || waitingFiles(b.state, row).length > 0 || !!row.data.color || row.data.provenance === "clinician_instruction") && <QuietRow title="Read full entry" spokenDetail={title(row) || "Untitled"} onPress={() => router.push({ pathname: "/record/[id]", params: { id: row.id, ...(params.visit ? { fromVisit: params.visit, visitAt: params.visitAt ?? params.at } : {}) } })} />}
      </View>)}
    </Grouped>,
    nonVideoPhotoWords = (row: BabyRecord) => {
      const clean = withoutVideos(row, waitingFiles(b.state, row));
      return photoWords(clean.row, clean.waiting);
    },
    when = (row: BabyRecord) => friendlyTime(row.occurred_at, nowDate, timezone),
    herList = (items: BabyRecord[]) => list(items, (row) => `${when(row)}. ${[ownReading(row, b.units), row.body.trim().slice(0, clipped)].filter(Boolean).join(" · ")}`, (row) => row.data.label ?? kindWord(row.kind));

  function buildPage(numbers: CareStats | null, prepared: Date, hospitalLines: readonly HospitalSummaryLine[]): SummaryPage {
    return {
      stats: numbers,
      units: b.units,
      children,
      visitTitle: params.visit && !rows?.visitGone ? `${params.visitTitle || "This appointment"}${params.series === "1" ? " · Repeating visit" : ""}` : undefined,
      child,
      timezone,
      prepared,
      questions: picked!.questions,
      concerns: picked!.concerns,
      // A photo taken offline is named too, though only words go on the page; videos stay out (#1112).
      waiting: Object.fromEntries([...picked!.concerns, ...picked!.notes].map((row) => [row.id, withoutVideos(row, waitingFiles(b.state, row)).waiting ?? []])),
      // What she ticked herself goes first, so a full page never drops it for a log note.
      notes: picked!.notes,
      // The full page only: the API has them all, and this phone may not.
      logs: numbers || clinicOnly ? rows!.logs : [],
      her: (numbers || mePage) && mineOnPage ? rows!.her.filter(on) : [],
      atBirth: !!numbers,
      birth: rows!.birth,
      hospitalLines,
      partial: !held?.server,
    };
  }
  function makeSnapshot(statsHash: string, baseStatsHash = statsHash, overrides?: Partial<PreviewSnapshot>): PreviewSnapshot {
    return {
      key,
      queue: pendingFingerprint(liveState()),
      rows: rowsFp,
      selections: selectionsFp,
      baseSelections: baseSelectionsFp,
      heldServer: !!held?.server,
      child: childStamp(liveState(), childId),
      stats: statsHash,
      baseStats: baseStatsHash,
      ...overrides,
    };
  }
  function assertFresh(check: () => void, snap: PreviewSnapshot, mode: "full" | "picked", statsValue: CareStats | null, options?: { ignoreHospitalPicks?: boolean }) {
    check();
    if (blocked(snap.heldServer)) throw new SummaryStaleError("Refresh your notes before sharing.");
    const live = liveState();
    const cur = current.current;
    const selectionsChanged = options?.ignoreHospitalPicks
      ? cur.baseSelections !== snap.baseSelections
      : cur.selections !== snap.selections;
    if (
      cur.key !== snap.key ||
      checkupFingerprint(live, childId, params.visit) !== synced ||
      pendingFingerprint(live) !== snap.queue ||
      cur.rows !== snap.rows ||
      childStamp(live, childId) !== snap.child ||
      selectionsChanged ||
      cur.heldServer !== snap.heldServer
    ) {
      throw new SummaryStaleError("Nothing was shared, because your summary changed. Review and try again.");
    }
    if (mode === "full" && statsValue) {
      if (waitingEntries(live, childId, statsValue, timezone) > 0) {
        throw new SummaryStaleError("Nothing was shared, because new entries are still waiting to sync.");
      }
      if (cur.stats && cur.stats !== snap.stats && cur.stats !== snap.baseStats) {
        throw new SummaryStaleError("Nothing was shared, because your summary totals changed. Review and try again.");
      }
    }
  }
  // A co-parent's edit can reach the server before our next sync. Care
  // totals alone cannot confirm the dates or links on individual records.
  async function verifyRecords(snap: PreviewSnapshot, assertCurrent: () => void) {
    const refreshed = await summaryEntries(b.api, b.state, childId, from, to, timezone, eventId, params.visit, visitDay, child?.birth_date, checkupZone, params.detached === "1" ? null : childId);
    assertCurrent();
    if (rowsFingerprint(filterDates(refreshed), snap.heldServer) !== snap.rows) {
      // The cached rows are known to be stale even if the reload fails.
      refuseCached(b.api, readScope);
      setAttempt(count => count + 1);
      throw new SummaryStaleError("Your summary records changed. Review and try again.");
    }
  }
  // A visit can lose its child link without changing any of the notes
  // on the page. Check the subject before fitting and the revision at handoff.
  async function verifyVisit(snap: PreviewSnapshot, assertCurrent: () => void) {
    if (!params.visit || rows?.visitGone) return;
    // An offline preview may use the cache, but confirmation probes again
    // before handoff. A denial or server error never counts as offline.
    const cached = !snap.heldServer && held?.offline;
    if (!snap.heldServer && !cached) {
      throw new SummaryStaleError("Refresh the appointment notes before sharing.");
    }
    const confirming = snap.visitRevision !== undefined;
    let visit: BabyRecord | undefined;
    const beforeVisit = refusedSummaries.get(b.api);
    if (!cached || confirming) {
      try {
        visit = await b.api.record(params.visit);
      } catch (error) {
        if (!cached || !(error instanceof ApiError && error.status === 0)) throw error;
      }
    }
    const reconnected = cached && !!visit;
    if (!visit && cached) visit = liveState().records.find(row => row.id === params.visit);
    assertCurrent();
    if (!visit) throw new SummaryStaleError("Connect and reopen this appointment to verify it before sharing.");
    const member = visitMember(visit, b.owner);
    const matches = params.child
      ? (params.detached === "1" ? !visit.child_id && !visit.data.for_member : visit.child_id === params.child)
      : !visit.child_id && (visitOnly ? member !== b.owner : member === b.owner);
    if (visit.kind !== "event" || visit.id !== params.visit || !matches || (checkupZone && !visit.data.completed_test) ||
        (snap.visitRevision !== undefined && snap.visitRevision !== visit.revision) ||
        liveState().outbox.some(change => mutationRecordId(change) === params.visit)) {
      refuseCached(b.api, visitScope ?? readScope);
      throw new SummaryStaleError("This appointment changed. Reopen it and review the summary before sharing.");
    }
    if (reconnected) await verifyRecords(snap, assertCurrent);
    if (visitScope && (!cached || reconnected) && beforeVisit === refusedSummaries.get(b.api))
      beforeVisit?.delete(visitScope);
    snap.visitRevision = visit.revision;
  }
  async function share() {
    if (!rows || !picked) return;
    setBusy("full"); setError(""); setOutcome("");
    // From what's on screen: the page is built from b.state.
    const check = accessFence(liveState, b.state);
    const startStatsFp = statsFp;
    const startSnap = makeSnapshot(startStatsFp, startStatsFp);
    try {
      await verifyRecords(startSnap, () => assertFresh(check, startSnap, "full", null));
      if (params.visit) await verifyVisit(startSnap, () => assertFresh(check, startSnap, "full", null));
      const latest = clinicOnly ? null : (await answer.refresh()) || null;
      if (current.current.key !== startSnap.key) return;
      check();
      const live = liveState();
      if (
        (!clinicOnly && !latest?.complete) ||
        pendingFingerprint(live) !== startSnap.queue ||
        current.current.rows !== startSnap.rows ||
        current.current.selections !== startSnap.selections ||
        !current.current.heldServer ||
        (latest && waitingEntries(live, childId, latest, timezone) > 0)
      ) {
        setOutcome("Nothing was shared, because the totals couldn’t be confirmed just now.");
        return;
      }
      const latestStatsFp = statsFingerprint(latest);
      const snap = { ...startSnap, stats: latestStatsFp };
      const prepared = new Date();
      const page = buildPage(latest, prepared, selectedHospitalLines);
      const doctor = doctorOnPage ? pageDoctor : null;
      const assertFitFresh = () => assertFresh(check, snap, "full", latest);
      const fit = await fitOnePagePdf((level) => withDoctor(summaryHtml(page, level), doctor), lastSummaryLevel, assertFitFresh);
      assertFitFresh();
      if (!fit.fits) {
        setOutcome("This one runs past a page. Choose fewer days or untick some notes, then try again.");
        return;
      }
      setPreview({
        mode: "full",
        page,
        doctor,
        level: fit.level,
        html: fit.html,
        rendered: summaryPreview(page, doctor, fit.level),
        fileName: summaryFileName(from, to),
        check,
        snapshot: snap,
      });
    } catch (e) {
      recordFailure(e);
      if (e instanceof SummaryStaleError) setOutcome(e.message);
      else setError(messageFor(e));
    } finally { setBusy(null); }
  }
  async function sharePicked() {
    if (!rows || !picked) return;
    setBusy("picked"); setError(""); setOutcome("");
    const check = accessFence(liveState, b.state);
    const snap = makeSnapshot("");
    try {
      if (blocked(snap.heldServer) || (held?.failed && !held.offline)) throw new SummaryStaleError("Refresh your notes before sharing.");
      const prepared = new Date();
      const page = buildPage(null, prepared, selectedHospitalLines);
      const doctor = doctorOnPage ? pageDoctor : null;
      const assertFitFresh = () => assertFresh(check, snap, "picked", null);
      if (params.visit) await verifyVisit(snap, assertFitFresh);
      const fit = await fitOnePagePdf((level) => withDoctor(summaryHtml(page, level), doctor), lastSummaryLevel, assertFitFresh);
      assertFitFresh();
      if (!fit.fits) {
        setOutcome("This one runs past a page. Choose fewer days or untick some notes, then try again.");
        return;
      }
      setPreview({
        mode: "picked",
        page,
        doctor,
        level: fit.level,
        html: fit.html,
        rendered: summaryPreview(page, doctor, fit.level),
        fileName: summaryFileName(from, to, "questions-and-notes"),
        check,
        snapshot: snap,
      });
    } catch (e) {
      recordFailure(e);
      if (e instanceof SummaryStaleError) setOutcome(e.message);
      else setError(messageFor(e));
    } finally { setBusy(null); }
  }
  async function toggleHospitalInPreview(id: string) {
    if (!preview || !rows || !picked || busy) return;
    const nextPicks = { ...hospitalPicks, [id]: !hospitalPicks[id] };
    const nextSelected = availableHospitalLines.filter((line) => !!nextPicks[line.id]);
    const nextSelectionsFp = JSON.stringify({ base: baseSelectionsFp, hospitalPicks: stablePicks(nextPicks) });
    setBusy(preview.mode); setError(""); setOutcome("");
    try {
      const assertRefitFresh = () => assertFresh(preview.check, preview.snapshot, preview.mode, preview.page.stats, { ignoreHospitalPicks: true });
      assertRefitFresh();
      const nextPage = buildPage(preview.page.stats, preview.page.prepared, nextSelected);
      const fit = await fitOnePagePdf((level) => withDoctor(summaryHtml(nextPage, level), preview.doctor), lastSummaryLevel, assertRefitFresh);
      assertRefitFresh();
      if (!fit.fits) {
        setOutcome("Adding that line runs past a page, so it wasn’t added.");
        return;
      }
      setHospitalPicks(nextPicks);
      setPreview({
        ...preview,
        page: nextPage,
        level: fit.level,
        html: fit.html,
        rendered: summaryPreview(nextPage, preview.doctor, fit.level),
        snapshot: { ...preview.snapshot, selections: nextSelectionsFp },
      });
    } catch (e) {
      if (e instanceof SummaryStaleError) {
        setPreview(null);
        setOutcome(e.message);
      } else {
        setError(messageFor(e));
        setPreview(null);
      }
    } finally { setBusy(null); }
  }
  async function confirmShare() {
    if (!preview || !rows || !picked) return;
    setBusy(preview.mode); setError(""); setOutcome("");
    try {
      const assertConfirmFresh = () => assertFresh(preview.check, preview.snapshot, preview.mode, preview.page.stats);
      assertConfirmFresh();
      if (preview.mode === "full" || preview.snapshot.heldServer) await verifyRecords(preview.snapshot, assertConfirmFresh);
      else if (!params.visit) {
        // Standalone summaries can reconnect before the next sync. A failed
        // authorization check must never be treated as a connectivity loss.
        try {
          await verifyRecords(preview.snapshot, assertConfirmFresh);
        } catch (error) {
          if (!held?.offline || !(error instanceof ApiError && error.status === 0)) throw error;
          assertConfirmFresh();
        }
      }
      if (params.visit) await verifyVisit(preview.snapshot, assertConfirmFresh);
      const result = await shareOnePagePdf(preview.html, b.owner, preview.fileName, assertConfirmFresh);
      setPreview(null);
      if (!result.fits) {
        setOutcome("This one runs past a page, so it wasn’t shared. Choose fewer days or untick some notes, then share again.");
        return;
      }
      setHospitalPicks({});
      if (summaryShortened(preview.level)) setOutcome("Some notes were shortened or left out to fit one page. The page says how many.");
    } catch (e) {
      recordFailure(e);
      setPreview(null);
      if (e instanceof SummaryStaleError) setOutcome(e.message);
      else setError(messageFor(e));
    } finally {
      setBusy(null);
    }
  }
  async function retry() {
    setRetrying(true); setError("");
    try {
      await b.sync().catch(() => undefined);
      if (current.current.key !== key) return;
      await current.current.refresh();
      setAttempt((count) => count + 1);
    } finally { setRetrying(false); }
  }
  const { fontScale } = useWindowDimensions(),
    hasPickedContent = !!picked && (picked.questions.length > 0 || picked.concerns.length > 0 || picked.notes.length > 0 || selectedHospitalLines.length > 0 || (mePage && !!rows?.her.some(on))),
    previewOpen = !!(preview && rows && picked),
    hospitalChoices = availableHospitalLines.length > 0 ? <Section title="Hospital visits & checks">
      <Copy kind="small" tone="muted">Starts unchecked for every export. Only lines you tick appear in the preview and PDF.</Copy>
      <Grouped separatorInset={16}>
        {availableHospitalLines.map((line) => <View key={line.id} style={{ paddingHorizontal: 16 }}>
          <Choice label={line.text} selected={!!hospitalPicks[line.id]} disabled={!!busy} onPress={() => {
            if (busy) return;
            if (previewOpen) void toggleHospitalInPreview(line.id);
            else flipHospital(line.id);
          }} />
        </View>)}
      </Grouped>
    </Section> : null,
    previewButtons = previewOpen ? <View style={{ gap: 8 }}>
      {!!outcome && <Notice>{outcome}</Notice>}
      {!!error && <Notice error>{error}</Notice>}
      <Button title="Confirm & share PDF" busy={!!busy} disabled={!!busy || (preview.mode === "picked" && !hasPickedContent)} onPress={() => void confirmShare()} />
      <Button secondary title="Back to edit" disabled={!!busy} onPress={() => { setError(""); setPreview(null); }} />
    </View> : null,
    editButtons = <View style={{ gap: 8 }}>
      {/* Beside the button, since she may have scrolled a long way down to reach it. */}
      {!!outcome && <Notice>{outcome}</Notice>}
      {!!error && <Notice error>{error}</Notice>}
      {!visitOnly && !mePage && <Button title="Preview" busy={busy === "full"} disabled={!ready || !!busy} onPress={() => void share()} />}
      {!clinicOnly && <Button secondary title="Share questions and notes" busy={busy === "picked"} disabled={!hasPickedContent || !!busy} onPress={() => void sharePicked()} />}
    </View>,
    activeButtons = previewOpen ? previewButtons : editButtons;

  if (unavailable) return <Screen title="Doctor summary" back><Notice>This summary is no longer available.</Notice></Screen>;

  // At large text a docked pair of buttons takes half the screen, so they go at the end of the page.
  // The preview takes this page's place as a page of its own, so it opens at its top: from wherever Preview was tapped,
  // its heading and dates were scrolled past.
  return <Screen key={previewOpen ? "preview" : "summary"} title={previewOpen ? "Preview summary" : "Doctor summary"} back footerBelow footer={fontScale < 1.5 ? activeButtons : undefined}>
    <Stack.Screen options={headerActions(<CareActions />)} />
    {previewOpen ? <>
      <Copy kind="small" tone="muted">Check the exact text before sharing. Nothing is sent until you tap Confirm &amp; share PDF.</Copy>
      {summaryShortened(preview.level) && <Notice>Some notes were shortened or left out to fit one page. The preview below shows the exact page.</Notice>}
      {hospitalChoices}
      <Section title="Exact preview">
        <Card>
          <Copy kind="label">{preview.rendered.heading}</Copy>
          {preview.rendered.meta.map((line, index) => <Copy key={`meta-${index}`} kind="small" tone="muted">{line}</Copy>)}
          {preview.rendered.sections.map((section) => <View key={section.title} style={{ gap: 4, marginTop: 8 }}>
            <Copy kind="label">{section.title}</Copy>
            {section.lines.map((line, index) => <Copy key={`${section.title}-${index}`} kind="small">{line}</Copy>)}
          </View>)}
          <Copy kind="small" tone="muted">{preview.rendered.footer}</Copy>
        </Card>
      </Section>
    </> : <>
      {visitOnly && <Copy kind="small" tone="muted">Only shared questions and notes linked to this visit.</Copy>}
      {rows?.visitGone && <Notice>This checkup is no longer available. The summary uses your selected dates.</Notice>}
      {!!params.visit && !rows?.visitGone && <Copy kind="label">{`For ${params.visitTitle || "this appointment"}`}</Copy>}
      {!visitOnly && (children.length > 1 || offerMine) && <Chips scroll label="Whose summary" value={mePage ? herOwn : childId ?? ""} onChange={(id) => {
        setChild(id || null);
        if (!route.visit && id) router.setParams({ child: id });
      }}
        options={[...children.map((one) => ({ label: assignmentLabel(one, b.state.bootstrap!), value: one.id })), ...(offerMine ? [{ label: "Me", value: herOwn }] : [])]} />}
      {mePage && <Copy kind="small" tone="muted">Your own logs, questions and notes with no child. Each child’s totals are on their own page.</Copy>}
      <Chips scroll label="Summary range" value={selectedRange} onChange={(value) => {
        if (value === "week" || value === "birth") setRange(value);
        else setRange(dates);
      }} options={[
        { label: "Last 7 days", value: "week" },
        ...(sinceBirth ? [{ label: "Since birth", value: "birth" }] : []),
        { label: "Custom", value: "custom" },
      ]} />
      {selectedRange === "custom" ? <View style={{ gap: 8 }}>
        <DateField dateOnly label="From" value={from} onChange={(from) => setRange({ from, to })} />
        <DateField dateOnly label="To" value={to} onChange={(to) => setRange({ from, to })} />
      </View> : <Copy numeric kind="small" tone="muted">{`${rangeLabel(from)} to ${rangeLabel(to)}`}</Copy>}
      {!!problem && <Notice>{problem}</Notice>}
      {!!why && <>
        <Notice>{why}</Notice>
        {waiting > 0 && <SyncStatus />}
        <Button secondary title="Try again" busy={retrying} onPress={() => void retry()} />
      </>}
      {mePage || visitOnly ? null : ready && clinicOnly ? <Notice>Only completed checkup records are included. These dates haven’t started in your time zone, so there are no care totals yet.</Notice> : ready && stats ? <Section title="Totals">
        <Card>
          <Copy numeric>{`Feeds: ${stats.feeding.count}`}</Copy>
          {!!bottlesLine(stats) && <Copy numeric>{bottlesLine(stats)}</Copy>}
          {!!stats.spit_ups?.count && <Copy numeric>{spitUpCountsLine(stats.spit_ups)}</Copy>}
          <Copy numeric>{`Diapers: ${stats.diapers.pee} pee · ${stats.diapers.poo} poo · ${stats.diapers.dry} dry`}</Copy>
          {stats.sleep.total_minutes > 0 && <Copy numeric>{`Sleep: ${duration(stats.sleep.total_minutes)}`}</Copy>}
          {stats.contractions.count > 0 && <Copy numeric>{`Contractions: ${stats.contractions.count}`}</Copy>}
          {stats.kicks.sessions > 0 && <Copy numeric>{`Kick counts: ${stats.kicks.sessions} sessions · ${stats.kicks.movements} movements`}</Copy>}
          {checkupTotals(stats).map(({ label, value }) => <Copy numeric key={label}>{`${label}: ${value}`}</Copy>)}
        </Card>
        {/* The same line as the page: CDC's figures beside, never against, this baby's. Its source is plain text too, with no accent or icon, and still opens the page. */}
        {newbornReferenceShown(child, stats) && <>
          <Copy numeric kind="small">{newbornReferenceLine}</Copy>
          <PressTarget accessibilityRole="link" accessibilityLabel={`Source: ${newbornReferenceSource}`} accessibilityHint="Opens the original page" style={{ minHeight: 44, justifyContent: "center" }}
            onPress={() => void Linking.openURL(newbornReferenceUrl).catch(() => undefined)}>
            <Copy kind="small" tone="muted">{`Source: ${newbornReferenceSource}`}</Copy>
          </PressTarget>
        </>}
      </Section> : !problem && !why && <Copy kind="small" tone="muted">Adding up your logs…</Copy>}
      {child && !mineOnPage && <Copy kind="small" tone="muted">{`Only ${children.length > 1 ? assignmentLabel(child, b.state.bootstrap!) : child.name}’s entries. Other children’s, ones with no child, Just me entries and your own logs stay off this page.`}</Copy>}
      {/* Once what's above it has settled: under "Adding up your logs…" the totals would push it down as she taps (UI-07). */}
      {!!pageDoctor && (mePage || visitOnly || ready || !!problem || !!why) && <Choice label={`Put ${contactWords(pageDoctor)} at the top of the page`} selected={doctorOnPage} disabled={!!busy} onPress={() => { if (!busy) setDoctorFor(doctorOnPage ? null : doctorKey); }} />}
      {ready && clinicOnly && rows && <Copy>{logCounts(rows.logs)}</Copy>}
      {!!rows && !clinicOnly && <>
        <Section title={params.visit ? otherQuestions ? "Saved questions" : params.series === "1" ? "Questions for this repeating visit" : "Questions for this visit" : "Questions for the doctor"}>
          {!visitOnly && !!params.visit && <Choice label="Show other saved questions" detail="Other questions start unticked." selected={otherQuestions} onPress={() => setOtherQuestions((shown) => !shown)} />}
          {rows.questions.length ? list(rows.questions, (row) => [row.child_id ? `For ${((one) => one ? assignmentLabel(one, b.state.bootstrap!) : "baby")(children.find((one) => one.id === row.child_id))}` : "General", params.visit && row.data.event_id !== params.visit && (row.data.event_id ? "Another visit" : "No visit"), summaryWords(row).detail].filter(Boolean).join(" · "), (row) => summaryWords(row).title) : <Copy kind="small" tone="muted">No questions saved yet.</Copy>}
        </Section>
        {rows.concerns.length > 0 && <Section title="Health concerns">
          <Copy kind="small" tone="muted">Listed as words and dates. Photos and files stay in the app.</Copy>
          {list(rows.concerns, (row) => [when(row), privateRow(row) ? "Just me" : "", nonVideoPhotoWords(row), summaryWords(row).detail].filter(Boolean).join(". "), concernTitle)}
        </Section>}
        {rows.logNotes.length > 0 && <Section title="Notes on your logs">
          {list(rows.logNotes, (row) => `${when(row)}. ${[row.kind === "diaper" && diaperTexture(row.data), row.kind === "spit_up" && spitUpFlags(row.data), nonVideoPhotoWords(row), row.body.trim().slice(0, clipped)].filter(Boolean).join(" · ")}`, (row) => row.kind === "spit_up" ? spitUpLabel(row.data) : row.data.label ?? kindWord(row.kind))}
        </Section>}
        {hospitalChoices}
        {ready && (rows.logs.length > 0 || !!atBirthWords(child, rows.logs, timezone, rows.birth)) && <Section title="Also on the page">
          <Copy numeric kind="small" tone="muted">{[atBirthWords(child, rows.logs, timezone, rows.birth), logCounts(rows.logs)].filter(Boolean).join(" · ").replace(/^[a-z]/, (first) => first.toUpperCase())}</Copy>
        </Section>}
        {mineOnPage && rows.her.length > 0 && <Section title="Your own logs">
          <Copy kind="small" tone="muted">As you typed them. Untick any you’d rather leave off.</Copy>
          {herList(rows.her)}
        </Section>}
        <Section title="Your journal">
          <Copy kind="small" tone="muted">{!mineOnPage ? "Only what you tick goes on the page." : "Only what you tick goes on the page. Entries only you can see (marked Just me) start unticked, so they stay off unless you tick them."}</Copy>
          {rows.journal.length ? list(rows.journal, (row) => [when(row), row.space_id && row.space_id !== b.state.bootstrap!.personal_space_id ? "Family" : "Just me", summaryWords(row).detail].filter(Boolean).join(". "), (row) => summaryWords(row).title) : <Copy kind="small" tone="muted">Nothing in these dates.</Copy>}
        </Section>
      </>}
      {/* What the page is made from, a tap away: every log to search, and the visits, the pregnancy's too. Not on the preview. */}
      <View>
        <QuietRow title="Care logs" detail="Search every feed, diaper and sleep" onPress={() => router.push({ ...careLogs, params: { ...careLogs.params, child: childId ?? undefined } })} />
        <QuietRow title="Well visits & shots" detail="Past visits, including pregnancy" onPress={() => router.push({ pathname: "/well-visits", params: childId ? { child: childId } : {} })} />
      </View>
    </>}
    {fontScale >= 1.5 && activeButtons}
  </Screen>;
}
