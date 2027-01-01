import type { DisplayUnits } from "../lib/units";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Alert, ScrollView, useWindowDimensions, View } from "react-native";
import * as Crypto from "expo-crypto";
import { Stack, router, useLocalSearchParams } from "expo-router";
import { useBaby } from "@/lib/context";
import { CareActions, headerActions } from "@/components/tab-stack";
import { same } from "../lib/same";
import { friendlyTime } from "../lib/care-format";
import { photoWords, waitingFiles } from "../lib/concerns";
import { canChangeBaby, familySpaces, spacesLive } from "../lib/spaces";
import {
  activeVisit,
  birthDayLines,
  birthSteps,
  bornAt,
  checkExtrasWords,
  isAdmittedStep,
  isCheckStep,
  isSentHomeStep,
  isWaterStep,
  laborSuggestion,
  latestCheck,
  latestCheckLine,
  otherSuggestions,
  stepDetailWords,
  type BirthStep,
  type VisitOutcome,
} from "../lib/birth-day";
import type { AuthorizedLaborProjection } from "../lib/labor-association";
import { compareVisitTimes, latestPrivateCheck, privateCheckTime, laborSteps, type LaborDisplayItem, type LaborDisplayVisit } from "../lib/labor-display";
import { birthGrant, sameBirthGrant, upgradeBirthGrant, waitingForBirthGrant } from "../lib/family-access";
import { laborScreenDisplay } from "../lib/labor-screen";
import { laborView } from "../lib/labor";
import { pregnancyProgress, profileToday } from "../lib/timing";
import { olderChild } from "../lib/child-home";
import { QuickNoteSheet, StepEditor, useBirthDayLog } from "../components/birth-day";
import { useMinuteClock } from "../components/care-glance";
import type { BabyRecord, DeviceState, EditorDraft } from "../lib/models";
import { Button, Card, Copy, Grouped, Icon, Notice, PressTarget, Screen, Section, radii, space, useColors, type IconName } from "@/components/ui";

const stepIcon = (row: BabyRecord, born?: Date | null): IconName => {
  if (isWaterStep(row)) return "water-outline";
  if (isCheckStep(row)) return "clipboard-outline";
  if (isAdmittedStep(row)) return "checkmark-circle-outline";
  if (isSentHomeStep(row, born)) return "home-outline";
  if (row.data.birth_step === "left_home") return "car-outline";
  if (row.data.birth_step === "checked_in") return "business-outline";
  if (row.data.birth_step === "labor") return "pulse-outline";
  return "document-text-outline";
};

const outcomeLabel: Record<VisitOutcome, string> = {
  admitted: "Staying",
  sent_home: "Sent home",
  in_progress: "In progress",
};

/** One logged birth-day step: tap the row to edit time/details, or tap Add/Edit note in one tap. */
function StepRow({
  row,
  now,
  timeZone,
  born,
  photos,
  units,
  onEdit,
  onNote,
}: {
  row: BabyRecord;
  now: Date;
  timeZone: string;
  born: Date | null;
  photos: string;
  units: DisplayUnits;
  onEdit: () => void;
  onNote: () => void;
}) {
  const c = useColors();
  const time = friendlyTime(row.occurred_at, now, timeZone);
  const details = stepDetailWords(row, born, units);
  const instructions = row.data.sent_home?.instructions?.trim() ?? "";
  const note = row.body.trim();
  const subline = [time, details, photos].filter(Boolean).join(" · ");

  return <View style={{ flexDirection: "row", alignItems: "center", paddingHorizontal: space.gutter, paddingVertical: 12, gap: 10, minHeight: 60 }}>
    <PressTarget
      accessibilityRole="button"
      accessibilityLabel={[row.title, subline, instructions && `What they said to do: ${instructions}`, note].filter(Boolean).join(". ")}
      accessibilityHint="Opens this step to change"
      onPress={onEdit}
      style={{ flex: 1, flexDirection: "row", alignItems: "flex-start", gap: 12, minHeight: 44, paddingVertical: 2 }}
    >
      <View style={{ paddingTop: 2 }}>
        <Icon name={stepIcon(row, born)} size={22} color={c.action} />
      </View>
      <View style={{ flex: 1, gap: 3 }}>
        <Copy kind="label">{row.title}</Copy>
        <Copy numeric kind="small" tone="muted">{subline}</Copy>
        {!!instructions && <Copy kind="small">{`What they said to do: ${instructions}`}</Copy>}
        {!!note && <Copy kind="small" tone="muted">{note}</Copy>}
      </View>
    </PressTarget>
    <PressTarget
      accessibilityRole="button"
      accessibilityLabel={note ? `Edit note on ${row.title}` : `Add note to ${row.title}`}
      onPress={onNote}
      style={{
        minHeight: 44,
        minWidth: 44,
        paddingHorizontal: 12,
        paddingVertical: 8,
        borderRadius: 999,
        backgroundColor: c.soft,
        justifyContent: "center",
        alignItems: "center",
      }}
    >
      <Copy kind="small">{note ? "Edit note" : "Add note"}</Copy>
    </PressTarget>
  </View>;
}

