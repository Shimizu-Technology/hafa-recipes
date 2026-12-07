import * as Crypto from "expo-crypto";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { router } from "expo-router";
import { useQueryClient } from "@tanstack/react-query";
import { View } from "react-native";
import { Button, Card, Copy, Field, Notice, Screen } from "@/components/ui";
import { useTraining } from "@/lib/context";
import { createPrivateForm } from "@/lib/private-form";
import type { AuthoredWorkout } from "@/lib/models";
import { blankManualDraft, restoreManualDraft, type ManualDraft } from "@/lib/manual";
import { WorkoutEditor } from "@/components/workout-editor";
import { authoredWorkout } from "@/lib/api";
import { workoutErrors } from "@/lib/library";
import { useRevealMessage } from "@/lib/reveal-message";
interface Command {
  key: string;
  generation: number;
  workout: AuthoredWorkout;
}
export default function AddWorkout() {
  const { storage, api, owner, enrollment, isCurrentAccount } = useTraining();
  const cache = useQueryClient();
  const guard = useRef(false);
  const draftScope = `manual-workout:${enrollment?.generation ?? "none"}`;
  const form = useMemo(
    () => createPrivateForm<ManualDraft, Command>(storage, owner, draftScope),
    [storage, owner, draftScope]
  );
  const creationKey = useRef(Crypto.randomUUID());
  const [command, setCommand] = useState<Command | null>(null);
  const [resolved, setResolved] = useState(false);
  const sealed = useRef(false);
  useLayoutEffect(() => { sealed.current = !!command || resolved; }, [command, resolved]);
  const [abandon, setAbandon] = useState(false);
  const [savedId, setSavedId] = useState<string | null>(null);
  const identity = `${owner}:${draftScope}`;
  const live = useRef(identity);
  useLayoutEffect(() => { live.current = identity; }, [identity]);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  function current() {
    if (!mounted.current || live.current !== identity || !storage.isCurrent() || !isCurrentAccount())
      throw Error("Your account or training setup changed. This workout save was stopped.");
  }
  const [draft, setDraft] = useState<ManualDraft>(blankManualDraft);
  const [loaded, setLoaded] = useState(false);
  const [loadAttempt, setLoadAttempt] = useState(0);
  const [loadFailed, setLoadFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [busyAction, setBusyAction] = useState<"save" | "reset">("save");
  const [error, setError] = useState("");
  // Only a failed save attempt moves the page: a save under way, or a warning about a draft restored on
  // opening, leaves it where she is. The id changes on every failed save, so the same error twice reveals twice.
  const [saveFailure, setSaveFailure] = useState<{ message: string; id: number } | null>(null);
  const reveal = useRevealMessage(error && error === saveFailure?.message ? error : null, saveFailure?.id);
  function failSave(message: string) {
    setError(message);
    setSaveFailure((previous) => ({ message, id: (previous?.id ?? 0) + 1 }));
  }
  useEffect(() => {
    let active = true;
    setLoaded(false);
    setLoadFailed(false);
    setDraft(blankManualDraft());
    setCommand(null);
    setResolved(false);
    setSavedId(null);
    setAbandon(false);
    setError("");
    setSaveFailure(null);
    creationKey.current = Crypto.randomUUID();
    void form
      .load()
      .then((box) => {
        if (active) {
          if (box.input) {
            try { setDraft(restoreManualDraft(box.input)); } catch {
              // Keep invalid legacy strings visible and durable until corrected.
              setDraft(box.input);
              setError("Your earlier draft has a sets or reps value to correct below. Its details have been kept.");
            }
            if (box.input.creation_key) creationKey.current = box.input.creation_key;
          }
          setCommand(box.command);
          setResolved(box.terminal);
          setSavedId(box.saved_id ?? null);
          setLoaded(true);
        }
      })
      .catch(() => {
        if (active) {
          setLoadFailed(true);
          setError("Could not restore your saved draft. Retry before changing it so any pending save is kept.");
        }
      });
    return () => {
      active = false;
    };
  }, [form, loadAttempt]);
  function update(value: ManualDraft) {
    if (!loaded || guard.current || sealed.current) return;
    try {
      current();
    } catch {
      return;
    }
    let next = value;
    try {
      next = restoreManualDraft(value);
      if (!("workout" in value)) setError("");
    } catch { /* Keep legacy numeric input until valid. */ }
    setDraft(next);
    void form
      .save({ ...next, creation_key: creationKey.current, generation: enrollment?.generation ?? undefined })
      .catch(() => setError("Could not keep this draft locally. Stay here until saved."));
  }
  async function save() {
    if (guard.current || !loaded || resolved) return;
    let workout;
    try {
      workout = command?.workout ?? authoredWorkout(restoreManualDraft(draft).workout);
      if (!command) {
        const errors = workoutErrors(workout);
        if (errors.length) throw Error(errors.join(" "));
      }
    } catch (e) {
      failSave((e as Error).message);
      return;
    }
    guard.current = true;
    setBusyAction("save");
    setBusy(true);
    setError("");
    try {
      current();
      const pending = command ?? { key: creationKey.current, generation: enrollment?.generation ?? 0, workout };
      const frozen = await form.begin(draft, pending);
      current();
      setCommand(frozen);
      const saved = await api.saveWorkout(frozen.workout, frozen.key, frozen.generation);
      current();
      await form.complete(frozen, saved.id);
      setResolved(true);
      setCommand(null);
      setSavedId(saved.id);
      await cache.invalidateQueries({ queryKey: [owner, "library"] });
      current();
      router.replace({ pathname: "/workout/[id]", params: { id: saved.id } });
    } catch (e) {
      failSave(e instanceof Error ? e.message : "Could not save the workout. Your local draft is safe.");
    } finally {
      guard.current = false;
      setBusy(false);
    }
  }
  return (
    <Screen back title="New workout" subtitle="Write it once and use it again." scrollRef={reveal.scrollRef} onScroll={reveal.onScroll}>
      <Notice>
        Your draft is private and saved on this device. Sets and reps can stay blank when you do not know them.
      </Notice>
      {!loaded ? (
        loadFailed
          ? <Button title="Retry loading draft" secondary onPress={() => setLoadAttempt(value => value + 1)} />
          : <Copy>Loading your draft…</Copy>
      ) : resolved ? (
        <Notice>Your workout was saved. Open it or start another draft.</Notice>
      ) : "workout" in draft ? (
        <WorkoutEditor value={draft.workout} onChange={(workout) => update({ ...draft, workout })}
          disabled={busy || !!command} context="create" />
      ) : (
        <>
          <Field
            disabled={busy || !!command}
            label="Workout name"
            value={draft.title}
            onChange={(title) => update({ ...draft, title })}
            placeholder="My full-body session"
          />
          <Field
            disabled={busy || !!command}
            label="Equipment"
            optional
            value={draft.equipment}
            onChange={(equipment) => update({ ...draft, equipment })}
            placeholder="Dumbbells, bench"
          />
          {draft.exercises.map((exercise, index) => (
            <Card key={index}>
              <Copy kind="label">EXERCISE {index + 1}</Copy>
              <Field
                disabled={busy || !!command}
                label="Exercise name"
                value={exercise.name}
                onChange={(name) =>
                  update({ ...draft, exercises: draft.exercises.map((e, i) => (i === index ? { ...e, name } : e)) })
                }
                placeholder="Goblet squat"
              />
              <Field
                disabled={busy || !!command}
                label="Sets"
                optional
                numeric
                value={exercise.sets}
                onChange={(sets) =>
                  update({ ...draft, exercises: draft.exercises.map((e, i) => (i === index ? { ...e, sets } : e)) })
                }
              />
              <Field
                disabled={busy || !!command}
                label="Reps per set"
                optional
                numeric
                value={exercise.reps}
                onChange={(reps) =>
                  update({ ...draft, exercises: draft.exercises.map((e, i) => (i === index ? { ...e, reps } : e)) })
                }
              />
              {draft.exercises.length > 1 && (
                <Button
                  disabled={busy || !!command}
                  title={`Remove exercise ${index + 1}`}
                  secondary
                  onPress={() => update({ ...draft, exercises: draft.exercises.filter((_, i) => i !== index) })}
                />
              )}
            </Card>
          ))}
          <Button
            disabled={busy || !!command}
            title="Add another exercise"
            secondary
            icon="add"
            onPress={() => update({ ...draft, exercises: [...draft.exercises, { name: "", sets: "", reps: "" }] })}
          />
        </>
      )}
      {/* Save comes before everything a save can add (errors, the device-draft notice, follow-up buttons), so
          none of it pushes Save down; the keyboard lowers and the page scrolls just enough to show it (UI-07). */}
      <Button
        title={busy ? busyAction === "save" ? "Saving workout…" : "Starting another workout…" : command ? "Retry saving workout" : "Save to my library"}
        busy={busy}
        disabled={!loaded || resolved}
        onPress={() => {
          void save();
        }}
      />
      {(!!error || !!command) && (
        <View ref={reveal.messageRef} style={{ gap: 12 }}>
          {!!error && <Notice error>{error}</Notice>}
          {command && (
            <Notice>
              These workout details are saved on this device. Retry sends the same details to avoid a duplicate.
            </Notice>
          )}
        </View>
      )}
      {savedId && (
        <Button
          title="Open saved workout"
          secondary
          onPress={() => router.push({ pathname: "/workout/[id]", params: { id: savedId } })}
        />
      )}
      {(command || resolved) && (
        <Button title="Start another workout" secondary disabled={busy} onPress={() => setAbandon(true)} />
      )}
      {abandon && (
        <Card>
          <Notice>
            This workout may already be in your library. Check there first if you did not receive a save confirmation.
            Starting another workout discards this device draft and does not remove any saved workout.
          </Notice>
          <Button title="Open my library" secondary disabled={busy} onPress={() => router.push("/(tabs)/library")} />
          <Button
            title="Start another workout and discard this draft"
            secondary
            disabled={busy}
            onPress={() => {
              if (guard.current) return;
              guard.current = true;
              setBusyAction("reset");
              setBusy(true);
              void (async () => {
                current();
                await form.reset();
                current();
                creationKey.current = Crypto.randomUUID();
                setDraft(blankManualDraft());
                setCommand(null);
                setResolved(false);
                setSavedId(null);
                setError("");
                setAbandon(false);
              })()
                .catch((e) => {
                  if (mounted.current) setError(e.message);
                })
                .finally(() => {
                  guard.current = false;
                  if (mounted.current) setBusy(false);
                });
            }}
          />
          <Button title="Keep this draft" secondary disabled={busy} onPress={() => setAbandon(false)} />
        </Card>
      )}
    </Screen>
  );
}
