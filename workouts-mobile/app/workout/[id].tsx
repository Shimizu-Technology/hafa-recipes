import { YourResults } from "@/components/your-results";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { workoutCardMeta } from "@/lib/library-view";
import { AccessibilityInfo, AppState, View } from "react-native";
import * as Crypto from "expo-crypto";
import { router } from "expo-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useLocalSearchParams } from "expo-router";
import { Button, ButtonRow, Card, Chip, Copy, Empty, HeaderButton, ListGroup, ListRow, Notice, Row, Screen, SectionHeader, Sheet, Stack, useToast } from "@/components/ui";
import { QueryState } from "@/components/query-state";
import { usePublishingDisclosure } from "@/components/publishing-disclosure";
import { useTraining, useOfflineTraining } from "@/lib/context";
import { DECLINED, INCOMPLETE_MESSAGE, discoverKeys, isIncomplete, formatSeconds } from "@/lib/discover";
import type { Workout } from "@/lib/models";
import { trackingPrescriptionWarning, type StartChoice } from "@/lib/training";
import { timedStartHint } from "@/lib/timed-execution";
import { isClassWorkout } from "@/lib/class-training";
import { WorkoutStartSheet } from "@/components/workout-start-sheet";
import { WorkoutExerciseList } from "@/components/workout-exercise-list";
import { benchmarkLine, instructionsTitle, programmingLine } from "@/lib/class-parts";
import { WorkoutInstructions } from "@/components/workout-instructions";
import { WorkoutFavorite } from "@/components/workout-favorite";
import { SavedSourceText } from "@/components/workout-source";
import { WorkoutHero } from "@/components/workout-hero";
import { workoutOriginDescription } from "@/lib/workout-presentation";
import { workoutMeta } from "@/lib/plan-presentation";
import { amrapCap, timedBlock } from "@/lib/amrap-editor";
import { formatLabel } from "@/lib/timed-execution";
import { workoutDeletionBlock } from "@/lib/organization";
import { AskCoachPill } from "@/components/ask-coach-pill";
import { reportAskScroll, resetAskScroll } from "@/lib/ask-pill";
import { useSafeAreaInsets } from "react-native-safe-area-context";
export default function WorkoutRoute() {
  const { id, watchSave } = useLocalSearchParams<{ id: string; watchSave?: string }>();
  // A lock can arrive after replace() but before the destination commits.
  const [opened, setOpened] = useState(AppState.currentState === "active");
  useEffect(() => {
    if (opened) return;
    if (AppState.currentState === "active") { setOpened(true); return; }
    const listener = AppState.addEventListener("change", state => { if (state === "active") setOpened(true); });
    return () => listener.remove();
  }, [opened]);
  return opened ? <WorkoutDetail id={id} watchSave={watchSave} /> : null;
}