const unplaced: Record<AuthorizedLaborProjection["visitStatus"], string> = {
  anchored: "",
  ungrouped: "",
  anchor_missing: "Its visit was removed",
  anchor_unresolved: "Its visit hasn’t loaded yet",
};

/** One of her own private checks (#1114). Read only here: it isn't a shared step, so it never opens the step editor. */
function PrivateRow({ item, now, timeZone, born, units }: { item: AuthorizedLaborProjection; now: Date; timeZone: string; born: Date | null; units: DisplayUnits }) {
  const c = useColors(), row = item.record, note = row.body.trim(),
    subline = [privateCheckTime(item, friendlyTime(row.occurred_at, now, timeZone)), stepDetailWords(row, born, units), unplaced[item.visitStatus], item.pending && "Waiting to sync"].filter(Boolean).join(" · ");
  return <View
    accessible
    accessibilityLabel={[`${row.title}, only you see this`, subline, note].filter(Boolean).join(". ")}
    style={{ flexDirection: "row", alignItems: "flex-start", gap: 12, paddingHorizontal: space.gutter, paddingVertical: 12, minHeight: 60 }}
  >
    <View style={{ paddingTop: 2 }}>
      <Icon name="lock-closed-outline" size={22} color={c.action} />
    </View>
    <View style={{ flex: 1, gap: 3 }}>
      <Copy kind="label">{row.title}</Copy>
      <Copy numeric kind="small" tone="muted">{[subline, "Only you"].filter(Boolean).join(" · ")}</Copy>
      {!!note && <Copy kind="small" tone="muted">{note}</Copy>}
    </View>
  </View>;
}

/** Group adjacent standalone steps into one Grouped card so the timeline stays calm and tidy. */
function timelineBlocks(items: readonly LaborDisplayItem[]): (LaborDisplayVisit | { kind: "steps"; rows: BabyRecord[] })[] {
  const blocks: (LaborDisplayVisit | { kind: "steps"; rows: BabyRecord[] })[] = [];
  for (const item of items) {
    if (item.kind === "visit") {
      blocks.push(item);
      continue;
    }
    const prev = blocks[blocks.length - 1];
    if (prev && prev.kind === "steps") prev.rows.push(item.row);
    else blocks.push({ kind: "steps", rows: [item.row] });
  }
  return blocks;
}

type PendingText = {
  draft: EditorDraft;
  grant?: string | number;
  childId: string;
  childSpace?: string;
  childGeneration?: number;
  childAccess?: string | number;
  interrupted?: boolean;
  removed?: boolean;
  recoveryId: string;
  createId?: string;
  confirmedPersonal?: { space_id: string; generation: number };
  recovering?: boolean;
};

// The screen and a queued recovery can observe the same revocation. Report it once, without any draft content.
function removeUnsentText(source: PendingText) {
  if (source.removed) return;
  source.removed = true;
  Alert.alert("Unsent changes removed", "Access changed before this phone could save your edit.");
}

// A reset removes children before the replacement pages arrive. Keep text only in memory
// until this child returns under the same grant or the snapshot confirms it is gone.
function awaitingChild(state: DeviceState, source: PendingText) {
  const boot = state.bootstrap, id = source.childSpace;
  if (waitingForBirthGrant(state, id) && stillHasChild(state, source)) return true;
  if (!boot || boot.active === false || !id || state.removed?.includes(`${id}:${source.childId}`) || !state.changes?.resync?.includes(id) ||
      boot.children.some(child => child.id === source.childId)) return false;
  const grant = boot.spaces?.find(space => space.id === id);
  return grant?.role === "parent" && grant.generation === source.childGeneration &&
    sameBirthGrant(state, id, source.childAccess);
}

