import { SourceImage } from "@/components/source-image";
import { useEffect, useLayoutEffect, useMemo, useState, useCallback, useRef } from "react";
import { AppState, Linking, type ScrollView, View } from "react-native";
import { router, useLocalSearchParams, useFocusEffect } from "expo-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Button, Card, Chip, ChipRow, Choice, Copy, Empty, Field, ListRow, Notice, Screen, SectionHeader, useReducedMotion } from "@/components/ui";
import { CalendarDate } from "@/components/calendar-date";
import { ClassPartReview } from "@/components/class-part-review";
import { ReviewChecklist } from "@/components/review-checklist";
import { WorkoutInstructions } from "@/components/workout-instructions";
import { WorkoutEditor } from "@/components/workout-editor";
import { QueryState } from "@/components/query-state";
import { importAcceptanceBody } from "@/lib/api";
import { dismissClassSave, retireClassSave, saveClass } from "@/lib/class-save";
import { waitForWatchSave, type WatchSaveStatus } from "@/lib/watch-publisher";
import { beginClassSaveBackground } from "@/lib/class-save-background";
import { useOfflineTraining, useTraining } from "@/lib/context";
import { canSaveAutomatically, importIsTerminal, updateImportReferences, loadCapturedImport, retireCapturedImport, type CaptureDraft, type ImportReference } from "@/lib/capture";
import { inferRotation, problemSummary, retryHelp, reviewNotices, reviewProblems, setPartRotation, setPartRounds, withReviewDefaults, type ReviewProblem } from "@/lib/import-review";
import { cleanupCaptureFiles, sourceFor } from "@/lib/capture-io";
import { recoverySource } from "@/lib/import-recovery";
import type { ExtractionRequest, ImportJob } from "@/lib/capture";
import * as Crypto from "expo-crypto";
import { type PrivateDraftSnapshot } from "@/lib/private-form";
import type { AuthoredWorkout, Workout } from "@/lib/models";
import { usePublishingDisclosure } from "@/components/publishing-disclosure";
import { DECLINED, INCOMPLETE_MESSAGE, defaultShareToDiscover, isIncomplete, publishable } from "@/lib/discover";
import { WorkoutSource } from "@/components/workout-source";
import { ImportProgress } from "@/components/import-progress";

const CLASS_SAVE_CONFLICT = "This class was already saved; your changes weren't applied";

