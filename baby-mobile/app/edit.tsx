import { SpitUpFeedHistory, SpitUpFields, SpitUpGuidance, SpitUpHistoryError, type SpitUpHistory, type SpitUpRead } from "../components/spit-up";
import { spitUpAlert } from "../lib/spit-up-alert";
import { undoneHere } from "../lib/undone-here";
import { stoolCall } from "../lib/doctor-line";
import { StoolLine } from "../components/doctor-line";
import { savedInEditor } from "../lib/ask-changes";
import { feedsBeforeSpitUp, spitUpCall, spitUpFlags, validSpitUpTime, type SpitUpCall } from "../lib/spit-up";
import { FeedTiming, onMinute } from "../components/feed-timing";
import { feedInterval, prepareFeed, timingForEdit } from "../lib/feed-timing";
import { PhotoPreview } from "../components/photo-preview";
import { SavedThumb } from "../components/saved-thumb";
import { snapshotVisit, pregnancyForVisit, visitHasWeeks } from "../lib/prenatal";
import { useSaveBeforeReload } from "../lib/offline-account";
import { useEffect, useMemo, useRef, useState } from "react";
import { AccessibilityInfo, Alert, AppState, Platform, View } from "react-native";
import { Image } from "expo-image";
import { router, Stack, useLocalSearchParams, useNavigation } from "expo-router";
import * as Crypto from "expo-crypto";
import * as DocumentPicker from "expo-document-picker";
import * as ImagePicker from "expo-image-picker";
import { useBaby } from "@/lib/context";
import { kindWord, messageFor, type BabyRecord, type Bootstrap, type Child, type DeviceState, type EditorDraft, type Kind, type LocalFile, type Mutation, type RecordData } from "@/lib/models";
import { currentListRows, readAccessKey, readStillFits, observeRemovals, removedFrom } from "../lib/changes";
import { replaceRecord, addMutation, baseOf, holdPhotoBatch, heldUntil, withoutChain, inheritedFiles, pendingRecords, queueRemovedUploads, settledDraft, withoutBottle } from "@/lib/outbox";
import { dropTemporary, fileDigest, freeBytes, preserveFile, removeLocal, sendablePhoto } from "@/lib/files";
import { rememberPickedAsset, uploadAsset, uploadDigest } from "../lib/upload-digests";
import { requestReminders } from "@/lib/reminders";
import { Button, Card, Chips, Choice, Copy, FilterChips, Field, Loading, Notice, Screen, Section, useToast } from "@/components/ui";
import { CareActions, headerActions } from "@/components/tab-stack";
import { ContractionNotes } from "../components/contraction-notes";
import { DateField } from "@/components/date-field";
import { EventFields } from "@/components/event-fields";
import { QuestionVisit } from "@/components/visit-sections";
import { doctorVisit, eventWrite, movesAwayFromDateChanges, newEvent, occurrenceAt, occurrenceDraft, onNewDay, quickEvent, seriesFull, splitEvent, startsBeforeSplit, dayName } from "@/lib/events";
import { nextVisitDraft, parentsVisit, parentsVisitLine, visitDayOf, visitMember, withFittingVisit, withFollowedVisit, withVisitLink } from "@/lib/visits";
import { dayKey, keyDate, realPastDay, recordDay, zoneParts, zonedInstant } from "@/lib/tracker";
import { profileToday } from "@/lib/timing";
import { sendsCareDetails, seriesLimitMessage } from "../lib/api";
import { careSummary, colorWords, contentWords, defaultChild, diaperWords, friendlyTime, hasPoo, isCare, textureNoteLimit, textureOptions, withDiaperTexture } from "@/lib/care-format";
import { earlierBottles, othersBottle } from "../lib/bottle-leftover";
import { nextFeed } from "@/lib/care-glance";
import { holdLonger, releaseEnd, undoSaved, undoSetEnd, withNewEnd } from "@/lib/quick-care";
import { releaseRemoval } from "../lib/album";
import { undoGrace, undoShown, undoWindow } from "../lib/running-feed";
import { CollectionSources } from "@/components/collection-sources";
import { discardable, keepDraft } from "../lib/draft-content";
import { sharedDetail, writingWhere } from "../lib/writing-places";
import { ensureAiConsent } from "../lib/ai-consent";
import { staysWithBaby } from "../lib/well-visits";
import { dataFrom, formFrom, logTitle, moreKinds, type LogForm } from "../lib/more-logs";
import { trackerFor, type Tracker } from "../lib/trackers";
import { bottlePhotos, isConcern } from "../lib/concerns";
import { caregiverChoice, isMoment, offersCaregivers } from "../lib/moments";
import { canChangeToday, notShared, roomOnToday, sharesToday, todayFull } from "../lib/today-photos";
import { useShowOnToday } from "../lib/use-today-photos";
import { acceptableDay, milestoneInstant } from "../lib/milestones";
import { paperTooBig, withoutTakenOff } from "../lib/visit-papers";
import { LogFields } from "../components/log-fields";
import { olderChild } from "../lib/child-home";
import { measurementDay } from "../lib/growth-chart";
import { useVisitInfo } from "../lib/visit-titles";
import { isGoingHome } from "../lib/birth-sync";
import { ComposerOpening, JournalComposer, Row, RowLine, SwitchRow, rowChipLimit } from "../components/journal-composer";
import { doorFor, firstHeld, firstProblem, firstsWhere, modeSlot, noFirstReason, photoLimit, placedAtSave, savedShape, settleKind, startingAbout, type EntryMode } from "../lib/entry-shape";
import { firstWords, noTitle, repeatsBody } from "../lib/journal-title";
import { tooLong, titleLimit } from "../lib/text-limits";
import { canChangeBaby, everyBaby, addsDiaperPhotos, babiesFor, babyLabel, caregiverKeeps, spaceForNew, choiceFor, familySpaces, fittingChild, generationOf, spaceOf, spacesLive, stampedDraft, visibilityWord } from "../lib/spaces";
import { assignChoices, assignmentLabel, assigning, assignStillFits, confirmAssign } from "../lib/unassigned";
import { doseNear } from "../lib/medicine-checks";
import { anotherDose } from "../components/another-dose";
import { holdsSpace } from "../lib/family-access";
import { useOpenJournal } from "../lib/use-open-journal";
import { birthPhotoInstant, onCorrectedBirth } from "../lib/birth";
import { openSelection } from "../lib/photo-selection";
import { preparedTogether, roomOnPhone, splitPhotoDraft } from "../lib/photo-batch";
import { chooseVideo, offersVideo } from "../lib/video-upload";
import { VideoUploadStatus, videoQuality } from "../components/video-upload-status";
import { screensToLeave, useDeleteEntry } from "../components/delete-entry";
import { matchesTest, testDraft, testTarget, testTimeProblem, testWords } from "../lib/test-log";
import { chosenEnd, contractionEndProblem, endFollowsStops, endSettable, secondsWords, startLocked, timedStartProblem, timerSetTimes, withTimerEnd } from "../lib/contractions";
function fresh(kind: Kind, child: string | null, prefill: RecordData = {}): EditorDraft {
  return {
    id: Crypto.randomUUID(),
    kind,
    title: "",
    body: "",
    child_id: child,
    occurred_at: new Date().toISOString(),
    files: [],
    data:
      kind === "feeding"
        ? { method: "breast", side: "both", ...prefill }
        : kind === "diaper"
          ? { type: "wet" }
          : kind === "routine"
            ? { routine_type: "checklist", items: [], enabled: false, repeat: "none" }
            : kind === "source"
              ? { topics: [], status: "saved" }
              : kind === "collection"
                ? { record_ids: [] }
                : kind === "journal"
                  ? prefill
                  : {},
  };
}
/** An untitled question is listed by its first words. A journal entry has no title stored, and a source's placeholder stays for a processed title. */
const firstLine = (d: EditorDraft) => (d.kind === "question" ? firstWords(d.body) : "");
/** The Undo showing for a timed contraction's new end. Opening Edit on that entry again sends the end, and this goes. */
let endUndo: { recordId: string; dismiss: () => void } | undefined;
function diaperStillFits(boot: Bootstrap | undefined, d: EditorDraft, child?: string) {
  if (!boot || !child || child !== d.child_id || !boot.children.some(c => c.id === child)) return false;
  const space = spaceForNew({ bootstrap: boot }, d);
  return d.space_id === space && (d.generation === undefined || d.generation === generationOf(boot, space)) &&
    (!d.files.length || addsDiaperPhotos(boot, space));
}