function stillHasChild(state: DeviceState, source: PendingText) {
  const boot = state.bootstrap;
  const child = boot?.children.find(item => item.id === source.childId);
  if (!boot || boot.active === false || !child || !canChangeBaby(boot, child)) return false;
  const space = boot.spaces?.find(item => item.id === child.space_id);
  return child.space_id === source.childSpace && (child.generation ?? space?.generation ?? boot.generation) === source.childGeneration
    && sameBirthGrant(state, child.space_id, source.childAccess);
}

/**
 * Keep the Undo toast available and avoid opening an editor behind a queued change. `moved` is a step that left
 * this baby's timeline while open, as when its create is acknowledged as hers alone (#1114).
 */
type Recovery = {
  deleting: boolean;
  note?: EditorDraft;
  source?: PendingText;
  moved?: { title: string; personal: boolean };
};

function BlockedEdit({ deleting, close, note, source, moved, retain }: Recovery & {
  close: () => void;
  retain: () => void;
}) {
  const b = useBaby();
  const [failed, setFailed] = useState(false);
  // Recovery can outlast the sheet it started for. Only the current render knows
  // whether the step has returned and there is a new editor alongside us.
  const currentClose = useRef<(() => void) | null>(close);
  useLayoutEffect(() => {
    currentClose.current = close;
    return () => { currentClose.current = null; };
  }, [close]);
  const handled = useRef(false);
  const [, retryAfterReset] = useState(0);
  const recover = async () => {
    let kept = false, deferred = false, duplicate = false, destination = moved;
    if (note && source) {
      // Returning pages can remount this component before the first vault write runs.
      source.recovering = true;
      const id = source.recoveryId;
      try {
        await b.commit(state => {
          const boot = state.bootstrap;
          if (!boot || boot.active === false) return state;
          const allowed = (draft: EditorDraft) => spacesLive(boot)
            ? boot.spaces?.some(space => space.id === draft.space_id && space.generation === draft.generation && space.role === "parent")
            : !draft.space_id && draft.generation === boot.generation;
          // Recheck the source even when sync has not brought the step back yet.
          if (state.heldDrafts?.some(item => item.id === id)) {
            duplicate = true;
            return state;
          }
          if (source.removed || !allowed(source.draft) || !allowed(note)) return state;
          if (spacesLive(boot)) {
            if (moved?.personal && boot.personal_space_id !== note.space_id) return state;
            if (!sameBirthGrant(state, source.draft.space_id, source.grant)) return state;
          }
          if (awaitingChild(state, source)) {
            deferred = true;
            return state;
          }
          if (!stillHasChild(state, source)) return state;
          // A queued write or retry can run after the family create was acknowledged privately.
          const current = state.records.find(row => row.id === source.draft.id);
          const confirmed = source.createId ? state.settled?.[source.createId]?.personalBirth ?? source.confirmedPersonal : undefined;
          const target = current && current.space_id === boot.personal_space_id ? current : confirmed;
          let draft = note;
          if (target?.space_id && source.draft.space_id !== target.space_id) {
            draft = { ...note, space_id: target.space_id, generation: target.generation };
            if (target.space_id !== boot.personal_space_id || !allowed(draft)) return state;
            destination = { title: current?.title ?? "This step", personal: true };
          }
          const create = state.outbox.find(change =>
            change.type === "save" && !change.record.revision && change.record.id === draft.id &&
            change.space_id === draft.space_id && change.generation === draft.generation);
          const birthRecovery = draft.space_id && draft.space_id !== boot.personal_space_id && source.grant != null
            ? { mutationId: create?.id, grant: upgradeBirthGrant(state, draft.space_id, source.grant) ?? source.grant, childId: source.childId } : undefined;
          kept = true;
          return { ...state, heldDrafts: [...(state.heldDrafts ?? []), { id, draft, birthRecovery }] };
        });
      } catch {
        setFailed(true);
        return;
      }
    }
    if (deferred) {
      handled.current = false;
      // React may batch the reset and returning page without unmounting the sheet.
      if (source && !awaitingChild(b.latest(), source)) retryAfterReset(n => n + 1);
      return;
    }
    currentClose.current?.();
    if (duplicate) return;
    if (note && !kept) {
      if (source) removeUnsentText(source);
      return;
    }
    if (destination) {
      if (destination.personal) Alert.alert("Kept just for you", `${destination.title} is in your Journal, where only you see it.${kept ? " Your unsent text is in Unfinished drafts." : ""}`);
      else if (kept) Alert.alert(source?.interrupted ? "Draft kept" : "Step removed", "Your unsent text is in Unfinished drafts.");
    } else if (deleting) {
      Alert.alert("Deletion pending", (kept ? "Your unsent text is in Unfinished drafts. " : "") + "Use Undo if it’s still available, or wait for this phone to sync before editing this step.");
    } else {
      Alert.alert("Check pending changes", kept
        ? "Your unsent text is in Unfinished drafts. Review the other edit before changing this step."
        : "This phone has a different edit waiting to sync. Review it before changing this step.", [
        { text: "Cancel", style: "cancel" },
        { text: "Review changes", onPress: () => router.push("/sync") },
      ]);
    }
  };
  const waiting = !!source && awaitingChild(b.state, source);
  const retained = useRef(false);
  useEffect(() => {
    if (source && !retained.current) {
      retained.current = true;
      source.recovering = true;
      retain();
    }
    // A vault write itself redraws the screen. Wait for a sync change before trying it.
    if (handled.current || waiting) return;
    handled.current = true;
    void recover();
  });
  if (waiting) return <Notice>Checking access. Stay on this screen until sync finishes so you don’t lose your draft.</Notice>;
  if (failed) return <>
    <Notice error>Your text couldn’t be saved on this phone.</Notice>
    <Button secondary title="Try again" onPress={() => { setFailed(false); void recover(); }} />
  </>;
  return null;
}