function WorkoutDetail({ id, watchSave }: { id: string; watchSave?: string }) {
  const { api, owner, enrollment, isCurrentAccount, units } = useTraining();
  const mounted = useRef(true);
  const action = useRef<"start" | "delete" | null>(null);
  const scope = `${owner}:${enrollment?.generation}:${id}`;
  const liveScope = useRef(scope);
  useLayoutEffect(() => { liveScope.current = scope; }, [scope]);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  const q = useQuery({
    queryKey: [owner, "workout", id, enrollment?.generation],
    queryFn: () => api.workout(id),
    enabled: !!enrollment?.enrolled,
  });
  const workout = q.data;
  // Only a %-bodyweight load needs the profile weight, for its suggested weight.
  const profile = useQuery({
    queryKey: [owner, "profile", enrollment?.generation, "snapshot"],
    queryFn: api.profileSnapshot,
    enabled: !!enrollment?.enrolled && !!workout?.blocks.some((b) => b.exercises.some((e) => e.relative_load)),
  });
  const offline = useOfflineTraining();
  const insets = useSafeAreaInsets();
  useEffect(() => { resetAskScroll(); }, []);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [more, setMore] = useState(false);
  const [choosing, setChoosing] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [deleteBusy, setDeleteBusy] = useState(false);
  const [publishing, setPublishing] = useState(false);
  const [published, setPublished] = useState<{ scope: string; text: string } | null>(null);
  const [diagnosticScope, setDiagnosticScope] = useState<string | null>(null);
  const cache = useQueryClient();
  const toast = useToast();
  useEffect(() => {
    const message = watchSave === "queued"
      ? "Phone watch cache saved. Transfer queued. Check your watch to confirm it appears."
      : watchSave === "cached" ? "Phone watch cache saved. Transfer pending. Watch visibility is unconfirmed."
      : watchSave === "pending" ? "Class saved. Phone watch cache and transfer are pending. Watch visibility is unconfirmed."
      : watchSave === "too_large" ? "Class saved. This class is too large for the watch. Its watch cache and transfer were skipped."
      : "";
    if (!message) return;
    const notify = () => {
      router.setParams({ watchSave: undefined });
      toast(message);
    };
    if (AppState.currentState === "active") { notify(); return; }
    const listener = AppState.addEventListener("change", state => {
      if (state === "active") { listener.remove(); notify(); }
    });
    return () => listener.remove();
  }, [watchSave, toast]);
  const disclosure = usePublishingDisclosure();
  const capabilities = useQuery({
    queryKey: [owner, "capabilities", enrollment?.generation],
    queryFn: api.capabilities,
    staleTime: 60000,
  });
  const discoverOn = capabilities.data?.discover === true;
  const deleteBlock = workout ? workoutDeletionBlock(workout.id, offline.state, offline.ready) : null;
  async function remove() {
    if (!workout || action.current || !isCurrentAccount()) return;
    const blocked = workoutDeletionBlock(workout.id, offline.store?.snapshot() ?? offline.state, offline.ready);
    if (blocked) { setError(blocked); return; }
    action.current = "delete";
    setDeleteBusy(true);
    setError("");
    try {
      await api.deleteWorkout(workout.id, workout.generation);
      if (!isCurrentAccount()) return;
      cache.removeQueries({ queryKey: [owner, "workout", id] });
      await Promise.all([
        cache.invalidateQueries({ queryKey: [owner, "library"] }),
        cache.invalidateQueries({ queryKey: [owner, "collections"] }),
        cache.invalidateQueries({ queryKey: discoverKeys.all(owner) }),
        cache.invalidateQueries({ queryKey: [owner, "imports"] }),
      ]);
      if (!mounted.current || liveScope.current !== scope || !isCurrentAccount()) return;
      toast("Workout deleted");
      router.replace("/(tabs)/library");
    } catch (e) {
      if (mounted.current && liveScope.current === scope && isCurrentAccount()) setError((e as Error).message);
    } finally { action.current = null; if (mounted.current) setDeleteBusy(false); }
  }
  const publication = workout?.publication;
  const isPublic = !!publication?.is_public;
  async function setShared(share: boolean) {
    if (!workout || publishing) return;
    setPublishing(true);
    setError("");
    setPublished(null);
    try {
      const result = share
        ? await disclosure.run(() => api.publishWorkout(workout.id, workout.generation))
        : await api.unpublishWorkout(workout.id, workout.generation);
      if (result === DECLINED) {
        toast("Kept private", "info");
        return;
      }
      cache.setQueryData<Workout>([owner, "workout", id, enrollment?.generation], (old) =>
        old ? { ...old, publication: result } : old
      );
      void cache.invalidateQueries({ queryKey: discoverKeys.all(owner) });
      void cache.invalidateQueries({ queryKey: [owner, "library"] });
      // Confirm next to the row that changed, so the swap is never silent (a toast can hide behind the disclosure sheet).
      const text = share ? "Shared to Discover. Anyone using Håfa Workouts can find and save it."
        : "Removed from Discover. People who already saved it keep their copy.";
      setPublished({ scope, text });
      AccessibilityInfo.announceForAccessibility?.(text);
    } catch (e) {
      setError(
        share && isIncomplete(e) && /discover|shar/i.test((e as { detail?: string }).detail ?? "")
          ? INCOMPLETE_MESSAGE
          : (e as Error).message
      );
    } finally {
      setPublishing(false);
    }
  }
  async function start(choice?: StartChoice) {
    if (!workout || !offline.store || action.current || !isCurrentAccount() || !workout.blocks.some(block => block.exercises.length)) return;
    action.current = "start";
    setBusy(true);
    try {
      await offline.store.start(
        workout,
        { workout_id: workout.id, workout_revision: workout.revision },
        Crypto.randomUUID(),
        undefined,
        choice
      );
      if (mounted.current && isCurrentAccount()) router.push("/training");
    } catch (e) {
      setError((e as Error).message);
    } finally {
      action.current = null;
      setBusy(false);
      setChoosing(false);
    }
  }
  const trackingWarning = workout ? trackingPrescriptionWarning(workout) : null;
  // A timed part the timer can't run needs different words than missing set counts.
  const timedParts = !!trackingWarning && !!workout?.blocks.some((block) => block.execution);
  const timedMessage = timedParts ? trackingWarning : null;
  const exercises = workout?.blocks.reduce((n, b) => n + b.exercises.length, 0) ?? 0;
  const timeCap = workout?.blocks.length === 1 ? amrapCap(workout.blocks[0]) : null;
  const diagnostics = [...new Set(workout?.extraction_warnings ?? [])];
  // Same words as the library card: "EMOM 20", "AMRAP 15", "21-15-9 for time · cap 12".
  const format = workout?.blocks.length === 1 ? formatLabel(workout.blocks[0]) : null;
  // The format is said once, as a chip ("EMOM 20"); the meta line carries the rest.
  const formatChip = format ?? (timeCap != null ? `AMRAP ${formatSeconds(timeCap)}` : null);
  const meta = workout ? workoutMeta({ minutes: workout.estimated_minutes, timeCap: timeCap != null ? formatSeconds(timeCap) : null, format,
    exercises, equipment: workout.equipment_required }).split(" · ").slice(formatChip ? 1 : 0).join(" · ") : undefined;
  const go = (to: Parameters<typeof router.push>[0]) => {
    setMore(false);
    router.push(to);
  };
  const recoverable = !!workout && (workout.provenance === "source" || !!workout.source_url || !!workout.capture_kind);
  const edit = () => go({ pathname: "/edit-workout/[id]", params: { id: workout!.id } });
  // One primary action: resume, start, schedule a program, or fill in an empty workout.
  const primary = !workout ? null : offline.state.active
    ? <Button title="Resume current session" icon="play" disabled={!offline.ready} onPress={() => router.push("/training")} />
    : workout.kind === "program"
      ? <Button title="Schedule as a plan" icon="calendar-outline"
        onPress={() => router.push({ pathname: "/review-plan", params: { workout_id: workout.id } })} />
      : exercises === 0
        ? <Button title={recoverable ? "Recover workout instructions" : "Add workout exercises"} icon="create-outline"
          onPress={() => router.push({ pathname: recoverable ? "/recover-workout/[id]" : "/edit-workout/[id]", params: { id: workout.id } })} />
        : <Button title="Start workout" icon="play" busy={busy} disabled={!offline.ready}
          onPress={() => { if (trackingWarning) { setError(""); setChoosing(true); } else void start(); }} />;
  const hint = !workout || offline.state.active ? null
    : workout.kind === "program" ? "This program runs over several days. Pick your days to train it."
      : exercises === 0 ? "No exercises yet."
        : isClassWorkout(workout) ? "Runs part by part: each part’s clock, then the rest before the next."
        : timedParts ? timedStartHint(workout)
          : trackingWarning ? "No set counts yet — you’ll choose rounds or log as you go." : null;
  const headline = <Stack gap={6}>
    <Copy kind="heading">{workout?.title ?? "Your workout."}</Copy>
    {(!!formatChip || !!meta) && <Row gap={8} wrap>
      {!!formatChip && <Chip label={formatChip} tone="accent" icon="timer-outline" />}
      {!!meta && <Copy kind="small" tone="muted">{meta}</Copy>}
    </Row>}
  </Stack>;
  return (
    <>
    <Screen native
      headerHairline
      back
      onScroll={event => reportAskScroll(event.nativeEvent.contentOffset.y)}
      title={workout?.title ?? "Your workout."}
      // The hero leads; the title and meta line follow it in the page body.
      hideTitle
      action={workout ? <Row gap={0}>
        {workout.kind !== "program" && <HeaderButton icon="share-outline" label="Share workout"
          onPress={() => router.push({ pathname: "/share", params: { id: workout.id, kind: "workout" } })} />}
        <HeaderButton icon="ellipsis-horizontal" label="More workout actions" onPress={() => setMore(true)} />
      </Row> : undefined}

    >
      {workout && <WorkoutHero source={workout} format={formatChip ?? workoutCardMeta(workout)} headline={headline} />}
      {!workout && headline}
      {primary}
      {!!hint && <Copy kind="small" tone="muted">{hint}</Copy>}
      {!!error && <Notice error>{error}</Notice>}
      {publication?.is_public && publication.moderation_status === "hidden" && (
        <Notice tone="warning">
          This workout was hidden from Discover after a review. It’s still in your library.
        </Notice>
      )}
      {workout?.organization?.archived && (
        <Notice>This workout is archived. Restore it in Organize when you want it back in the default library.</Notice>
      )}
      {published?.scope === scope && <Notice tone="success">{published.text}</Notice>}
      <QueryState hasData={q.data !== undefined}
        loading={q.isPending && !!enrollment?.enrolled}
        error={q.error}
        retry={() => {
          void q.refetch();
        }}
      >
        {!workout ? (
          <Empty
            icon="albums-outline"
            title="Workout not found"
            description="It may have been removed or belongs to another account. Return to your library to choose a workout."
          />
        ) : (
          <>
            {(!!programmingLine(workout) || !!benchmarkLine(workout)) && <View style={{ gap: 2 }}>
              {!!programmingLine(workout) && <Copy kind="label" tone="accent">{programmingLine(workout)}</Copy>}
              {!!benchmarkLine(workout) && <Copy kind="small" tone="muted">{benchmarkLine(workout)}</Copy>}
            </View>}
            {workout.kind !== "program" && <YourResults workoutId={workout.id} benchmarkKey={workout.benchmark?.key} />}
            <WorkoutInstructions instructions={workout.instructions} notes={workout.notes} said={formatChip} title={instructionsTitle(workout)} />
            {exercises > 0 && <SectionHeader title="Exercises" />}
            <WorkoutExerciseList blocks={workout.blocks} formatChip={formatChip} units={units}
              weightKg={profile.data?.profile?.weight_kg} />
            {workout.kind !== "program" && exercises > 0 && <ListGroup>
              <ListRow
                icon="calendar-outline"
                title="Schedule"
                detail="Choose a date for this workout"
                onPress={() => go({ pathname: "/schedule-once", params: { workout_id: workout.id } })}
              />
            </ListGroup>}
            <SectionHeader title="Source" />
            <Copy kind="small" tone="muted">{workoutOriginDescription(workout)}</Copy>
            <SavedSourceText context={workout.source_context} />
            {diagnostics.length > 0 && <Card compact tone="sunken">
              <Copy kind="subheading">Review workout details</Copy>
              <Copy kind="small">Some workout details need checking. Review the source or edit the details before training.</Copy>
              <ButtonRow>
                <Button title="Check details" icon="create-outline" secondary onPress={() => go({ pathname: "/edit-workout/[id]", params: { id: workout.id, review: "1" } })} />
                {exercises > 0 && !!(workout.source_url || workout.capture_kind) && <Button
                  title="Recover from caption or source" secondary icon="refresh-outline"
                  onPress={() => router.push({ pathname: "/recover-workout/[id]", params: { id: workout.id } })} />}
              </ButtonRow>
              <Button title={diagnosticScope === scope ? "Hide import diagnostics" : "Import diagnostics"} variant="ghost" inline
                onPress={() => setDiagnosticScope(diagnosticScope === scope ? null : scope)} />
              {diagnosticScope === scope && diagnostics.map((warning, index) => <Copy key={index} kind="small">{warning}</Copy>)}
            </Card>}
          </>
        )}
      </QueryState>
      {workout && (
        <Sheet visible={more || deleting} onClose={() => { if (!deleteBusy) { setMore(false); setDeleting(false); } }} title={deleting ? "Delete workout?" : "Workout"}>
          {deleting ? <>
            <Copy>Delete “{workout.title}” from your library and Discover? This cannot be undone.</Copy>
            <Copy kind="small">Saved session history, workouts already in your plans and other people’s copies stay available. Save pending sessions on your other devices first.</Copy>
            {!!deleteBlock && <Notice tone="warning">{deleteBlock}</Notice>}
            {!!error && <Notice error>{error}</Notice>}
            <Button title="Delete workout" variant="destructive" icon="trash-outline" busy={deleteBusy} disabled={!!deleteBlock || busy} onPress={() => void remove()} />
            <Button title="Keep workout" secondary disabled={deleteBusy} onPress={() => setDeleting(false)} />
            <Button title="Archive instead" variant="ghost" disabled={deleteBusy} onPress={() => { setDeleting(false); go({ pathname: "/organize/[id]", params: { id: workout.id } }); }} />
          </> : <>
          <ListGroup>
            <WorkoutFavorite workout={workout} />
            <ListRow icon="folder-open-outline" title="Organize workout" detail="Collections, tags and archive"
              onPress={() => go({ pathname: "/organize/[id]", params: { id: workout.id } })} />
            {workout.kind === "program" && <ListRow icon="calendar-outline" title="Schedule as a plan" detail="Pick your days to train this program"
              onPress={() => go({ pathname: "/review-plan", params: { workout_id: workout.id } })} />}
            <ListRow icon="create-outline" title="Edit workout details" onPress={edit} />
            {capabilities.data?.cover_upload === true && <ListRow icon="image-outline"
              title={workout.source_thumbnail_url ? "Change cover photo" : "Choose cover photo"} disabled={busy || deleteBusy || publishing}
              onPress={() => { if (!action.current && isCurrentAccount()) go({ pathname: "/workout-cover/[id]", params: { id: workout.id } }); }} />}
          </ListGroup>
          {discoverOn && <ListGroup>
            <ListRow
              icon={isPublic ? "eye-off-outline" : "globe-outline"}
              title={isPublic ? "Remove from Discover" : "Share to Discover"}
              detail={isPublic ? "People who already saved it keep their copy" : "Anyone using Håfa Workouts can find and save it"}
              disabled={publishing}
              onPress={() => { setMore(false); void setShared(!isPublic); }}
            />
            {publication?.discover_visible && <ListRow icon="compass-outline" title="See it in Discover"
              onPress={() => go({ pathname: "/discover/[id]", params: { id: workout.id } })} />}
          </ListGroup>}
          <ListGroup>
            <ListRow icon="time-outline" title="Version history" onPress={() => go({ pathname: "/workout-history/[id]", params: { id: workout.id } })} />
            <ListRow icon="refresh-outline" title="Update from caption or link"
              onPress={() => go({ pathname: "/recover-workout/[id]", params: { id: workout.id } })} />
            <ListRow icon="trash-outline" title="Delete workout" detail="Remove from your library" destructive onPress={() => { setError(""); setDeleting(true); }} />
          </ListGroup>
          </>}
        </Sheet>
      )}
      {workout && <WorkoutStartSheet
        visible={choosing}
        busy={busy}
        timedMessage={timedMessage}
        onClose={() => { if (!busy) setChoosing(false); }}
        onStart={(choice) => void start(choice)}
        onEdit={() => { setChoosing(false); router.push({ pathname: "/edit-workout/[id]", params: { id: workout.id } }); }}
      />}
      {disclosure.sheet}
      {/* Room for the floating Ask pill below the last section. */}
      <View style={{ height: 56 }} />
    </Screen>
    {workout && <AskCoachPill bottom={insets.bottom + 16} label="Ask about this" hint="Opens a coach chat about this workout"
      href={{ pathname: "/coach", params: { workout_id: workout.id, revision: String(workout.revision) } }} />}
    </>
  );
}