export default function Edit() {
  const params = useLocalSearchParams<{ kind?: Kind; id?: string; draft?: string; day?: string; scope?: "one" | "future"; at?: string; from?: string; child?: string; startFor?: string; concern?: string; moment?: string; photo?: string; born?: string; today?: string; mode?: EntryMode; category?: string; done?: string; assign?: string; details?: string; when?: string; milestoneForm?: string; feed?: string }>(),
    b = useBaby(),
    toast = useToast(),
    openJournal = useOpenJournal(),
    showOnToday = useShowOnToday(),
    // Fixed for this route, so a draft that Save or Discard clears from an old slot doesn't send the page to another.
    door = useMemo(() => doorFor(params, b.state.drafts), [JSON.stringify(params)]),
    openedSlot = door.slot;
  // A Photo or a Note reopened from Journal's drafts comes with only its slot, and opens as the mode it was kept in.
  const entryMode = door.mode;
  const childBooking = openedSlot.startsWith("new:visit:") ? params.startFor : undefined;
  // A diaper from a quick log's Add photo & details: for the baby and time she chose there, saved once from here.
  const diaperDetails = !!door.details, milestoneForm = !!door.milestoneForm;
  // Write or Create from a page showing every baby (#1206): a new entry is for no baby in particular until she chooses one.
  const startsForAll = !params.child && params.startFor === everyBaby;
  const [draft, setDraft] = useState<EditorDraft | null>(null),
    [error, setError] = useState(""),
    [readOnlyDraft, setReadOnlyDraft] = useState<"private" | "unverified" | "changed">(),
    staleAssignment = useRef<EditorDraft | undefined>(undefined),
    staleTest = useRef<EditorDraft | undefined>(undefined),
    // Said where she chose the baby, which can be the details sheet over the page.
    [babyNotice, setBabyNotice] = useState(""),
    [busy, setBusy] = useState(false),
    [saved, setSaved] = useState(false),
    [item, setItem] = useState(""),
    [showDetails, setShowDetails] = useState(!!params.id || diaperDetails),
    // One she left unfinished opens as she left it, its own time and all, and says so.
    [keptNotice, setKeptNotice] = useState(""),
    // Photos being made ready from one big pick: how many are done, of how many.
    [preparing, setPreparing] = useState<{ done: number; total: number } | null>(null),
    [preparingVideo, setPreparingVideo] = useState(false);
  const spitUp = draft?.kind === "spit_up";
  const [missingAmount, setMissingAmount] = useState(0);
  const autoFeed = useRef<string | null>(null), spitUpRead = useRef<SpitUpRead | null>(null);
  const latest = useRef<EditorDraft | null>(null),
    // Where this draft is kept. A new concern's moves with its baby (`chooseBaby`), so it's a ref, not the route's.
    slotRef = useRef(openedSlot),
    loaded = useRef(false),
    logFormProblem = useRef(""),
    // Which tracker this entry is stays as it opened, so typing someone else's label can't swap the fields mid-word.
    openedAs = useRef<{ id: string; tracker?: Tracker } | null>(null),
    // A saved entry as it opened: read, or kept as a draft. What she changes on the page never changes whose it is (Dec 10).
    [fetched, setFetched] = useState<BabyRecord>(),
    openedEntry = useRef<(EditorDraft & Partial<Pick<BabyRecord, "created_by" | "parents_visit">>) | BabyRecord | undefined>(undefined),
    retired = useRef(false),
    restored = useRef(false),
    hideTitle = useRef(false),
    // She tapped Shared or Just me herself, so changing the baby never changes it for her.
    sharingChosen = useRef(false),
    working = useRef(false),
    changed = useRef(false),
    // The page has gone, so a big pick stops making photos ready: what's on the draft by then stays.
    gone = useRef(false);
  const closePicker = useRef<(() => Promise<void>) | null>(null);
  useEffect(() => {
    gone.current = false;
    return () => {
      gone.current = true;
      // An iCloud export may still be waiting when another editor opens.
      void Promise.resolve(closePicker.current?.()).catch(() => undefined);
      closePicker.current = null;
    };
  }, []);
  // Every new Photo can span entries, including one opened from Photos & papers.
  const batching = entryMode === "photo";
  /**
   * Who can see a new entry, settled once and kept on the draft (#989), so what the page shows is what Save sends, whatever
   * a later bootstrap says about where her entries start. It's read the way Save reads it: a place the draft was already
   * kept with (one from before the family stays private) and a choice already stored on it come first.
   */
  function settledChoice(d: EditorDraft): EditorDraft {
    if (d.existing || d.shared !== undefined) return d;
    const state = b.latest ? b.latest() : b.state, kept = state.drafts[slotRef.current], ours = !!kept && !kept.existing && kept.id === d.id;
    if (ours && kept.shared !== undefined) return { ...d, shared: kept.shared };
    const choice = choiceFor(state.bootstrap ?? b.state.bootstrap!, ours && kept.space_id ? { ...d, space_id: kept.space_id, generation: kept.generation } : d);
    return choice ? { ...d, shared: choice.shared } : d;
  }
  // Photos can't open over a page still sliding in: iOS drops the picker and it never answers, so Save would spin for good
  // (#989). Add's Photo waits for this page to arrive, or a moment more if the transition doesn't say.
  const navigation = useNavigation(), arrived = useRef<Promise<void> | null>(null);
  useEffect(() => {
    if (!params.photo && entryMode !== "photo") return;
    let stop = () => {};
    arrived.current = new Promise((done) => {
      const timer = setTimeout(done, 1200);
      const off = navigation.addListener("transitionEnd" as never, () => { clearTimeout(timer); done(); });
      stop = () => { clearTimeout(timer); off(); };
    });
    return stop;
  }, []);
  /**
   * Once it's deleted, the draft goes with it, and so does the editor, and the entry's own page if it's under it. The
   * draft is let go first, as far as it can be, so nothing reopens the deleted entry.
   */
  async function leaveDeleted() {
    const id = latest.current?.id ?? draft?.id ?? params.id!;
    retired.current = true;
    latest.current = null;
    await b.saveDraft(slotRef.current, null).catch(() => undefined);
    const count = screensToLeave(navigation.getState?.(), id);
    if (count > 1 && router.canDismiss()) router.dismiss(count);
    else router.back();
  }
  // A saved entry's own, however it was opened: from its page, or as a draft reopened from Journal or Library. One that
  // couldn't open (a partial copy, offline) can still be deleted from here, as its menu could.
  const deleteEntry = useDeleteEntry(draft?.existing ? draft.id : !draft && error ? params.id : undefined,
      params.at ?? draft?.event_edit?.original_start, () => void leaveDeleted(), { run, busy: () => working.current }),
    deleteButton = deleteEntry && <>
      <Button variant="delete" icon="trash-outline" title={deleteEntry.title} disabled={busy} onPress={deleteEntry.ask} />
      {deleteEntry.sheet}
    </>;
  /** A journal entry opened and left as it was is no unfinished draft. Nor is Add → Visit's, whose name comes filled in. */
  const keeps = (d: EditorDraft) => (keepDraft(d, changed.current || ((diaperDetails || d.kind === "spit_up") && restored.current)) || (!!door.test && !d.existing && testWords(d))) && (d.kind !== "journal" || !d.existing || changed.current || restored.current) &&
    (!(slotRef.current === "new:visit" || slotRef.current.startsWith("new:visit:")) || changed.current || restored.current);
  /**
   * Keeps what she has on the page, or lets its slot go when there's nothing worth keeping. Letting go only ever takes this
   * page's own draft: another, kept there by an editor before this one, stays for her to come back to (#1206).
   */
  const keepOrLet = (d: EditorDraft) => diaperDetails && !diaperStillFits((b.latest?.() ?? b.state).bootstrap, d, params.child)
    ? Promise.resolve() : keeps(d) ? b.saveDraft(slotRef.current, d)
    : b.saveDraft(slotRef.current, null, () => { const held = (b.latest?.() ?? b.state).drafts[slotRef.current]; return !held || held.id === d.id; });
  useEffect(() => {
    let active = true, stopObserving: (() => void) | undefined;
    setFetched(undefined);
    /** Waits for every save queued so far, those queued meanwhile too. True: this page closed, or the account changed, first. */
    const caughtUp = async () => {
      let tail = b.pendingWrites?.();
      while (tail) {
        await tail.catch(() => undefined);
        if (!active || !b.current()) return true;
        const next = b.pendingWrites();
        if (next === tail) break;
        tail = next;
      }
      return !active || !b.current();
    };
    void (async () => {
      try {
        // A new end still held for this entry goes now, and its Undo with it: what she edits here builds on that end. If it
        // can't be sent, Edit doesn't open, since an Undo of it would leave the draft built on an end that never was.
        if (params.id && (await releaseEnd(b, params.id)) && endUndo?.recordId === params.id) { endUndo.dismiss(); endUndo = undefined; }
        // Photos taken off it in the album go now too, so her edit can't be built on a removal Undo would take back.
        if (params.id) await releaseRemoval(b, params.id);
        if (!active) return;
        // An editor just left can still be keeping what she typed, in this very slot: Write from one baby's page, Back, then
        // Write from another's opens the same new draft (#1206). What's here is read once every earlier save has landed, so
        // it opens with her words, and leaving it untouched never clears them.
        if (await caughtUp()) return;
        setReadOnlyDraft(undefined);
        staleAssignment.current = undefined;
        slotRef.current = openedSlot;
        const openingDraft = (b.latest?.() ?? b.state).drafts[openedSlot];
        // A previous editor can finish saving while we verify the original.
        // Never start autosave with a superseded or discarded draft.
        const draftChanged = () => {
          const current = (b.latest?.() ?? b.state).drafts[openedSlot];
          if (current === openingDraft || JSON.stringify(current) === JSON.stringify(openingDraft)) return false;
          setReadOnlyDraft("changed");
          return true;
        };
        let d = openingDraft && settledDraft(openingDraft, b.state);
        restored.current = !!d;
        const recordId = params.id ?? (d?.existing ? d.id : undefined);
        const cached = recordId ? b.records.find(r => r.id === recordId) : undefined;
        if (d?.data.private_recovery || cached?.data.private_recovery) {
          staleAssignment.current = openingDraft;
          setReadOnlyDraft("private");
          return;
        }
        // Older drafts can lack the recovery marker. The Journal link only
        // supplies a draft key, so check its original before enabling edits.
        if (d?.existing && d.kind === "journal" && !cached && !params.assign) {
          const original = b.online === false ? undefined : await b.api.record(d.id).catch(() => undefined);
          if (!active || !b.current() || draftChanged()) return;
          if (!original || original.id !== d.id || original.data.private_recovery) {
            staleAssignment.current = openingDraft;
            setReadOnlyDraft(original?.data.private_recovery ? "private" : "unverified");
            return;
          }
        }
        if ((!d || params.assign) && params.id) {
          let row = cached;
          if (!row || row.cache_partial) {
            const start = b.state, removed = new Set<string>(), personal = start.bootstrap?.personal_space_id;
            if (!row && !params.assign) {
              stopObserving = observeRemovals(b.api, params.id, space => {
                removed.add(space);
                setFetched(known => known && (known.space_id ?? personal) === space ? undefined : known);
              });
            }
            const fresh = await b.api.record(params.id);
            if (!active || !b.current() || draftChanged()) return;
            if (fresh.data.private_recovery) {
              staleAssignment.current = openingDraft;
              setReadOnlyDraft("private");
              return;
            }
            if (params.assign) {
              // A direct link may predate the cache. Keep the original for the same
              // revision check as a paged entry, even when restoring a draft.
              await b.commit(state => {
                const boot = state.bootstrap;
                // Solo responses omit both space fields. Never infer a missing
                // stamp when the account has spaces.
                const solo = !spacesLive(boot) && fresh.space_id == null && fresh.generation == null;
                if (!active || !b.current() || !boot || fresh.id !== params.id || fresh.child_id ||
                    boot.personal_space_id !== start.bootstrap?.personal_space_id || boot.generation !== start.bootstrap?.generation ||
                    !readStillFits(state, start.bootstrap ?? {}, readAccessKey(start.bootstrap), start.changes?.access) ||
                    !canChangeBaby(boot, fresh) || (!solo && (!fresh.space_id || generationOf(boot, fresh.space_id) !== fresh.generation)) ||
                    state.removalHistoryVersion !== start.removalHistoryVersion || removedFrom(state, spaceOf(fresh, boot.personal_space_id), fresh.id) ||
                    currentListRows(state, [fresh], start.laborArrivalVersion)[0] !== fresh ||
                    state.outbox.some(m => (m.type === "delete" || m.type === "save") && m.record.id === fresh.id))
                  throw Error("This entry or your access changed. Reopen No child assigned.");
                return { ...state, records: replaceRecord(state.records, fresh) };
              });
              if (!active || !b.current() || draftChanged()) return;
            }
            if (!row && !params.assign && !removed.has(fresh.space_id ?? personal ?? "")) setFetched(fresh);
            row = fresh;
          }
          if (params.assign && d && d.id === row.id && d.revision !== row.revision) {
            staleAssignment.current = openingDraft;
            retired.current = true;
            setError("This entry changed since the draft was saved. Discard the draft and reopen the entry to use the latest version.");
            return;
          }
          if (params.assign && (row.child_id || (d && d.id !== row.id)))
            throw Error("This entry changed. Reopen No child assigned.");
          openedEntry.current = row;
          d ??= { ...row, files: inheritedFiles(b.state, row.id), existing: true, base: baseOf(b.state, row.id),
            ...(params.scope && params.at ? occurrenceDraft(row, params.at, params.scope) : {}) };
        }
        if (d?.existing && !openedEntry.current) openedEntry.current = d;
        // Add from a day means that day, even over a draft left from another.
        if (d && params.kind === "event" && params.day && !d.existing) d = onNewDay(d, params.day);
        // Add from a day that shows one baby means that baby, whichever is selected everywhere else.
        const liveState = b.latest?.() ?? b.state;
        if (!liveState.bootstrap) throw Error("Your account changed. Reopen this entry.");
        const linkedBaby = params.child && liveState.bootstrap.children.some((known) => known.id === params.child) ? params.child : undefined;
        if (milestoneForm && (!linkedBaby || (d && (d.existing || d.child_id !== linkedBaby || d.kind !== "milestone")))) {
          retired.current = true;
          if (active) setError("This milestone’s child profile or draft changed. Go back and reopen Firsts & memories.");
          return;
        }
        // Write from a page that shows one baby starts a new entry for them, and never moves a draft already kept, whoever it
        // was changed to, even on reload or when a save lands as this opens (#1206).
        // Everything, chosen there, starts it for no baby in particular, never for the one Today shows.
        const startBaby = startsForAll ? null : params.startFor && liveState.bootstrap.children.some((known) => known.id === params.startFor) ? params.startFor : undefined;
        const bookingChild = childBooking ? liveState.bootstrap.children.find((one) => one.id === childBooking) : undefined;
        if (childBooking && (!bookingChild || !canChangeBaby(liveState.bootstrap, bookingChild))) {
          retired.current = true;
          if (active) setError("This child’s profile or your access changed. Go back and reopen their visits.");
          return;
        }
        // A baby gone before anything was kept isn't swapped for whoever else is selected.
        if (!d && params.startFor && startBaby === undefined) {
          retired.current = true;
          if (active) setError("That baby’s profile is no longer available. Go back and choose who this is for.");
          return;
        }
        // Add photo & details is for the baby she logged for. One gone since isn't swapped for whoever else is selected.
        if (diaperDetails && !linkedBaby) {
          staleAssignment.current = openingDraft;
          retired.current = true;
          if (active) setError("That baby’s profile isn’t on this account now, so nothing can be logged for them here. Nothing has changed.");
          return;
        }
        // A test is logged for the parent's own baby, the one its draft was kept for, and never moves to another.
        const target = door.test ? testTarget(b.state.bootstrap, openedSlot) : undefined;
        if (door.test && (!target || params.from || (params.child && params.child !== target.child_id) || (d && !matchesTest(d, target)))) {
          retired.current = true;
          if (target && d && !params.from && !params.id && (!params.child || params.child === target.child_id) && !matchesTest(d, target)) {
            staleTest.current = openingDraft;
            if (active) setError("This draft no longer matches this calendar. Discard it to start a new test from Add.");
          } else if (active) setError("Only a parent can log a test for this baby. Choose your baby in Add and try again.");
          return;
        }
        // A diaper's details draft is kept per baby, so one for anyone else stays where it is, for her to save or discard.
        if (diaperDetails && d && (d.existing || d.kind !== "diaper" || d.child_id !== linkedBaby)) {
          staleAssignment.current = openingDraft;
          retired.current = true;
          if (active) setError("This unfinished diaper isn’t for this baby. Discard it to start a new one.");
          return;
        }
        if (diaperDetails && d && !diaperStillFits(liveState.bootstrap, d, params.child)) {
          staleAssignment.current = openingDraft;
          retired.current = true;
          if (active) setError("Your access changed. Discard this draft to start a new diaper.");
          return;
        }
        if (d && linkedBaby && !d.existing && d.child_id !== linkedBaby && !door.test) {
          // Another baby than the draft was kept for: it's placed for that baby afresh, as choosing them on the page does. A
          // first was that baby's, and a choice of who sees it only ever narrows: Just me stays, and Shared follows the new
          // baby's start, so a baby who's only hers isn't sent to the family.
          const boot = b.state.bootstrap!, moved = { ...d, child_id: linkedBaby, space_id: undefined, generation: undefined, first: undefined,
            ...(d.data.caregivers ? { data: { ...d.data, caregivers: false } } : {}) };
          // A draft kept before there was a family has no choice of its own: where it was kept (Just me) is its choice (#999).
          const keptPrivate = d.shared === false || choiceFor(boot, d)?.shared === false;
          d = { ...moved, shared: keptPrivate ? false : choiceFor(boot, { ...moved, shared: undefined })?.shared };
        }
        const kind = door.test ? "event" : entryMode ? "journal" : params.kind ?? "journal",
          child = linkedBaby ?? (startBaby !== undefined ? startBaby : defaultChild(kind, liveState.selectedChild, liveState.bootstrap.children, dayKey(profileToday(new Date(), liveState.bootstrap.profile.timezone)))),
          lastFeed = b.records
            .filter((r) => r.kind === "feeding" && r.child_id === child)
            .sort((x, y) => y.occurred_at.localeCompare(x.occurred_at))[0];
        const timezone = b.state.bootstrap!.profile.timezone;
        if (!d && params.from) {
          const from = b.records.find((r) => r.id === params.from) ?? await b.api.record(params.from);
          const live = b.latest ? b.latest() : b.state;
          const boot = live.bootstrap ?? b.state.bootstrap!;
          const confirmed = spacesLive(boot) || (boot.active === false && Array.isArray(boot.spaces));
          if (confirmed && !holdsSpace(boot, from.space_id, from.generation)) {
            retired.current = true;
            if (active) setError("You’re no longer in this family, so this visit can’t be booked.");
            return;
          }
          d = nextVisitDraft(Crypto.randomUUID(), from, occurrenceAt(from, params.at));
          const space = from.space_id, spaceGen = from.generation ?? generationOf(boot, space);
          // The next visit starts in the same space as the visit it came from.
          if (space) d = { ...d, space_id: space, ...(spaceGen !== undefined ? { generation: spaceGen } : {}), shared: space !== boot.personal_space_id };
        }
        // A first is kept by its day, so a new one starts at noon today on the family's clock, as a checked CDC line does.
        if (!d && kind === "milestone") d = { ...fresh(kind, child), occurred_at: milestoneInstant(dayKey(profileToday(new Date(), timezone)), timezone).toISOString() };
        // At the time she chose on the quick log, or now. Never later than now.
        if (!d && diaperDetails) {
          const chosen = Date.parse(params.when ?? "");
          const blank = fresh("diaper", child), space = spaceForNew(liveState, blank);
          d = { ...blank, space_id: space, generation: generationOf(liveState.bootstrap, space), data: {}, occurred_at: new Date(Number.isFinite(chosen) ? Math.min(chosen, Date.now()) : Date.now()).toISOString() };
        } else if (active && d && diaperDetails && params.when && Date.parse(params.when) !== Date.parse(d.occurred_at))
          setKeptNotice(`Your unfinished diaper from ${friendlyTime(d.occurred_at, undefined, timezone)} is open as you left it. Save it, or discard it to start a new one.`);
        const made = !d;
        d ??= kind === "event" ? newEvent(Crypto.randomUUID(), child, params.day ?? dayKey(profileToday(new Date(), timezone)), timezone)
          // A Photo or a Note says who it's About from the start, and a Photo goes on Today unless she says not.
          // Add a first starts with First on, and a link to the old Health concern with Worried on.
          : entryMode ? { ...fresh(kind, (linkedBaby ?? startBaby) === null ? null : startingAbout(entryMode, liveState.bootstrap.children, linkedBaby ?? startBaby ?? liveState.selectedChild), entryMode === "photo" ? { moment: true } : door.concern ? { concern: true } : {}),
            ...(entryMode === "photo" ? { on_today: true } : {}), ...(door.first ? { first: true } : {}) }
          : fresh(kind, child, kind === "feeding" ? nextFeed(lastFeed) : params.concern ? { concern: true } : params.moment ? { moment: true } : {});
        if (d.kind === "spit_up" && !d.existing) {
          const now = new Date(), today = dayKey(profileToday(now, timezone)), day = params.day ?? today;
          if (made) {
            if (params.child && !linkedBaby) throw Error("That child’s profile is no longer available.");
            if (!realPastDay(day, today)) throw Error("Choose a date from today or earlier.");
            if (day !== today) {
              const { hour, minute } = zoneParts(now, timezone);
              d.occurred_at = zonedInstant(day, hour, minute, timezone).toISOString();
            }
            d.data = { type: "spit_up", ...(params.feed ? { feed_id: params.feed } : {}) };
          } else if (active && !params.draft && recordDay(d.occurred_at, timezone) !== day) {
            setKeptNotice(`Your unfinished spit-up from ${friendlyTime(d.occurred_at, now, timezone)} is open as you left it. Save it, or discard it to start a new one.`);
          }
        }
        // Add → Visit is the event form as a doctor's appointment, as its suggestion makes one.
        if (made && target) d = { ...testDraft(d, target.child_id), ...target };
        else if (made && d.kind === "event" && params.category === "appointment") {
          d = { ...d, ...quickEvent(d, doctorVisit) };
          const space = bookingChild?.space_id, boot = liveState.bootstrap;
          if (space) d = { ...d, space_id: space, generation: generationOf(boot, space), shared: space !== boot.personal_space_id };
        }
        // A first she can't keep here (a baby on the way, or Me) is a moment again, so nothing hidden decides what Save sends.
        if (d.first && !firstHeld(b.state.bootstrap, d)) d = { ...d, first: undefined };
        // Photos of the baby from Today's welcome or the birth record go on the birth day, so they stay with the birth.
        const baby = params.born && made ? b.state.bootstrap!.children.find((one) => one.id === d!.child_id) : undefined;
        if (baby?.birth_date) d = { ...d, occurred_at: birthPhotoInstant(baby, timezone).toISOString(), born_on: baby.birth_date };
        // One left unfinished before the birth date was corrected goes to the new date, unless she chose another day (#1017).
        if (!made) d = onCorrectedBirth(d, b.state.bootstrap!.children, timezone);
        // The page won't say the same words twice. That's all this does: what's stored stays, and goes back as it was unless she types a title.
        if (d.kind === "journal") {
          const row = b.records.find((r) => r.id === d!.id);
          hideTitle.current = (!!d.existing && d.title.trim() === noTitle) || repeatsBody(d.title, d.body) || (!!row && d.title === row.title && repeatsBody(row.title, row.body));
        }
        if (active && d.existing && d.kind === "journal") {
          // A previous editor can enqueue its final save while an unrelated write
          // is still running. Check the slot only once the queue has caught up.
          if (await caughtUp() || draftChanged()) return;
        }
        if (active) {
          d = settledChoice(d);
          latest.current = d;
          setDraft(d);
          loaded.current = true;
          // Add's Photo goes straight to her photos (#989). A draft she left is opened as it was, without asking again.
          // A moment takes several at once, as many as Today has room for when they're going there.
          // A log's Add a photo (its long press) opens them on a saved diaper, spit-up or bottle, as its Choose photos does: a
          // parent's, onto the draft she left if there is one, with room for what that holds (`photoRoom`). Her place in the
          // family is read as it is now, past the reads above. Not while the phone's copy is held only in part, with a draft
          // she left or without: the long press never offers it on one.
          const held = liveState.records.find((row) => row.id === d!.id),
            adding = !!params.photo && !!d.existing && logAlbum(d) && (d.kind !== "feeding" || d.data.method === "bottle")
              && !held?.cache_partial && addsDiaperPhotos(liveState.bootstrap, held?.space_id ?? d.space_id);
          if (!milestoneForm && ((params.photo || entryMode === "photo") && !restored.current && !d.existing || adding)) void (arrived.current ?? Promise.resolve()).then(() => {
            if (!active || retired.current) return;
            // Once: a remount (SpaceBoundary's, or Android bringing the page back after the picker) doesn't open it again.
            if (adding) router.setParams({ photo: undefined });
            void choose("photo", { limit: adding ? photoCap(d!) : entryMode === "photo" ? photoCap(d!) : !params.moment ? 1 : params.today ? Math.min(8, Math.max(1, roomOnToday(b.latest(), params.child ?? ""))) : 8 });
          });
        }
      } catch (e) {
        if (active) fail(messageFor(e));
      }
    })();
    return () => {
      active = false;
      stopObserving?.();
      if (!retired.current && latest.current) void keepOrLet(latest.current).catch(() => undefined);
    };
  }, [openedSlot]);
  useEffect(() => {
    if (!draft || !loaded.current || retired.current) return;
    setSaved(false);
    const timer = setTimeout(() => {
      if (retired.current) return;
      void keepOrLet(draft)
        .then(() => setSaved(keeps(draft)))
        .catch((e) => fail(messageFor(e)));
    }, 400);
    return () => clearTimeout(timer);
  }, [draft]);
  // Clerk reloading under an offline account closes this page: what's inside the pause above is saved first.
  useSaveBeforeReload(async () => {
    if (!retired.current && latest.current) await keepOrLet(latest.current);
  });
  useEffect(() => {
    const app = AppState.addEventListener("change", (s) => {
      if (s !== "active" && !retired.current && latest.current)
        void keepOrLet(latest.current).catch(() => undefined);
    });
    return () => app.remove();
  }, [openedSlot]);
  // A direct read stops being the baseline once sync supplies or removes this particular entry.
  useEffect(() => {
    if (fetched && b.records.some(row => row.id === fetched.id)) setFetched(undefined);
  }, [b.records, fetched]);
  // Only the revision moves while a change this draft was built on lands or goes away behind it. What she's typing stays.
  useEffect(() => {
    const open = latest.current;
    if (!open || retired.current) return;
    const settled = settledDraft(open, b.state);
    if (settled === open) return;
    latest.current = settled;
    setDraft(settled);
  }, [b.state.outbox, b.state.settled]);
  // A choice that only became possible later (the family listed after the page opened) is settled the moment it shows.
  useEffect(() => {
    const open = latest.current;
    if (!open || retired.current) return;
    const settled = settledChoice(open);
    if (settled === open) return;
    latest.current = settled;
    setDraft(settled);
  }, [draft, b.state.bootstrap]);
  /**
   * An error above a long form can be off the top of the screen when she taps Save, and one put there would push the
   * fields down under her thumb (UI-07): it's a toast, said each time, even the same words twice (#1009). The journal
   * composer shows its own, beside its Save.
   */
  function fail(message: string) {
    setError(message);
    if (latest.current && latest.current.kind !== "journal") toast(message);
  }
  function change(value: Partial<EditorDraft>) {
    changed.current = true;
    // What she was told was about what's on the page, and she's just changed it.
    if (latest.current?.kind === "journal") setError("");
    setDraft((d) => {
      if (!d) return d;
      const next = { ...d, ...value };
      latest.current = next;
      return next;
    });
  }
  function data(value: Partial<RecordData>) {
    change({ data: { ...latest.current!.data, ...value } });
  }
  async function run(fn: () => Promise<void>) {
    if (working.current) return;
    working.current = true;
    setBusy(true);
    // With no draft open, the error is why it couldn't open, and its page (with Delete) stays until she leaves.
    if (latest.current) setError("");
    try {
      await fn();
    } catch (e) {
      fail(messageFor(e));
    } finally {
      working.current = false;
      setBusy(false);
    }
  }
  const diaperPhotoLimit = 20; // DiaperData and FeedingData attachment_ids. A diaper or a bottle always saves as one record.
  /**
   * A diaper, or a saved bottle's album (#1242): photos only, at most 20, the parents' own. A new feed takes none yet. A
   * feed she's switching from Bottle keeps showing its photos while it holds any, so she can take them off (the API
   * keeps photos only on a bottle).
   */
  const feedHoldsPhotos = (d: EditorDraft) => !!(d.data.attachment_ids ?? []).length || d.files.length > 0;
  const logAlbum = (d?: EditorDraft | null) => !!d && (d.kind === "diaper" || d.kind === "spit_up" || (!!d.existing && d.kind === "feeding" && (bottlePhotos(d) || feedHoldsPhotos(d))));
  const albumName = (d?: EditorDraft | null) => d?.kind === "feeding" ? "bottle" : d?.kind === "spit_up" ? "spit-up entry" : "diaper";
  const albumFull = (d?: EditorDraft | null) =>
    `A ${albumName(d)} holds up to ${diaperPhotoLimit} photos. Remove a photo before adding another.`;
  /** Diapers and firsts always fit one record. Only a new photo album can span records. */
  function photoCap(d: EditorDraft) {
    if (logAlbum(d)) return diaperPhotoLimit;
    return batching && !d.existing && !firstHeld(b.state.bootstrap, d) ? Infinity : photoLimit;
  }
  /** How many more photos a Photo has room for: its new files and the saved ones its uploads aren't already counted as. */
  function photoRoom(d: EditorDraft) {
    const uploaded = new Set(d.files.map((file) => file.uploaded_id ?? b.state.fileUploads?.[file.id]));
    return photoCap(d) - d.files.length - (d.data.attachment_ids ?? []).filter((id) => !uploaded.has(id)).length;
  }
  /**
   * `first` is the picker opening by itself, for photos only. A limit of one hands back the first tap, so a journal photo
   * is a tap from Save.
   */
  async function choose(type: "photo" | "camera" | "document" | "video" | "original-video", first?: { limit: number }) {
    const photoMode = entryMode === "photo", room = photoMode || logAlbum(latest.current) ? photoRoom(latest.current!) : Infinity;
    // Edits and single milestones still have to fit one entry.
    if (room <= 0) {
      if (logAlbum(latest.current)) toast(albumFull(latest.current));
      return;
    }
    await run(async () => {
      const files: EditorDraft["files"] = [];
      let twice = 0;
      if (type === "video" || type === "original-video") {
        if (!offersVideo(b.api, b.online)) return;
        const file = await chooseVideo(b.owner, type === "original-video", () => !gone.current && !retired.current && b.current(), setPreparingVideo);
        if (!file) return;
        files.push(file);
      } else if (type === "document") {
        const result = await DocumentPicker.getDocumentAsync({
          type: ["image/*", "application/pdf", "audio/*", ...(latest.current?.kind === "journal" && offersVideo(b.api, b.online) ? [] : ["video/*"])],
          multiple: true,
          copyToCacheDirectory: true,
        });
        if (result.canceled) return;
        for (const asset of result.assets) files.push(await preserveFile(b.owner, asset));
      } else {
        if (type === "camera") {
          const permission = await ImagePicker.requestCameraPermissionsAsync();
          if (!permission.granted)
            throw Error("Camera access is off. You can enable it in Settings or choose an existing photo.");
        }
        const largeLibrary = type === "photo" && photoMode && room === Infinity;
        if (largeLibrary && Platform.OS !== "web" && roomOnPhone(await freeBytes()) < 1)
          throw Error("Free up some space on your phone before choosing photos. Your draft is still here.");
        if (gone.current || retired.current || !b.current()) return;
        const selection = largeLibrary && Platform.OS === "ios" ? await openSelection(
          Crypto.randomUUID(), close => { closePicker.current = close; },
          () => !gone.current && !retired.current && b.current() && navigation.isFocused()
        ) : null;
        if (selection) closePicker.current = selection.close;
        try {
          if (gone.current || retired.current || !b.current()) return;
          const result = selection ?? (type === "camera"
              ? await ImagePicker.launchCameraAsync({ quality: 0.8 })
              : await ImagePicker.launchImageLibraryAsync({
                  mediaTypes: first || photoMode || logAlbum(latest.current) || latest.current?.kind === "milestone" ||
                    (latest.current?.kind === "journal" && offersVideo(b.api, b.online)) ? ["images"] : ["images", "videos"],
                  allowsMultipleSelection: first?.limit !== 1,
                  quality: 0.8,
                  ...(largeLibrary ? { orderedSelection: true } : {}),
                  selectionLimit: photoMode && room === Infinity ? 0 : Math.min(first?.limit ?? (photoMode ? room : 4), room),
                }).catch(error => {
                  if (!largeLibrary) throw error;
                  throw Error("Photos couldn’t finish preparing that selection. Your draft is still here. Try adding fewer photos at a time.");
                }));
          if (result.canceled) return;
          // A library photo already on this entry, or picked twice now, is added once (#1030). Not a camera photo: each is new.
          // What's on the draft is read only once a pick needs comparing, and a photo kept before hashes were stored is read then.
          // A saved one counts when this phone uploaded it (#1054): its hash is in memory, never read back from the API.
          // So does the library's name for it, which still matches when the picker hands the same photo back as other bytes.
          let seen: Set<string> | undefined;
          const access = () => b.latest ? b.latest() : b.state, named = (asset?: string | null) => asset ? "asset:" + asset : null;
          const onDraft = async () => seen ??= new Set([...await Promise.all(latest.current!.files.map((file) =>
            file.sha256 ?? (file.mime_type.startsWith("image/") ? fileDigest(file.uri) : null))),
            ...latest.current!.files.map((file) => named(uploadAsset(b, access(), file.id))),
            ...(latest.current!.data.attachment_ids ?? []).flatMap((id) => [uploadDigest(b, access(), id), named(uploadAsset(b, access(), id))])].filter((hash): hash is string => !!hash));
          // Never more than there's room for, whatever the picker hands back. A big pick for Add's Photo is made ready one at
          // a time and kept on the draft a few at a time, saying how far it's got: leaving or a closed app loses only those
          // since the last few, and picking them again adds only what's missing. One that can't be made ready is passed over.
          const chosen = result.assets.slice(0, room), big = batching && photoMode && chosen.length > photoLimit;
          let missed = 0, unready = 0, checkpoint = 0;
          const keep = async () => {
            if (!files.length) return;
            // The page has gone and kept its draft: the few made ready since aren't on it, so they aren't kept either.
            if (gone.current || retired.current || !b.current() || !latest.current) {
              await Promise.all(files.splice(0).map((file) => removeLocal(b.owner, file.uri)));
              return;
            }
            // Written straight to the draft, not after the page next draws: the progress line can hold that draw back.
            const next = { ...latest.current, files: [...latest.current.files, ...files.splice(0)] };
            change({ files: next.files });
            latest.current = next;
            await b.saveDraft(slotRef.current, next);
          };
          if (big) setPreparing({ done: 0, total: chosen.length });
          try {
            for (const [index, picked] of chosen.entries()) {
              if (big && (gone.current || retired.current || !b.current())) return void await keep();
              if (big && index === checkpoint) {
                await keep();
                setPreparing({ done: index, total: chosen.length });
                checkpoint = index + Math.min(preparedTogether, roomOnPhone(await freeBytes()));
                if (checkpoint === index) { unready = chosen.length - index; break; }
              }
              const library = type === "photo" && picked.type !== "video", name = library ? named(picked.assetId) : null;
              // One the library already gave this entry is known by its name, so it isn't made smaller just to be passed over.
              if (name && (await onDraft()).has(name)) { twice++; continue; }
              // A photo is made the size it's sent before anything else, so its hash is of what's kept and sent (the photo
              // picked again is made the same), and an upload that's tried again sends the same bytes.
              const exported = selection ? await selection.prepare(index).catch(() => null) : null;
              if (selection && !exported) { missed++; continue; }
              const asset = exported ? { ...picked, ...exported } : picked.type === "video" ? picked : await sendablePhoto(picked);
              if (selection && (gone.current || retired.current || !b.current())) {
                await dropTemporary(asset);
                return void await keep();
              }
              try {
                const sha256 = library ? await fileDigest(asset.uri) : null;
                const keys = [sha256, name].filter((key): key is string => !!key), known = keys.length ? await onDraft() : undefined;
                if (known && keys.some((key) => known.has(key))) { twice++; continue; }
                const kept = await preserveFile(b.owner, {
                  uri: asset.uri,
                  name: asset.fileName ?? (asset.type === "video" ? "video.mp4" : "photo.jpg"),
                  mimeType: asset.mimeType ?? (asset.type === "video" ? "video/mp4" : "image/jpeg"),
                  size: asset.fileSize,
                  temporary: "temporary" in asset,
                });
                if (gone.current || retired.current || !b.current() || !latest.current) {
                  files.push(kept);
                  return void await keep();
                }
                // In a big pick, one the API would refuse is passed over now, as the check below does for a small one.
                if (big && paperTooBig(kept)) { await removeLocal(b.owner, kept.uri); missed++; continue; }
                for (const key of keys) known!.add(key);
                if (name) rememberPickedAsset(b, access(), kept.id, asset.assetId!);
                files.push(sha256 ? { ...kept, sha256 } : kept);
              } catch (failure) {
                if (!big) throw failure;
                missed++;
              } finally {
                // A smaller copy that wasn't kept (one already here, say) isn't left behind. One kept was moved, so this finds none.
                await dropTemporary(asset);
              }
            }
            if (big) await keep();
          } finally {
            if (big) setPreparing(null);
          }
          if (unready || missed) toast([unready && `Your phone is almost out of space, so ${unready === 1 ? "1 photo wasn’t" : `${unready} photos weren’t`} added. Free up some space, then add ${unready === 1 ? "it" : "them"} again.`,
            missed && `${missed === 1 ? "1 photo" : `${missed} photos`} couldn’t be added. Add ${missed === 1 ? "it" : "them"} again to try once more.`].filter(Boolean).join(" "));
        } finally {
          if (selection && closePicker.current === selection.close) {
            closePicker.current = null;
            await selection.close();
          }
        }
      }
      if (gone.current || retired.current || !b.current() || !latest.current) {
        await Promise.all(files.map(file => removeLocal(b.owner, file.uri)));
        return;
      }
      // A photo the API would refuse is refused here, before it waits to sync and holds up this entry (#988, as #987).
      if (diaperDetails && files.length && !diaperStillFits((b.latest?.() ?? b.state).bootstrap, { ...latest.current, files }, params.child)) {
        await Promise.all(files.map(file => removeLocal(b.owner, file.uri)));
        throw Error("Your access changed. Go back and reopen the diaper.");
      }
      if (logAlbum(latest.current) && files.length > photoRoom(latest.current)) {
        await Promise.all(files.map(file => removeLocal(b.owner, file.uri)));
        throw Error(albumFull(latest.current));
      }
      const tooBig = (logAlbum(latest.current) || latest.current.kind === "milestone" || latest.current.kind === "journal") && files.map(paperTooBig).find(Boolean);
      if (tooBig) {
        await Promise.all(files.map((file) => removeLocal(b.owner, file.uri)));
        throw Error(tooBig);
      }
      if (!b.current()) return;
      // Every one already here: nothing changed, so the draft isn't marked as changed or written again.
      if (files.length) {
        change({ files: [...latest.current!.files, ...files] });
        await b.saveDraft(slotRef.current, latest.current!);
      }
      if (twice) toast(twice === 1 ? "That photo is already here, so it wasn’t added again." : `${twice} of those are already here, so they weren’t added again.`);
    });
  }
  /**
   * The baby this is for. A new concern's draft is kept with its baby (#977), so choosing another takes it to that baby's
   * slot in one write, moved rather than cleared, so no upload is let go. One that baby already has is never overwritten.
   */
  function chooseBaby(id: string | null) {
    setBabyNotice("");
    const d = latest.current, from = slotRef.current, state = b.latest ? b.latest() : b.state, boot = state.bootstrap ?? b.state.bootstrap!,
      baby = boot.children.find((child) => child.id === id), name = baby ? babyLabel(baby, boot) : "That baby";
    if (!d || d.existing) return change({ child_id: id });
    if (d.kind === "diaper" || d.kind === "milestone" || isMoment(d)) {
      // Its space follows its baby. A family where she's a caregiver takes no diaper or milestone photos, so ones picked
      // are let go, and showing caregivers was a choice for the other baby's family, so it starts off again (#988).
      const placed = { space_id: undefined, generation: undefined, ...(d.data.caregivers ? { data: { ...d.data, caregivers: false } } : {}) };
      if (d.kind !== "journal" && d.files.length && !addsDiaperPhotos(boot, spaceForNew(state, { ...d, ...placed, child_id: id }))) {
        setBabyNotice(`Photos aren’t added to ${baby?.name.trim() || "this baby"}’s ${d.kind === "diaper" ? "diapers" : "milestones"} from this account, so the ones you picked were taken off.`);
        return change({ child_id: id, ...placed, files: [] });
      }
      // An untouched moment follows the new baby's default, as a concern does: a family baby's starts Shared. One she
      // chose herself, or kept in a draft she left, stays as it was, even when it matches the baby she's leaving (#1001).
      const shown = choiceFor(boot, d)?.shared, defaultBefore = choiceFor(boot, { ...d, space_id: undefined, shared: undefined })?.shared,
        // Resolved here, not left undefined: an autosaved draft's earlier choice would otherwise win back on save. The birth
        // date it was put on was the other baby's, so a correction to that one no longer moves it (#1017).
        // A first was the other baby's, so it's off for this one, here, where the move reads it (#1058).
        next: Partial<EditorDraft> = { child_id: id, ...placed, ...(d.born_on ? { born_on: undefined } : {}), ...(d.first && id !== d.child_id ? { first: false } : {}), ...(isMoment(d) && !sharingChosen.current && !restored.current && shown === defaultBefore
          ? { shared: choiceFor(boot, { ...d, ...placed, child_id: id, shared: undefined })?.shared } : {}) },
        // Photos from the birth are kept per baby: they go to the new baby's draft, so either baby's link opens them there.
        // About Me takes them out of the birth, to a Photo's own draft, so the baby's link doesn't take them back (#1054).
        to = from.startsWith("new:photo-mode:born") ? modeSlot("photo", !!id, id) : from;
      if (to === from) return change(next);
      // Said in a toast: a Photo's page has no place for a notice under About.
      const taken = id ? `${name} already has unfinished photos from the birth. Save or discard these first, then open that one.`
          : "You already have unfinished photos. Save or discard these first, then open those from Journal.",
        gone = "You’re no longer in this family, so these photos can’t be for that baby.",
        held = state.drafts[to];
      if (held && held.id !== d.id && keepDraft(held, true)) return void toast(taken);
      const moved: EditorDraft = { ...d, ...next };
      if (state.bootstrap?.active === false || !stampedDraft(state, undefined, moved)) return void toast(gone);
      slotRef.current = to;
      change(next);
      // Moved in one write, as a concern is: in its new place and gone from the old, so that baby's link starts fresh and
      // nothing is lost if the app closes before the autosave. Placed again from what the phone holds when the write runs:
      // if that baby has unfinished photos from the birth by then, or her place has gone, it stays where it was, and so does
      // the page, so the autosave keeps it as it was, where it was.
      let refused: string | undefined;
      void b.commit((current) => {
        const there = current.drafts[to], placed = current.bootstrap?.active === false ? null : stampedDraft(current, undefined, moved);
        refused = !placed ? gone : there && there.id !== moved.id && keepDraft(there, true) ? taken : undefined;
        if (refused || !placed) return current;
        const { [from]: _, ...drafts } = current.drafts;
        return { ...current, drafts: keeps(placed) ? { ...drafts, [to]: placed } : drafts };
      }).then(() => {
        if (!refused) return;
        if (slotRef.current === to) slotRef.current = from;
        change(Object.fromEntries(Object.keys(next).map((key) => [key, d[key as keyof EditorDraft]])) as Partial<EditorDraft>);
        toast(refused);
      }).catch((e) => fail(messageFor(e)));
      return;
    }
    // A plain journal entry follows the new baby's starting choice, as a moment does, unless she chose it herself or it's a
    // draft she left: one for a baby who's only hers starts Just me. What the page then shows is what Save sends.
    if (d.kind === "journal" && (!isConcern(d) || !from.startsWith("new:concern:"))) {
      const follows = !sharingChosen.current && !restored.current && d.space_id === undefined,
        next = follows ? choiceFor(boot, { ...d, child_id: id, shared: undefined }) : null;
      return change({ child_id: id, ...(next ? { shared: next.shared } : {}), ...(d.first && id !== d.child_id ? { first: false } : {}) });
    }
    const to = `new:concern:${id ?? ""}`;
    if (!isConcern(d) || !from.startsWith("new:concern:") || to === from) return change({ child_id: id });
    const held = state.drafts[to];
    if (held && held.id !== d.id && keepDraft(held, true))
      return setBabyNotice(`${name} already has an unfinished health concern. Save or discard this one first, then open that one from Add.`);
    // Placed afresh for the new baby. Who can see it stays as the page shows it, unless that was only the old baby's
    // default: a concern begun for a baby who's only hers was Just me, and it goes Shared once it's for a family's baby.
    // A draft from before the family shows Just me without having chosen it, and pending private words are never
    // published because a family appeared, so what's shown is what's compared, not what's stored.
    const shown = choiceFor(boot, d)?.shared, defaultBefore = choiceFor(boot, { ...d, space_id: undefined, shared: undefined })?.shared,
      fresh: EditorDraft = { ...d, child_id: id, space_id: undefined, generation: undefined, shared: shown === undefined || !sharingChosen.current && !restored.current && shown === defaultBefore ? undefined : shown },
      next = stampedDraft(state, undefined, fresh);
    if (!next) return setBabyNotice("You’re no longer in this family, so this concern can’t be for that baby.");
    slotRef.current = to;
    change({ child_id: id, space_id: next.space_id, generation: next.generation, shared: next.shared });
    void b.commit((current) => {
      // Placed again from what the phone holds when this write runs. One whose place has gone since stays where it was.
      const placed = current.bootstrap?.active === false ? null : stampedDraft(current, undefined, fresh);
      if (!placed) return current;
      const drafts = { ...current.drafts };
      delete drafts[from];
      // A blank draft isn't kept, here or anywhere: the next save stores it once there's something in it.
      return { ...current, drafts: keepDraft(placed, changed.current) ? { ...drafts, [to]: placed } : drafts };
    }).catch((e) => fail(messageFor(e)));
  }
  /** A file taken off the draft. One already uploaded goes from what's saved too, or it would come back with the save. */
  function removeFile(id: string) {
    void run(async () => {
      // Private originals stay until device cleanup; another queued revision may still need this file.
      const file = latest.current!.files.find((held) => held.id === id), uploaded = file && (file.uploaded_id ?? b.state.fileUploads?.[file.id]);
      change({ files: latest.current!.files.filter((held) => held.id !== id),
        ...(uploaded && latest.current!.data.attachment_ids ? { data: { ...latest.current!.data, attachment_ids: latest.current!.data.attachment_ids.filter((value) => value !== uploaded) } } : {}) });
      // Only on this page until Save: an edit that keeps no list takes it out of earlier saves then (`withoutTakenOff`).
      await b.saveDraft(slotRef.current, latest.current!);
    });
  }
  function validate(d: EditorDraft) {
    const long = tooLong(d.kind === "event" ? "" : d.title, d.body);
    if (long) throw Error(long);
    if (d.kind === "event") {
      if (!d.title.trim()) throw Error(door.test ? "Name the test or checkup." : "Give this event a name.");
      const late = d.data.completed_test ? testTimeProblem(d) : "";
      if (late) throw Error(late);
      if (d.data.recurrence?.until && d.data.recurrence.until < recordDay(d.occurred_at, d.data.timezone)) throw Error("A repeat can’t end before the event starts.");
      if (startsBeforeSplit(d)) throw Error("These changes can’t start before the date you’re changing. To move only this date, edit just this one.");
      if (seriesFull(b.records, d)) throw Error(seriesLimitMessage);
      return;
    }
    if (milestoneForm && !d.title.trim()) throw Error("Give this milestone a title.");
    if (
      !(d.kind === "journal" && d.existing && d.title.trim() === noTitle ? "" : d.title.trim()) &&
      !d.body.trim() &&
      !d.files.length &&
      !d.data.attachment_ids?.length &&
      !["feeding", "sleep", "diaper", "spit_up", "contraction"].includes(d.kind) &&
      !d.data.url
    )
      throw Error(d.kind === "journal" ? "Write something or add a photo to keep." : "Add a title, a note, or a source to keep.");
    if (d.kind === "milestone" && !d.title.trim()) throw Error("Give it a name, like “First bath”.");
    if (d.kind === "milestone") {
      const timezone = b.state.bootstrap!.profile.timezone, birth = b.state.bootstrap!.children.find((child) => child.id === d.child_id)?.birth_date;
      if (!acceptableDay(recordDay(d.occurred_at, timezone), birth, dayKey(profileToday(new Date(), timezone)))) throw Error("Choose a day from the birth to today.");
    }
    if (logFormProblem.current) throw Error(logFormProblem.current);
    if (trackerFor(d)?.opens === "panel" && new Date(d.occurred_at).getTime() > Date.now() + 60_000) throw Error("That time hasn’t happened yet. Choose an earlier one.");
    if (logAlbum(d) && photoRoom(d) < 0)
      throw Error(`A ${albumName(d)} holds up to ${diaperPhotoLimit} photos. Remove extra photos before saving.`);
    // The API keeps photos only on a bottle, and never drops them for a change of method: she takes them off first.
    if (d.kind === "feeding" && d.data.method !== "bottle" && feedHoldsPhotos(d))
      throw Error("Take this feed’s photos off before changing it from a bottle.");
    // A bottle's photos are the parents', so the API never lets a caregiver change any bottle to another feed. One
    // opened from a link and fetched isn't in the device's records yet, so it falls back to the entry as opened.
    const savedFeed = d.kind === "feeding" && d.existing ? b.records.find((row) => row.id === d.id) ?? openedEntry.current : undefined;
    if (savedFeed?.data.method === "bottle" && d.data.method !== "bottle" && !addsDiaperPhotos(b.state.bootstrap, savedFeed.space_id ?? d.space_id))
      throw Error("Only a parent can change a bottle to another feed.");
    if (d.kind === "diaper" && !d.data.type) throw Error("Choose Pee, Poo, Both or Dry.");
    if (diaperDetails && !d.existing && new Date(d.occurred_at).getTime() > Date.now() + 60_000) throw Error("That time hasn’t happened yet. Choose an earlier one.");
    if (d.kind === "spit_up") {
      if (!d.data.size) { setMissingAmount((n) => n + 1); throw Error("Choose how much it looked like."); }
      if (!validSpitUpTime(d.occurred_at)) throw Error("Choose a time from now or earlier.");
      if (!d.existing && !b.state.bootstrap!.children.some(child => child.id === d.child_id && child.birth_date))
        throw Error("Choose a profile with a birth date.");
    }
    if (isCare(d.kind) && !d.existing && !d.child_id && b.state.bootstrap!.children.length)
      throw Error("Choose which baby this is for.");
    if (d.kind === "feeding" && d.data.amount != null && (!Number.isFinite(d.data.amount) || d.data.amount <= 0))
      throw Error("Enter an amount greater than zero, or leave it empty.");
    // A feed tapped Done at once really did take no time, and that can stay when she edits something else.
    if (d.kind === "feeding" && d.data.duration_minutes != null &&
      !(d.data.duration_minutes === 0 && b.records.find((r) => r.id === d.id)?.data.duration_minutes === 0) &&
      (!Number.isFinite(d.data.duration_minutes) || d.data.duration_minutes <= 0))
      throw Error("Enter a duration greater than zero, or leave it empty.");
    if (d.kind === "sleep" && d.data.end_at && new Date(d.data.end_at) < new Date(d.occurred_at))
      throw Error("Sleep must end after it starts.");
    if (d.kind === "contraction") {
      const stored = b.records.find((r) => r.id === d.id);
      // A timed one keeps its start. Its end is checked only if she changed it: an end the timer held to the start stays.
      const problem = endFollowsStops(stored) ? timedStartProblem(stored, d.occurred_at) || (chosenEnd(d) ? contractionEndProblem(d.occurred_at, d.data.end_at) : "")
        : contractionEndProblem(d.occurred_at, d.data.end_at);
      if (problem) throw Error(problem);
    }
    if (d.kind === "routine" && d.data.enabled && !d.data.reminder_at)
      throw Error("Choose a reminder date and time first.");
    if (d.kind === "source" && d.data.url) {
      const url = new URL(d.data.url);
      if (!["https:", "http:"].includes(url.protocol)) throw Error("Use a website link beginning with https://.");
    }
  }
  /** The pregnancy's due date for a visit's snapshot, when the visit has the weeks: its baby's, or the expecting parent's own. */
  const dueFor = (visit: EditorDraft, pregnancy: Child | undefined, records: readonly BabyRecord[]) =>
    visitHasWeeks(visit, visitMember({ child_id: visit.child_id, data: visit.data, created_by: records.find((row) => row.id === visit.id)?.created_by }, b.owner), pregnancy) ? pregnancy?.due_date : undefined;
  async function save(process = false) {
    // Nothing to save once it's gone: deleted, discarded or saved, with the page on its way out.
    if (!draft || !latest.current) return;
    await run(() => persist(process));
  }
  /** Consent and the save share one busy guard, so another tap can't save first and drop the processing. */
  async function saveWithAi() {
    if (!draft || !latest.current) return;
    await run(async () => {
      if (!(await ensureAiConsent(b))) return;
      await persist(true, true);
    });
  }
  async function persist(process: boolean, consented = false) {
      const open = prepareFeed(latest.current!, new Date()), timezone = b.state.bootstrap!.profile.timezone,
        d = open.first && !firstHeld(b.state.bootstrap, open) ? { ...open, first: undefined } : open,
        // Checked for the baby it's saved for, the one About shows: a first as the milestone it's saved as.
        about = { ...d, child_id: fittingChild(b.state.bootstrap!, savedShape(b.state.bootstrap, d), b.records.find((row) => row.id === d.id)) ?? null },
        problem = firstProblem(b.state.bootstrap, about);
      if (problem) throw Error(problem);
      // A caregiver's edit never makes an event a parent's own visit, by its category or by taking its baby off (Dec 10).
      // Asked of what Save sends (`about`), with whose it is and where it lives from the entry as saved.
      const saved = b.records.find((row) => row.id === d.id) ?? openedEntry.current, space = about.space_id ?? saved?.space_id;
      if (d.existing && parentsVisit(b.state.bootstrap, { ...about, space_id: space, created_by: saved?.created_by, parents_visit: undefined }, b.owner))
        throw Error(parentsVisitLine(b.state.bootstrap, space));
      validate(settleKind(about, timezone));
      // An entry saved on no baby is given one only when she says so, here, for the baby she chose (#1207). From No child
      // assigned, only a baby in its own space, and asked again once she's confirmed, of the phone as it is by then.
      const attribution = d.existing && assigning(saved, about.child_id);
      const parentAssignment = attribution && d.kind !== "event";
      if (params.assign && saved?.child_id)
        throw Error("This entry has already been assigned. Reopen No child assigned.");
      if (attribution) {
        const assignOnly = !!params.assign, before = b.latest ? b.latest() : b.state;
        if (assignOnly && !assignChoices(b.state.bootstrap!, saved!).some((one) => one.id === about.child_id))
          throw Error("This entry can only be given a baby in the same place it’s saved. Nothing was changed.");
        if (!(await confirmAssign(b.state.bootstrap!, saved!, about.child_id!))) return;
        if (assignOnly && (!b.current() || !assignStillFits(before, b.latest ? b.latest() : b.state, saved as BabyRecord, about.child_id!)))
          throw Error("This entry or your access changed while you were choosing. Nothing was saved. Open it again from No child assigned.");
      }
      // A new dose asks here as it does from Today, Add and Ask, which can all end in this editor.
      if (!d.existing) {
        const near = doseNear(pendingRecords(b.latest?.() ?? b.state), about);
        if (near && (!(await anotherDose([{ name: String(d.data.name ?? "").trim() || d.title.trim(), last: near }], timezone)) || gone.current || !latest.current || !b.current())) return;
      }
      // A first is one milestone, so it holds one entry's worth. Without First, a big Photo is saved as several entries.
      const batched = batching && !d.existing && !firstHeld(b.state.bootstrap, d);
      if (batching && !d.existing && !batched && photoRoom(d) < 0)
        throw Error(`A first holds up to ${photoLimit} photos. Take some off, or turn off First to keep them all.`);
      const parts = batched ? splitPhotoDraft(d, Array.from({ length: Math.ceil(d.files.length / photoLimit) }, () => Crypto.randomUUID()), timezone) : [d],
        partIds = parts.slice(1).map(() => Crypto.randomUUID());
      const generation = b.state.bootstrap!.generation;
      if (process && !consented && !b.state.bootstrap!.profile.ai_consent)
        throw Error(
          "Enable optional AI processing in Settings before organizing sources with AI. You can save the source without AI."
        );
      const automatic = !d.existing && d.kind === "source" &&
        !!b.state.bootstrap!.profile.ai_consent && !!b.state.bootstrap!.profile.auto_process_shares;
      const shouldProcess = d.kind === "source" && (process || automatic);
      // Keep the original in the durable outbox before its optional import.
      const id = Crypto.randomUUID();
      const splitId = Crypto.randomUUID();
      // Everything saved from this draft, including the second half of a split, goes with the baby it shows.
      // Reapply a birth-date correction to the entire pick before splitting.
      // Build runs twice (validation and commit), possibly against different dates.
      const times = new Map<string, Map<string, string>>();
      const correctedPart = (kept: EditorDraft, children: Parameters<typeof onCorrectedBirth>[1]) => {
        if (parts.length === 1 || !kept.born_on) return onCorrectedBirth(kept, children, timezone);
        const corrected = onCorrectedBirth(d, children, timezone);
        if (corrected === d) return kept;
        let instants = times.get(corrected.occurred_at);
        if (!instants) {
          const adjusted = splitPhotoDraft(corrected, parts.slice(1).map(part => part.id), timezone);
          instants = new Map(adjusted.map(part => [part.id, part.occurred_at]));
          times.set(corrected.occurred_at, instants);
        }
        return { ...kept, born_on: corrected.born_on, occurred_at: instants.get(kept.id)! };
      };
      const build = (kept: EditorDraft, state: DeviceState, mutationId = id): Extract<Mutation, { type: "save" }> | null => {
        const boot = state.bootstrap ?? b.state.bootstrap!, given = correctedPart(kept, boot.children);
        const records = state === b.state ? b.records : pendingRecords(state);
        // A first is fitted as the milestone it becomes, so a baby who's only hers stays its baby.
        const fit = (item: EditorDraft) => ({ ...item, child_id: fittingChild(boot, savedShape(boot, item), records.find((row) => row.id === item.id)) });
        const scope = choiceFor(boot, given)?.space_id ?? given.space_id,
          pregnancy = pregnancyForVisit(given, boot.children, scope),
          // The due date goes only on a visit that has the weeks: the other parent's own visit never carries it (P3).
          fitted = snapshotVisit(fit(given), dueFor(fit(given), pregnancy, records), pregnancy?.birth_date),
          // Read before the cross-space link is cleared: a draft reopened after switching to Just me still holds the family's.
          visitLink = fitted.kind === "journal" ? fitted.data.event_id ?? fitted.data.own_event_id : undefined,
          // Fenced by the held draft, then placed afresh only if Save changes its kind (a Photo marked as a first).
          // Fitted to its visit once it's placed, so a new question's visit is checked against the space it goes to.
          placed = placedAtSave(state, state.drafts[slotRef.current], fitted.kind === "event" ? eventWrite(fitted) : fitted, timezone),
          stamped = placed && (placed.kind === "event" ? placed : withFittingVisit(placed, records, b.owner)),
          // Kept to herself, a note from a family visit still shows there on her phone.
          // A follow-up placed in another space than its visit's leaves the visit's link behind, as the API asks.
          from = stamped && withVisitLink(withFollowedVisit(stamped, records), records, boot.personal_space_id, visitLink);
        // Runs before Save and again inside the serialized commit. A changed destination
        // must never turn a child's test into an unlinked appointment.
        if (door.test) {
          const target = testTarget(state.bootstrap, slotRef.current);
          if (!from || !matchesTest(kept, target) || !matchesTest(from, target))
            throw Error("This baby’s calendar or your access changed. Reopen Add before saving a test.");
        }
        if (diaperDetails && (!from || !diaperStillFits(state.bootstrap, kept, params.child) || from.child_id !== params.child || from.space_id !== kept.space_id))
          throw Error("Your access changed. Go back and reopen the diaper.");
        if (milestoneForm && (!from || from.child_id !== params.child || !boot.children.some((child) => child.id === params.child && child.birth_date)))
          throw Error("This child’s profile changed. Go back and reopen Firsts & memories.");
        if (childBooking && !boot.children.some((child) => child.id === childBooking && canChangeBaby(boot, child)))
          throw Error("This child’s profile or your access changed. Go back and reopen their visits.");
        if (!from) return null;
        if (parentAssignment && (!saved || !canChangeBaby(boot, saved) || from.child_id !== about.child_id))
          throw Error("Only a parent can assign this entry. Check the baby and try again.");
        if (attribution && params.assign && (!saved || from.child_id !== about.child_id ||
            !assignStillFits(b.state, state, saved as BabyRecord, about.child_id!)))
          throw Error("The entry or your access changed. Open it again from No child assigned.");
        const { files, existing: _, revision, base, event_edit: __, log_form: ___, shared: ____, on_today: _____, born_on: ______, ...record } = from,
          choice = choiceFor(boot, from),
          chosen = choice?.just_me ? { ...from.data, just_me: true } : from.data,
          // Only an entry going to the family can be shown to caregivers. Just me, or a baby who's only hers, sends none (#988).
          data = chosen.caregivers && !offersCaregivers(boot, from, records.find((row) => row.id === from.id)) ? { ...chosen, caregivers: false } : chosen;
        // A timed contraction's end goes by its own action, so what's saved keeps the end this phone has now.
        // An edit of a diaper says which photos it keeps, even none, so taking the last one off is said out loud. A copy
        // that held no list (a caregiver's, with the parents' photos kept from her) sends none, which keeps them all, even
        // if she's a parent by the time it syncs. A new one leaves an empty list out, so it hashes as it did before photos.
        let feedLink: { feed_id: string | null } | undefined;
        if (from.kind === "spit_up") {
          if (!from.existing && !boot.children.some(child => child.id === from.child_id && child.birth_date))
            throw Error("This child’s profile is no longer available.");
          if (files.length && !addsDiaperPhotos(boot, from.space_id)) throw Error("Only a parent can add spit-up photos.");
          const choice = from.data.feed_id === undefined && !from.existing ? autoFeed.current : from.data.feed_id ?? null;
          const feed = choice && pendingRecords(state).find(row => row.id === choice);
          if (feed && (!feedsBeforeSpitUp([feed], from).length || (feed.space_id ?? boot?.personal_space_id) !== (from.space_id ?? boot?.personal_space_id)))
            throw Error("Choose a feed for this child at or before the time of the spit-up, or choose None.");
          if (choice && !feed && choice !== openedEntry.current?.data.feed_id)
            throw Error("That feed is unavailable. Choose another feed or None.");
          if (choice !== null || data.feed_id === null) feedLink = { feed_id: choice };
        }
        const diaperData = from.kind === "diaper"
          ? { ...withDiaperTexture(data, data.texture, data.texture_note), ...(from.existing && data.attachment_ids ? { attachment_ids: data.attachment_ids } : {}) }
          : from.kind === "contraction" ? withTimerEnd(data, records.find((row) => row.id === from.id))
          : from.kind === "feeding" && othersBottle(from, records, records.find((row) => row.id === from.id) ?? openedEntry.current) ? withoutBottle({ data, revision }).data : data;
        return {
          ...(parentAssignment ? { assignment: true } : {}),
          id: mutationId, generation: from.generation ?? generationOf(boot, from.space_id) ?? generation, type: "save", ...(from.space_id ? { space_id: from.space_id } : {}),
          // A title changes only when she changes it. What's stored goes back byte for byte, whatever the body now says.
          // "Saved source" is the API's placeholder for a post with no title (DEFAULT_SOURCE_TITLE), not words she sees: it shows as a Saved post.
          record: { ...record, title: from.title === (from.kind === "journal" ? records.find((row) => row.id === from.id)?.title : undefined) ? from.title
            : from.title.trim() || firstLine(from) || (from.kind === "source" ? "Saved source" : kindWord(from.kind)),
            data: from.kind === "source" ? { ...data, source_text: data.source_text || from.body || undefined } : feedLink ? { ...diaperData, ...feedLink } : diaperData,
            ...(revision ? { revision } : {}) }, files,
          // A draft kept by an older build doesn't know what it saw, so it follows nothing.
          ...(base ?? from.existing ? { base: base ?? { after: [] } } : {}),
        };
      };
      const liveState = b.latest ? b.latest() : b.state;
      const mutation = build(parts[0], liveState),
        // The rest of a big Photo, each its own entry, queued in the same write as the first, in the order she picked.
        more = parts.slice(1).map((part, index) => build(part, liveState, partIds[index]));
      if (!mutation || more.some((one) => !one)) {
        retired.current = true;
        await b.commit((s) => {
          const drafts = { ...s.drafts };
          delete drafts[slotRef.current];
          return queueRemovedUploads(s, { ...s, drafts });
        });
        latest.current = null;
        setDraft(null);
        fail("You’re no longer in this family, so this draft was removed.");
        return;
      }
      const importMutation: Mutation | undefined = shouldProcess ? {
        id: Crypto.randomUUID(), generation, type: "import", record_id: d.id,
        ...(automatic && !process ? { automatic: true, automatic_epoch: b.state.bootstrap!.profile.auto_process_epoch ?? 0 } : {}), files: [],
      } : undefined;
      // A timed contraction's new end, held while its Undo shows. VoiceOver needs longer to reach Undo.
      const newEnd = d.kind === "contraction" && d.existing ? chosenEnd(d) : undefined, endId = Crypto.randomUUID(),
        reader = newEnd || parts.length > 1 ? await (async () => AccessibilityInfo.isScreenReaderEnabled())().catch(() => false) : false;
      const batchIds = new Set([id, ...partIds]);
      let batchUntil = 0, batchStamp = "", todayRoom = Infinity;
      let armBatch: ((until: number) => void) | undefined;
      let ended = false,
        // A Photo's "Show on Today", written with the entry itself, so there's no second write that could fail after it saved.
        today: "on" | "full" | "mine" | undefined;
      retired.current = true;
      let dropped = false;
      try {
        await b.commit((s) => {
          const drafts = { ...s.drafts };
          delete drafts[slotRef.current];
          // Built here, from what has landed by the time this write runs: the tap can land after she pressed Save.
          const settled = build(settledDraft(parts[0], s), s);
          if (!settled) {
            dropped = true;
            return queueRemovedUploads(s, { ...s, drafts });
          }
          const prepared: Mutation = {
            ...settled,
            record: {
              ...settled.record,
              revision:
                settled.record.revision ||
                (d.existing && !d.base ? s.records.find((r) => r.id === d.id)?.revision : undefined),
            },
            files: settled.files.map((f) => ({ ...f, uploaded_id: f.uploaded_id ?? s.fileUploads?.[f.id] })),
          };
          const boot = s.bootstrap ?? b.state.bootstrap!;
          const records = pendingRecords(s);
          const fit = (item: EditorDraft) => ({ ...item, child_id: fittingChild(boot, item, records.find((row) => row.id === item.id)) });
          const splitChild = pregnancyForVisit(d, boot.children, prepared.space_id);
          const split = d.kind === "event" ? splitEvent(snapshotVisit(fit(d), prepared.record.data.due_date_snapshot ?? dueFor(fit(d), splitChild, records), splitChild?.birth_date), splitId) : undefined;
          // One change holding both parts: this series can't end unless the next one starts.
          const targetMutation: Mutation = split ? { id: splitId, generation: prepared.generation, ...(prepared.space_id ? { space_id: prepared.space_id } : {}), type: "event_split", series: prepared.record, event: split, from_start: d.event_edit!.original_start, files: [], ...(prepared.base ? { base: prepared.base } : {}) } : prepared;
          // A timed contraction's new end goes by its own held action, and the save only if she changed more (`withNewEnd`).
          const saved = newEnd && targetMutation.type === "save"
            ? withNewEnd(s, targetMutation, { id: endId, at: newEnd, base: d.data.end_set?.id ?? null, hold: undoWindow(reader) })
            : addMutation(s, targetMutation);
          if (saved === s) {
            dropped = true;
            return queueRemovedUploads(s, { ...s, drafts });
          }
          ended = saved.outbox.some((m) => m.id === endId);
          let queued = saved;
          for (const [index, part] of parts.slice(1).entries()) {
            const next = build(part, s, partIds[index]),
              added = next && addMutation(queued, { ...next, files: next.files.map((f) => ({ ...f, uploaded_id: f.uploaded_id ?? s.fileUploads?.[f.id] })) });
            if (!added || added === queued) {
              dropped = true;
              return queueRemovedUploads(s, { ...s, drafts });
            }
            queued = added;
          }
          if (parts.length > 1) {
            batchUntil = Date.now() + undoShown(reader);
            const hold_until = new Date(batchUntil + undoGrace).toISOString();
            batchStamp = hold_until;
            armBatch = holdPhotoBatch(batchIds, hold_until);
            queued = { ...queued, outbox: queued.outbox.map(m => m.type === "save" && batchIds.has(m.id)
              ? { ...m, held_create: true, hold_until } : m) };
          }
          // What she took off goes from the earlier saves this edit was built on, now that it's saved (#996).
          const kept = d.existing && targetMutation.type === "save" ? withoutTakenOff(queued, targetMutation) : queued;
          const child = settled.record.child_id;
          // A caregiver, with Today shared, has no Today to put it on.
          today = entryMode === "photo" && targetMutation.type === "save" && !!child && d.on_today !== false && d.files.some((file) => file.mime_type.startsWith("image/"))
            && canChangeToday(s.bootstrap, s.bootstrap?.children.find((one) => one.id === child))
            ? !sharesToday(s.bootstrap, child, prepared.space_id) ? "mine" : roomOnToday(s, child) ? "on" : "full" : undefined;
          if (today === "on" && child) todayRoom = roomOnToday(s, child);
          return queueRemovedUploads(s, { ...(importMutation ? addMutation(kept, importMutation) : kept), drafts, ...savedInEditor(s, slotRef.current, targetMutation.id),
            ...(today === "on" ? { todayPending: [...(s.todayPending ?? []).filter((one) => one.record !== d.id), ...parts.map(part => ({ record: part.id, child: child!, ...(parts.length > 1 ? { batch: d.id } : {}) }))] } : {}) });
        });
      } catch (failure) {
        armBatch?.(0);
        retired.current = false;
        throw failure;
      }
      if (armBatch) {
        batchUntil = Date.now() + undoShown(reader);
        armBatch(batchUntil + undoGrace);
      }
      if (dropped) {
        latest.current = null;
        setDraft(null);
        fail("You’re no longer in this family, so this draft was removed.");
        return;
      }
      latest.current = null;
      let callForSpitUp: SpitUpCall | null = null;
      if (mutation.type === "save" && mutation.record.kind === "spit_up") {
        const entry = mutation.record, read = spitUpRead.current;
        let history: BabyRecord[] | undefined;
        // Either flag is enough by itself. Give an in-flight read a short chance to complete before falling back to the phone's rows.
        if (read && entry.data.type === "vomit" && !spitUpFlags(entry.data) && b.online !== false && !b.unreachable) {
          let timer: ReturnType<typeof setTimeout> | undefined;
          try {
            history = await Promise.race([
              read().catch(() => undefined),
              new Promise<undefined>(resolve => { timer = setTimeout(() => resolve(undefined), 3000); }),
            ]);
          } finally {
            clearTimeout(timer);
          }
        }
        if (!b.current()) return;
        const rows = history ?? pendingRecords(b.latest?.() ?? b.state),
          previous = d.existing ? saved : undefined;
        callForSpitUp = !previous || !spitUpCall(previous, rows) ||
          (!!entry.data.bile && !previous.data.bile) || (!!entry.data.blood && !previous.data.blood) ? spitUpCall(entry, rows) : null;
      }
      const showSpitUpCall = (openEntry?: () => void) => callForSpitUp && spitUpAlert({ call: callForSpitUp, childId: d.child_id,
        bootstrap: b.latest?.().bootstrap ?? b.state.bootstrap, then: openEntry, openHelp: () => router.navigate("/help"), failed: toast });
      // She left while it was saving: it's still said, and takes her nowhere.
      if (gone.current && mutation.type === "save" && mutation.record.kind === "spit_up") {
        showSpitUpCall();
        void b.sync();
        return;
      }
      if (d.kind === "event") {
        const timezone = b.state.bootstrap!.profile.timezone, today = dayKey(profileToday(new Date(), timezone));
        toast(d.event_edit?.scope === "future" ? "Saved. This date and later ones changed."
          : `${d.title.trim()} saved for ${dayName(visitDayOf(d.occurred_at, d.data, timezone), today, !d.data.completed_test)}.`);
        void b.sync();
        // A split leaves the screen behind this one showing a date its series no longer has.
        if (splitEvent(d, splitId)) router.dismissTo("/(tabs)/tracker");
        else router.back();
        return;
      }
      if (mutation.type === "save" && isCare(d.kind) && !d.existing) {
        // Quick logs return to Today; the new entry can be undone from there.
        const undo = undoSaved(b, mutation.record);
        toast(`${careSummary(d.kind, d.data, d.occurred_at)} · ${friendlyTime(d.occurred_at, undefined, b.state.bootstrap!.profile.timezone)}`, {
          label: "Undo",
          onPress: async () => {
            try {
              await undoneHere(d.id, undo);
              toast("Undone.");
            } catch (e) {
              toast(messageFor(e));
            }
          },
        });
        void b.sync();
        // From a quick log's Add photo & details she goes back where she tapped it: Today, Tracker's day, or under Add.
        if (callForSpitUp) showSpitUpCall(() => router.replace({ pathname: "/record/[id]", params: { id: d.id } }));
        else if (diaperDetails || d.kind === "spit_up") router.back();
        else router.dismissTo("/(tabs)/(today)");
        return;
      }
      if (ended) {
        // Undo's time starts once it's written, and the new end waits that long too, so Undo never reaches the other phone.
        const timezone = b.state.bootstrap!.profile.timezone;
        let until = Date.now() + undoShown(reader);
        // The end is queued and the draft gone by now, so a failed write here still leaves, with the Undo the hold it has allows.
        await holdLonger(b, [endId], until + undoGrace).catch(() => {
          const queued = (b.latest ? b.latest() : b.state).outbox.find((m) => m.id === endId);
          until = Math.min(until, (queued ? heldUntil(queued) : 0) - undoGrace);
        });
        endUndo = { recordId: d.id, dismiss: toast(`Ends ${friendlyTime(newEnd!, undefined, timezone)} · lasted ${secondsWords((new Date(newEnd!).getTime() - new Date(d.occurred_at).getTime()) / 1000)}`, {
          label: "Undo", until, held: true,
          onPress: async () => {
            endUndo = undefined;
            try { await undoSetEnd(b, endId); toast("Undone."); } catch (e) { toast(messageFor(e)); }
          },
        }) };
        void b.sync();
        router.dismissTo({ pathname: "/record/[id]", params: { id: d.id } });
        return;
      }
      if (entryMode && mutation.type === "save") {
        // A Photo or a Note goes back where she started. A Photo's pictures go on Today once uploaded, unless she said not.
        // Its Undo stays (the album shows a photo only once it's uploaded), with Open album beside it (Leon, Dec 10).
        // A big Photo's Undo takes back every entry it was saved as.
        const album = entryMode === "photo" && mutation.record.child_id;
        const undo = parts.length === 1 ? undoSaved(b, mutation.record) : async () => {
          if (Date.now() > batchUntil) throw Error("Uploading has started. Remove photos in the album.");
          // Reserve the batch at tap time, even if another vault write is ahead of Undo.
          const release = holdPhotoBatch(batchIds, batchStamp, true);
          try {
            await b.commit(state => {
              const held = state.outbox.filter(m => batchIds.has(m.id));
              if (held.length !== parts.length || held.some(m => m.type !== "save" || !m.held_create || m.hold_until !== batchStamp || m.sent || m.attempts || m.error || m.conflict))
                throw Error("Uploading has started. Remove photos in the album.");
              const next = held.reduce((s, m) => withoutChain(s, m), state);
              return { ...next, todayPending: next.todayPending?.filter(one => one.batch !== d.id) };
            });
          } finally {
            release(batchUntil + undoGrace);
            void b.sync();
          }
        };
        const split = parts.length > 1 ? `Saved as ${parts.length} entries.` : "";
        let confirmation = "Saved";
        if (entryMode === "photo") {
          if (today === "full") confirmation = split ? `${split} ${todayFull}` : todayFull;
          else if (today === "mine") confirmation = `${split || "Saved."} ${notShared}`;
          else if (today === "on" && todayRoom < d.files.length)
            confirmation = `${split || "Saved to the album."} Only ${todayRoom} more ${todayRoom === 1 ? "photo fits" : "photos fit"} on Today.`;
          else if (today === "on") confirmation = split ? `${split} Photos appear on Today as they sync.`
            : b.online ? "Saved · on Today" : "Saved · on Today once it’s synced";
          else if (split) confirmation = `${split} Their photos upload while Håfa Baby is open.`;
        }
        if (d.files.some(file => file.video_upload_id)) confirmation += " · Video still uploading";
        toast(confirmation,
          entryMode === "note" ? { label: "See in Journal", onPress: () => openJournal("journal") }
          : { label: "Undo", ...(batchUntil ? { held: true, until: batchUntil } : {}), onPress: async () => { try { await undo(); toast("Undone."); } catch (e) { toast(messageFor(e)); } } },
          ...album ? [{ label: "Open album", onPress: () => router.push({ pathname: "/photos", params: { child: album } }) }] : []);
        void b.sync();
        router.back();
        return;
      }
      // New photos on a moment or a first can go on Today: straight away from Today's tile, or with one tap on the toast.
      const child = mutation.type === "save" ? mutation.record.child_id : null,
        photos = !d.existing && !!child && (isMoment(d) || d.kind === "milestone") && d.files.some((file) => file.mime_type.startsWith("image/"))
          && canChangeToday(b.latest().bootstrap, b.latest().bootstrap?.children.find((one) => one.id === child)),
        full = photos && params.today ? await showOnToday(d.id, child!) : undefined, onToday = photos && !!params.today && !full;
      toast(
        shouldProcess
          ? "Source saved. Processing can continue in the background."
          : d.files.some(file => file.video_upload_id) ? "Saved · Video still uploading"
          : onToday ? "Saved · on Today"
          : full && full !== todayFull ? `Saved. ${full}` : full ?? (b.online
            ? "Saved. Your changes are syncing."
            : "Saved privately on this device."),
        // Offered only while there's room, so a full Today never gets a button that can only say no.
        onToday ? undefined : photos && sharesToday(b.latest().bootstrap, child!, mutation.space_id) && roomOnToday(b.latest(), child!) ? { label: "Show on Today", onPress: async () => { toast((await showOnToday(d.id, child!)) ?? "On Today."); } }
        // Something new, written from Add, has no list behind it to go back to.
        : !d.existing && (d.kind === "journal" || d.kind === "question") ? { label: "See in Journal", onPress: () => openJournal(d.kind) } : undefined
      );
      void b.sync();
      // New milestones and photos added from another page go back to the list that opened them.
      const openEntry = () => router.dismissTo(shouldProcess ? "/(tabs)/library" : { pathname: "/record/[id]", params: { id: d.id } });
      if ((milestoneForm || (params.photo && params.moment)) && router.canGoBack()) router.back();
      else if (callForSpitUp) showSpitUpCall(openEntry);
      else openEntry();
  }
  function discard() {
    const state = b.latest?.() ?? b.state;
    const blocked = diaperDetails && latest.current && !diaperStillFits(state.bootstrap, latest.current, params.child);
    const expected = staleTest.current ?? staleAssignment.current ?? (blocked ? state.drafts[slotRef.current] : undefined);
    // A saved entry's changes go, and the entry stays as it was saved: this never deletes it.
    const saved = !!latest.current?.existing;
    Alert.alert(saved ? "Discard your changes?" : "Discard this draft?", saved ? "The saved entry stays as it was." : "This removes the unfinished draft from this device.", [
      { text: "Keep writing", style: "cancel" },
      {
        text: saved ? "Discard changes" : "Discard draft",
        style: "destructive",
        onPress: () =>
          void run(async () => {
            retired.current = true;
            try {
              const stale = expected;
              if (stale || blocked) {
                await b.commit(s => {
                  const slot = slotRef.current;
                  if ((staleTest.current && !testTarget(s.bootstrap, slot)) ||
                      (diaperDetails && latest.current && stale && stale.id !== latest.current.id) ||
                      JSON.stringify(s.drafts[slot]) !== JSON.stringify(stale))
                    throw new Error("The draft changed. Open it again.");
                  const drafts = { ...s.drafts };
                  delete drafts[slot];
                  return queueRemovedUploads(s, { ...s, drafts });
                });
              } else await b.saveDraft(slotRef.current, null);
            } catch (error) {
              retired.current = false;
              throw error;
            }
            latest.current = null;
            router.back();
          }),
      },
    ]);
  }
  // Doctor questions and posts open on the writing area; other kinds keep notes after their details. A journal entry has its own page.
  const writing = !!draft && (draft.kind === "question" || draft.kind === "source");
  /** Its fields hold what she's typed, and the draft holds the last that made sense, so typing "37." doesn't lose the dot. */
  function logForm(form: LogForm, base: Record<string, unknown>) {
    try {
      const id = openedAs.current!.tracker!.id, made = dataFrom(id, form, base);
      logFormProblem.current = "";
      // The Birth record's going-home weight keeps its title, which is what marks one made again (lib/birth-sync.ts).
      change({ data: made, title: draft && isGoingHome(draft) ? draft.title : logTitle(id, form), log_form: form });
    } catch (e) {
      // Kept with the draft, so a half-typed or cleared number comes back as she left it.
      logFormProblem.current = messageFor(e);
      change({ log_form: form });
    }
  }
  if (draft && openedAs.current?.id !== draft.id) {
    const opened = trackerFor(draft);
    openedAs.current = { id: draft.id, tracker: opened };
    // A form that couldn't be saved when it was left still can't.
    if (draft.log_form && opened) { try { dataFrom(opened.id, draft.log_form, draft.data); logFormProblem.current = ""; } catch (e) { logFormProblem.current = messageFor(e); } }
  }
  const log = draft ? openedAs.current?.tracker : undefined, isLog = log?.opens === "panel";
  const growthVisit = draft?.kind === "growth" ? draft.data.event_id : undefined,
    growthVisitInfo = useVisitInfo(b, typeof growthVisit === "string" ? [growthVisit] : []),
    growthChild = draft?.kind === "growth" ? b.state.bootstrap?.children.find((child) => child.id === draft.child_id) : undefined,
    growthZone = b.state.bootstrap?.profile.timezone,
    standingGrowth = !!growthChild && !!draft && olderChild(growthChild, keyDate(
      measurementDay(draft, recordDay(draft.occurred_at, growthZone), growthZone, growthVisitInfo)));
  // A diaper's photos go where it does: a saved one stays in its space, and a new one follows its baby.
  const diaperSpace = draft && (draft.kind === "diaper" || spitUp) ? draft.existing ? b.records.find((row) => row.id === draft.id)?.space_id ?? draft.space_id : draft.space_id ?? spaceForNew(b.state, draft) : undefined,
    diaperPhotos = (draft?.kind === "diaper" || spitUp) && addsDiaperPhotos(b.state.bootstrap, diaperSpace);
  // A saved bottle's album (#1242) stays in the feed's space, and is a parent's to add to, as a diaper's is.
  const feedSpace = draft && logAlbum(draft) && draft.kind === "feeding" ? b.records.find((row) => row.id === draft.id)?.space_id ?? draft.space_id : undefined,
    feedPhotos = !!draft && draft.kind === "feeding" && logAlbum(draft) && addsDiaperPhotos(b.state.bootstrap, feedSpace),
    photoSpace = draft?.kind === "feeding" ? feedSpace : diaperSpace,
    notBottle = draft?.kind === "feeding" && draft.data.method !== "bottle";
  /**
   * The bottle's album in the one order she sees, moves and saves: its saved photos in their order (one uploaded from
   * this phone shows from its copy, in its place), then new ones in the order chosen, which is where the save puts them
   * (`withUploads`).
   */
  const album: { key: string; id?: string; file?: LocalFile }[] = feedPhotos && draft ? [
    ...(draft.data.attachment_ids ?? []).map((id) => ({ key: id, id, file: draft.files.find((f) => (f.uploaded_id ?? b.state.fileUploads?.[f.id]) === id) })),
    ...draft.files.filter((f) => !(draft.data.attachment_ids ?? []).includes(f.uploaded_id ?? b.state.fileUploads?.[f.id] ?? "")).map((file) => ({ key: file.id, file })),
  ] : [];
  /** A new photo can't go before a saved one until it's saved too: it has no place in the saved list yet. */
  const movable = (index: number) => index > 0 && !(album[index].id === undefined && album[index - 1].id !== undefined);
  /** One place earlier: swapped with the photo shown just above it, so the order she sees is the order saved. */
  const moveEarlier = (index: number) => {
    if (!movable(index)) return;
    const item = album[index], previous = album[index - 1];
    if (item.id && previous.id) {
      const ids = [...(latest.current!.data.attachment_ids ?? [])], at = ids.indexOf(item.id), before = ids.indexOf(previous.id);
      [ids[before], ids[at]] = [ids[at], ids[before]];
      data({ attachment_ids: ids });
    } else if (item.file && previous.file) {
      const files = [...latest.current!.files], at = files.findIndex((f) => f.id === item.file!.id), before = files.findIndex((f) => f.id === previous.file!.id);
      [files[before], files[at]] = [files[at], files[before]];
      change({ files });
    }
  };
  // On a new milestone, a caregiver can attach their own photos, as from Add a first's Photo editor.
  // The existing editor's controls for changing a saved milestone's photos are still for parents.
  const milestonePhotos = draft?.kind === "milestone" && (milestoneForm || addsDiaperPhotos(b.state.bootstrap,
    draft.existing ? b.records.find((row) => row.id === draft.id)?.space_id ?? draft.space_id : draft.space_id ?? spaceForNew(b.state, draft)));
  // Off unless she ticks it, one entry at a time. Unticked is sent as false, so taking it back is said out loud.
  const caregiverBox = draft && offersCaregivers(b.state.bootstrap, draft, b.records.find((row) => row.id === draft.id)) && <Choice label={caregiverChoice.label}
    detail={caregiverChoice.detail} selected={!!draft.data.caregivers} onPress={() => data({ caregivers: !draft.data.caregivers })} />;
  // A contraction the timer touched (see startLocked): its start stays as the timer set it; its end has its own action.
  const finishedBreast = draft?.kind === "feeding" && draft.data.method === "breast" && !["running", "unknown_end"].includes(draft.data.state ?? "");
  const timesLocked = draft?.kind === "contraction" && startLocked(b.records.find((r) => r.id === draft.id));
  const notesField = draft && ((!["feeding", "sleep", "diaper"].includes(draft.kind) || showDetails) && (
        <Field
          label={
            draft.kind === "source"
              ? "Your notes or pasted source text"
              : draft.kind === "question"
                ? "What would you like to ask?"
                : (milestoneForm || spitUp) ? "Note (optional)" : "Notes"
          }
          multiline
          value={draft.body}
          onChange={(body) => change({ body })}
          placeholder="Write anything you want to keep with this entry."
        />
      ));
  if (readOnlyDraft === "changed")
    return <Screen title="Your draft" back><Notice error>The draft changed. Open it again to see the latest version.</Notice></Screen>;
  if (readOnlyDraft) {
    const recovered = readOnlyDraft === "private";
    const savedDraft = staleAssignment.current;
    const unfinished = savedDraft && (!params.id || savedDraft.id === params.id) && b.state.drafts[openedSlot] === savedDraft;
    return (
      <Screen title={recovered ? "Recovered photo" : "Your draft"} back>
        <Notice>{recovered ? "Private recoveries are read-only. Open this entry in Journal to view it."
          : "The saved entry couldn’t be checked. Reopen this draft when connected to try again."}</Notice>
        {unfinished && <>
          <Copy>You can copy your text before discarding this draft. The saved entry stays unchanged.</Copy>
          {!!savedDraft.title && <Copy selectable>{savedDraft.title}</Copy>}
          {!!savedDraft.body && <Copy selectable>{savedDraft.body}</Copy>}
          <Button variant="discard" icon="arrow-undo-outline" title="Discard this draft" disabled={busy} onPress={discard} />
        </>}
        {!!error && <Notice error>{error}</Notice>}
      </Screen>
    );
  }
  if (!draft && !error && (entryMode ? "journal" : params.kind ?? b.state.drafts[openedSlot]?.kind ?? b.records.find((r) => r.id === params.id)?.kind) === "journal") return <ComposerOpening />;
  if (!draft)
    return (
      <Screen title="Your draft" back>
        {error ? <Notice error>{error}</Notice> : <Loading />}
        {(staleAssignment.current || (staleTest.current && testTarget(b.state.bootstrap, openedSlot))) && <Button variant="discard" icon="arrow-undo-outline" title="Discard this draft" disabled={busy} onPress={discard} />}
        {!staleAssignment.current && deleteButton}
      </Screen>
    );
  if (diaperDetails && !diaperStillFits(b.state.bootstrap, draft, params.child))
    return <Screen title="Diaper" back>
      <Notice>Your access changed. This diaper can’t be saved here.</Notice>
      {b.state.drafts[openedSlot]?.id === draft.id &&
        <Button variant="discard" icon="arrow-undo-outline" title="Discard this draft" disabled={busy} onPress={discard} />}
    </Screen>;
  // A parent's own visit, opened by a link or a draft from before: only its line, with nothing to save or delete (Dec 10).
  const live = draft.existing ? b.records.find((row) => row.id === draft.id) : undefined;
  const stored = draft.existing ? live ?? openedEntry.current : undefined;
  /** From No child assigned, an entry on no baby is offered only its own space's babies, and only to a parent there (#1207). */
  const choicesFor = (boot: Bootstrap, d: EditorDraft) =>
    params.assign ? (d.existing && stored && !stored.child_id ? assignChoices(boot, stored) : []) : babiesFor(boot, d, stored);
  if (draft.data.completed_test && familySpaces(b.state.bootstrap).some(space => space.id === draft.space_id && space.role === "caregiver"))
    return <Screen title="Test" back><Notice>Only a parent can change this test.</Notice></Screen>;
  if (draft.kind === "event" && stored && parentsVisit(b.state.bootstrap, stored, b.owner)) return (
    <Screen title="Edit event" back><Notice>{parentsVisitLine(b.state.bootstrap, stored.space_id)}</Notice></Screen>
  );
  // Compare a recurring edit with the selected date, including its exceptions, rather than the series start.
  const original = live ?? (fetched?.id === draft.id ? fetched : undefined);
  const comparison = original && draft.event_edit
    ? { ...original, ...occurrenceDraft(original, draft.event_edit.original_start, draft.event_edit.scope) }
    : original;
  const hasEdits = !!draft.existing && discardable(draft, comparison, inheritedFiles(b.state, draft.id), b.state.fileUploads);
  if (draft.kind === "event") return (
    <Screen title={draft.existing ? "Edit event" : params.from ? "Book the next visit" : door.test ? "Log a test" : params.category === "appointment" ? "Book a visit" : "Add to the calendar"} back
      footerBelow
      footer={<Button title={draft.existing ? "Save changes" : params.from ? "Save next visit" : door.test ? "Save test" : "Save event"} icon="checkmark" size="lg" busy={busy} onPress={() => void save()} />}>
      <Stack.Screen options={headerActions(<CareActions />)} />
      <EventFields draft={draft} change={change} quick={!params.from && !door.test} test={!!draft.data.completed_test} today={dayKey(profileToday(new Date(), b.state.bootstrap!.profile.timezone))} />
      {movesAwayFromDateChanges(draft) && <Notice>Changes you made to single dates won’t carry over to the new dates. If you don’t want that, leave the first date as it is.</Notice>}
      {/* Nothing typed yet is nothing to throw away, and back already leaves. */}
      {(draft.existing ? hasEdits : !!params.from || !!draft.title.trim() || (door.test && testWords(draft))) &&
        <Button variant="discard" icon="arrow-undo-outline" title={draft.existing ? "Discard changes" : "Discard draft"} disabled={busy} onPress={discard} />}
      {deleteButton}
    </Screen>
  );
  const assigningSpitUp = spitUp && draft.existing && !stored?.child_id;
  const whoFor = <Chips
    value={fittingChild(b.state.bootstrap!, draft, b.records.find((row) => row.id === draft.id)) ?? ""}
    label="Who is this for?"
    options={[
      // Care always belongs to a baby; older general care entries can still be reassigned.
      ...(!assigningSpitUp && (isCare(draft.kind) || staysWithBaby(draft) || log?.about === "baby") && b.state.bootstrap!.children.some((c) => c.id === draft.child_id)
        ? []
        : [{ label: "For me / general", value: "" }]),
      ...choicesFor(b.state.bootstrap!, draft).map((c) => ({ label: assignmentLabel(c, b.state.bootstrap!), value: c.id })),
    ]}
    onChange={(id) => chooseBaby(id || null)}
  />;
  // A doctor question with several babies says whose it is before Save, not under a toggle (#1206).
  const detailsOnly = ["collection", "source"].includes(draft.kind) || (draft.kind === "question" && b.state.bootstrap!.children.length < 2),
    stool = draft.kind === "diaper" ? stoolCall(draft.data, b.state.bootstrap!.children.find((one) => one.id === draft.child_id)?.birth_date, new Date(draft.occurred_at), b.state.bootstrap!.profile.timezone) : null,
    detailsBaby = diaperDetails || milestoneForm || (spitUp && !assigningSpitUp) ? b.state.bootstrap!.children.find((one) => one.id === draft.child_id) : undefined,
    whoShown = <>
      {/* A milestone or quick diaper from a child's page stays with that child. */}
      {detailsBaby ? <Copy kind="small">{`For ${assignmentLabel(detailsBaby, b.state.bootstrap!)}`}</Copy>
        : !milestoneForm && log?.about !== "her" && b.state.bootstrap!.children.length > 0 && whoFor}
      {!!babyNotice && <Notice error>{babyNotice}</Notice>}
    </>;
  const sharing = (() => { const choice = choiceFor(b.state.bootstrap, draft);
    return choice && <>
      <Choice label="Family" detail={sharedDetail(draft.kind)} selected={choice.shared} onPress={() => { sharingChosen.current = true; change({ shared: true }); }} />
      <Choice label="Just me" selected={!choice.shared} onPress={() => { sharingChosen.current = true; change({ shared: false }); }} />
    </>; })();
  if (draft.kind === "journal") {
    const clinician = <Choice
      label="My clinician told me this"
      detail="Marks it as a clinician instruction. It’s your label; AI does not verify it."
      selected={draft.data.provenance === "clinician_instruction"}
      onPress={() => data({ provenance: draft.data.provenance === "clinician_instruction" ? "caregiver_observation" : "clinician_instruction" })}
    />;
    const boot = b.state.bootstrap!, choice = choiceFor(boot, draft), row = b.records.find((r) => r.id === draft.id), babies = boot.children,
      forBaby = babies.length > 1 ? babies.find((baby) => baby.id === fittingChild(boot, draft, row)) : undefined, mode = draft.existing ? undefined : entryMode,
      sharingChips = choice && <FilterChips label="Who can see this" wrap maxFontSizeMultiplier={mode ? rowChipLimit : 1.6} value={choice.shared ? "shared" : "just_me"} options={[{ label: "Family", value: "shared" }, { label: "Just me", value: "just_me" }]}
        onChange={(value) => { sharingChosen.current = true; change({ shared: value === "shared" }); }} />;
    // A Photo's and a Note's rows, each there from the first draw. One that can't be used says why in its place (UI-07).
    // One baby for every row and for Save: the one this entry can really be for, as Save sends it.
    const first = firstHeld(boot, draft), view = { ...draft, first, child_id: fittingChild(boot, savedShape(boot, draft), row) ?? null },
      about = view.child_id ?? "", family = familySpaces(boot)[0],
      sharingRow = !family ? null : first ? <RowLine>{firstsWhere(b.state, view)}</RowLine>
        : sharingChips ? <Row>{sharingChips}</Row> : <RowLine>Only you can see this</RowLine>,
      // Showing caregivers is a family parent's choice, for an entry going to the family: a first goes with its baby.
      shownTo = family?.role === "parent" && (offersCaregivers(boot, savedShape(boot, view))
        ? <SwitchRow label={caregiverChoice.label} on={!!draft.data.caregivers} onPress={() => data({ caregivers: !draft.data.caregivers })} />
        : <RowLine>Caregivers don’t see this</RowLine>),
      rows = mode && <>
        {/* Its chips never change with a tap below it, and a family with several babies may need a second line. */}
        {/* A first was the other baby's, so choosing someone else takes First off: chooseBaby does, only once she's moved. */}
        <View style={{ minHeight: 52, justifyContent: "center" }}><FilterChips label="About" wrap maxFontSizeMultiplier={1.6} value={about} onChange={(id) => chooseBaby(id || null)} options={[...choicesFor(boot, draft).map((baby) => ({ label: assignmentLabel(baby, boot), value: baby.id })), { label: "Me", value: "" }]} /></View>
        {mode === "photo" ? noFirstReason(boot, view) ? <RowLine>{noFirstReason(boot, view)}</RowLine>
          : <SwitchRow label="First" on={first} onPress={() => change({ first: !first })} />
          : <SwitchRow label="Worried about this" on={isConcern(draft)} onPress={() => data({ concern: !isConcern(draft) })} />}
        {sharingRow}
        {mode === "photo" && shownTo}
        {mode === "photo" && (!view.child_id ? <RowLine>Only a baby’s photos go on Today</RowLine>
          : canChangeToday(b.state.bootstrap, b.state.bootstrap?.children.find((one) => one.id === view.child_id)) && <SwitchRow label="Show on Today" on={draft.on_today !== false} onPress={() => change({ on_today: draft.on_today === false })} />)}
        {/* Last, so the rows above never move while a big pick is made ready. */}
        {mode === "photo" && preparing && <RowLine>{`Getting photos ready · ${preparing.done} of ${preparing.total}`}</RowLine>}
      </>;
    return <JournalComposer draft={draft} change={change} mode={mode} rows={rows} concern={isConcern(draft)} moment={isMoment(draft)} photoFirst={!!params.photo || mode === "photo"} photoMax={photoCap(draft)} caregivers={!mode && caregiverBox} titleHidden={hideTitle.current} saved={saved && changed.current} error={error} busy={busy}
      preparingVideo={preparingVideo} sharing={!mode && sharingChips}
      status={mode ? undefined : [forBaby ? assignmentLabel(forBaby, boot) : params.assign && !draft.child_id ? "No child assigned" : "", !choice && visibilityWord(row ?? draft, boot)].filter(Boolean).join(" · ") || undefined}
      canDiscard={draft.existing ? hasEdits : keepDraft(draft, changed.current)}
      onAttach={(type) => void choose(type)}
      onRemoveFile={removeFile}
      onRemoveSaved={(id) => change({ data: { ...latest.current!.data, attachment_ids: latest.current!.data.attachment_ids?.filter((value) => value !== id) } })}
      onSave={() => void save()} onDiscard={discard} deleteButton={deleteButton}
      details={<>
        {/* A Photo and a Note say these on the page. */}
        {!mode && babies.length > 0 && <View style={{ gap: 8 }}><Copy kind="small">Who is this for?</Copy>{whoFor}</View>}
        {!mode && !!babyNotice && <Notice error>{babyNotice}</Notice>}
        {!mode && caregiverKeeps(b.state, draft) && <Copy kind="small" tone="muted">Only you can see this. It isn’t shared with the family.</Copy>}
        {!!writingWhere(b.state, draft) && <Copy kind="small" tone="muted">{writingWhere(b.state, draft)}</Copy>}
        {/* A good moment isn't something a clinician said. */}
        {!isMoment(draft) && mode !== "photo" && clinician}
        {!!draft.data.paste_origin && (!row?.created_by || row.created_by === b.owner) && <Button secondary title="Remove original words" disabled={busy} onPress={() => data({ paste_origin: null })} />}
      </>} />;
  }
  // A saved log's time is what's most often put right, so it's the first thing on its form, in the same place whatever
  // else changes there: a finished breast feed's Started is the same field, with its length under Side as before.
  const dateFirst = !!draft.existing && !spitUp && (isCare(draft.kind) || draft.kind === "kick_session" || moreKinds.includes(draft.kind)),
    timing = finishedBreast ? timingForEdit(draft) : undefined,
    // "It just ended" works the start out from the length: that one shows here, and none until there's a length.
    started = timing && (timing.start || feedInterval(timing, new Date(), undefined, undefined, draft.data).start || null),
    whenFields = <>
      {dateFirst && timing && <DateField label="Started" value={started} initialValue={new Date().toISOString()} keepsSteps disabled={busy} timeZone={b.state.bootstrap!.profile.timezone}
        nudges={() => ({ latest: new Date() })}
        onChange={(iso) => { const start = onMinute(iso); setError(""); change({ feed_timing: { ...timing, start, endedNow: undefined }, occurred_at: start }); }} />}
      {!spitUp && draft.kind !== "collection" && draft.kind !== "milestone" && (!writing || showDetails) && !timesLocked && !finishedBreast && <DateField
        label={draft.kind === "feeding" && draft.data.method === "breast" ? "Started" : draft.kind === "sleep" ? "Sleep started" : draft.kind === "contraction" ? "Started" : "Date and time"}
        value={draft.occurred_at}
        timeZone={isCare(draft.kind) || moreKinds.includes(draft.kind) ? b.state.bootstrap!.profile.timezone : undefined}
        onChange={(occurred_at) => change({ occurred_at })}
        // A log's time is fixed a few minutes at a time, and never past its own end or now. A contraction lasts at least a second.
        nudges={isCare(draft.kind) || moreKinds.includes(draft.kind) || draft.kind === "contraction"
          ? () => ({ latest: new Date(Math.min(Date.now(), draft.data.end_at ? new Date(draft.data.end_at).getTime() - (draft.kind === "contraction" ? 1000 : 0) : Infinity)) }) : undefined}
      />}
      {draft.kind === "sleep" && (
        <>
          <Choice
            label="Sleep has ended"
            detail="Leave off to keep this sleep open. You can finish it from its entry."
            selected={!!draft.data.end_at}
            onPress={() => data({ end_at: draft.data.end_at ? undefined : new Date().toISOString() })}
          />
          {draft.data.end_at && (
            <DateField label="Sleep ended" value={draft.data.end_at} timeZone={b.state.bootstrap!.profile.timezone} onChange={(end_at) => data({ end_at })}
              nudges={() => ({ earliest: new Date(draft.occurred_at), latest: new Date() })} />
          )}
        </>
      )}
    </>;
  const renderEditor = (spitUpFeeds?: SpitUpHistory) => (
    <Screen
      title={
        draft.existing
          ? "Edit " + kindWord(draft.kind).toLowerCase()
          : milestoneForm ? "Add a milestone" : draft.kind === "source"
            ? "Save a post"
            : draft.kind === "question"
                ? "For your next visit"
                : draft.kind === "milestone" ? "Add a first" : kindWord(draft.kind)
      }
      back
      footerBelow
      footer={<Button title={draft.existing ? "Save changes" : draft.kind === "collection" ? "Save category" : draft.kind === "source" ? "Save post" : "Save " + kindWord(draft.kind).toLowerCase()} icon="checkmark" size="lg" busy={busy} onPress={() => void save()} />}
      // Said once there's a change to keep: a saved entry only opened has none.
      subtitle={spitUp ? undefined : saved && (!draft.existing || hasEdits || !!logFormProblem.current) ? "Draft saved privately on this device." : "Your draft stays here while you write."}
    >
      <Stack.Screen options={headerActions(<CareActions />)} />
      {/* For a question, a post or a category it's an optional detail, so it opens under the toggle that shows it. */}
      {dateFirst && whenFields}
      {!detailsOnly && whoShown}
      {!!keptNotice && <Notice>{keptNotice}</Notice>}
      {!!params.assign && draft.existing && !b.records.find((one) => one.id === draft.id)?.child_id && <Copy kind="small" tone="muted">Choose who this is for, then save. You’ll confirm before anything changes.</Copy>}
      {!!writingWhere(b.state, draft) && <Copy kind="small" tone="muted">{writingWhere(b.state, draft)}</Copy>}
      {caregiverKeeps(b.state, draft) && <Copy kind="small" tone="muted">Only you can see this. It isn’t shared with the family.</Copy>}
      {draft.kind === "source" && <Field label="Original link" purpose="url" value={draft.data.url ?? ""}
        onChange={(url) => data({ url })} placeholder="https://…" />}
      {writing && notesField}
      {sharing}
      {draft.kind === "question" && !draft.existing && <QuestionVisit draft={draft} change={change} child={params.child ?? (startsForAll ? undefined : params.startFor)} restored={restored.current || startsForAll} />}
      {writing && <Button variant="ghost" title={showDetails ? "Hide optional details" : "Add photo, title or details"} onPress={() => setShowDetails(!showDetails)} />}
      {detailsOnly && showDetails && whoShown}
      {spitUpFeeds && <>
        <SpitUpFields missing={missingAmount} when={<DateField label="Date and time" value={draft.occurred_at} timeZone={b.state.bootstrap!.profile.timezone}
          onChange={occurred_at => change({ occurred_at })} nudges={() => ({ latest: new Date() })} />} entry={draft} existing={draft.existing} autoFeed={autoFeed} change={data} feeds={spitUpFeeds.all} baby={b} />
      </>}
      {!spitUp && isLog && log!.id !== "note" && <LogFields id={log!.id} start={draft.log_form ?? formFrom(log!.id, draft.data, draft.title, b.units)} standing={standingGrowth} onChange={(form) => logForm(form, draft.data)} />}
      {!spitUp && !isLog && draft.kind !== "contraction" && ((!["feeding", "sleep", "diaper", "question", "source"].includes(draft.kind)) || showDetails) && (
        <Field
          label={["feeding", "sleep", "diaper"].includes(draft.kind) ? "Label (optional)" : writing ? "Title (optional)" : draft.kind === "milestone" && !milestoneForm ? "What was it?" : "Title"}
          maxLength={titleLimit}
          value={draft.title}
          onChange={(title) => change({ title })}
          placeholder={
            draft.kind === "source"
              ? "Breastfeeding tips I want to remember"
              : draft.kind === "routine"
                ? "Hospital bag, evening routine…"
                : milestoneForm ? "Rode a bike, first school play…" : draft.kind === "milestone" ? "First bath, first tooth…" : kindWord(draft.kind)
          }
        />
      )}
      {draft.kind === "source" && showDetails && (
        <>
          <Field
            label="Topics (separate with commas)"
            value={(draft.data.topics ?? []).join(", ")}
            onChange={(topics) =>
              data({
                topics: topics
                  .split(",")
                  .map((t) => t.trim())
                  .filter(Boolean),
              })
            }
            placeholder="Breastfeeding, hospital bag, newborn care"
          />
        </>
      )}
      {draft.kind === "feeding" && (
        <>
          <Copy kind="small">Feeding method</Copy>
          <Chips
            value={draft.data.method ?? "breast"}
          label="Feeding method"
            options={[
              { label: "Breast", value: "breast" },
              { label: "Bottle", value: "bottle" },
              { label: "Other", value: "other" },
            ]}
            onChange={(method) => {
              if (method !== draft.data.method) change({ feed_timing: undefined, data: { ...draft.data, method: method as RecordData["method"] } });
            }}
          />
          {draft.data.method === "breast" ? (
            <>
              <Copy kind="small">Side</Copy>
              <Chips
                value={draft.data.side ?? "both"}
          label="Side"
                options={[
                  { label: "Left", value: "left" },
                  { label: "Right", value: "right" },
                  { label: "Both", value: "both" },
                ]}
                onChange={(side) => data({ side: side as RecordData["side"] })}
              />
              {finishedBreast && <FeedTiming editor startShown={dateFirst} input={timingForEdit(draft)} side={draft.data.side ?? "both"}
                change={feed_timing => { setError(""); change({ feed_timing, occurred_at: feed_timing.start || draft.occurred_at }); }}
                busy={busy} now={new Date()} timeZone={b.state.bootstrap!.profile.timezone} timerEnd={draft.data.actions?.length ? draft.data.end_at : undefined}
                interval={feedInterval(timingForEdit(draft), new Date(), undefined, undefined, draft.data)} />}
            </>
          ) : (
            <>
              <Field
                label="Amount (optional)"
                numeric
                value={draft.data.amount?.toString() ?? ""}
                onChange={(v) => data({ amount: v ? Number(v) : undefined })}
              />
              <Chips
                value={draft.data.unit ?? "ml"}
          label="Unit"
                options={[
                  { label: "mL", value: "ml" },
                  { label: "oz", value: "oz" },
                ]}
                onChange={(unit) => data({ unit: unit as "ml" | "oz" })}
              />
            </>
          )}
        </>
      )}
      {draft.kind === "diaper" && (
        <Chips
          // Add photo & details starts with none chosen, so nothing she didn't pick is saved.
          value={draft.data.type ?? (diaperDetails ? "" : "wet")}
          label="Diaper"
          options={["wet", "dirty", "both", "dry"].map((value) => ({
            value,
            label: value === "both" ? "Pee and poo" : diaperWords[value as "wet"],
          }))}
          onChange={(value) => {
            const type = value as RecordData["type"];
            if (hasPoo(type) || !draft.data.texture) data({ type });
            else change({ data: withDiaperTexture({ ...draft.data, type }, null) });
          }}
        />
      )}
      {sendsCareDetails && draft.kind === "diaper" && hasPoo(draft.data.type) && <>
        <Chips
          value={draft.data.color ?? ""}
          label="Color"
          options={[{ value: "", label: "Not set" }, ...Object.entries(colorWords)
            .map(([value, label]) => ({ value, label }))]}
          onChange={(color) => data({ color: (color || null) as RecordData["color"] })}
        />
        {!!stool && <StoolLine line={stool} />}
        <Copy kind="small">Texture</Copy>
        <Chips
          value={draft.data.texture ?? ""}
          label="Texture"
          options={[{ value: "", label: "Not set" }, ...textureOptions]}
          onChange={(value) => {
            const texture = (value || null) as RecordData["texture"];
            if (texture !== draft.data.texture) change({ data: withDiaperTexture(draft.data, texture) });
          }}
        />
        {draft.data.texture === "other" && <Field label="Texture note (optional)" value={draft.data.texture_note ?? ""}
          maxLength={textureNoteLimit} onChange={(texture_note) => data({ texture_note })} />}
      </>}
      {sendsCareDetails && draft.kind === "feeding" && draft.data.method === "bottle" && (
        <Chips
          value={draft.data.contents ?? ""}
          label="What’s in it"
          options={[{ value: "", label: "Not set" }, ...Object.entries(contentWords).map(([value, label]) => ({ value, label }))]}
          onChange={(contents) => data({ contents: (contents || null) as RecordData["contents"] })}
        />
      )}
      {/* A feed that finished an earlier bottle, or one logged as a new bottle that wasn't: Stats counts the bottle once. */}
      {sendsCareDetails && draft.kind === "feeding" && draft.data.method === "bottle" && draft.data.contents === "formula" && (() => {
        // Moved to another baby, it isn't from this one's bottle, and saves without it (`build`). Moved back, it still is.
        const link = draft.data.from_bottle, held = link ? b.records.find((row) => row.id === link) : undefined, saved = b.records.find((row) => row.id === draft.id) ?? openedEntry.current,
          from = othersBottle(draft, b.records, saved) ? undefined : link, earlier = earlierBottles(b.records, draft),
          linked = from && !earlier.some((row) => row.id === from) ? held : undefined,
          named = (row: BabyRecord) => ({ value: row.id, label: `Same as ${friendlyTime(row.occurred_at, new Date(), b.state.bootstrap!.profile.timezone)}` });
        if (!from && !earlier.length) return null;
        return <>
          <Copy kind="small">Which bottle</Copy>
          <Chips
            value={from ?? ""}
            label="Which bottle"
            options={[{ value: "", label: "Its own bottle" }, ...earlier.map(named),
              ...(linked ? [named(linked)] : from && !earlier.some((row) => row.id === from) ? [{ value: from, label: "An earlier bottle" }] : [])]}
            // The rest of a bottle isn't a new one, so it says nothing was made for it. Its own bottle again, what was made comes back;
            // not known here, it's left out, and the API keeps what it has.
            onChange={(id) => data(id ? { from_bottle: id, made: null } : { from_bottle: null, made: saved?.data.made ?? undefined })}
          />
        </>;
      })()}
      {/* A milestone is kept by its day, at noon on the family's clock, as a checked CDC line is. */}
      {draft.kind === "milestone" && <DateField dateOnly label="Date" value={recordDay(draft.occurred_at, b.state.bootstrap!.profile.timezone)}
        maximumDate={profileToday(new Date(), b.state.bootstrap!.profile.timezone)}
        minimumDate={(birth => birth ? keyDate(birth) : undefined)(b.state.bootstrap!.children.find((one) => one.id === draft.child_id)?.birth_date)}
        onChange={(day) => change({ occurred_at: milestoneInstant(day, b.state.bootstrap!.profile.timezone).toISOString() })} />}
      {!dateFirst && whenFields}
      {draft.kind === "contraction" && (() => {
        const stored = b.records.find((r) => r.id === draft.id) ?? draft, timezone = b.state.bootstrap!.profile.timezone;
        const endField = draft.data.end_at && (() => {
          const end = new Date(draft.data.end_at).getTime(), seconds = (end - new Date(draft.occurred_at).getTime()) / 1000,
            nudge = (by: number) => data({ end_at: new Date(end + by * 1000).toISOString() }),
            // An end the timer held to the start (a phone's clock behind) stays as it is until she changes it.
            wrong = seconds <= 0 && (!endFollowsStops(stored) || !!chosenEnd(draft));
          // The time picker moves by the minute; a stop tapped a little late is seconds out.
          return <>
            <DateField label="Ended" value={draft.data.end_at} timeZone={timezone} onChange={(end_at) => data({ end_at })}
              nudges={() => ({ earliest: new Date(new Date(draft.occurred_at).getTime() + 1000), latest: new Date() })} />
            <Copy numeric kind="small" tone={wrong ? "error" : undefined}>{wrong ? "It ends before it starts." : `Lasted ${secondsWords(seconds)}`}</Copy>
            <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
              <Button secondary numeric title="10 sec shorter" onPress={() => nudge(-10)} />
              <Button secondary numeric title="10 sec longer" onPress={() => nudge(10)} />
            </View>
          </>;
        })();
        if (!endFollowsStops(stored)) return <>
          <Choice
            label="It has ended"
            detail="Leave off if it has no end time."
            selected={!!draft.data.end_at}
            onPress={() => data({ end_at: draft.data.end_at ? null
              : new Date(Math.min(Date.now(), new Date(draft.occurred_at).getTime() + 60_000)).toISOString() })}
          />
          {endField}
        </>;
        // Stopped with the timer: its start stays, and a new end goes by its own action, from one end straight to the next.
        return <View style={{ gap: 8 }}>
          {timesLocked && <Copy numeric>{`Started ${friendlyTime(draft.occurred_at, undefined, timezone)}`}</Copy>}
          {endSettable(stored) && draft.data.end_at ? endField : <>
            <Copy kind="small">Ended</Copy>
            <Copy numeric>No end time</Copy>
          </>}
          <Copy kind="small" tone="muted">{timerSetTimes}</Copy>
        </View>;
      })()}
      {/* Her notes on it, as on the timer: changed or cleared here later. */}
      {draft.kind === "contraction" && <ContractionNotes strength={draft.data.strength} position={draft.data.position}
        onStrength={(strength) => data({ strength })} onPosition={(position) => data({ position })} />}
      {draft.kind === "routine" && (
        <>
          <Chips
            value={draft.data.routine_type ?? "checklist"}
          label="Routine type"
            options={[
              { label: "Checklist", value: "checklist" },
              { label: "Schedule / routine", value: "schedule" },
            ]}
            onChange={(routine_type) => data({ routine_type: routine_type as RecordData["routine_type"] })}
          />
          <Section title="Steps to keep handy">
            {(draft.data.items ?? []).map((i) => (
              <Card key={i.id} tone="soft">
                <Field
                  label="Step"
                  maxLength={500}
                  value={i.label}
                  onChange={(label) =>
                    data({ items: draft.data.items?.map((row) => (row.id === i.id ? { ...row, label } : row)) })
                  }
                />
                <Button
                  variant="ghost"
                  title="Remove step"
                  onPress={() => data({ items: draft.data.items?.filter((row) => row.id !== i.id) })}
                />
              </Card>
            ))}
            <Field
              label="Add a step"
              maxLength={500}
              value={item}
              onChange={setItem}
              placeholder="Something to pack, do, or remember"
            />
            <Button
              secondary
              title="Add step"
              disabled={!item.trim()}
              onPress={() => {
                data({
                  items: [...(draft.data.items ?? []), { id: Crypto.randomUUID(), label: item.trim(), done: false }],
                });
                setItem("");
              }}
            />
          </Section>
          <Card tone="soft">
            <Copy kind="heading">A reminder, only if you choose</Copy>
            <Copy tone="muted">
              This is your chosen routine. Saved advice does not activate reminders automatically.
            </Copy>
            <DateField
              label="Reminder date and time"
              optional
              value={draft.data.reminder_at}
              onChange={(reminder_at) =>
                data({
                  reminder_at: reminder_at || undefined,
                  timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
                  ...(!reminder_at ? { enabled: false } : {}),
                })
              }
            />
            <Chips
              value={draft.data.repeat ?? "none"}
          label="Repeat"
              options={[
                { label: "Once", value: "none" },
                { label: "Daily", value: "daily" },
                { label: "Weekly", value: "weekly" },
              ]}
              onChange={(repeat) => data({ repeat: repeat as RecordData["repeat"] })}
            />
            <Choice
              label="Activate this reminder"
              selected={draft.data.enabled === true}
              onPress={() => {
                if (draft.data.enabled) data({ enabled: false });
                else
                  void run(async () => {
                    if (!latest.current!.data.reminder_at) throw Error("Choose a reminder date and time first.");
                    await requestReminders();
                    data({ enabled: true, timezone: Intl.DateTimeFormat().resolvedOptions().timeZone });
                  });
              }}
            />
            <Copy kind="small" tone="muted">
              Repeating reminders keep the timezone chosen here, even when you travel. Notifications use a private,
              general message.
            </Copy>
          </Card>
        </>
      )}
      {draft.kind === "collection" && (
        <CollectionSources
          collectionId={draft.existing && (draft.revision ?? 0) > 0 ? draft.id : undefined}
          selected={draft.data.record_ids ?? []}
          disabled={busy}
          onChange={(record_ids) => data({ record_ids })}
        />
      )}
      {["feeding", "sleep", "diaper"].includes(draft.kind) && !diaperDetails && (
        <Button
          secondary
          title={showDetails ? "Hide optional notes" : diaperPhotos || feedPhotos ? "Add a photo, label or note" : "Add a label or note"}
          onPress={() => setShowDetails(!showDetails)}
        />
      )}
      {!writing && draft.kind !== "collection" && notesField}
      {(["source", "question"].includes(draft.kind) || diaperPhotos || milestonePhotos || feedPhotos) && (!writing || showDetails) && (!logAlbum(draft) || showDetails || spitUp) && (
        <Section title={milestoneForm ? "Photos (optional)" : logAlbum(draft) || draft.kind === "milestone" ? "Photos" : "Photos & documents"}>
          <View style={{ flexDirection: "row", gap: 8, flexWrap: "wrap" }}>
            {logAlbum(draft) ? <>
              <Button secondary title="Take photo" icon="camera-outline" disabled={busy || notBottle} onPress={() => void choose("camera")} />
              <Button secondary title="Choose photos" icon="images-outline" busy={busy} disabled={notBottle} onPress={() => void choose("photo")} />
            </> : <>
              <Button secondary title={milestoneForm ? "Choose photos" : "Photos"} icon="images-outline" busy={busy} onPress={() => void choose("photo")} />
              <Button secondary title={milestoneForm ? "Take photo" : "Camera"} icon="camera-outline" onPress={() => void choose("camera")} />
            </>}
            {!logAlbum(draft) && draft.kind !== "milestone" && <Button secondary title="Files" icon="document-outline" onPress={() => void choose("document")} />}
            {draft.kind === "milestone" && offersVideo(b.api, b.online) && draft.files.length + (draft.data.attachment_ids?.length ?? 0) < photoLimit &&
              <Button secondary title="Choose video" icon="videocam-outline" disabled={busy} onPress={() => videoQuality(original => void choose(original ? "original-video" : "video"))} />}
          </View>
          {preparingVideo && <Copy kind="small" tone="muted">Preparing video…</Copy>}
          {/* Who sees a diaper's or a bottle's photos, before they're saved: a family's parents, never its caregivers, or only her. */}
          {logAlbum(draft) && <Copy kind="small" tone="muted">{notBottle ? "Only a bottle keeps photos. Remove them to save this as another feed."
            : familySpaces(b.state.bootstrap).some((space) => space.id === photoSpace)
            ? "Both parents see these photos. Caregivers don’t." : "Only you see these photos."}</Copy>}
          {/* The parents see a milestone's photos. Who else does is said here, beside them. */}
          {draft.kind === "milestone" && caregiverBox}
          {!feedPhotos && draft.files.map((f) => (
            <Card key={f.id} tone="soft">
              {f.mime_type.startsWith("image/") && (
                <PhotoPreview photo={{ key: f.id, file: f, caption: f.name }}>
                  <Image source={{ uri: f.uri }} cachePolicy="none" contentFit="cover" style={{ height: 150, borderRadius: 14 }} accessibilityLabel={f.name} />
                </PhotoPreview>
              )}
              <Copy>{f.name}</Copy>
              {!!f.video_upload_id && <VideoUploadStatus file={f} />}
              <Button variant="ghost" title="Remove attachment" onPress={() => removeFile(f.id)} />
            </Card>
          ))}
          {/* An uploaded photo is in both lists until the record settles; it's shown once, from the copy on this phone. */}
          {album.map((item, index) => (
            // A bottle's album in its order. Move earlier keeps its place where it can't move, disabled, so no row shifts.
            <View key={item.key} style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
              <View style={{ width: 64, height: 64, borderRadius: 10, overflow: "hidden" }}>
                {item.file ? <PhotoPreview photo={{ key: item.file.id, file: item.file, caption: `Photo ${index + 1}` }}>
                  <Image source={{ uri: item.file.uri }} cachePolicy="none" contentFit="cover" style={{ width: 64, height: 64 }} accessibilityLabel={`Photo ${index + 1}`} />
                </PhotoPreview> : <SavedThumb id={item.id!} verify previewLabel={`Photo ${index + 1}`} />}
              </View>
              <View style={{ flex: 1, gap: 4 }}>
                <Button variant="ghost" title="Move earlier" accessibilityLabel={`Move photo ${index + 1} earlier`}
                  disabled={busy || !movable(index)} onPress={() => moveEarlier(index)} />
                <Button variant="ghost" title="Remove" accessibilityLabel={`Remove photo ${index + 1} from this feed`}
                  disabled={busy} onPress={() => item.file ? removeFile(item.file.id)
                    : data({ attachment_ids: latest.current!.data.attachment_ids?.filter((value) => value !== item.id) })} />
              </View>
            </View>
          ))}
          {feedPhotos && album.some((item) => !item.id) && album.some((item) => item.id) && <Copy kind="small" tone="muted">New photos go after the saved ones. Save, then move them.</Copy>}
          {!feedPhotos && (draft.data.attachment_ids ?? []).filter((id) => !draft.files.some((f) => (f.uploaded_id ?? b.state.fileUploads?.[f.id]) === id)).map((id, index) => (
            <Button
              key={id}
              variant="ghost"
              title={`Remove saved attachment ${index + 1} from this entry`}
              onPress={() => data({ attachment_ids: draft.data.attachment_ids?.filter((value) => value !== id) })}
            />
          ))}
        </Section>
      )}
      {draft.kind === "source" && !draft.existing && (
        <>
          <Button
            secondary
            title="Process & organize with AI"
            icon="sparkles-outline"
            busy={busy}
            onPress={() => void saveWithAi()}
          />
          <Copy kind="small" tone="muted">
            Optional processing sends this source to our AI provider. Originals and your notes are kept even when
            information cannot be extracted. Manage permission in Settings.
          </Copy>
        </>
      )}
      {/* Only when there's something to lose, a staged photo included. A saved entry's own Delete is apart, under it. */}
      {(draft.existing ? hasEdits || !!logFormProblem.current : keeps(draft)) &&
        <Button variant="discard" icon="arrow-undo-outline" title={draft.existing ? "Discard changes" : "Discard draft"} disabled={busy} onPress={discard} />}
      {deleteButton}
      {spitUp && <SpitUpGuidance entry={draft} read={spitUpRead} />}
      {spitUpFeeds && <SpitUpHistoryError care={spitUpFeeds} retry="Try loading feeds again" offline={b.online === false || b.unreachable} />}
    </Screen>
  );
  return spitUp ? <SpitUpFeedHistory entry={draft}>{renderEditor}</SpitUpFeedHistory> : renderEditor();
}