/**
 * The birth day as it happens: big one-handed quick actions at the top, latest check prominent, grouped hospital visits
 * (Visit 1, Visit 2) and one-tap notes on every step. Logging always updates the timeline below the buttons so nothing
 * being tapped ever moves (UI-07). Parents only, as the birth record is.
 */
export default function BirthDay() {
  const { fontScale, width } = useWindowDimensions();
  const actionPair = { flexDirection: fontScale >= 1.3 || width < 360 ? "column" : "row", gap: space.sm } as const;
  const actionCell = actionPair.flexDirection === "row" ? { flex: 1 } : undefined;
  const b = useBaby(), now = useMinuteClock(), { child: id, edit } = useLocalSearchParams<{ child?: string; edit?: string }>(), bootstrap = b.state.bootstrap!,
    timeZone = bootstrap.profile.timezone, child = bootstrap.children.find((one) => one.id === id) ?? null,
    [editing, setEditing] = useState<{ id: string; focusNote?: boolean } | null>(edit ? { id: edit } : null),
    pendingText = useRef<PendingText | undefined>(undefined),
    [recoveries, setRecoveries] = useState<Recovery[]>([]),
    [justLogged, setJustLogged] = useState<string | null>(null),
    [addingNote, setAddingNote] = useState(false),
    log = useBirthDayLog(child);

  // Done clears the active editor, but a failed vault write still owns its retry.
  const retained = useRef(recoveries);
  useLayoutEffect(() => {
    retained.current = recoveries;
    // A failed write can be retried after the bounded settlement history rolls over.
    for (const source of [pendingText.current, ...recoveries.map(job => job.source)]) {
      if (!source) continue;
      source.grant = upgradeBirthGrant(b.state, source.draft.space_id, source.grant);
      source.childAccess = upgradeBirthGrant(b.state, source.childSpace, source.childAccess);
      if (source.createId) source.confirmedPersonal ??= b.state.settled?.[source.createId]?.personalBirth;
    }
  }, [recoveries, b.state.settled, b.state.bootstrap, b.state.changes]);

  // A role change can remount SpaceBoundary before this screen renders the new grant.
  useLayoutEffect(() => () => {
    const state = b.latest();
    if (!state.bootstrap) return;
    const sources = [pendingText.current, ...retained.current.map(job => job.source)];
    for (const source of sources) {
      if (source && !stillHasChild(state, source) && !awaitingChild(state, source)) removeUnsentText(source);
    }
  }, []);

  useEffect(() => {
    for (const job of recoveries) {
      if (!job.source || stillHasChild(b.state, job.source) || awaitingChild(b.state, job.source)) continue;
      if (pendingText.current === job.source) {
        pendingText.current = undefined;
        setEditing(current => current?.id === job.source?.draft.id ? null : current);
      }
      removeUnsentText(job.source);
      setRecoveries(jobs => jobs.filter(item => item !== job));
    }
    const pending = pendingText.current;
    if (!pending || (child && canChangeBaby(bootstrap, child))) return;
    if (awaitingChild(b.state, pending)) {
      pending.interrupted = true;
      return;
    }
    pendingText.current = undefined;
    setEditing(current => current?.id === pending.draft.id ? null : current);
    removeUnsentText(pending);
  });

  if (!child) return <Screen title="Birth day" back><Stack.Screen options={headerActions(<CareActions />)} /><Notice>{pendingText.current && awaitingChild(b.state, pendingText.current)
    ? "Syncing this baby. Stay here while we check access to your draft."
    : "This baby isn’t on this phone."}</Notice></Screen>;
  if (!canChangeBaby(bootstrap, child)) return <Screen title="Birth day" back><Stack.Screen options={headerActions(<CareActions />)} /><Notice>Only a parent can see and change the birth day.</Notice></Screen>;

  // Shared steps as Birth day shows them, reconciled with the outbox, and her own private checks under their visits.
  const born = bornAt(child, timeZone),
    labor = laborScreenDisplay(b.state, b.records, b.owner, child, "birth_day", born),
    steps = laborSteps(labor.timeline),
    visit = activeVisit(steps, born),
    editable = birthSteps(b.records, child.id),
    open = editing ? steps.find(row => row.id === editing.id) : undefined,
    draft = editing ? editable.find(row => row.id === editing.id) : undefined,
    // Recheck on every render, including Contractions shortcuts and sync during editing.
    blocked = editing && (open || draft) && (!open || !draft ||
      draft.revision !== open.revision || draft.occurred_at !== open.occurred_at ||
      draft.title !== open.title || draft.body !== open.body || !same(draft.data, open.data) ||
      b.state.outbox.some(change => change.type === "save" && change.record.id === editing.id && change.conflict)),
    // The open step left this baby's timeline, so its sheet can't stay: an acknowledged create kept as hers alone
    // (#1114), an Undo or a delete. Her unsent words go to Unfinished drafts once, never into a save.
    elsewhere = editing && !open && !draft ? b.records.find(row => row.id === editing.id) : undefined,
    pending = editing && pendingText.current?.draft.id === editing.id ? pendingText.current : undefined,
    typed = pending?.draft,
    personal = !!elsewhere && (spacesLive(bootstrap) ? elsewhere.space_id === bootstrap.personal_space_id : !elsewhere.space_id),
    gone = !!editing && !open && !draft && (!!typed || personal || (editing.id === justLogged && !!elsewhere)),
    // Recover beside where the entry now lives, so keeping it stays private and needs no family write.
    held = typed && personal && elsewhere ? { ...typed, space_id: elsewhere.space_id,
      generation: spacesLive(bootstrap) ? bootstrap.spaces?.find(space => space.id === elsewhere.space_id)?.generation : bootstrap.generation } : typed,
    family = familySpaces(bootstrap).some((spaceItem) => spaceItem.id === child.space_id),
    privateLatest = latestPrivateCheck(labor, steps),
    lastCheck = latestCheck(steps),
    lastCheckText = latestCheckLine(steps, timeZone, now, undefined, b.units),
    lastCheckExtra = lastCheck ? checkExtrasWords(lastCheck.data.check, b.units) : "",
    timeline = timelineBlocks(labor.timeline),
    laborRow = steps.find((row) => row.data.birth_step === "labor"),
    suggestion = laborRow ? null : laborSuggestion(b.records, child.id, now);

  // Within the current open visit, tapping Left/Checked in/Staying again opens that step to edit; after "Sent home",
  // `visit` is null so tapping Left for hospital starts Visit 2.
  const currentLeft = visit?.steps.find((row) => row.data.birth_step === "left_home");
  const currentCheckedIn = visit?.steps.find((row) => row.data.birth_step === "checked_in");
  const currentAdmitted = visit?.steps.find((row) => row.data.birth_step === "admitted");

  const openEditor = (row: BabyRecord, focusNote = false) => {
    setJustLogged(null);
    setEditing({ id: row.id, focusNote });
  };

  const logArrival = (current: BabyRecord | undefined, step: BirthStep, title: string) => {
    if (current) return openEditor(current);
    // A grant change can hide a queued arrival without cancelling its save.
    // Check only the open visit so a return after Sent home is still new.
    if (activeVisit(editable, born)?.steps.some(row => row.data.birth_step === step &&
        b.state.outbox.some(change => change.type === "save" && change.record.id === row.id))) {
      Alert.alert("Waiting to sync", "This step is already saved on this phone. Let it sync before logging it again.");
      return;
    }
    void log(step, title);
  };

  const logAndOpen = async (step: BirthStep, title: string) => {
    const created = await log(step, title);
    if (created) {
      setJustLogged(created);
      setEditing({ id: created });
    }
    return created;
  };

  const logOther = async (title: string) => {
    const created = await log("other", title);
    if (created && isWaterStep({ kind: "journal", title, data: { birth_step: "other" } })) {
      setJustLogged(created);
      setEditing({ id: created });
    }
    return created;
  };

  const parents = familySpaces(bootstrap).find((spaceItem) => spaceItem.id === child.space_id)?.parents,
    members = parents ? parents.map((app_user_id) => ({ app_user_id, role: "parent" as const, status: "active" as const })) : null,
    voice = laborView(child, b.owner, bootstrap.people, { inFamily: family, members }).voice,
    week = child.due_date ? pregnancyProgress(child.due_date, profileToday(now, timeZone))?.week : undefined,
    // A birth from years ago: nothing is happening now, so the steps are filled in after.
    past = olderChild(child, profileToday(now, timeZone));

  // Keep each recovery mounted until its own write succeeds or access is lost. Done and
  // later edits belong to the new sheet and must not take away a failed write's retry.
  const jobs = [...recoveries];
  if ((blocked || gone || pending?.interrupted) && !jobs.some(job => job.source === pending)) {
    jobs.push({ deleting: !draft, note: held, source: pending,
      moved: gone || pending?.interrupted ? { title: elsewhere?.title ?? "This step", personal } : undefined });
  }

  return <Screen title="Birth day" back lowToasts>
    <Stack.Screen options={headerActions(<CareActions />)} />
    <Copy tone="muted">{`${past ? "For a past birth, tap a step, then change its date and time to when it happened."
      : "Tap each one as it happens. It keeps the time now, and you can change it after."}${family ? " Both parents see this; caregivers don’t." : ""}`}</Copy>

    {/* Six big one-handed quick actions, always above the timeline so logging never moves them (UI-07). */}
    <View style={{ gap: space.sm }}>
      <View style={actionPair}>
        <View style={actionCell}>
          <Button
            secondary
            icon={currentLeft ? "checkmark-circle" : "car-outline"}
            title="Left for hospital"
            onPress={() => logArrival(currentLeft, "left_home", "Left for the hospital")}
          />
        </View>
        <View style={actionCell}>
          <Button
            secondary
            icon={currentCheckedIn ? "checkmark-circle" : "business-outline"}
            title="Checked in"
            onPress={() => logArrival(currentCheckedIn, "checked_in", "Checked in")}
          />
        </View>
      </View>
      <View style={actionPair}>
        <View style={actionCell}>
          <Button
            icon="clipboard-outline"
            title="Check"
            onPress={() => void logAndOpen("check", "Check")}
          />
        </View>
        <View style={actionCell}>
          <Button
            secondary
            icon={currentAdmitted ? "checkmark-circle" : "checkmark-circle-outline"}
            title="Staying"
            onPress={() => logArrival(currentAdmitted, "admitted", "Staying (admitted)")}
          />
        </View>
      </View>
      <View style={actionPair}>
        <View style={actionCell}>
          <Button
            secondary
            icon="home-outline"
            title="Sent home"
            onPress={() => void logAndOpen("sent_home", "Sent home")}
          />
        </View>
        <View style={actionCell}>
          <Button
            secondary
            icon="create-outline"
            title="Add a note"
            onPress={() => setAddingNote(true)}
          />
        </View>
      </View>
    </View>

    {/* More moments in a single horizontal row (UI-01), above the timeline so taps never move anything (UI-07). */}
    <View style={{ gap: space.sm }}>
      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: space.sm }}>
        {otherSuggestions.map((title) => (
          <Button key={title} secondary title={title} onPress={() => void logOther(title)} />
        ))}
        <Button
          secondary
          icon={laborRow ? "checkmark-circle" : "pulse-outline"}
          title="Labor started"
          onPress={() => laborRow ? openEditor(laborRow) : void log("labor", "Labor started")}
        />
        <Button
          secondary
          icon={child.birth_date ? "checkmark-circle" : "heart-outline"}
          title="Baby is here"
          onPress={() => router.push({ pathname: child.birth_date ? "/birth-record" : "/birth", params: { id: child.id } })}
        />
      </ScrollView>
      {!!suggestion && <View style={{ gap: 4 }}>
        <Button
          secondary
          title={`Labor started ${friendlyTime(suggestion, now, timeZone)}`}
          accessibilityLabel={`Log labor started at ${friendlyTime(suggestion, now, timeZone)}, your first timed contraction`}
          onPress={() => void log("labor", "Labor started", new Date(suggestion))}
        />
        <Copy kind="small" tone="muted">From the first contraction you timed.</Copy>
      </View>}
    </View>

    {/* Everything logged goes under the buttons, so logging never shifts any control she's reaching for (UI-07). */}
    <Section title="Timeline">
      {privateLatest ? <Card tone="hero">
        <Copy kind="label" numeric>{latestCheckLine([privateLatest], timeZone, now, undefined, b.units)}</Copy>
        <Copy kind="small" tone="muted">Only you</Copy>
      </Card> : !!lastCheck && <PressTarget
        accessibilityRole="button"
        accessibilityLabel={[lastCheckText, lastCheckExtra].filter(Boolean).join(". ")}
        accessibilityHint="Opens the latest check to edit"
        onPress={() => openEditor(lastCheck)}
        style={{ borderRadius: radii.card }}
      >
        <Card tone="hero">
          <Copy kind="label" numeric>{lastCheckText}</Copy>
          {/* Always present so editing effacement, station or weight in the sheet never adds a node above Done (UI-07). */}
          <Copy kind="small" tone="muted" numeric>{lastCheckExtra || "Tap to edit check details"}</Copy>
          {!!lastCheck.body.trim() && <Copy kind="small">{lastCheck.body.trim()}</Copy>}
        </Card>
      </PressTarget>}

      {labor.pendingRecheck && <Notice>Some of your private checks are hidden until this phone syncs with your family’s latest sharing.</Notice>}

      {timeline.length === 0 && labor.ungrouped.length === 0 ? (
        <Copy kind="small" tone="muted">{past ? "Nothing logged yet. Tap any action above to add a step." : "Nothing logged yet. Tap any action above when it happens."}</Copy>
      ) : (
        <View style={{ gap: space.md }}>
          {timeline.map((block, index) => block.kind === "visit" ? (
            <View key={`visit-${block.number}`} style={{ gap: space.sm }}>
              <View style={{ flexDirection: "row", alignItems: "baseline", justifyContent: "space-between", paddingHorizontal: 4 }}>
                <Copy kind="label">{`Visit ${block.number}`}</Copy>
                <Copy kind="small" tone="muted">{outcomeLabel[block.outcome]}</Copy>
              </View>
              <Grouped>
                {[...block.steps, ...block.privateChecks]
                  .sort(compareVisitTimes)
                  .map(row => "record" in row ? (
                    <PrivateRow key={row.id} item={row} now={now} timeZone={timeZone} born={born} units={b.units} />
                  ) : (
                    <StepRow
                      key={row.id}
                      row={row}
                      now={now}
                      timeZone={timeZone}
                      born={born}
                      units={b.units}
                      photos={photoWords(row, waitingFiles(b.state, row))}
                      onEdit={() => openEditor(row, false)}
                      onNote={() => openEditor(row, true)}
                    />
                  ))}
              </Grouped>
            </View>
          ) : (
            <Grouped key={`steps-${block.rows[0]?.id ?? index}`}>
              {block.rows.map((row) => (
                <StepRow
                  key={row.id}
                  row={row}
                  now={now}
                  timeZone={timeZone}
                  born={born}
                  units={b.units}
                  photos={photoWords(row, waitingFiles(b.state, row))}
                  onEdit={() => openEditor(row, false)}
                  onNote={() => openEditor(row, true)}
                />
              ))}
            </Grouped>
          ))}
          {labor.ungrouped.length > 0 && <View style={{ gap: space.sm }}>
            <Copy kind="label">Not in a visit</Copy>
            <Grouped>
              {labor.ungrouped.map((item) => (
                <PrivateRow key={item.id} item={item} now={now} timeZone={timeZone} born={born} units={b.units} />
              ))}
            </Grouped>
          </View>}
        </View>
      )}

      {birthDayLines(steps, born, child.name).map((line) => (
        <Copy key={line} kind="label">{line}</Copy>
      ))}
    </Section>

    {jobs.map(job => <BlockedEdit key={job.source?.recoveryId ?? editing?.id} {...job}
      retain={() => setRecoveries(items => items.includes(job) ? items : [...items, job])}
      close={() => {
        if (job.source) {
          setRecoveries(items => items.filter(item => item !== job));
          if (pendingText.current !== job.source) return;
          pendingText.current = undefined;
        }
        if (job.source !== pending) return;
        // The child can arrive a page before its Check. Keep the selection across that gap.
        if (!open && !draft && !elsewhere && pending?.childSpace &&
            b.state.changes?.resync?.includes(pending.childSpace) && stillHasChild(b.state, pending)) return;
        if (!open || blocked) setEditing(current => current === editing ? null : current);
      }} />)}
    {!blocked && !!open && (
      <StepEditor
        key={`${open.id}:${editing?.focusNote ? "note" : "all"}`}
        row={open}
        week={week}
        voice={voice}
        call={!child.birth_date}
        logged={open.id === justLogged}
        autoFocus={!!editing?.focusNote}
        onDraftText={body => {
          const spaceId = open.space_id ?? child.space_id ?? bootstrap.personal_space_id;
          const generation = open.generation ?? bootstrap.spaces?.find(space => space.id === spaceId)?.generation ?? bootstrap.generation;
          // A recovered copy is still labor text (excluded from Ask), but
          // never another check, arrival or link to the original visit.
          const previous = pendingText.current;
          // Keep the grant from the first unsaved keystroke. Rejoining can reuse the same family generation.
          const original = previous?.draft.id === open.id && !previous.recovering ? previous : {
            recoveryId: Crypto.randomUUID(),
            createId: b.state.outbox.find(change => change.type === "save" && !change.record.revision &&
              change.record.id === open.id && change.space_id === spaceId && change.generation === generation)?.id,
            grant: birthGrant(b.state, spaceId),
            childId: child.id, childSpace: child.space_id,
            childGeneration: child.generation ?? bootstrap.spaces?.find(space => space.id === child.space_id)?.generation ?? bootstrap.generation,
            childAccess: birthGrant(b.state, child.space_id),
          };
          pendingText.current = body ? {
            ...original,
            draft: { id: open.id, kind: "journal", title: "Birth day note", body, child_id: null,
              occurred_at: open.occurred_at, space_id: spaceId, generation,
              revision: open.revision, existing: true, data: { birth_step: "other" }, files: [] },
          } : undefined;
        }}
        onDone={() => { pendingText.current = undefined; setEditing(null); setJustLogged(null); }}
      />
    )}
    {addingNote && (
      <QuickNoteSheet
        autoFocus
        onSave={async (title, note) => {
          const created = await log("other", title, new Date(), { body: note });
          if (created && isWaterStep({ kind: "journal", title, data: { birth_step: "other" } })) {
            setJustLogged(created);
            setEditing({ id: created });
          }
          return created;
        }}
        onDone={() => setAddingNote(false)}
      />
    )}
  </Screen>;
}