export default function ImportReview() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const { localDrafts, api, owner, enrollment, storage, isCurrentAccount } = useTraining();
  const { watchSync } = useOfflineTraining();
  const generation = enrollment?.generation;
  const saveAccount = useMemo(() => ({}), [owner, generation, storage]);
  const activeSaveAccount = useRef(saveAccount);
  useLayoutEffect(() => { activeSaveAccount.current = saveAccount; }, [saveAccount]);
  const epoch = useMemo(() => ({}), [owner, id, generation, storage]);
  const live = useRef(epoch);
  useLayoutEffect(() => { live.current = epoch; }, [epoch]);
  const mounted = useRef(true);
  useLayoutEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  function current() {
    if (!mounted.current || live.current !== epoch || !storage.isCurrent() || !isCurrentAccount())
      throw Error("This import or account changed. Open the current import before continuing.");
  }
  function isCurrent() {
    try {
      current();
      return true;
    } catch {
      return false;
    }
  }
  const cache = useQueryClient();
  const [visible, setVisible] = useState(false);
  const deferredNavigation = useRef<(() => void) | null>(null);
  const [active, setActive] = useState(AppState.currentState === "active");
  const [original, setOriginal] = useState<PrivateDraftSnapshot<CaptureDraft> | null>(null);
  const [edited, setEdited] = useState<AuthoredWorkout | null>(null);
  const [editing, setEditing] = useState(false);
  const [sourceDetails, setSourceDetails] = useState(false);
  const [restored, setRestored] = useState(false);
  const [restoreAttempt, setRestoreAttempt] = useState(0);
  const [autoAllowed, setAutoAllowed] = useState(false);
  const saving = useRef(false);
  const visibilityWrites = useRef<Promise<void>>(Promise.resolve());
  const autoAttempt = useRef<object | null>(null);
  const reconciledSave = useRef<object | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  /** Save was tried and found problems: show them on their parts until they are fixed. */
  const [attempted, setAttempted] = useState(false);
  const scrollRef = useRef<ScrollView>(null);
  const reduced = useReducedMotion();
  const spots = useRef<Record<string, number>>({});
  const pendingSpot = useRef<string | null>(null);
  const [attemptedUpdate, setAttemptedUpdate] = useState<boolean | null>(null);
  const [updateConflict, setUpdateConflict] = useState(false);
  const [classConflictId, setClassConflictId] = useState<string | null>(null);
  /** null = the default for this source (link imports public, everything else private). */
  const [shareChoice, setShareChoice] = useState<boolean | null>(null);
  const [notice, setNotice] = useState("");
  const [caption, setCaption] = useState("");
  const captionWrites = useRef<Promise<void>>(Promise.resolve());
  const [retryCommand, setRetryCommand] = useState<{ request_id: string; source: ExtractionRequest; auto_save: boolean; saved_id?: string; replace_target?: ImportJob["replace_target"] } | null>(null);
  const disclosure = usePublishingDisclosure();
  const [stateEpoch, setStateEpoch] = useState(epoch);
  const routeReady = stateEpoch === epoch;
  const originalSource =
    routeReady && original?.value?.job_id === id && original.value.generation === generation ? original.value : null;
  useFocusEffect(
    useCallback(() => {
      setVisible(true);
      return () => setVisible(false);
    }, [])
  );
  useEffect(() => {
    const sub = AppState.addEventListener("change", state => {
      setActive(state === "active");
      if (state === "active") {
        const navigate = deferredNavigation.current;
        deferredNavigation.current = null;
        navigate?.();
      }
    });
    return () => sub.remove();
  }, []);
  const q = useQuery({
    queryKey: [owner, "import", id, generation],
    queryFn: () => api.importJob(id),
    enabled: !!enrollment?.enrolled,
    refetchInterval: (query) =>
      visible && active && query.state.data && !importIsTerminal(query.state.data.status) ? 2500 : false
  });
  useLayoutEffect(() => {
    let valid = true;
    saving.current = false;
    setStateEpoch(epoch);
    setOriginal(null);
    setEdited(null);
    setEditing(false);
    setSourceDetails(false);
    setRestored(false);
    setAutoAllowed(false);
    setBusy(false);
    setError("");
    setAttempted(false);
    setAttemptedUpdate(null);
    setUpdateConflict(false);
    setClassConflictId(null);
    setShareChoice(null);
    setNotice("");
    setCaption("");
    setRetryCommand(null);
    disclosure.dismiss();
    const sourceLoad = loadCapturedImport(storage, owner, generation!, id, current, Crypto.randomUUID)
      .then((saved) => {
        if (valid && isCurrent() && saved.value?.job_id === id && saved.value.generation === generation)
          setOriginal(saved);
      })
      .catch((error) => {
        if (valid && isCurrent()) setError("Could not restore the original source for cleanup.");
        throw error;
      });
    const editLoad = localDrafts.load<AuthoredWorkout>(owner, `import-edit:${generation}:${id}`)
      .then((value) => {
        if (valid && isCurrent()) setEdited(value);
      })
      .catch((error) => {
        if (valid && isCurrent()) setError("Could not restore your corrections for this import.");
        throw error;
      });
    const visibilityLoad = localDrafts.load<boolean>(owner, `import-visibility:${generation}:${id}`).then(async (chosen) => {
      const value = typeof chosen === "boolean" ? chosen : await localDrafts.load<boolean>(owner, `import-source-visibility:${generation}:${id}`);
      if (valid && isCurrent() && typeof value === "boolean") setShareChoice(value);
    });
    const referencesLoad = localDrafts.load<ImportReference[]>(owner, `imports:${generation}`).then((items) => {
      if (valid && isCurrent()) setAutoAllowed(items?.some((item) => item.id === id && item.auto_save === true &&
        (item.generation == null || item.generation === generation)) ?? false);
    });
    const retryLoad = localDrafts.load<NonNullable<typeof retryCommand>>(owner, `import-retry:${generation}:${id}`).then(value => {
      if (valid && isCurrent()) setRetryCommand(value);
    });
    const captionLoad = localDrafts.load<string>(owner, `import-retry-caption:${generation}:${id}`).then(value => {
      if (valid && isCurrent()) setCaption(value ?? "");
    });
    void Promise.all([sourceLoad, editLoad, visibilityLoad, referencesLoad, retryLoad, captionLoad]).then(() => {
      if (valid && isCurrent()) setRestored(true);
    }).catch(() => { if (valid && isCurrent()) setError("Could not restore this import’s saved choices. Try loading again before saving."); });
    return () => {
      valid = false;
    };
  }, [owner, id, generation, storage, epoch, restoreAttempt]);
  function update(value: AuthoredWorkout) {
    if (saving.current || !routeReady || !isCurrent()) return;
    setEdited(value);
    void localDrafts.save(owner, `import-edit:${generation}:${id}`, value).catch(() => {
      if (isCurrent()) setError("Could not keep your corrections on this device. Stay here until saved.");
    });
  }
  /** Scrolls to a spot on the page (a part, the class date, the problem list), and again if its layout settles after. */
  function scrollToSpot(key: string) {
    const y = spots.current[key];
    if (y != null) scrollRef.current?.scrollTo({ y: Math.max(0, y - 12), animated: !reduced });
  }
  function spot(key: string) {
    return (y: number) => {
      spots.current[key] = y;
      if (pendingSpot.current === key) scrollToSpot(key);
    };
  }
  function goTo(key: string) {
    pendingSpot.current = key;
    scrollToSpot(key);
    setTimeout(() => { if (pendingSpot.current === key) pendingSpot.current = null; }, 800);
  }
  function reveal(problem: ReviewProblem) {
    goTo(problem.scope === "date" ? "date" : problem.scope === "part" && !editing ? problem.blockId! : "problems");
  }
  function chooseVisibility(value: boolean, fromDisclosure = false) {
    if (!routeReady || !restored || !isCurrent()) return Promise.resolve();
    if (saving.current && !fromDisclosure) return Promise.resolve();
    setShareChoice(value);
    const next = visibilityWrites.current.catch(() => undefined).then(async () => {
      current();
      await localDrafts.save(owner, `import-visibility:${generation}:${id}`, value);
      current();
    });
    visibilityWrites.current = next;
    return next;
  }
  async function retireOriginalSource() {
    current();
    await retireCapturedImport(storage, owner, generation!, id, current, cleanupCaptureFiles, Crypto.randomUUID);
    current();
    setOriginal(null);
  }
  async function accept(automatic = false, updateExisting = false) {
    if (saving.current || !routeReady || !restored || !isCurrent() || !q.data?.result?.workout) return;
    if (automatic && (edited || !canSaveAutomatically(q.data))) return;
    setUpdateConflict(false);
    const content = withReviewDefaults(edited ?? q.data.result.workout);
    const found = reviewProblems(content, { allowIncomplete: q.data.status === "incomplete" && !sharing, isClass: !!isClass });
    if (found.length) {
      // Show each problem on its part and take the person to the first one; the banner only summarises.
      setAttempted(true);
      setError("");
      reveal(found[0]);
      return;
    }
    saving.current = true;
    setAttemptedUpdate(updateExisting);
    setBusy(true);
    setError("");
    setNotice("");
    try {
      current();
      await visibilityWrites.current;
      current();
      const importGeneration = q.data.generation;
      const journaled = isClass && !q.data.replace_target;
      let watchSave: WatchSaveStatus | undefined;
      const saveScope = {
        owner, generation: importGeneration, drafts: localDrafts, storage,
        current: () => activeSaveAccount.current === saveAccount && storage.isCurrent() && isCurrentAccount() && generation === importGeneration,
        foreground: () => AppState.currentState === "active", accept: api.acceptImportBody,
      };
      async function saveReviewedClass() {
        const body = importAcceptanceBody(content, false, !automatic);
        const { body: acceptedBody, workout, watch } = await saveClass(saveScope, id, body,
          beginClassSaveBackground, async (entry, signal) => {
            if (watchSync) return watchSync.publishSaved(entry.accepted, signal, reason => retireClassSave(saveScope, entry, reason));
            await retireClassSave(saveScope, entry);
          });
        watchSave = await waitForWatchSave(watch);
        if (watchSave === "pending") {
          void watch.then(status => { if (status) watchSave = status; }, () => undefined);
        }
        if (acceptedBody !== body) {
          current();
          setClassConflictId(workout.id);
          throw Error(CLASS_SAVE_CONFLICT);
        }
        return workout;
      }
      let accepted = journaled
        ? await saveReviewedClass()
        : sharing
        ? await disclosure.run(() => {
            // The retry runs after the disclosure sheet; never send it for a changed import or account.
            current();
            return api.acceptImport(id, content, importGeneration, true, !automatic);
          })
        : updateExisting
          ? await api.acceptImport(id, content, importGeneration, false, !automatic, true)
          : await api.acceptImport(id, content, importGeneration, false, !automatic);
      current();
      if (accepted === DECLINED) {
        await chooseVisibility(false, true);
        current();
        accepted = await api.acceptImport(id, content, importGeneration, false, !automatic);
        current();
      }
      const saved = accepted;
      if (updateExisting) {
        cache.setQueryData([owner, "workout", saved.id, generation], saved);
        void cache.invalidateQueries({ queryKey: [owner, "workout-versions", saved.id] });
        void cache.invalidateQueries({ queryKey: [owner, "discover"] });
      }
      const invalidation = cache.invalidateQueries({ queryKey: [owner, "library"],
        ...(journaled && AppState.currentState !== "active" ? { refetchType: "none" } : {}) });
      if (!journaled) await invalidation;
      current();
      cache.removeQueries({ queryKey: [owner, "import-source", id] });
      await localDrafts.remove(owner, `import-edit:${generation}:${id}`);
      current();
      await updateImportReferences(localDrafts, owner, importGeneration, current, (items) => items.filter((item) => item.id !== id));
      await retireOriginalSource();
      current();
      const navigate = () => {
        if (!isCurrent()) return;
        if (journaled && AppState.currentState !== "active") {
          deferredNavigation.current = navigate;
          return;
        }
        if (journaled) cache.setQueryData<Workout>([owner, "workout", saved.id, generation],
          prior => prior && prior.revision > saved.revision ? prior : saved);
        router.replace({ pathname: "/workout/[id]", params: { id: saved.id, ...(watchSave ? { watchSave } : {}) } });
      };
      navigate();
    } catch (e) {
      if (isCurrent()) {
        const { status, detail } = e as { status?: number; detail?: string };
        if (isClass && !q.data.replace_target && status === 409 && detail === "Creation identity was already used for different content") {
          // Foreground recovery can finish and retire its journal before this tap.
          setError(CLASS_SAVE_CONFLICT);
          void q.refetch();
          return;
        }
        const conflict = updateExisting && status === 409 && detail === "Workout changed; save a separate copy or extract again from its latest version";
        setUpdateConflict(conflict);
        setError(
          isIncomplete(e) && sharing && /discover|shar/i.test(detail ?? "")
            ? INCOMPLETE_MESSAGE
            : conflict
              ? "Your saved workout changed while you reviewed this import. Its newer edit is safe. You can keep this import as a separate private workout."
              : (e as Error).message
        );
      }
    } finally {
      if (isCurrent()) { saving.current = false; setBusy(false); }
    }
  }
  async function retryExtraction() {
    if (saving.current || !routeReady || !restored || !isCurrent() || !q.data) return;
    saving.current = true; setBusy(true); setError("");
    try {
      current();
      if (retryCommand?.saved_id) {
        router.replace({ pathname: "/import/[id]", params: { id: retryCommand.saved_id } });
        return;
      }
      if (!capabilities.data) return;
      await captionWrites.current.catch(() => undefined); current();
      const consent = await api.aiConsent(); current();
      if (!consent.accepted || consent.disclosure_version !== 1) throw Error("Review AI preferences in Settings before retrying this source.");
      let command = retryCommand;
      if (!command) {
        let retained: ExtractionRequest | null = null;
        try { retained = await api.importSource(id); current(); }
        catch (e) {
          current();
          if (![404, 410].includes((e as { status?: number }).status ?? 0)) throw e;
          if (originalSource) retained = await sourceFor(originalSource, current);
        }
        current();
        const recovered = recoverySource(retained, q.data.result?.source.url ?? q.data.result?.workout?.source_url, caption, edited?.programming ?? q.data.result?.workout?.programming, !!isClass);
        command = { request_id: Crypto.randomUUID(),
          source: recovered,
          auto_save: recovered.class_parts || isClass || q.data.replace_target ? false : capabilities.data.server_auto_save === true,
          ...(q.data.replace_target ? { replace_target: q.data.replace_target } : {}) };
        await localDrafts.save(owner, `import-retry:${generation}:${id}`, command); current();
        setRetryCommand(command);
      }
      const next = await api.startImport(command.request_id, command.source, q.data.generation,
        { auto_save: command.auto_save, is_public: false, ...(command.replace_target ? { replace_target: command.replace_target } : {}) }); current();
      command = { ...command, saved_id: next.id };
      await localDrafts.save(owner, `import-retry:${generation}:${id}`, command); current();
      setRetryCommand(command);
      await localDrafts.save(owner, `import-visibility:${generation}:${next.id}`, false); current();
      await updateImportReferences(localDrafts, owner, q.data.generation, current, items => [
        { id: next.id, generation: next.generation, label: command!.source.source_url ?? "Workout from source text", auto_save: command!.auto_save },
        ...items.filter(item => item.id !== next.id) ]); current();
      await cache.invalidateQueries({ queryKey: [owner, "imports"] }); current();
      await localDrafts.remove(owner, `import-retry-caption:${generation}:${id}`); current();
      router.replace({ pathname: "/import/[id]", params: { id: next.id } });
    } catch (e) { if (isCurrent()) setError((e as Error).message); }
    finally { if (isCurrent()) { saving.current = false; setBusy(false); } }
  }
  async function cancel(dismiss = false) {
    const absent = [404, 410].includes((q.error as { status?: number } | null)?.status ?? 0);
    if (saving.current || !routeReady || !isCurrent() || !generation || (!q.data && !(dismiss && absent))) return;
    saving.current = true;
    setBusy(true);
    try {
      current();
      if (!absent) await api.cancelImport(id, q.data!.generation);
      current();
      await dismissClassSave({ owner, generation, drafts: localDrafts, current: isCurrent }, id, dismiss);
      await retireOriginalSource();
      current();
      await updateImportReferences(localDrafts, owner, generation, current, items => items.filter(item => item.id !== id));
      current();
      await localDrafts.remove(owner, `import-retry:${generation}:${id}`);
      current();
      await captionWrites.current.catch(() => undefined); current();
      await localDrafts.remove(owner, `import-retry-caption:${generation}:${id}`); current();
      cache.removeQueries({ queryKey: [owner, "import-source", id] });
      await cache.invalidateQueries({ queryKey: [owner, "imports"] });
      await q.refetch();
      if (dismiss) { current(); router.replace("/extract"); }
    } catch (e) {
      if (isCurrent()) setError((e as Error).message);
    } finally {
      if (isCurrent()) { saving.current = false; setBusy(false); }
    }
  }
  const source = useQuery({
    queryKey: [owner, "import-source", id, generation],
    queryFn: () => api.importSource(id),
    enabled: !!q.data && ["ready", "incomplete", "failed"].includes(q.data.status) && !q.data.accepted_workout_id,
    staleTime: 60000
  });
  const capabilities = useQuery({
    queryKey: [owner, "capabilities", generation],
    queryFn: api.capabilities,
    staleTime: 60000,
  });
  const result = q.data?.result;
  const workout = withReviewDefaults((routeReady ? edited : null) ?? result?.workout);
  const hasExercises = !!workout?.blocks.some(block => block.exercises.length);
  const savedId = (routeReady ? classConflictId : null) ?? q.data?.accepted_workout_id;
  const reviewAction = savedId
    ? "Open the saved workout to check or edit those details."
    : "Check the source or edit the details before saving.";
  const usageLimitReached = result?.error_code === "workouts_ai_budget_exceeded";
  const reviewMessage = usageLimitReached
    ? savedId
      ? `AI importing is temporarily paused. Your workout is saved. ${reviewAction}`
      : "AI importing is temporarily paused. Your source stays saved. Try again later, or add the exercises manually."
    : !!result?.error_code
      ? savedId
        ? `We couldn’t finish checking this source. Your workout is saved. ${reviewAction}`
        : "We couldn’t finish checking this source. Your source stays saved. Try again later, or add the exercises manually."
      : q.data?.status === "incomplete" && !hasExercises
        ? "No exercises were imported. Check the source, retry with instructions, or add exercises manually."
        : null;
  // The API's warnings, each linked to its part. Purely informational ones stay in Source details.
  const notices = reviewNotices(result?.warnings ?? [], workout);
  const checks = notices.filter(notice => notice.kind === "check");
  const showChecklist = hasExercises && !result?.error_code && (checks.length > 0 || q.data?.status === "incomplete");
  const diagnostics = [...new Set([...(result?.warnings ?? []), ...(result?.source.coverage_notes ?? [])])];
  const isClass = originalSource?.class_parts || source.data?.class_parts || result?.workout?.programming?.source_kind === "gym";
  const discoverOn = !isClass && capabilities.data?.discover === true;
  // The server refuses to publish an incomplete extraction accepted unchanged.
  const shareable =
    !!workout && publishable(workout) && !(q.data?.status === "incomplete" && !(routeReady && edited));
  const wantsShare = shareChoice ?? originalSource?.is_public ?? q.data?.source_is_public ?? defaultShareToDiscover(result?.workout?.capture_kind ?? originalSource?.kind);
  const sharing = !q.data?.replace_target && discoverOn && shareable && wantsShare;
  useEffect(() => {
    if (isClass || (!autoAllowed && !originalSource?.auto_save) || !routeReady || !restored || !q.data || edited || editing ||
      error || !visible || !active || !capabilities.data || capabilities.data.server_auto_save || !canSaveAutomatically(q.data) || autoAttempt.current === epoch) return;
    autoAttempt.current = epoch;
    void accept(true);
  }, [isClass, autoAllowed, originalSource?.auto_save, routeReady, restored, q.data, edited, editing, error, visible, active, capabilities.data, epoch]);
  useEffect(() => {
    if (!q.data?.accepted_workout_id || !routeReady || !restored || reconciledSave.current === epoch) return;
    reconciledSave.current = epoch;
    void (async () => {
      current(); await cache.invalidateQueries({ queryKey: [owner, "library"] }); current();
      await updateImportReferences(localDrafts, owner, q.data!.generation, current, prior => prior.filter(item => item.id !== id));
      await retireOriginalSource(); current();
    })().catch(() => {
      reconciledSave.current = null;
      if (isCurrent()) setError("Your workout is saved. Try loading again to finish clearing its temporary source.");
    });
  }, [q.data?.accepted_workout_id, routeReady, restored, epoch, id]);
  const problems = attempted && workout && result
    ? reviewProblems(workout, { allowIncomplete: q.data?.status === "incomplete" && !sharing, isClass: !!isClass }) : [];
  const banner = error || problemSummary(problems);
  const savedDraft = savedId && q.data?.status === "incomplete";
  const retryCard = q.data && ["incomplete", "failed", "expired"].includes(q.data.status) && <Card compact>
          <Copy kind="heading">Try reading the source again</Copy>
          <Copy kind="small">{retryHelp(originalSource?.kind ?? source.data?.kind, !!isClass)}</Copy>
          <Field label={isClass ? "Class instructions" : "Caption or source instructions"} multiline optional value={caption} onChange={value => {
            if (!routeReady || !restored || saving.current || retryCommand || !isCurrent()) return;
            setCaption(value);
            const next = captionWrites.current.catch(() => undefined).then(async () => {
              current(); await localDrafts.save(owner, `import-retry-caption:${generation}:${id}`, value); current();
            });
            captionWrites.current = next;
            void next.catch(() => { if (isCurrent()) setError("Could not keep this caption on your device. Stay here until the retry is saved."); });
          }} disabled={!restored || busy || !!retryCommand} />
          {!!retryCommand && <Copy kind="small">{retryCommand.saved_id ? "This retry is already saved. Open its import to continue." : "Retrying the same saved request. Its source and caption stay unchanged until the request is recovered."}</Copy>}
          <Button title={retryCommand?.saved_id ? "Open retry import" : retryCommand ? "Reconnect retry" : caption.trim() ? "Retry with this caption" : "Retry this source"} secondary busy={busy}
            disabled={!restored || !routeReady || (!retryCommand?.saved_id && !capabilities.data?.imports)} onPress={() => { void retryExtraction(); }} />
        </Card>;
  return (
    <Screen back scrollRef={scrollRef} title={savedDraft ? "Draft saved" : savedId ? "Workout saved" : "Workout"}
      subtitle={savedDraft ? "Saved privately in your library. Review the workout before training." : savedId ? "Ready in your library. Check or edit the details whenever you need." : busy ? "Saving your workout…" : q.data && ["queued", "processing"].includes(q.data.status) ? "Reading your source. You can leave and check back in Add." : "Check the result and choose your next step."}
      footer={!!banner && <>
        <Notice error>{banner}</Notice>
        {q.data?.replace_target && attemptedUpdate !== null && hasExercises && !editing && !savedId && <Button
          title={updateConflict ? "Save as a separate private workout" : attemptedUpdate ? "Retry updating saved workout" : "Retry saving private workout"}
          secondary busy={busy} disabled={!routeReady || !restored}
          onPress={() => { void accept(false, !updateConflict && attemptedUpdate); }} />}
        {!restored && <Button title="Try loading again" secondary disabled={busy} onPress={() => {
          setError(""); setRestoreAttempt((value) => value + 1); void q.refetch();
        }} />}
      </>}>
      <QueryState hasData={q.data !== undefined}
        loading={q.isPending}
        error={q.data && ["queued", "processing"].includes(q.data.status) ? null : q.error}
        retry={() => {
          void q.refetch();
        }}
      >
        {q.data && ["queued", "processing"].includes(q.data.status) && (
          <ImportProgress job={q.data} autoSave={!isClass && capabilities.data?.server_auto_save} connectionError={q.error} refreshing={q.isFetching} active={visible && active}
            refresh={() => { void q.refetch(); }} openLibrary={() => router.replace("/(tabs)/library")} />
        )}
        {!!savedId && (
          <>
          <Button
            title="Open saved workout"
            onPress={() => router.replace({ pathname: "/workout/[id]", params: { id: savedId } })}
          />
          <Button title="Check details" secondary onPress={() => router.push({ pathname: "/edit-workout/[id]", params: { id: savedId, review: "1" } })} />
          </>
        )}
        {q.data && (["failed", "expired", "cancelled"].includes(q.data.status) || (q.data.status === "incomplete" && !workout)) && (
          <Empty
            icon="document-text-outline"
            title={
              q.data.status === "expired"
                ? "This import expired"
                : q.data.status === "cancelled"
                  ? "Import cancelled"
                  : usageLimitReached ? "AI importing temporarily paused" : result?.error_code ? "Processing did not finish" : "No workout imported"
            }
            description={q.data.status === "cancelled"
              ? "This import was cleared and its source is no longer available here. Your library shows the workouts you’ve kept."
              : q.data.status === "expired"
                ? "This temporary source expired. Any workout you saved remains in your library."
                : result?.error_code ? "Your source is still available for retry. Try again later or add the exercises manually." : "We couldn’t read a usable workout from this source. Try clearer instructions or screenshots, or write it yourself."}
            action={<><Button title="Try another source" secondary onPress={() => router.push("/capture")} />
              <Button title="Write workout manually" secondary onPress={() => router.push("/add-workout")} /></>}
          />
        )}
        {result && (
          <>
            {!hasExercises && reviewMessage && <Notice tone="warning">{reviewMessage}</Notice>}
            {isClass && workout && !savedId && <View onLayout={event => spot("date")(event.nativeEvent.layout.y)}><Card compact>
              <CalendarDate label="Class date" optional disabled={busy || !routeReady || !restored} value={workout.programming?.date ?? null}
                onChange={date => update({ ...workout, programming: { ...workout.programming, source_kind: "gym", date } })} />
              {problems.filter(problem => problem.scope === "date").map(problem => <Copy key={problem.key} kind="small" tone="error">{problem.message}</Copy>)}
            </Card></View>}
            {workout && (
              <>
                {routeReady && editing && !savedId ? (
                  <>
                    {problems.length > 0 && <View onLayout={event => spot("problems")(event.nativeEvent.layout.y)}>
                      <Notice error>{problems.map(problem => `${problem.part ? `${problem.part}: ` : ""}${problem.message}`).join("\n")}</Notice>
                    </View>}
                    <WorkoutEditor value={workout} onChange={update} disabled={busy} />
                  </>
                ) : (
                  <>
                    {isClass && <Notice>Review each class part before saving. Check all reps, loads, distances and times. Your gym class stays private.</Notice>}
                    <SectionHeader title={hasExercises ? workout.title : "No exercises were imported"} />
                    <WorkoutInstructions instructions={workout.instructions} notes={workout.notes} />
                    {hasExercises && <ChipRow wrap>
                      {workout.equipment_required?.length ? (
                        workout.equipment_required.map((item) => <Chip key={item} label={item} icon="barbell-outline" />)
                      ) : (
                        <Chip label="Equipment not specified" tone="accent" />
                      )}
                    </ChipRow>}
                    {showChecklist && <ReviewChecklist notices={checks} onOpen={goTo}
                      fallback={savedId ? reviewAction : "Some details were not confirmed. Compare each part with your source before saving."} />}
                    {problems.some(problem => problem.scope === "workout") && <View onLayout={event => spot("problems")(event.nativeEvent.layout.y)}>
                      <Notice error>{problems.filter(problem => problem.scope === "workout").map(problem => problem.message).join("\n")}</Notice>
                    </View>}
                    {workout.blocks.map(block => (
                      <ClassPartReview key={block.id} block={block}
                        notices={checks.filter(notice => notice.blockId === block.id)}
                        problems={problems.filter(problem => problem.blockId === block.id)}
                        inferred={block.execution?.mode === "emom" && block.execution.rotation === "alternating" && inferRotation(block) != null}
                        disabled={busy || !routeReady || !restored || !!savedId}
                        onRotation={rotation => update(setPartRotation(workout, block.id, rotation))}
                        onRounds={rounds => update(setPartRounds(workout, block.id, rounds))}
                        onEdit={() => setEditing(true)}
                        onLayout={spot(block.id)} />
                    ))}
                  </>
                )}
                <WorkoutSource source={{ source_title: workout.source_title ?? result.source.title,
                  source_creator: workout.source_creator ?? result.source.creator, source_thumbnail_url: workout.source_thumbnail_url, source_context: workout.source_context }} />
                {hasExercises && reviewMessage && <Notice tone="warning">{reviewMessage}</Notice>}
                {!savedId && <><Button
                  title={routeReady && editing ? "Show workout summary" : hasExercises ? "Correct workout details" : "Add exercises manually"}
                  secondary
                  icon={routeReady && editing ? "eye-outline" : "create-outline"}
                  disabled={busy || !restored}
                  onPress={() => {
                    if (routeReady && isCurrent()) setEditing(!editing);
                  }}
                />
                {discoverOn && hasExercises && !q.data?.replace_target && (
                  <Choice
                    icon="globe-outline"
                    label="Share to Discover"
                    detail={
                      shareable
                        ? "Anyone using Håfa Workouts can find and save this workout, credited to the original creator. Your notes and training stay private."
                        : INCOMPLETE_MESSAGE
                    }
                    selected={sharing}
                    disabled={!routeReady || !restored || !shareable || busy}
                    onPress={() => {
                      if (routeReady && isCurrent()) void chooseVisibility(!sharing).catch(() => {
                        if (isCurrent()) setError("Could not save your sharing choice. Try choosing it again before saving.");
                      });
                    }}
                  />
                )}
                {!!notice && <Notice>{notice}</Notice>}
                {hasExercises && <Button
                  title={q.data?.replace_target ? "Update saved workout" : sharing ? "Save and share to Discover" : "Save workout"}
                  icon={sharing ? "globe-outline" : "lock-closed-outline"}
                  busy={busy}
                  disabled={!routeReady || !restored || busy || !!q.data?.accepted_workout_id}
                  onPress={() => {
                    void accept(false, !!q.data?.replace_target);
                  }}
                />}
                {hasExercises && q.data?.replace_target && <>
                  <Copy kind="small">Updating creates a new version. Your private notes, organization and recorded sessions stay saved. This replaces version {q.data.replace_target.expected_revision}; a newer edit will be protected. If already shared to Discover, its public instructions will update there.</Copy>
                  {!error && <Button title="Save as a separate private workout" secondary busy={busy} disabled={!routeReady || !restored || !!savedId} onPress={() => { void accept(); }} />}
                </>}</>}
              </>
            )}
            <Button title={sourceDetails ? "Hide source details" : "Source details"} variant="ghost" onPress={() => setSourceDetails(!sourceDetails)} />
            {sourceDetails && <>
            {(diagnostics.length > 0 || result.error_code) && <Card tone="sunken">
              <Copy kind="subheading">Import diagnostics</Copy>
              {!!result.error_code && <Copy kind="small">Import status · {result.error_code}</Copy>}
              {diagnostics.map((diagnostic, index) => <Copy key={index} kind="small">{diagnostic}</Copy>)}
            </Card>}
            <Card>
              <Copy kind="caption" tone="accent">Source</Copy>
              <Copy kind="heading">{result.source.title ?? "Original source"}</Copy>
              {!!result.source.creator && <Copy tone="muted">By {result.source.creator}</Copy>}
              <ChipRow wrap>
                <Chip label={result.source.platform} icon="globe-outline" />
                {result.source.channels.length ? (
                  result.source.channels.map((channel) => <Chip key={channel} label={channel} />)
                ) : (
                  <Chip label="No source channels available" />
                )}
              </ChipRow>
              {!!result.source.url && (
                <ListRow
                  icon="open-outline"
                  title="Open source"
                  trailing="external"
                  onPress={() => {
                    void Linking.openURL(result.source.url!).catch(() => setError("Could not open the source."));
                  }}
                />
              )}
              {originalSource?.kind === "text" && <Copy>{originalSource.text}</Copy>}
              {!source.data?.images?.length &&
                originalSource?.files
                  .filter((f) => f.mime_type.startsWith("image/"))
                  .map((file) => (
                    <SourceImage key={file.uri} uri={file.uri} label={`Original source image: ${file.name}`} />
                  ))}
              {source.data?.images?.map((image, index) => (
                <SourceImage
                  key={index}
                  uri={`data:${image.mime_type};base64,${image.base64_data}`}
                  label={`Original source image ${index + 1}`}
                />
              ))}
              {!!(!originalSource?.text && source.data?.text) && <Copy>{source.data.text}</Copy>}
              {source.error && (
                <Notice error>
                  The original upload is no longer available here. Check the source yourself before accepting this
                  draft.
                </Notice>
              )}
            </Card>
            {!!result.evidence.length && (
              <Card tone="sunken">
                <Copy kind="subheading">What the source supports</Copy>
                {result.evidence.map((e, index) => (
                  <Copy key={index} kind="small">
                    {e.field} · {e.wording}
                    {e.location ? ` (${e.location})` : ""}
                  </Copy>
                ))}
              </Card>
            )}
            {hasExercises && retryCard}
            </>}
          </>
        )}
        {!hasExercises && retryCard}
        {q.data && importIsTerminal(q.data.status) && <>
          <Copy kind="small" tone="muted">Dismiss clears this import and its temporary source. Saved workouts stay in your library.</Copy>
          <Button title="Dismiss import" variant="ghost" busy={busy} onPress={() => { void cancel(true); }} />
        </>}
        {q.data && !importIsTerminal(q.data.status) && !q.data.accepted_workout_id && (
          <Button
            title="Cancel import and clear source upload"
            variant="destructive"
            busy={busy}
            onPress={() => {
              void cancel();
            }}
          />
        )}
      </QueryState>
      {[404, 410].includes((q.error as { status?: number } | null)?.status ?? 0) && <Button title="Dismiss import" variant="ghost" busy={busy}
        onPress={() => { void cancel(true); }} />}
      <Notice>
        Uploads are cleared after saving, cancellation or expiry. Saved workouts keep the workout details and source
        link when available.
      </Notice>
      {disclosure.sheet}
    </Screen>
  );
}
