import { largeText } from "@/lib/readable-layout";
import { WorkoutInstructions } from "@/components/workout-instructions";
import { useReminders } from "@/components/reminders-provider";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useWindowDimensions, Alert, AppState, Keyboard, Linking, View } from "react-native";
import { router } from "expo-router";
import { Button, ButtonRow, Card, Chip, ChipRow, Copy, Empty, Field, formatClock, haptics, HeaderButton, ListRow, Notice, RestTimer, Row, Screen, SectionHeader, Segmented, SetRow, Sheet, StatTile } from "@/components/ui";
import { useTraining, useOfflineTraining } from "@/lib/context";
import { sessionsQuery, sessionReadStartedAt } from "@/lib/session-query";
import { effectiveTrainingHistory } from "@/lib/progress-selection";
import { restRemainingSeconds, exerciseElapsedSeconds, summaryOf, actualIdentity, draftStructureWarning, hasUnloggedInput, capRemainingSeconds, restAfter, isWallClock, leadInRemaining } from "@/lib/training";
import { FormatSession } from "@/components/training/format-session";
import { ClassSession } from "@/components/training/class-session";
import { formatPartScore } from "@/lib/class-session";
import { LeadIn } from "@/components/training/lead-in";
import { KeptRunningSheet } from "@/components/training/kept-running-sheet";
import { useKeepAwakeWhile } from "@/components/training/keep-awake";
import { formatCapSeconds, formatLabel, formatScore } from "@/lib/timed-execution";
import type { ActualSet } from "@/lib/models";
import { circuitRemaining, completedCircuitRounds } from "@/lib/timed-circuit";
import { SetNumberField } from "@/components/training/set-entry";
import { conventionLabel, defaultConvention, feelSummary, loadConventions, previousSessionSets, setsLine } from "@/lib/set-logging";
import { LastLogged, RestDone, SetProgress, announce } from "@/components/training/session-parts";
import {
  activityTypes, blockLabel, distanceMeters, entryValues, parseEntry, exerciseSets, inferActivityType, prefillFor, restPhase, sessionPrevious,
  sessionSummary, setPosition, type Metric,
} from "@/lib/training-view";
function ActivityPicker({ value, onChange }: { value: string; onChange(type: string): void }) {
  return (
    <>
      <Copy kind="label">Activity type</Copy>
      <ChipRow wrap>
        {activityTypes.map((type) => (
          <Chip key={type.value} label={type.label} selected={value === type.value} onPress={() => onChange(type.value)} />
        ))}
      </ChipRow>
    </>
  );
}
// Survives remounts, so returning to the screen within the "Rest done" window does not alert twice.
let alertedRest = "";
export default function Training() {
  const { fontScale } = useWindowDimensions();
  const { api, units, owner, enrollment, storage, isCurrentAccount } = useTraining();
  const { store, state, ready, error: restoreError, retry } = useOfflineTraining();
  const past = useQuery(sessionsQuery(api, owner, enrollment));
  const cache = useQueryClient();
  const d = state.active;
  const scope = useMemo(() => ({}), [owner, enrollment?.generation, storage, store]);
  const live = useRef<object | null>(null);
  useLayoutEffect(() => {
    live.current = scope;
    return () => { if (live.current === scope) live.current = null; };
  }, [scope]);
  const current = () => live.current === scope && storage.isCurrent() && isCurrentAccount();
  const sameSession = () => current() && d != null && store?.snapshot().active?.id === d.id;
  const reminders = useReminders();
  const [now, setNow] = useState(Date.now());
  const [input, setInput] = useState<Record<string, string>>({});
  const inputRef = useRef(input);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const guard = useRef(false);
  const operation = useRef<object | null>(null);
  const checkpointing = useRef(false);
  const backgroundPausePending = useRef(false);
  // Secondary choices live in sheets, so the logging layout stays the same from set to set.
  const [feelOpen, setFeelOpen] = useState(false);
  const [metricOpen, setMetricOpen] = useState(false);
  const [weightOpen, setWeightOpen] = useState(false);
  const [instructionsOpen, setInstructionsOpen] = useState(false);
  const [more, setMore] = useState(false);
  const [finishReview, setFinishReview] = useState(false);
  const [metric, setMetric] = useState<Metric>("reps");
  const [moreInstructions, setMoreInstructions] = useState(false);
  const [summary, setSummary] = useState<(ReturnType<typeof sessionSummary> & { partial: boolean; score: string | null }) | null>(null);
  const finishing = useRef(false);
  // The lead-in this screen already handed over to the running clock.
  const [leadInDone, setLeadInDone] = useState<number | null>(null);
  // Keep the screen on while an AMRAP clock runs; timed formats do the same in FormatSession.
  useKeepAwakeWhile(!!d?.timed_circuit && !d.paused && capRemainingSeconds(d, now) !== 0, `training:${d?.id}`);
  const phase = d?.paused ? ((d.rest_remaining_milliseconds ?? 0) > 0 ? "resting" : "idle") : restPhase(d?.rest_until ?? null, now);
  useEffect(() => {
    // One alert when a rest runs out on its own; "End rest" clears the timer instead.
    const key = `${d?.id}:${d?.rest_until}`;
    if (phase !== "done" || d?.rest_until == null || alertedRest === key || !sameSession()) return;
    alertedRest = key;
    announce("Rest done");
    // An enabled device rest alert already plays in the foreground; don't double it with a haptic.
    if (!(reminders.state.settings.rest_enabled && reminders.state.permission === "granted")) haptics.success();
  }, [phase, d?.rest_until]);
  useLayoutEffect(() => { setSummary(null); finishing.current = false; }, [scope]);
  useEffect(() => {
    const interval = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(interval);
  }, []);
  useEffect(() => {
    const active = store?.snapshot().active;
    if (!sameSession() || !active || active.paused || checkpointing.current ||
      (now - active.checkpoint_at < 5000 && (capRemainingSeconds(active, now) == null || capRemainingSeconds(active, now)! > 0))) return;
    checkpointing.current = true;
    void store!.checkpoint().catch(() => { if (sameSession()) setError("Could not save the session timer on this device. Pause and retry."); })
      .finally(() => { if (sameSession()) checkpointing.current = false; });
  }, [now, store, d?.id, d?.paused, scope]);
  useEffect(() => {
    const sub = AppState.addEventListener("change", (status) => {
      const active = store?.snapshot().active;
      // Drafts from older versions keep their pause-on-leave AMRAP; a wall clock only ever checkpoints.
      if (sameSession() && status !== "active" && active?.timed_circuit && !isWallClock(active) && !active.paused && !backgroundPausePending.current) {
        backgroundPausePending.current = true;
        void store!.pause(true).catch(() => { if (sameSession()) setError("Could not pause the circuit on this device. Review its saved timer before resuming."); })
          .finally(() => { if (sameSession()) backgroundPausePending.current = false; });
      } else if (sameSession() && status !== "active" && (active?.timed_format || active?.timed_circuit || active?.class_run) && !active.paused) {
        // Timed clocks keep running in the background like a wall clock. Save the moment we left, so a
        // relaunch after the app is closed can say how long it ran on.
        void store!.checkpoint().catch(() => undefined);
      }
    });
    return () => sub.remove();
  }, [store, scope, d?.id]);
  useLayoutEffect(() => { setFinishReview(false); setBusy(false); setError(""); setMore(false); setInstructionsOpen(false);
    setFeelOpen(false); setMetricOpen(false); setWeightOpen(false);
    if (d) setSummary(null);
    guard.current = false; operation.current = null; checkpointing.current = false; backgroundPausePending.current = false;
  }, [scope, d?.id]);
  useLayoutEffect(() => {
    const restored = d?.input ?? {};
    setInput(restored);
    inputRef.current = restored;
  }, [scope, d?.id, d?.cursor]);
  useEffect(() => {
    const exercise = d?.steps[d.cursor]?.exercise;
    setMetric(exercise?.duration_seconds != null ? "time" : exercise?.distance_meters != null ? "distance" : "reps");
    setMoreInstructions(false);
  }, [scope, d?.id, d?.cursor]);
  function field(key: string, value: string) {
    if (!sameSession()) return;
    const next = { ...inputRef.current, [key]: value };
    inputRef.current = next;
    setInput(next);
    void store
      ?.input(next)
      .catch(() => { if (sameSession()) setError("Could not save your current inputs locally. Keep this screen open and retry."); });
  }
  async function run(work: () => Promise<void>) {
    if (guard.current || !sameSession()) return;
    guard.current = true;
    const attempt = {}; operation.current = attempt;
    setBusy(true);
    setError("");
    try {
      await work();
    } catch (e) {
      if (current() && operation.current === attempt) setError(e instanceof Error ? e.message : "Could not save on this device.");
    } finally {
      if (current() && operation.current === attempt) { operation.current = null; guard.current = false; setBusy(false); }
    }
  }
  if (summary)
    return (
      <Screen native
        title={summary.partial ? "Partial session saved" : "Session saved"}
        footer={<Button title="Done" icon="checkmark" onPress={() => router.replace("/history-progress")} />}
      >
        {!!summary.score && <Copy kind="heading">{summary.score}</Copy>}
        <Copy tone="muted">Saved to your history. If you’re offline, it uploads when you reconnect.</Copy>
        <Row gap={12} wrap align="stretch">
          <StatTile value={summary.sets} label={summary.sets === 1 ? "Set" : "Sets"} icon="checkmark-done" />
          <StatTile value={summary.exercises} label={summary.exercises === 1 ? "Exercise" : "Exercises"} icon="barbell-outline" />
          <StatTile value={summary.active.value} unit={summary.active.unit} label="Active time" icon="time-outline" />
        </Row>
      </Screen>
    );
  if (restoreError)
    return (
      <Screen native back title="Restore session">
        <Notice error>{restoreError}</Notice>
        <Button title="Try restoring again" onPress={retry} />
      </Screen>
    );
  if (!ready)
    return (
      <Screen native back title="Restore training">
        <Copy>Loading your saved session…</Copy>
      </Screen>
    );
  if ((!d || !store) && finishing.current)
    return (
      <Screen native title="Saving session">
        <Copy>Saving on this device…</Copy>
      </Screen>
    );
  if (!d || !store)
    return (
      <Screen native back title="Ready when you are">
        <Empty
          icon="fitness-outline"
          title="No active session"
          description="Choose a saved workout or scheduled session to start training."
          action={<Button title="Open library" onPress={() => router.replace("/(tabs)/library")} />}
        />
      </Screen>
    );
  const structureWarning = draftStructureWarning(d);
  const step = d.steps[d.cursor];
  const e = step?.exercise;
  const lastSets = step
    ? previousSessionSets(d.workout, step,
      effectiveTrainingHistory(state.history, past.data, enrollment?.generation ?? 0, sessionReadStartedAt(past.data))
        .map((h) => ({ workout: h.workout, actuals: h.request.actuals })))
    : [];
  const previous = lastSets.at(-1) ?? null;
  const prefill = e ? prefillFor(e, sessionPrevious(d.actuals, step) ?? previous, units) : {};
  // A typed weight counts as the workout's kind of weight (else total) unless another kind was chosen.
  const convention = (values: Record<string, string>) =>
    ((values.convention || e?.load_convention || defaultConvention) as NonNullable<ActualSet["load_convention"]>);
  const amountKey = metric === "time" ? "seconds" : metric;
  const unitOf = (values: Record<string, string>) =>
    values.load_unit === "kg" || values.load_unit === "lb" ? values.load_unit : units === "imperial" ? "lb" : "kg";
  const values = entryValues(prefill, input, metric);
  const unit = unitOf(values);
  const activity = d.activity_type ?? inferActivityType(d.workout);
  const chooseActivity = (type: string) => { void run(() => store.activityType(type)); };
  const rest = restRemainingSeconds(d, now);
  const interval = exerciseElapsedSeconds(d, now);
  const timing = d.interval_started_at != null || d.interval_elapsed_milliseconds != null;
  async function log(completed: boolean) {
    if (!current() || !step || !store || store.snapshot().active?.id !== d!.id)
      throw Error("This session changed. Review the current session before logging.");
    const submitted = inputRef.current;
    // A logged set saves the values shown (typed or cleared values win); a skip keeps only what was typed.
    const shown = entryValues(prefill, submitted, metric);
    // Only the measure on screen is saved, so reps typed before switching to time are not logged as well.
    const hidden = (["reps", "seconds", "distance"] as const).filter((key) => key !== amountKey);
    const entry = Object.fromEntries(Object.entries(completed ? shown : submitted).filter(([key]) => !hidden.includes(key as never)));
    const optional = (key: string) => parseEntry(entry[key]);
    const load = optional("load");
    const actual: ActualSet = {
      block_id: step.block_id,
      exercise_index: step.exercise_index,
      set_index: step.set_index,
      round_index: step.round_index,
      side: step.side,
      completed,
      reps: optional("reps"),
      duration_seconds: optional("seconds"),
      distance_meters: distanceMeters(entry, submitted, prefill, units),
      load,
      // Unit and kind always match what the weight field shows, including on a skipped set.
      load_unit: load == null ? null : unitOf(shown),
      load_convention: load == null ? null : convention(shown),
      difficulty: (submitted.difficulty as ActualSet["difficulty"]) || null,
      effort: optional("effort"),
      pain_reported: submitted.pain === "yes" ? true : submitted.pain === "no" ? false : null,
      notes: submitted.notes || null,
    };
    await store.log(actual);
    if (!sameSession()) return;
    Keyboard.dismiss(); // Never leave the keyboard over the rest timer.
    announce(completed ? `Logged ${e?.name ?? "set"}. ${summaryOf(actual)}` : `Skipped ${e?.name ?? "set"}`);
    // Cursor hydration or a newer edit may already own these shared UI refs.
    // Ownership follows the input object, rather than depending on cursor movement.
    if (inputRef.current === submitted) {
      inputRef.current = {};
      setInput({});
    }
    if (completed) haptics.light();
  }
  async function finish(status: "completed" | "partial", discardUnlogged = false) {
    if (!current() || store!.snapshot().active?.id !== d!.id) throw Error("This session changed. Review the current session before finishing.");
    finishing.current = true;
    try {
      // The inferred type is passed through, not stored, so a failed finish leaves no "chosen" type behind.
      await store!.finish(status, undefined, discardUnlogged ? "discard" : "keep", activity);
    } catch (failure) {
      finishing.current = false;
      throw failure;
    }
    if (!current() || store!.snapshot().active != null) { finishing.current = false; return; }
    haptics.success();
    const saved = store!.snapshot().history.find((h) => h.request.client_session_id === d!.id);
    void store!.sync(api.saveSession).then(() => {
      if (!current()) return;
      // New scores change your results and best scores as well as your sessions.
      for (const key of ["sessions", "results", "benchmarks"]) void cache.invalidateQueries({ queryKey: [owner, key] });
    });
    if (saved) setSummary({ ...sessionSummary(saved.request), partial: status === "partial", score: formatScore(saved.workout, saved.request, saved.timed_format === true) ??
      (saved.request.results?.map((r) => `${saved.workout.blocks.find((b) => b.id === r.block_id)?.label ?? ""} ${formatPartScore(r)}`.trim()).join(" · ") || null) });
    else router.replace("/progress");
  }
  const recorded = d.actuals.filter((a) => a.completed).length;
  const timed = d.timed_circuit;
  const capRemaining = circuitRemaining(d, now);
  const capReached = timed != null && capRemaining === 0;
  const timedComplete = capReached && recorded > 0 && !timed.limit_reached && !d.actuals.some((a) => !a.completed);
  const pendingEntry = hasUnloggedInput(input);
  function requestPartialFinish() {
    if (guard.current || !sameSession()) return;
    setMore(false);
    if (!d?.actuals.length && !hasUnloggedInput(inputRef.current) && !hasUnloggedInput(store!.snapshot().active?.input)) { discard(); return; }
    if (!d?.activity_type || hasUnloggedInput(inputRef.current) || hasUnloggedInput(store!.snapshot().active?.input)) {
      setFinishReview(true);
      return;
    }
    void run(() => finish("partial"));
  }
  function finishWithEntry() {
    void run(async () => {
      if (!current() || store!.snapshot().active?.id !== d!.id) throw Error("This session changed. Review the current session before finishing.");
      if (hasUnloggedInput(inputRef.current)) await log(true);
      await finish("partial");
    });
  }
  const nextStep = d.steps[d.cursor + 1];
  const next = nextStep?.exercise;
  const canFinish = !timed && !structureWarning && d.cursor === d.steps.length && !d.actuals.some((a) => !a.completed);
  const target = e
    ? [
        e.reps_min != null
          ? `${e.reps_min}${e.reps_max != null && e.reps_max !== e.reps_min ? `–${e.reps_max}` : ""} reps${e.per_side ? " each side" : ""}`
          : null,
        e.duration_seconds != null ? `${e.duration_seconds}s` : null,
        e.distance_meters != null ? `${e.distance_meters}m` : null,
        e.load != null ? `${e.load}${e.load_unit ? ` ${e.load_unit}` : ""}${e.load_convention && e.load_convention !== "total" ? ` ${conventionLabel(e.load_convention).toLowerCase()}` : ""}` : null,
        e.tempo ? `Tempo ${e.tempo}` : null,
        e.effort ? `Effort ${e.effort}` : null,
      ].filter(Boolean).join(" · ")
    : "";
  const lastTime = setsLine(lastSets, units);
  const position = setPosition(d.steps, d.cursor, !!timed);
  const group = step ? blockLabel(step.block_label, step.grouping, d.workout.blocks.length) : null;
  const last = d.actuals.at(-1);
  const lastName = last && d.workout.blocks.find((b) => b.id === last.block_id)?.exercises[last.exercise_index]?.name;
  const canUndo = timed ? d.actuals.length > 0 : d.undo.length > 0;
  const feel = feelSummary(input);
  const restAlertsOff = !!reminders.state.error || (reminders.state.settings.rest_enabled && reminders.state.permission !== "granted");
  const amountField = {
    reps: { label: "Reps", key: "reps", step: 1, decimal: false },
    time: { label: "Time · sec", key: "seconds", step: 5, decimal: false },
    distance: { label: `Distance · ${units === "imperial" ? "mi" : "m"}`, key: "distance", step: units === "imperial" ? 0.1 : 100, decimal: true },
  }[metric];
  const discard = () =>
    Alert.alert("Discard this session?", "Recorded sets and unsaved notes will be removed from this device.", [
      { text: "Keep training", style: "cancel" },
      {
        text: "Discard",
        style: "destructive",
        onPress: () => {
          void run(async () => {
            await store.discard();
            router.replace("/(tabs)/train");
          });
        },
      },
    ]);
  const cap = d.timed_circuit?.time_cap_seconds ?? (d.timed_format ? formatCapSeconds(d.timed_format) : null);
  const leadInUntil = d.lead_in_until != null && !d.paused && leadInDone !== d.lead_in_until &&
    (leadInRemaining(d, now) > 0 || now < d.lead_in_until + 2000) ? d.lead_in_until : null;
  const clockOverlays = <>
    {leadInUntil != null && !d.clock_kept_running && (
      <LeadIn until={leadInUntil} label={formatLabel(d.workout.blocks[0]) ?? d.workout.title}
        onSkip={() => { void run(() => store.skipLeadIn()); }}
        onDone={() => { setLeadInDone(leadInUntil); setNow(Date.now()); }} />
    )}
    {!!d.clock_kept_running && (
      <KeptRunningSheet d={{ ...d, clock_kept_running: d.clock_kept_running }} now={now} busy={busy} cap={cap}
        onKeep={() => { void run(() => store.confirmKeptClock()); }}
        onStoppedAt={(at) => { void run(() => store.confirmKeptClock(at)); }} />
    )}
  </>;
  if (d.class_run)
    return (
      <ClassSession d={{ ...d, class_run: d.class_run }} now={now} busy={busy} error={error} runEnvironment={state.run_environment ?? "outdoor"}
        activityPicker={<ActivityPicker value={activity} onChange={chooseActivity} />}
        act={(change, environment) => { void run(() => store.classAct(change, undefined, environment)); }}
        log={(actual) => { void run(async () => { await store.log(actual); if (actual.completed) haptics.light(); }); }}
        undo={() => { void run(() => store.undo()); }}
        timer={(kind, seconds) => { void run(() => store.timer(kind, seconds)); }}
        finish={(status, scores = []) => { void run(async () => {
          for (const score of scores) await store.classScore(score.block_id, score);
          await finish(status);
        }); }}
        // Each keystroke is a write; the store applies them in order, so typing fast can't drop one the way `run` drops a double tap.
        roundLoad={(blockId, index, load, unit, convention) => { void store.classLoad(blockId, index, load, unit, convention)
          .catch((e) => { if (sameSession()) setError(e instanceof Error ? e.message : "Could not save the weight."); }); }}
        runDistance={(blockId, index, meters) => { void store.classRunDistance(blockId, index, meters)
          .then(() => { if (sameSession()) setError(""); })
          .catch((e) => { if (sameSession()) setError(e instanceof Error ? e.message : "Could not save on this device."); }); }}
        discard={discard} />
    );
  if (d.timed_format)
    return (<>
      <FormatSession d={{ ...d, timed_format: d.timed_format }} now={now} busy={busy} error={error}
        activityPicker={<ActivityPicker value={activity} onChange={chooseActivity} />}
        log={(actuals) => { void run(() => store.logGroup(actuals)); }}
        pause={(paused) => { void run(() => store.pause(paused)); }}
        undo={() => { void run(() => store.undo()); }}
        finish={(status, before = []) => { void run(async () => {
          if (before.length) await store.logGroup(before);
          await finish(status);
        }); }}
        discard={discard} />
      {clockOverlays}
    </>);
  return (
    <Screen native
      back
      title={e?.name ?? d.workout.title}
      subtitle={e ? [d.workout.title, group].filter(Boolean).join(" · ") : undefined}
      action={
        <Row gap={0}>
          <HeaderButton icon="ellipsis-horizontal" label="More session actions" onPress={() => setMore(true)} />
        </Row>
      }
      footer={<>
        {!!error && <Notice error>{error}</Notice>}
        {timedComplete && !pendingEntry ? (
          <Button title="Finish at time cap and save" icon="checkmark-done" busy={busy}
            onPress={() => { void run(() => finish("completed")); }} />
        ) : step && e ? (
          <Button
            title={step.side ? `Log ${step.side} side` : timed ? "Log exercise" : "Log set"}
            icon="checkmark"
            busy={busy}
            disabled={(d.paused && !capReached) || !!structureWarning}
            disabledReason={structureWarning ? "Review this older draft before logging." : undefined}
            // Paused is already said above the set; a reason line here would push Log set up and back on Resume (UI-07).
            accessibilityHint={d.paused && !capReached ? "Resume your session to log this set." : undefined}
            onPress={() => {
              void run(() => log(true));
            }}
          />
        ) : canFinish ? (
          <Button
            title="Finish and save session"
            icon="checkmark-done"
            busy={busy}
            onPress={() => {
              void run(() => finish("completed"));
            }}
          />
        ) : (
          <Button
            title="Finish as partial session"
            disabled={busy || !d.actuals.length}
            onPress={requestPartialFinish}
          />
        )}
        <View style={{ flexDirection: largeText(fontScale) ? "column" : "row", gap: 12 }}>
          <View style={{ flex: largeText(fontScale) ? undefined : 1, minWidth: 120 }}>
            <Button title={d.paused ? "Resume" : "Pause"} icon={d.paused ? "play" : "pause"}
              variant="secondary" disabled={busy || capReached}
              accessibilityHint={capReached ? "The time cap has been reached. Finish to save your recorded work." : undefined}
              onPress={() => { void run(() => store.pause(!d.paused)); }} />
          </View>
          <View style={{ flex: largeText(fontScale) ? undefined : 1, minWidth: 120 }}>
            <Button title="Finish" icon="flag-outline" variant="secondary" disabled={busy}
              onPress={() => {
                if ((canFinish || timedComplete) && !pendingEntry) void run(() => finish("completed"));
                else requestPartialFinish();
              }} />
          </View>
        </View>
      </>}
    >
      {!!structureWarning && (
        <>
          <Notice error>{structureWarning}</Notice>
          {!d.actuals.length && (
            <Button
              title="Review empty draft with current set numbering"
              secondary
              disabled={busy}
              onPress={() => { void run(() => store.reviewEmptyDraft()); }}
            />
          )}
        </>
      )}
      {timed && <Card compact tone="accent" style={{ backgroundColor: "transparent", paddingHorizontal: 0, alignItems: "center" }}>
        <Copy kind="caption" tone="accent">{formatClock(timed.time_cap_seconds)} time cap</Copy>
        <Copy kind="numeric" fit maxScale={1.6} style={{ fontSize: 64, lineHeight: 72 }}>{formatClock(capRemaining ?? 0)}</Copy>
        <Copy kind="small">Round {step?.round_index ?? Math.ceil(d.steps.length / timed.round_size)} · {completedCircuitRounds(d.actuals, timed.round_size)} complete rounds logged</Copy>
        {capReached && <Notice>Time’s up. Log any final exercise, then save your session.</Notice>}
        {timed.limit_reached && <Notice tone="warning">This session reached its tracking limit. Save the recorded work as a partial session.</Notice>}
        {timedComplete && step && <Button title="Record final exercise before finishing" secondary disabled={busy}
          onPress={() => { void run(() => log(true)); }} />}
        {timedComplete && <ActivityPicker value={activity} onChange={chooseActivity} />}
      </Card>}
      {d.paused && !capReached && (
        <Notice tone="warning">Paused. Time away isn’t counted as training.</Notice>
      )}
      {phase === "resting" && (
        <Card style={{ backgroundColor: "transparent", paddingHorizontal: 0 }}>
          <RestTimer
            remaining={rest}
            onAdd={() => {
              void run(() => store.timer("rest", rest + 15));
            }}
            onSkip={() => {
              void run(() => store.timer("rest", 0));
            }}
          />
          <Button title="Reset rest" variant="ghost" disabled={busy} onPress={() => {
            const previous = d.cursor > 0 ? d.steps[d.cursor - 1] : undefined;
            const seconds = previous ? restAfter(d.workout, previous, step) ?? 60 : 60;
            void run(() => store.timer("rest", seconds));
          }} />
          {restAlertsOff && <Copy kind="small" tone="muted" align="center">Rest alerts are off on this device. This timer still works.</Copy>}
        </Card>
      )}
      {phase === "done" && (
        <Card compact>
          <RestDone next={e ? [e.name, position].filter(Boolean).join(" · ") : null} />
        </Card>
      )}
      {!!last && (
        <LastLogged
          title={`${last.completed ? "Logged" : "Skipped"} · ${lastName ?? "Exercise"}${timed ? "" : `, set ${last.set_index}`}`}
          summary={last.completed ? summaryOf(last) : "No result recorded"}
          skipped={!last.completed}
          disabled={busy}
          onUndo={canUndo ? () => { void run(() => store.undo()); } : undefined}
        />
      )}
      {step && e ? (
        <>
          <Row gap={12} wrap>
            {!!position && <Copy kind="label">{position}</Copy>}
            {!timed && <SetProgress sets={exerciseSets(d.steps, d.cursor, d.actuals)} />}
          </Row>
          {(!!target || !!lastTime) && (
            <View style={{ gap: 2 }}>
              {!!target && <Copy tone="muted">Goal · {target}</Copy>}
              {!!lastTime && <Copy tone="muted">Last time · {lastTime}{past.error ? " (saved on this device)" : ""}</Copy>}
            </View>
          )}
          <View style={{ flexDirection: largeText(fontScale) ? "column" : "row", gap: 12 }}>
            <SetNumberField
              label={amountField.label}
              labelHint="Choose whether to record reps, time or distance"
              onLabelPress={() => setMetricOpen(true)}
              step={amountField.step}
              decimal={amountField.decimal}
              value={values[amountField.key] ?? ""}
              onChange={(v) => field(amountField.key, v)}
            />
            <SetNumberField
              label={`Weight · ${unit}`}
              labelHint="Change kg or lb, or how the weight is counted"
              onLabelPress={() => setWeightOpen(true)}
              // Shown before a weight is typed too, so the first + doesn't push the −/+ row down (UI-07).
              note={convention(values) !== "total" ? conventionLabel(convention(values)) : undefined}
              step={unit === "kg" ? 2.5 : 5}
              decimal
              value={values.load ?? ""}
              onChange={(v) => field("load", v)}
            />
          </View>
          {/* The clock and both buttons are there before Start, so starting or using the time never moves
              Add set into the spot just tapped (UI-07). Start becomes Reset in the same cell. */}
          {metric === "time" && (
            <>
              <Copy kind="numericSmall" tone={timing ? undefined : "muted"}>{formatClock(timing ? interval : 0)}</Copy>
              <ButtonRow>
                {timing ? (
                  <Button title="Reset timer" icon="refresh" variant="ghost" disabled={busy}
                    onPress={() => { void run(() => store.timer("interval")); }} />
                ) : (
                  <Button title="Start timer" variant="secondary" icon="timer-outline" disabled={d.paused || !!structureWarning}
                    onPress={() => { void run(() => store.timer("interval")); }} />
                )}
                <Button
                  title="Use this time"
                  icon="stop-circle-outline"
                  variant="secondary"
                  disabled={!timing || busy || (d.paused && !capReached) || !!structureWarning}
                  onPress={() => {
                    field("seconds", String(interval));
                    void run(() => store.timer("interval", 0));
                  }}
                />
              </ButtonRow>
            </>
          )}
          {!timed && <Button title="Add set" icon="add" variant="ghost" disabled={busy || d.paused || !!structureWarning} onPress={() => { void run(() => store.addSet()); }} />}
          <ListRow icon="create-outline" title="Notes & feel" detail={feel ?? "Effort, how it felt, any pain"} onPress={() => setFeelOpen(true)} />
          {!!e.instructions && (
            <View style={{ gap: 4 }}>
              <Copy tone="muted" numberOfLines={moreInstructions ? undefined : 2}>{e.instructions}</Copy>
              {e.instructions.length > 90 && (
                <Button title={moreInstructions ? "Less" : "More"} variant="ghost" inline
                  onPress={() => setMoreInstructions(!moreInstructions)} />
              )}
            </View>
          )}
          <Button title="Workout instructions" variant="ghost" inline icon="book-outline" onPress={() => setInstructionsOpen(true)} />
          {e.sets == null && !timed && d.workout.blocks.find(block => block.id === step?.block_id)?.rounds == null && (
            <Copy kind="small" tone="muted">No set count given. Log what you do, and add sets from the ··· menu.</Copy>
          )}
          {!!next && (
            <Copy kind="small" tone="muted">
              Up next · {next.name} · set {nextStep!.target_set}
              {nextStep!.side ? ` · ${nextStep!.side} side` : ""}
            </Copy>
          )}
        </>
      ) : (
        <>
          <Empty
            icon="checkmark-circle-outline"
            title={timed ? (timed.limit_reached ? "Tracking limit reached" : "Time cap reached") : "You've reached the end"}
            description={timed ? "Review your recorded work, then explicitly save. Skipped work and tracking limits stay partial." : "Nice work. Review your recorded work below, then save the session. Skipped sets stay visible as partial training."}
          />
          {d.open_ended && !timed && <Button title="Add another round" icon="add-circle-outline" secondary
            disabled={busy || !!structureWarning} onPress={() => { void run(() => store.addRound()); }} />}
          {!timedComplete && <ActivityPicker value={activity} onChange={chooseActivity} />}
        </>
      )}
      {!step && <Button title="Workout instructions" variant="ghost" onPress={() => setInstructionsOpen(true)} />}
      {!!d.actuals.length && (
        <>
          <SectionHeader title="Logged so far" />
          <Card compact>
            {d.actuals.map((a, i) => (
              <SetRow
                key={actualIdentity(a)}
                number={i + 1}
                summary={a.completed ? summaryOf(a) : "Skipped"}
                hint={d.workout.blocks.find((b) => b.id === a.block_id)?.exercises[a.exercise_index]?.name}
                state={a.completed ? "done" : "skipped"}
              />
            ))}
          </Card>
        </>
      )}
      <Sheet visible={instructionsOpen} onClose={() => setInstructionsOpen(false)} title="Workout instructions">
        {!!error && <Notice error>{error}</Notice>}
        {!!e && <Copy kind="heading">{e.name}</Copy>}
        {!!e?.instructions && <Copy tone="muted">{e.instructions}</Copy>}
        {!!e?.notes && <Copy tone="muted">Private note · {e.notes}</Copy>}
        {!!d.workout.source_url && (
          <ListRow
            icon="play-circle-outline"
            title="Open original instructions"
            detail="Your place here is saved"
            trailing="external"
            onPress={() => {
              void Linking.openURL(d.workout.source_url!).catch(() =>
                { if (sameSession()) setError("Could not open the source. Your session remains saved."); }
              );
            }}
          />
        )}
        <WorkoutInstructions instructions={d.workout.instructions} />
        {timed && <Copy kind="small" tone="muted">Repeat the circuit until the time cap. Log each exercise as you go; pause when you need to step away.</Copy>}
      </Sheet>
      <Sheet visible={metricOpen} onClose={() => setMetricOpen(false)} title="What to record">
        <Segmented<typeof metric>
          label="What to record"
          value={metric}
          onChange={(value) => { setMetric(value); setMetricOpen(false); }}
          options={[
            { value: "reps", label: "Reps" },
            { value: "time", label: "Time" },
            { value: "distance", label: "Distance" },
          ]}
        />
        <Copy kind="small" tone="muted">Starts from what this exercise asks for. Changing it applies to this set.</Copy>
      </Sheet>
      <Sheet visible={weightOpen} onClose={() => setWeightOpen(false)} title="Weight">
        <Segmented<"kg" | "lb">
          label="Weight unit"
          value={unit}
          onChange={(value) => field("load_unit", value)}
          options={[
            { value: "kg", label: "kg" },
            { value: "lb", label: "lb" },
          ]}
        />
        <Copy kind="label">How is it counted?</Copy>
        <ChipRow wrap>
          {loadConventions.map((option) => (
            <Chip
              key={option.value}
              label={option.label}
              selected={convention(values) === option.value}
              onPress={() => field("convention", option.value)}
            />
          ))}
        </ChipRow>
        {!!values.load?.trim() && (
          <Button title="No weight for this set" variant="ghost" icon="close-circle-outline" onPress={() => { field("load", ""); setWeightOpen(false); }} />
        )}
        <Button title="Done" onPress={() => setWeightOpen(false)} />
      </Sheet>
      <Sheet visible={feelOpen} onClose={() => setFeelOpen(false)} title="Notes & feel">
        <Copy kind="label">How did it feel?</Copy>
        <ChipRow wrap>
          {(["easy", "manageable", "hard"] as const).map((value) => (
            <Chip
              key={value}
              label={value.charAt(0).toUpperCase() + value.slice(1)}
              selected={input.difficulty === value}
              onPress={() => field("difficulty", input.difficulty === value ? "" : value)}
            />
          ))}
        </ChipRow>
        <Field
          label="Effort · 0 to 10"
          optional
          numeric
          value={input.effort ?? ""}
          onChange={(v) => field("effort", v)}
        />
        <Copy kind="small" tone="muted">0 is no effort and 10 is your hardest.</Copy>
        <Copy kind="label">Any pain?</Copy>
        <ChipRow wrap>
          {(["no", "yes"] as const).map((value) => (
            <Chip
              key={value}
              label={value === "yes" ? "Yes" : "No"}
              selected={input.pain === value}
              onPress={() => field("pain", input.pain === value ? "" : value)}
            />
          ))}
        </ChipRow>
        {input.pain === "yes" && (
          <Notice tone="warning">
            Stop any movement that causes pain. Save a partial session if needed, and follow your professional guidance.
          </Notice>
        )}
        <Field label="Set notes" optional multiline value={input.notes ?? ""} onChange={(v) => field("notes", v)} />
        <Button title="Done" onPress={() => setFeelOpen(false)} />
      </Sheet>
      <Sheet visible={more} onClose={() => setMore(false)} title="Session">
        {step && e && (
          <>
            <ListRow
              icon="play-skip-forward-outline"
              title={timed ? "Skip this exercise entry" : "Skip this set"}
              disabled={busy || d.paused || !!structureWarning}
              onPress={() => {
                setMore(false);
                void run(() => log(false));
              }}
            />
            {!timed && <ListRow
              icon="add-circle-outline"
              title="Add another set of this exercise"
              disabled={busy || !!structureWarning}
              onPress={() => {
                setMore(false);
                void run(() => store.addSet());
              }}
            />}
            {!timed && d.open_ended && <ListRow
              icon="repeat-outline"
              title="Add another round"
              detail="Repeats this part of the workout once more"
              disabled={busy || !!structureWarning}
              onPress={() => {
                setMore(false);
                void run(() => store.addRound());
              }}
            />}
          </>
        )}
        {!!d.actuals.length && (
          <ListRow
            icon="arrow-undo-outline"
            title={timed ? "Undo last exercise entry" : "Undo last set"}
            disabled={busy}
            onPress={() => {
              setMore(false);
              void run(() => store.undo());
            }}
          />
        )}
        <ListRow
          icon="trash-outline"
          title="Discard this session"
          destructive
          disabled={busy}
          onPress={() => {
            setMore(false);
            discard();
          }}
        />
      </Sheet>
      <Sheet visible={finishReview} onClose={() => { if (!busy) setFinishReview(false); }} title={pendingEntry ? "Keep your current entry?" : "Save partial session"}>
        <Copy>{pendingEntry
          ? "You have details that have not been logged. Choose what to keep before saving this partial session."
          : "Your entry is recorded. Finish saving this partial session, or keep training."}</Copy>
        {!!error && <Notice error>{error}</Notice>}
        <ActivityPicker value={activity} onChange={chooseActivity} />
        {d.paused && !capReached && <Notice>Resume training to log this entry, or save only the work already recorded.</Notice>}
        <Button title={pendingEntry ? "Log and finish" : "Finish and save partial session"} icon="checkmark-done" busy={busy}
          disabled={pendingEntry && (!step || !!structureWarning || (d.paused && !capReached))} onPress={finishWithEntry} />
        {pendingEntry && <Button title="Finish without this entry" secondary disabled={busy}
          onPress={() => { if (!d.actuals.length) discard(); else void run(() => finish("partial", true)); }} />}
        <Button title="Keep training" variant="ghost" disabled={busy} onPress={() => setFinishReview(false)} />
      </Sheet>
      {clockOverlays}
    </Screen>
  );
}
